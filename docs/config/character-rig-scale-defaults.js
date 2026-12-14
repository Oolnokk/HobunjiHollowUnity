// Canonical default whole-character scales authored in Animation Author's
// Full Character Scale comparison. These are visual-rig multipliers around the
// floor-relative character parent; they do not rewrite portrait/body/hand/foot
// local coordinates.
//
// Body width (x) and height (y) can be tuned independently. Head remains the
// runtime head factor consumed by HobunjiCharacterRigScale; the Animation
// Author may present it as a percentage of the raw portrait PNG by composing it
// with anatomy.portraitScale, but exports/defaults deliberately keep this
// runtime coordinate so gameplay and editor persistence share one schema.
//
// headOffsetY is a separate, additive vertical nudge for the head — a fraction
// of the avatar's own model height — composed at runtime with per-NPC age hunch.
(() => {
  'use strict';

  const VERSION = 41; // Dec 14: Mashtzarr proportions from rig export (33) at each gender's previous height; 0.65 hand/foot axes. v40: Dec 13: Nuhongan adult dimensions and independent limb sizes reauthored 10% smaller than the original baseline.
  const NUHONGAN_PART_SCALE_AXES = Object.freeze({ x: 31 / 24, y: 31 / 24, z: 31 / 24 }); // Mean of prior inverse 0.8/0.75 adjustments: keep donor-sized extremities without stretching one axis.
  const NUHONGAN_HAND_SCALE_AXES = Object.freeze({ x: 31 / 24 * 0.88, y: 31 / 24 * 0.88, z: 31 / 24 * 0.88 }); // Nov 22: Nuhongan hands a little smaller (88%) than the shared extremity size; feet keep NUHONGAN_PART_SCALE_AXES.
  // Longoran extremities are thinner, never shorter (lanky look). Axes are in the
  // character floor frame: hands hang along y (length), feet point along z (length).
  const LONGORAN_HAND_SCALE_AXES = Object.freeze({ x: 0.72, y: 1, z: 0.8 });
  const LONGORAN_FOOT_SCALE_AXES = Object.freeze({ x: 0.7, y: 0.85, z: 1 });
  // Dec 14 rig export (33): authored Mashtzarr male proportions (width, height,
  // leg, head, head offset, hands, feet), authored at height 1.16. The male keeps
  // his previous height (1.255) with these proportions, and a width halfway
  // between his previous width and the proportional one. The female applies the
  // old female/male ratio of every setting to the new male.
  const MASHTZARR_PROPORTIONS = Object.freeze({"x":0.6,"y":1.16,"legLength":1.16,"head":0.6423728813559323,"offsetY":-0.095,"hand":1.105,"foot":1.298375});
  const MASHTZARR_PART_SCALE_AXES = Object.freeze({ x: 0.65, y: 0.65, z: 0.65 }); // Rig export (33) hand and foot axes, both genders.
  const MASHTZARR_PREVIOUS = Object.freeze({ // Pre-export adult defaults; only their female/male ratios are still used.
    male: Object.freeze({ x: 0.955, y: 1.255, legLength: 1.255, head: 0.9856, offsetY: -0.095, hand: 1.105, foot: 1.298375 }),
    female: Object.freeze({ x: 1.01, y: 0.99, legLength: 0.99, head: 0.8475, offsetY: -0.02, hand: 0.95, foot: 1 }),
  });
  const MASHTZARR_MALE_SIZE = MASHTZARR_PREVIOUS.male.y / MASHTZARR_PROPORTIONS.y;
  const MASHTZARR_MALE = Object.freeze({
    x: (MASHTZARR_PROPORTIONS.x * MASHTZARR_MALE_SIZE + MASHTZARR_PREVIOUS.male.x) / 2,
    y: MASHTZARR_PROPORTIONS.y * MASHTZARR_MALE_SIZE,
    legLength: MASHTZARR_PROPORTIONS.legLength * MASHTZARR_MALE_SIZE,
    head: MASHTZARR_PROPORTIONS.head * MASHTZARR_MALE_SIZE,
    offsetY: MASHTZARR_PROPORTIONS.offsetY, // A fraction of the avatar's own height, so it already scales.
    hand: MASHTZARR_PROPORTIONS.hand * MASHTZARR_MALE_SIZE,
    foot: MASHTZARR_PROPORTIONS.foot * MASHTZARR_MALE_SIZE,
  });
  const MASHTZARR_FEMALE = Object.freeze(Object.fromEntries(Object.entries(MASHTZARR_MALE)
    .map(([key, value]) => [key, value * MASHTZARR_PREVIOUS.female[key] / MASHTZARR_PREVIOUS.male[key]])));
  const mashtzarrScale = v => Object.freeze({ x: v.x, y: v.y, legLength: v.legLength, head: v.head, offsetY: v.offsetY });
  const mashtzarrLimbs = v => Object.freeze([v.hand, v.foot]);
  // Original main parity was a historical checkpoint; the newer uploaded JSON is now authoritative.
  const VALUES = Object.freeze({ // Exact 18 canonical species/gender adults from the uploaded Full Character Scale export (3).
    'kenkari::male': Object.freeze({"x":1.225,"y":1.225,"legLength":1.225,"head":1,"offsetY":0}),
    'kenkari::female': Object.freeze({"x":1.1,"y":1.1,"legLength":1.1,"head":1,"offsetY":0}),
    'tletingan::male': Object.freeze({"x":0.85,"y":0.85,"legLength":0.85,"head":0.8,"offsetY":0}),
    'tletingan::female': Object.freeze({"x":0.915,"y":0.89,"legLength":0.89,"head":0.8824,"offsetY":0}),
    'nuhongan::male': Object.freeze({"x":0.612,"y":0.57375,"legLength":0.57375,"head":0.72,"offsetY":0}),
    'nuhongan::female': Object.freeze({"x":0.6588,"y":0.60075,"legLength":0.60075,"head":0.79416,"offsetY":0}),
    'longoran::male': Object.freeze({"x":1.015,"y":2.45,"legLength":2.45,"head":1,"offsetY":-0.055}),
    'longoran::female': Object.freeze({"x":1.1303,"y":2.78,"legLength":2.78,"head":1.064,"offsetY":-0.055}),
    'engh-sho::male': Object.freeze({"x":0.7,"y":0.725,"legLength":0.725,"head":0.7895,"offsetY":0}),
    'engh-sho::female': Object.freeze({"x":0.745,"y":0.765,"legLength":0.765,"head":0.7895,"offsetY":0}),
    'mao-ao::male': Object.freeze({"x":0.8168,"y":1.089,"legLength":1.089,"head":0.726,"offsetY":0}),
    'mao-ao::female': Object.freeze({"x":0.895,"y":0.94,"legLength":0.94,"head":0.7813,"offsetY":0}),
    'mashtzarr::male': mashtzarrScale(MASHTZARR_MALE), // Rig export (33) proportions at the previous male height.
    'mashtzarr::female': mashtzarrScale(MASHTZARR_FEMALE), // New male × old female/male ratios.
    'mammakhbuur::male': Object.freeze({"x":0.96,"y":1.69,"legLength":1.69,"head":0.9771,"offsetY":-0.095}),
    'mammakhbuur::female': Object.freeze({"x":1.0153,"y":1.3331,"legLength":1.3331,"head":0.8402,"offsetY":-0.02}),
    'harlyao::male': Object.freeze({"x":0.96,"y":1.014,"legLength":1.014,"head":0.9474,"offsetY":0}),
    'harlyao::female': Object.freeze({"x":0.954,"y":0.972,"legLength":0.972,"head":0.9474,"offsetY":0}),
  });
  const UPLOADED_AUXILIARY_SILHOUETTES = Object.freeze({ // The other eight authored actors share the same restored import source.
    'boney-shinjimi-skeleton::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":1,"offsetY":0}),
    'harlyao-skeleton::male': Object.freeze({"x":0.96,"y":1.014,"legLength":1.014,"head":0.9474,"offsetY":0}),
    'harlyao-skeleton::female': Object.freeze({"x":0.954,"y":0.972,"legLength":0.972,"head":0.9474,"offsetY":0}),
    'mao-ao-skeleton::male': Object.freeze({"x":0.8168,"y":1.089,"legLength":1.089,"head":0.726,"offsetY":0}),
    'maskbound-guardian::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":1,"offsetY":0}),
    'nohuknuk::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":1,"offsetY":0}),
    'omgurku::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":1,"offsetY":0}),
    'porakaneki::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":1,"offsetY":0}),
  });
  const UPLOADED_LIMB_REFERENCE = Object.freeze({ // Imported hand/foot percentages, not species-inferred averages.
    'kenkari::male': Object.freeze([1, 1]),
    'kenkari::female': Object.freeze([0.93, 1]),
    'tletingan::male': Object.freeze([0.95, 0.95]),
    'tletingan::female': Object.freeze([0.925, 1.025]),
    'nuhongan::male': Object.freeze([0.95, 0.95]),
    'nuhongan::female': Object.freeze([0.925, 1.025]),
    'longoran::male': Object.freeze([0.95, 0.95]),
    'longoran::female': Object.freeze([0.925, 1.025]),
    'engh-sho::male': Object.freeze([1.45, 1.25]),
    'engh-sho::female': Object.freeze([1.3, 1.17]),
    'mao-ao::male': Object.freeze([1.1, 1.3125]),
    'mao-ao::female': Object.freeze([1, 1.2813]),
    'mashtzarr::male': Object.freeze([1, 1.175]),
    'mashtzarr::female': Object.freeze([0.95, 1]),
    'mammakhbuur::male': Object.freeze([1, 1.175]),
    'mammakhbuur::female': Object.freeze([0.95, 1]),
    'boney-shinjimi-skeleton::male': Object.freeze([1.2, 1.05]),
    'harlyao::male': Object.freeze([1.45, 1.25]),
    'harlyao::female': Object.freeze([1.3, 1.17]),
    'harlyao-skeleton::male': Object.freeze([1.45, 1.25]),
    'harlyao-skeleton::female': Object.freeze([1.3, 1.17]),
    'mao-ao-skeleton::male': Object.freeze([1.1, 1.3125]),
    'maskbound-guardian::male': Object.freeze([1.2, 1.05]),
    'nohuknuk::male': Object.freeze([1, 1]),
    'omgurku::male': Object.freeze([1.45, 1.25]),
    'porakaneki::male': Object.freeze([1, 1]),
  });
  // Reauthored from the v35 appearance: old scalar * old (width + height) / 2.
  // Literal data, not a runtime dependency on body dimensions. Engh-sho feet are 110% of hands.
  // Dec 12: Mao-ao hands and feet are 110% of their previous authored sizes, including transform-equivalent skeletons.
  const AUTHORED_LIMB_SCALES = Object.freeze({
    'kenkari::male': Object.freeze([1.225, 1.225]),
    'kenkari::female': Object.freeze([1.023, 1.1]),
    'tletingan::male': Object.freeze([0.8075, 0.8075]),
    'tletingan::female': Object.freeze([0.8348125, 0.9250625]),
    'nuhongan::male': Object.freeze([0.56323125, 0.56323125]),
    'nuhongan::female': Object.freeze([0.582541875, 0.645519375]),
    'longoran::male': Object.freeze([1.645875, 1.645875]),
    'longoran::female': Object.freeze([1.80851375, 2.00402875]),
    'engh-sho::male': Object.freeze([1.033125, 1.1364375]),
    'engh-sho::female': Object.freeze([0.9815, 1.07965]),
    'mao-ao::male': Object.freeze([1.153009, 1.375749375]),
    'mao-ao::female': Object.freeze([1.00925, 1.293152025]),
    'mashtzarr::male': mashtzarrLimbs(MASHTZARR_MALE),
    'mashtzarr::female': mashtzarrLimbs(MASHTZARR_FEMALE),
    'mammakhbuur::male': Object.freeze([1.325, 1.556875]),
    'mammakhbuur::female': Object.freeze([1.11549, 1.1742]),
    'boney-shinjimi-skeleton::male': Object.freeze([1.2, 1.05]),
    'harlyao::male': Object.freeze([1.43115, 1.23375]),
    'harlyao::female': Object.freeze([1.2519, 1.12671]),
    'harlyao-skeleton::male': Object.freeze([1.43115, 1.23375]),
    'harlyao-skeleton::female': Object.freeze([1.2519, 1.12671]),
    'mao-ao-skeleton::male': Object.freeze([1.153009, 1.375749375]),
    'maskbound-guardian::male': Object.freeze([1.2, 1.05]),
    'nohuknuk::male': Object.freeze([1, 1]),
    'omgurku::male': Object.freeze([1.45, 1.25]),
    'porakaneki::male': Object.freeze([1, 1]),
  });
  const UPLOADED_SCALE_RESTORE = Object.freeze(Object.fromEntries(
    Object.entries({ ...VALUES, ...UPLOADED_AUXILIARY_SILHOUETTES }).map(([key, body]) => [
      key, Object.freeze({ ...body, handScale: AUTHORED_LIMB_SCALES[key][0], footScale: AUTHORED_LIMB_SCALES[key][1] }),
    ]),
  )); // Used when migrating existing local overrides; leaves unrelated age-stage and per-NPC posture settings alone.

  const ALIASES = Object.freeze({ rakakoan: 'kenkari', ghoul: 'mao-ao', 'harlyao-skeleton': 'harlyao', 'mao-ao-skeleton': 'mao-ao' }); // Transform-equivalent NPC-only species inherit shared full-rig defaults; Harlyao Skeleton deliberately shares Harlyao's 1.2x Engh-sho scale.
  const MAOAO_FOOT_SCALE = Object.freeze({ male: AUTHORED_LIMB_SCALES['mao-ao::male'][1], female: AUTHORED_LIMB_SCALES['mao-ao::female'][1] }); // Exact uploaded Mao'ao foot scales for gameplay as well as authoring.

  const normalizeSpecies = value => {
    const raw = String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-');
    return ALIASES[raw] || raw;
  };
  const normalizeGender = value => {
    const raw = String(value || '').trim().toLowerCase();
    return raw === 'female' || raw === 'f' ? 'female' : 'male';
  };
  const scaleFor = (species, gender) => VALUES[`${normalizeSpecies(species)}::${normalizeGender(gender)}`] || { x: 1, y: 1, head: 1, offsetY: 0 };
  const neutralPartAxes = Object.freeze({ x: 1, y: 1, z: 1 }); // The authored scalar is the final default limb size.
  const uniformAxes = prior => {
    if (!prior) return neutralPartAxes;
    const size = (prior.x + prior.y + prior.z) / 3; // Explicit species-specific extremity styling, never derived from body size.
    return Object.freeze({ x: size, y: size, z: size });
  };
  const explicitPartAxes = Object.freeze({
    longoran: Object.freeze({ hand: uniformAxes(LONGORAN_HAND_SCALE_AXES), foot: uniformAxes(LONGORAN_FOOT_SCALE_AXES) }),
    nuhongan: Object.freeze({ hand: uniformAxes(NUHONGAN_HAND_SCALE_AXES), foot: uniformAxes(NUHONGAN_PART_SCALE_AXES) }),
    mashtzarr: Object.freeze({ hand: MASHTZARR_PART_SCALE_AXES, foot: MASHTZARR_PART_SCALE_AXES }), // Rig export (33): both genders.
  }); // Preserve intentional Longoran/Nuhongan styling independent of body proportions.
  const partAxesFor = (species, gender, part) => explicitPartAxes[normalizeSpecies(species)]?.[part] || neutralPartAxes;

  function migrateLegacyPartAxes(species, gender, part, axes) {
    const baseline = UPLOADED_SCALE_RESTORE[`${normalizeSpecies(species)}::${normalizeGender(gender)}`];
    if (!baseline || !axes) return axes;
    const next = partAxesFor(species, gender, part);
    const oldMean = normalizeSpecies(species) === 'nuhongan' ? (normalizeGender(gender) === 'female' ? 0.69975 : 0.65875) : (baseline.x + baseline.y) / 2; // Only used once to recognize stale saved v35 defaults, never for rendering.
    const old = next.x * oldMean;
    return ['x', 'y', 'z'].every(axis => Math.abs(Number(axes[axis]) - old) <= .000051) ? next : axes;
  }
  const PRIOR_MAOAO_LIMBS = Object.freeze({ male: Object.freeze([1.04819, 1.25068125]), female: Object.freeze([0.9175, 1.17559275]) }); // Recognize unchanged v37 defaults without touching separately authored limb sizes.
  const PRIOR_NUHONGAN_LIMBS = Object.freeze({ male: Object.freeze([0.6258125, 0.6258125]), female: Object.freeze([0.64726875, 0.71724375]) }); // Recognizes only untouched pre-resize saved limb values.
  const PRIOR_NUHONGAN_85_LIMBS = Object.freeze({ male: Object.freeze([0.531940625, 0.531940625]), female: Object.freeze([0.5501784375, 0.6096571875]) }); // Recognizes the brief 85% shipped defaults in existing author saves.
  function migrateLegacyLimbScalar(species, gender, part, value, axes) {
    const key = `${normalizeSpecies(species)}::${normalizeGender(gender)}`;
    const index = part === 'hand' ? 0 : 1;
    const previous = UPLOADED_LIMB_REFERENCE[key]?.[index];
    const next = AUTHORED_LIMB_SCALES[key]?.[index];
    const expected = partAxesFor(species, gender, part);
    if (value == null || previous == null || next == null) return value;
    if (axes && !['x', 'y', 'z'].every(axis => Math.abs(Number(axes[axis]) - expected[axis]) <= .000051)) return value;
    const priorMaoao = normalizeSpecies(species) === 'mao-ao' ? PRIOR_MAOAO_LIMBS[normalizeGender(gender)][index] : null; // Aliases share the adult default.
    const priorNuhongan = normalizeSpecies(species) === 'nuhongan' ? PRIOR_NUHONGAN_LIMBS[normalizeGender(gender)][index] : null; // Exact old authored size, not a runtime multiplier.
    const priorNuhongan85 = normalizeSpecies(species) === 'nuhongan' ? PRIOR_NUHONGAN_85_LIMBS[normalizeGender(gender)][index] : null; // Used only for migrating superseded 85% limb defaults.
    return Math.abs(Number(value) - previous) <= .000051 || (priorMaoao != null && Math.abs(Number(value) - priorMaoao) <= .000051) || (priorNuhongan != null && Math.abs(Number(value) - priorNuhongan) <= .000051) || (priorNuhongan85 != null && Math.abs(Number(value) - priorNuhongan85) <= .000051) ? next : value;
  }
  const uniformScaleFor = (species, gender) => scaleFor(species, gender).x; // Back-compat for readers that only need one scalar.

  function applyMaoaoFootScaleTuning() {
    const footScale = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar?.proceduralFeet?.footScale; // Shared runtime/tool foot-scale table consumed when procedural feet attach.
    if (!footScale) return false;
    footScale['mao-ao'] ||= {};
    footScale['mao-ao'].male = MAOAO_FOOT_SCALE.male;
    footScale['mao-ao'].female = MAOAO_FOOT_SCALE.female;
    return true;
  }

  applyMaoaoFootScaleTuning();
  window.HOBUNJI_CHARACTER_RIG_SCALE_DEFAULTS = VALUES;
  window.HobunjiCharacterRigScaleDefaults = Object.freeze({
    version: VERSION,
    coordinateSpace: 'character-floor-parent',
    values: VALUES,
    uploadedScaleRestoreValues: UPLOADED_SCALE_RESTORE, // All 26 user-approved adult scale+limb values for importing and stale-save migration.
    nuhonganPartScaleAxes: NUHONGAN_PART_SCALE_AXES,
    nuhonganHandScaleAxes: NUHONGAN_HAND_SCALE_AXES,
    longoranHandScaleAxes: LONGORAN_HAND_SCALE_AXES,
    longoranFootScaleAxes: LONGORAN_FOOT_SCALE_AXES,
    aliases: ALIASES,
    maoaoFootScale: MAOAO_FOOT_SCALE,
    applyMaoaoFootScaleTuning,
    scaleFor,
    uniformScaleFor,
    partAxesFor,
    migrateLegacyPartAxes,
    migrateLegacyLimbScalar,
  });
})();
