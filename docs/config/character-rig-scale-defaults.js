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

  const VERSION = 51; // Dec 27: Mammakhbuur are Mashtzarr at 110% overall scale. v50: Dec 27: Nuhongan and Mashtzarr female resized, Tletingan female head lowered, from export (5). v49: Dec 27: Nuhongans have Tletingan head, torso, hands and feet on legs 65% as long. v48: Dec 27: Nuhongans take each Tletingan gender's sizes, at 90% height and a wider body. v47: Dec 27: Kenkari, Tletingan and Mashtzarr female re-proportioned from export (16). v46: Dec 27: Mashtzarr male re-proportioned by hand with separate, rigid head art. v45: Dec 27: adult body scales restored; Tletingan male re-proportioned by hand. v44: Dec 26: adult portrait bodies at 1:1, as painted, except Engh-sho, Longoran and Nuhongan. v43: Dec 21: Mashtzarr width/height/leg length/head/offset and hand-foot axes from Full Character Scale export (12). v42: Dec 14: Mashtzarr width/height/head/hand-foot axes from rig export (34). v41: Dec 14: Mashtzarr proportions from rig export (33) at each gender's previous height; 0.65 hand/foot axes. v40: Dec 13: Nuhongan adult dimensions and independent limb sizes reauthored 10% smaller than the original baseline.
  const NUHONGAN_PART_SCALE_AXES = Object.freeze({ x: 31 / 24, y: 31 / 24, z: 31 / 24 }); // Mean of prior inverse 0.8/0.75 adjustments: keep donor-sized extremities without stretching one axis.
  const NUHONGAN_HAND_SCALE_AXES = Object.freeze({ x: 31 / 24 * 0.88, y: 31 / 24 * 0.88, z: 31 / 24 * 0.88 }); // Nov 22: Nuhongan hands a little smaller (88%) than the shared extremity size; feet keep NUHONGAN_PART_SCALE_AXES.
  // Longoran extremities are thinner, never shorter (lanky look). Axes are in the
  // character floor frame: hands hang along y (length), feet point along z (length).
  const LONGORAN_HAND_SCALE_AXES = Object.freeze({ x: 0.72, y: 1, z: 0.8 });
  const LONGORAN_FOOT_SCALE_AXES = Object.freeze({ x: 0.7, y: 0.85, z: 1 });
  // Dec 27: Mammakhbuur are Mashtzarr at 110% overall scale, gender for gender: portrait, legs, head and hand/foot
  // axes are 1.1x; the offset and hand/foot scalars are shared. Both Mashtzarr genders are re-authored.
  const MASHTZARR_PART_SCALE_AXES = Object.freeze({ // Hand and foot axes per gender: male export (12), female (5).
    male: Object.freeze({ x: 0.8905, y: 0.8905, z: 0.8905 }),
    female: Object.freeze({ x: 1.089, y: 1.089, z: 1.089 }),
  });
  const MASHTZARR_MALE = Object.freeze({ x: 0.95, y: 0.7937, legLength: 1.3481, head: 0.9093, offsetY: 0, hand: 1.1954956896551723, foot: 1.4047074353448277 }); // Body from export (14); hand/foot from rig export (34).
  const MASHTZARR_FEMALE = Object.freeze({ x: 0.968, y: 0.7147, legLength: 1.1726, head: 0.8716, offsetY: 0.02, hand: 1.027801724137931, foot: 1.081896551724138 }); // Body from export (5); hand/foot from rig export (34).
  const MAMMAKHBUUR_MALE = Object.freeze({ x: 1.045, y: 0.8731, legLength: 1.4829, head: 1.0002, offsetY: 0 });
  const MAMMAKHBUUR_FEMALE = Object.freeze({ x: 1.0648, y: 0.7862, legLength: 1.2899, head: 0.9588, offsetY: 0.02 });
  const MAMMAKHBUUR_PART_SCALE_AXES = Object.freeze({
    male: Object.freeze({ x: 0.9796, y: 0.9796, z: 0.9796 }),
    female: Object.freeze({ x: 1.1979, y: 1.1979, z: 1.1979 }),
  });
  const mashtzarrScale = v => Object.freeze({ x: v.x, y: v.y, legLength: v.legLength, head: v.head, offsetY: v.offsetY });
  const mashtzarrLimbs = v => Object.freeze([v.hand, v.foot]);
  // v45: adult bodies are back to their authored width:height:head relationships. v44 drew them 1:1 with the painted art,
  // which only Tletingan male has since been re-proportioned from. These are the v44 bodies: only for recognising
  // untouched saves, never for rendering.
  const PREVIOUS_BODY_SCALES = Object.freeze({
    'kenkari::male': Object.freeze({ x: 1, y: 1 }),
    'kenkari::female': Object.freeze({ x: 1, y: 1 }),
    'tletingan::male': Object.freeze({ x: 1, y: 1 }),
    'tletingan::female': Object.freeze({ x: 1, y: 1 }),
    'mao-ao::male': Object.freeze({ x: 1, y: 1 }),
    'mao-ao::female': Object.freeze({ x: 1, y: 1 }),
    'mammakhbuur::male': Object.freeze({ x: 1, y: 1 }),
    'mammakhbuur::female': Object.freeze({ x: 1, y: 1 }),
    'harlyao::male': Object.freeze({ x: 1, y: 1 }),
    'harlyao::female': Object.freeze({ x: 1, y: 1 }),
    'harlyao-skeleton::male': Object.freeze({ x: 1, y: 1 }),
    'harlyao-skeleton::female': Object.freeze({ x: 1, y: 1 }),
    'mao-ao-skeleton::male': Object.freeze({ x: 1, y: 1 }),
    'mashtzarr::male': Object.freeze({ x: 1, y: 1 }),
    'mashtzarr::female': Object.freeze({ x: 1, y: 1 }),
  });
  // Original main parity was a historical checkpoint; the newer uploaded JSON is now authoritative.
  const VALUES = Object.freeze({ // Exact 18 canonical species/gender adults from the uploaded Full Character Scale export (3).
    'kenkari::male': Object.freeze({"x":1,"y":1,"legLength":1,"head":0.9333,"offsetY":0}), // Export (16).
    'kenkari::female': Object.freeze({"x":1.1,"y":1.1155,"legLength":0.9527,"head":1,"offsetY":0}), // Export (16).
    'tletingan::male': Object.freeze({"x":0.75,"y":0.545,"legLength":0.9143,"head":0.6765,"offsetY":0}), // Export (16).
    'tletingan::female': Object.freeze({"x":0.75,"y":0.4211,"legLength":1.0173,"head":0.6471,"offsetY":0.04}), // Export (16).
    'nuhongan::male': Object.freeze({"x":0.675,"y":0.4905,"legLength":0.5349,"head":0.6089,"offsetY":0}), // Export (5).
    'nuhongan::female': Object.freeze({"x":0.675,"y":0.379,"legLength":0.5951,"head":0.5824,"offsetY":0.04}), // Export (5).
    'longoran::male': Object.freeze({"x":1.015,"y":2.45,"legLength":2.45,"head":1,"offsetY":-0.055}),
    'longoran::female': Object.freeze({"x":1.1303,"y":2.78,"legLength":2.78,"head":1.064,"offsetY":-0.055}),
    'engh-sho::male': Object.freeze({"x":0.7,"y":0.725,"legLength":0.725,"head":0.7895,"offsetY":0}),
    'engh-sho::female': Object.freeze({"x":0.745,"y":0.765,"legLength":0.765,"head":0.7895,"offsetY":0}),
    'mao-ao::male': Object.freeze({"x":0.8168,"y":1.089,"legLength":1.089,"head":0.726,"offsetY":0}),
    'mao-ao::female': Object.freeze({"x":0.895,"y":0.94,"legLength":0.94,"head":0.7813,"offsetY":0}),
    'mashtzarr::male': mashtzarrScale(MASHTZARR_MALE), // Rig export (34).
    'mashtzarr::female': mashtzarrScale(MASHTZARR_FEMALE), // Rig export (34).
    'mammakhbuur::male': MAMMAKHBUUR_MALE,
    'mammakhbuur::female': MAMMAKHBUUR_FEMALE,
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
    'nuhongan::male': Object.freeze([0.8075, 0.8075]),
    'nuhongan::female': Object.freeze([0.8348125, 0.9250625]),
    'longoran::male': Object.freeze([1.645875, 1.645875]),
    'longoran::female': Object.freeze([1.80851375, 2.00402875]),
    'engh-sho::male': Object.freeze([1.033125, 1.1364375]),
    'engh-sho::female': Object.freeze([0.9815, 1.07965]),
    'mao-ao::male': Object.freeze([1.153009, 1.375749375]),
    'mao-ao::female': Object.freeze([1.00925, 1.293152025]),
    'mashtzarr::male': mashtzarrLimbs(MASHTZARR_MALE),
    'mashtzarr::female': mashtzarrLimbs(MASHTZARR_FEMALE),
    'mammakhbuur::male': mashtzarrLimbs(MASHTZARR_MALE),
    'mammakhbuur::female': mashtzarrLimbs(MASHTZARR_FEMALE),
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

  const normalizedSpecies = new Map(); // Asked for on every hand and foot matrix update; the names are a small fixed set.
  const normalizeSpecies = value => {
    if (typeof value !== 'string') return normalizeSpeciesText(value);
    let species = normalizedSpecies.get(value);
    if (species === undefined) {
      if (normalizedSpecies.size >= 512) normalizedSpecies.clear();
      normalizedSpecies.set(value, species = normalizeSpeciesText(value));
    }
    return species;
  };
  const normalizeSpeciesText = value => {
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
  }); // Preserve intentional Longoran styling independent of body proportions.
  const TLETINGAN_FEMALE_PART_AXES = Object.freeze({ x: 0.9, y: 0.9, z: 0.9 }); // Export (16).
  const TLETINGAN_MALE_PART_AXES = Object.freeze({ hand: neutralPartAxes, foot: Object.freeze({ x: 0.97, y: 0.97, z: 0.97 }) });
  const genderedPartAxes = Object.freeze({
    'nuhongan::male': Object.freeze({ hand: Object.freeze({ x: 0.9, y: 0.9, z: 0.9 }), foot: Object.freeze({ x: 0.873, y: 0.873, z: 0.873 }) }),
    'nuhongan::female': Object.freeze({ hand: Object.freeze({ x: 0.81, y: 0.81, z: 0.81 }), foot: Object.freeze({ x: 0.81, y: 0.81, z: 0.81 }) }),
    'tletingan::female': Object.freeze({ hand: TLETINGAN_FEMALE_PART_AXES, foot: TLETINGAN_FEMALE_PART_AXES }),
    'tletingan::male': TLETINGAN_MALE_PART_AXES,
    'mashtzarr::male': Object.freeze({ hand: MASHTZARR_PART_SCALE_AXES.male, foot: MASHTZARR_PART_SCALE_AXES.male }),
    'mashtzarr::female': Object.freeze({ hand: MASHTZARR_PART_SCALE_AXES.female, foot: MASHTZARR_PART_SCALE_AXES.female }),
    'mammakhbuur::male': Object.freeze({ hand: MAMMAKHBUUR_PART_SCALE_AXES.male, foot: MAMMAKHBUUR_PART_SCALE_AXES.male }),
    'mammakhbuur::female': Object.freeze({ hand: MAMMAKHBUUR_PART_SCALE_AXES.female, foot: MAMMAKHBUUR_PART_SCALE_AXES.female }),
  });
  const partAxesFor = (species, gender, part) => genderedPartAxes[`${normalizeSpecies(species)}::${normalizeGender(gender)}`]?.[part]
    || explicitPartAxes[normalizeSpecies(species)]?.[part] || neutralPartAxes;

  const PRE_RESET_BODY_SCALES = Object.freeze({
    'tletingan::male': { x: 0.85, y: 0.85 }, 'tletingan::female': { x: 0.915, y: 0.89 },
    'kenkari::male': { x: 1.225, y: 1.225 }, 'kenkari::female': { x: 1.1, y: 1.1 },
    'mashtzarr::male': { x: 0.8152, y: 1.507 }, 'mashtzarr::female': { x: 0.888, y: 1.4769 },
    'mammakhbuur::male': { x: 0.96, y: 1.69 }, 'mammakhbuur::female': { x: 1.0153, y: 1.3331 },
  });

  function migrateLegacyPartAxes(species, gender, part, axes) {
    const baseline = UPLOADED_SCALE_RESTORE[`${normalizeSpecies(species)}::${normalizeGender(gender)}`];
    if (!baseline || !axes) return axes;
    const previousBody = PRE_RESET_BODY_SCALES[`${normalizeSpecies(species)}::${normalizeGender(gender)}`] || baseline; // The body those v35 limb axes were saved against.
    const next = partAxesFor(species, gender, part);
    const oldMean = normalizeSpecies(species) === 'nuhongan' ? (normalizeGender(gender) === 'female' ? 0.69975 : 0.65875) : (previousBody.x + previousBody.y) / 2; // Only used once to recognize stale saved v35 defaults, never for rendering.
    const legacy = normalizeSpecies(species) !== 'nuhongan' ? next.x : (part === 'hand' ? NUHONGAN_HAND_SCALE_AXES : NUHONGAN_PART_SCALE_AXES).x;
    const old = legacy * oldMean;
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
    previousBodyScales: PREVIOUS_BODY_SCALES,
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
