// Shared age-rig authoring bridge. The family walker uses independently authored phase width/height and
// PNGPlaneAvatar.childScaleFor; the Animation Author reads these same values.
// Editing a draft does not affect gameplay until the author explicitly applies
// it on this device. No world/save mutations or per-frame hooks are installed.
(() => {
  'use strict';
  if (window.HobunjiCharacterAgeRigConfig) return;

  const SCHEMA = 'hobunji.character-age-rig-modifiers.v1'; // Validates the editor's export and the applied browser override.
  const APPLIED_KEY = 'hobunji.character-age-rig-active.v1'; // Only an explicit Apply action writes this game-facing preference.
  const AXES = ['width', 'height', 'head', 'hand', 'foot', 'widthConvergence', 'heightConvergence']; // Independent body axes plus head and GLB limb sizes for every growth stage.
  const YOUNG_HEAD = .65; // Missing-config fallback head only; installed baby/toddler globals live in romance-config phaseScales.
  const MODES = ['baby', 'toddler', 'child']; // Adult reference never receives a size override.
  const family = window.HobunjiRomanceConfig?.family;
  const png = window.SCRATCHBONES_CONFIG?.game?.assets?.pngPlaneAvatar;
  if (!family || !png) {
    console.warn('[age-rig] family or portrait configuration unavailable; leaving gameplay defaults unchanged');
    return;
  }
  const positive = (v, fallback) => {
    const n = Number(v); // Shared input normalization for repository, imported, and applied percentages.
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  const isConvergence = axis => axis === 'widthConvergence' || axis === 'heightConvergence'; // Unitless 0–1 strength, unlike the size multipliers.
  const convergence = value => Math.max(0, Math.min(1, Number.isFinite(Number(value)) ? Number(value) : 0));
  const stage = (source, fallback) => Object.fromEntries(AXES.map(axis => [
    axis, isConvergence(axis) ? convergence(source?.[axis]) : positive(source?.[axis] ?? (axis === 'width' || axis === 'height' ? source?.body : null),
      fallback[axis] ?? fallback.body),
  ])); // Old body-only authoring maps to BOTH width and height; never discard existing saved stages.
  const defaults = {
    baby: stage(family.phaseScales?.basket, { width: .32, height: .32, head: YOUNG_HEAD, hand: 1.2, foot: 1.2 }),
    toddler: stage(family.phaseScales?.toddler, { width: .4, height: .4, head: YOUNG_HEAD, hand: 1, foot: 1 }),
    child: {
      width: positive(png.childWidthScaleMultiplier, positive(png.childScaleMultiplier, .5)), // Old child size was uniform; new config may override width independently.
      height: positive(png.childScaleMultiplier, .5),
      head: positive(png.childHeadScaleMultiplier, .72),
      widthConvergence: convergence(png.childWidthConvergence), // Stage-specific authored strength.
      heightConvergence: convergence(png.childHeightConvergence),
      hand: positive(family.childLimbModifiers?.hand, 1),
      foot: positive(family.childLimbModifiers?.foot, 1),
    },
  }; // Captured BEFORE a browser-local override, so Reset always means the checked-in repo configuration.
  const clone = value => JSON.parse(JSON.stringify(value)); // Snapshot only tiny plain numeric maps; never share mutable config with callers.
  const bounds = axis => axis === 'hand' || axis === 'foot' ? [.5, 2] : [.1, 2];
  const valid = (value, axis, fallback) => {
    if (value == null || value === '') return fallback;
    const n = Number(value); // Ignore malformed autosaves, Infinity, NaN, missing fields, and negative sizes.
    if (isConvergence(axis)) return Number.isFinite(n) ? convergence(n) : fallback;
    if (!Number.isFinite(n) || n <= 0) return fallback;
    const [min, max] = bounds(axis);
    return Math.max(min, Math.min(max, n));
  };

  function sanitize(modifiers) {
    const result = clone(defaults); // Isolated all-stage value map consumed by both export and runtime.
    for (const mode of MODES) for (const axis of AXES)
      result[mode][axis] = valid(modifiers?.[mode]?.[axis] ?? (axis === 'width' || axis === 'height' ? modifiers?.[mode]?.body : null), axis, defaults[mode][axis]); // Migrate old v1 body autosaves for both axes independently.
    return result;
  }

  const identityKey = (species, gender) => `${String(species || '').toLowerCase().replace(/[’']/g, '').replace(/_/g, '-')}::${String(gender).toLowerCase() === 'female' || String(gender).toLowerCase() === 'f' ? 'female' : 'male'}`; // Shared editor/runtime identity, including distinct genders.
  const sanitizeBasis = source => Object.fromEntries(Object.entries(source || {}).filter(([key, row]) => /^[a-z0-9-]+::(male|female)$/.test(key) && Number.isFinite(row?.width) && row.width > 0 && Number.isFinite(row?.height) && row.height > 0).map(([key, row]) => [key, { width: Math.max(.02, Math.min(50, row.width)), height: Math.max(.02, Math.min(50, row.height)) }])); // Portable dimension ratios, never pixels or cosmetics.
  const repositoryBasis = sanitizeBasis(png.ageConvergenceBasis); // Freeze the deployed reference before local override restoration.

  const PROFILE_AXES = ['width','height','head','hand','foot']; // Individual stage controls, distinct from temporary convergence and overall scale.
  const importedToddler = {
    "kenkari::male": {"width":0.73868, "height":0.4368663953925691, "head":0.866, "hand":1.66, "foot":1.62},
    "kenkari::female": {"width":0.73101, "height":0.4239834375271927, "head":0.866, "hand":1.66, "foot":1.62},
    "tletingan::male": {"width":0.613, "height":0.4411809834108675, "head":0.866, "hand":1.66, "foot":1.62},
    "tletingan::female": {"width":0.613, "height":0.396395002178966, "head":0.866, "hand":1.66, "foot":1.62},
    "nuhongan::male": {"width":0.691, "height":0.4559909219357035, "head":0.866, "hand":1.66, "foot":1.62},
    "nuhongan::female": {"width":0.7809999999999999, "height":0.39144672847924067, "head":0.866, "hand":1.66, "foot":1.62},
    "longoran::male": {"width":0.37229, "height":0.23189062674367825, "head":0.591478, "hand":1.66, "foot":1.62},
    "longoran::female": {"width":0.32685999999999993, "height":0.22207350610571633, "head":0.63651, "hand":1.66, "foot":1.62},
    "engh-sho::male": {"width":0.7012768800050903, "height":0.35011784037257465, "head":0.866, "hand":1.66, "foot":1.62},
    "engh-sho::female": {"width":0.7236330221529035, "height":0.37416713850033795, "head":0.866, "hand":1.66, "foot":1.62},
    "mao-ao::male": {"width":0.8204021391894106, "height":0.3274572507326164, "head":0.866, "hand":1.66, "foot":1.62},
    "mao-ao::female": {"width":0.7931984954922331, "height":0.356665434319025, "head":0.866, "hand":1.66, "foot":1.62},
    "mashtzarr::male": {"width":0.4489899999999999, "height":0.2893557852335038, "head":0.6027359999999999, "hand":1.56372, "foot":1.699},
    "mashtzarr::female": {"width":0.51743, "height":0.3301311642750551, "head":0.5802200000000001, "hand":1.494, "foot":1.4580000000000002},
    "mammakhbuur::male": {"width":0.4489899999999999, "height":0.2927283605343038, "head":0.5247959999999999, "hand":1.5853, "foot":1.5665400000000003},
    "mammakhbuur::female": {"width":0.49441999999999997, "height":0.3466740215642207, "head":0.568962, "hand":1.49898, "foot":2},
    "harlyao::male": {"width":0.5113477250037115, "height":0.300350000690238, "head":0.866, "hand":1.66, "foot":1.62},
    "harlyao::female": {"width":0.6184486373165619, "height":0.35990022361964163, "head":0.866, "hand":1.66, "foot":1.62},
    "boney-shinjimi-skeleton::male": {"width":0.754749242105478, "height":0.33275912362038185, "head":0.866, "hand":1.66, "foot":1.62},
    "harlyao-skeleton::male": {"width":0.5717797288677866, "height":0.2901575239074576, "head":0.866, "hand":1.66, "foot":1.62},
    "harlyao-skeleton::female": {"width":0.6662246427059282, "height":0.31427408154960706, "head":0.866, "hand":1.66, "foot":1.62},
    "mao-ao-skeleton::male": {"width":0.9240318830870201, "height":0.33219208182531723, "head":0.866, "hand":1.66, "foot":1.62},
    "maskbound-guardian::male": {"width":0.754749242105478, "height":0.33275912362038185, "head":0.866, "hand":1.66, "foot":1.62},
    "nohuknuk::male": {"width":0.4378697893131019, "height":0.416474277692723, "head":0.866, "hand":1.66, "foot":1.62},
    "omgurku::male": {"width":0.4644610720649097, "height":0.30011787652494304, "head":0.866, "hand":1.66, "foot":1.62},
    "porakaneki::male": {"width":0.5132970237137927, "height":0.4986652809583489, "head":0.866, "hand":1.66, "foot":1.62},
  }; // Exact 26 toddler profiles from hobunji_character_age_rig_modifiers__1.json; its per-row convergence fields are stage-level zeros, so they are not baked into individual rows.
  const PRESET_VERSION = 6; // V6 applies STAGE_OVERALL and the Longoran child heights. V4 installs the exported toddler preset and derives babies from it; V5 interpolates child profiles between toddler and adult (below). Older baby/toddler/child authoring is replaced by the preset once.
  // Whole-body size per stage, on top of the exported proportions: the export gave
  // toddlers and babies bigger heads, wider bodies and sometimes more height than an
  // older child. Width/height/head shrink together; hands and feet follow because
  // limbHeightFor scales with the row height. romance-config phaseScales already
  // include the same factors (test-character-age-rig-config keeps them in step).
  const STAGE_OVERALL = { baby: .6, toddler: .7 };
  const importedBaby = Object.fromEntries(Object.entries(importedToddler).map(([key, row]) => [key, {
    width: row.width * .9, height: row.height * .8, head: row.head * .9, hand: row.hand * .9, foot: row.foot * .9,
  }])); // Babies are the toddler preset scaled down overall (90%) and a little shorter still (80% height); against the equally derived baby globals in romance-config, baby species+gender ratios match the toddler ratios.
  // Child interpolation, from mao'ao as the standard: the export carries no
  // child profiles (profiles/speciesGenderMultipliers/
  // pngPlaneAvatar.ageProfiles child are all empty), so mao'ao's child
  // values are the shared child globals (width/height/head .5/.5/.72, hand/
  // foot 1/1) and stay exactly those values. Every stage value decomposes as
  // global stage multiplier x species+gender multiplier, and the adult
  // stage's global is 1, so an adult rig field (x/y/head/handScale/
  // footScale from HobunjiCharacterRigScaleDefaults.
  // uploadedScaleRestoreValues, the adult rig data owner) IS that identity's
  // adult species+gender multiplier. The interpolation therefore runs in
  // species+gender-multiplier space, per gender and axis:
  //   t = (maoChildRatio - maoToddlerRatio) / (maoAdult - maoToddlerRatio)
  // with maoToddlerRatio = exported mao'ao toddler / toddler global
  // (.59/.36/.866/1.66/1.62) and maoChildRatio = 1 (mao'ao child is exactly
  // the child globals). That gives t male width .6806760744675145, height
  // .5038922875929466; female width .7663573391770776, height
  // -.18256153249538473; head/hand/foot t = 0 for both genders, because
  // mao'ao's toddler ratio there is already 1, so every species keeps its
  // toddler head/hand/foot ratio at child stage. Each species+gender child
  // ratio = toddlerRatio + t x (adult - toddlerRatio), gender-matched, and
  // the baked child profile below is childGlobal x childRatio, so the
  // editor's speciesGenderMultipliers (baked / global) recompose it exactly
  // and mao'ao reproduces its unchanged child globals by construction.
  // Degenerate case: if an adult field ever equals the toddler ratio, the
  // denominator is 0 and t is undefined; the sensible reading is t = 0
  // (keep the toddler ratio, since the adult rig gives no direction to move
  // in), which is also what the head/hand/foot axes do today. No current
  // mao'ao axis is degenerate. The table is a baked snapshot of that
  // derivation (like the toddler preset); test-character-age-rig-config
  // recomputes every row from the toddler preset, the stage globals, and
  // the adult rig owner, so an adult/toddler/global change fails there
  // instead of silently drifting. Toddler rows are never modified.
  const importedChild = {
    "kenkari::male": {"width":0.5402348146170932, "height":0.5529639049710883, "head":0.72, "hand":1, "foot":1},
    "kenkari::female": {"width":0.5662381649271931, "height":0.5945464491879466, "head":0.72, "hand":1, "foot":1},
    "tletingan::male": {"width":0.421139601104482, "height":0.44130132675443856, "head":0.72, "hand":1, "foot":1},
    "tletingan::female": {"width":0.40875938446636295, "height":0.6126192821806932, "head":0.72, "hand":1, "foot":1},
    "nuhongan::male": {"width":0.41672210101664, "height":0.437774879587594, "head":0.72, "hand":1, "foot":1},
    "nuhongan::female": {"width":0.41328536307624875, "height":0.6083349272597852, "head":0.72, "hand":1, "foot":1},
    "longoran::male": {"width":0.4461898062977627, "height":0.47, "head":0.4917599999999999, "hand":1, "foot":1},
    "longoran::female": {"width":0.4978258672838749, "height":0.47, "head":0.5292, "hand":1, "foot":1},
    "engh-sho::male": {"width":0.4280116143758328, "height":0.423905622113743, "head":0.72, "hand":1, "foot":1},
    "engh-sho::female": {"width":0.42874907897493353, "height":0.5447197481460326, "head":0.72, "hand":1, "foot":1},
    "mao-ao::male": {"width":0.5, "height":0.5, "head":0.72, "hand":1, "foot":1},
    "mao-ao::female": {"width":0.5, "height":0.5, "head":0.72, "hand":1, "foot":1},
    "mashtzarr::male": {"width":0.44482388903718006, "height":0.3993469275034, "head":0.5011199999999999, "hand":0.9420000000000001, "foot":1.0487654320987654},
    "mashtzarr::female": {"width":0.473369258932557, "height":0.4769844357372115, "head":0.4824, "hand":0.9, "foot":0.9},
    "mammakhbuur::male": {"width":0.477156002574387, "height":0.42167528551167394, "head":0.4363199999999999, "hand":0.955, "foot":0.9670000000000001},
    "mammakhbuur::female": {"width":0.5059049222626806, "height":0.49762862021123494, "head":0.4730399999999999, "hand":0.903, "foot":1.2345679012345678},
    "harlyao::male": {"width":0.46510211138872143, "height":0.4624261005928057, "head":0.72, "hand":1, "foot":1},
    "harlyao::female": {"width":0.4880066755374253, "height":0.5023919840809584, "head":0.72, "hand":1, "foot":1},
    "boney-shinjimi-skeleton::male": {"width":0.5445833684047653, "height":0.4812299876879782, "head":0.72, "hand":1, "foot":1},
    "harlyao-skeleton::male": {"width":0.48145582723759495, "height":0.45540309178660127, "head":0.72, "hand":1, "foot":1},
    "harlyao-skeleton::female": {"width":0.4974664323362913, "height":0.42745348340291367, "head":0.72, "hand":1, "foot":1},
    "mao-ao-skeleton::male": {"width":0.5280436073078905, "height":0.5032624808639355, "head":0.72, "hand":1, "foot":1},
    "maskbound-guardian::male": {"width":0.5445833684047653, "height":0.4812299876879782, "head":0.72, "hand":1, "foot":1},
    "nohuknuk::male": {"width":0.45883151180625054, "height":0.5389129509944132, "head":0.72, "hand":1, "foot":1},
    "omgurku::male": {"width":0.4660274718005315, "height":0.45873891209543444, "head":0.72, "hand":1, "foot":1},
    "porakaneki::male": {"width":0.47924313941717217, "height":0.5955457157312887, "head":0.72, "hand":1, "foot":1},
  };
  // Longoran child heights are authored, not interpolated: their extreme adult height
  // (2.45/2.78) blew the interpolation up to 78% of an adult boy and 11% of an adult girl.
  const INTERPOLATED_LONGORAN_CHILD_HEIGHT = { 'longoran::male': 0.7770496194714208, 'longoran::female': 0.11098333886891398 }; // Pre-V6 values, recognised only to migrate untouched saves.
  for (const gender of ['male', 'female'])
    importedChild[`mao-ao::${gender}`] = Object.fromEntries(PROFILE_AXES.map(axis => [axis, defaults.child[axis]])); // Mao'ao child is set exactly from the shared child globals, with no floating-point drift from the interpolation.
  const repositoryProfiles = sanitizeProfiles(png.ageProfiles || { baby: scaledRows(importedBaby, STAGE_OVERALL.baby), toddler: scaledRows(importedToddler, STAGE_OVERALL.toddler), child: importedChild }); // Baked profiles are authoritative; an installed pngPlaneAvatar.ageProfiles table still wins over this checked-in preset.
  function rigReference(adult, allowBodyOnly = false) {
    if (!adult || !['x','y'].every(axis => Number.isFinite(adult[axis]) && adult[axis] > 0)) return null;
    if (Number.isFinite(adult.head) && adult.head > 0) return { x: adult.x, y: adult.y, head: adult.head };
    return allowBodyOnly ? { x: adult.x, y: adult.y } : null; // A migrated head is relative to the current adult, while baked body references remain intact.
  }
  function sanitizeProfiles(profiles) {
    return Object.fromEntries(MODES.map(mode => [mode, Object.fromEntries(Object.entries(profiles?.[mode] || {})
      .filter(([key, row]) => /^[a-z0-9-]+::(male|female)$/.test(key) && row && typeof row === 'object')
      .map(([key, row]) => {
        const values = Object.fromEntries(PROFILE_AXES.map(axis => [axis, Math.max(.01, Math.min(20, positive(row[axis], defaults[mode][axis])))]));
        const reference = rigReference(row.adultReference, true);
        return [key, reference ? { ...values, adultReference: reference } : values];
      }))]));
  }
  function relativeProfile(row, adult) {
    const reference = rigReference(row?.adultReference, true), current = rigReference(adult);
    if (!reference || !current) return row;
    return { ...row, width: row.width * reference.x/current.x, height: row.height * reference.y/current.y, head: reference.head ? row.head * reference.head/current.head : row.head };
  } // Child factors are adjusted to the live adult rig, preserving baked dimensions even when the adult export has not been installed yet.
  function profileFor(mode, species, gender, profiles = activeProfiles) {
    const key = identityKey(species, gender); // Exact species+gender first; no shared male/female override.
    const donor = identityKey(window.hobunjiTransformSpeciesId?.(species) || species, gender);
    return profiles?.[mode]?.[key] || profiles?.[mode]?.[donor] || null;
  }
  function limbHeightFor(mode, species, gender) {
    return mode === 'adult' ? 1 : positive(profileFor(mode, species, gender, repositoryProfiles)?.height, defaults[mode]?.height || 1);
  } // Fixed age-stage size reference. Body edits and convergence do not resize hands or feet.

  function scaledProfile(row, factor) {
    return { ...row, width: row.width * factor, height: row.height * factor, head: row.head * factor }; // Hands/feet are local relative-size factors: the body transform already scales their geometry.
  }
  function scaledRows(rows, factor) {
    return Object.fromEntries(Object.entries(rows || {}).map(([key, row]) => [key, scaledProfile(row, factor)]));
  }
  function stageConvergenceBasis(rows, adultBasis) {
    const values = Object.entries(rows).map(([key, row]) => [key, { width: positive(adultBasis?.[key]?.width, 1) * row.width, height: positive(adultBasis?.[key]?.height, 1) * row.height }]);
    if (!values.length) return {};
    const mean = axis => Math.exp(values.reduce((sum, [,row]) => sum + Math.log(row[axis]), 0) / values.length);
    const w = mean('width'), h = mean('height');
    return Object.fromEntries(values.map(([key,row]) => [key,{width:row.width/w,height:row.height/h}]));
  } // Repeated convergence operates on CURRENT individual proportions, not the original adults.
  function convergeProfile(row, reference, strength) {
    return { ...row, width: row.width * Math.pow(positive(reference?.width,1), -convergence(strength.widthConvergence)), height: row.height * Math.pow(positive(reference?.height,1), -convergence(strength.heightConvergence)) };
  }

  function buildConvergenceBasis(profiles = []) {
    const dimensions = window.HobunjiCharacterDimensions; // Cached bare-art alpha bounds: never scan pixels in the slider or spawn path.
    const rig = window.HobunjiCharacterRigScale;
    const rows = new Map(); // One measurement per distinct species/gender, including both sexes.
    for (const profile of profiles) {
      const { species, gender } = profile;
      const key = identityKey(species, gender);
      if (rows.has(key)) continue;
      const authored = rig?.scaleFor?.(species, gender, profile.profile) || window.HobunjiCharacterRigScaleDefaults?.scaleFor?.(species, gender);
      if (!authored) continue;
      const measured = dimensions?.dimensionsFor?.(species, gender, { rigScale: authored, age: 0 });
      const width = positive(measured?.body?.width, 0); // Body only: head size stays independently controllable.
      const nominalHeight = positive(rig?.heightBeltlineFor?.(authored)?.height, positive(authored.y, 1));
      const legDelta = (nominalHeight - positive(authored.y, 1)) * positive(measured?.factors?.modelHeight, 0); // Estimate the independent leg reach beyond the portrait-only crown metric.
      const height = positive(Number(measured?.height) + legDelta, 0);
      if (width > 0 && height > 0) rows.set(key, { width, height });
    }
    if (!rows.size) return {};
    const reference = axis => Math.exp([...rows.values()].reduce((sum, row) => sum + Math.log(row[axis]), 0) / rows.size); // Geometric mean is the neutral midpoint for multiplicative scaling across the complete lineup.
    const width = reference('width'), height = reference('height');
    return sanitizeBasis(Object.fromEntries([...rows].map(([key, row]) => [key, { width: row.width / width, height: row.height / height }])));
  }

  function resolveStageAxes(authored, phase, identity = null, basis = null) {
    const p = phase || {}; // Physical cross-lineup dimensions supersede the old per-rig factors when a measured reference is available.
    const base = authored || {};
    const key = identity && identityKey(identity.species, identity.gender); // Exact art identity first, donor alias only if necessary.
    const map = basis || png.ageConvergenceBasis || repositoryBasis;
    const measured = key && (map[key] || map[identityKey(window.hobunjiTransformSpeciesId?.(identity.species) || identity.species, identity.gender)]);
    const adultWidth = positive(measured?.width, positive(base.x, 1));
    const adultHeight = positive(measured?.height, positive(window.HobunjiCharacterRigScale?.heightBeltlineFor?.(base)?.height,
      (positive(base.y, 1) + positive(base.legLength, positive(base.y, 1))) / 2)); // Unmeasured identities retain the nominal fallback.
    return {
      width: positive(p.width, positive(p.body, 1)) * Math.pow(adultWidth, -convergence(p.widthConvergence)),
      height: positive(p.height, positive(p.body, 1)) * Math.pow(adultHeight, -convergence(p.heightConvergence)),
    }; // At zero the previous behavior is exact; at full strength measured adult-axis differences converge toward the shared reference.
  }

  function composePreviewScale(authored, phase, identity = null, basis = null) {
    const p = phase || { width: 1, height: 1, head: 1 }; // Runtime already bakes independently scaled X/Y into its child portrait.
    const base = authored || { x: 1, y: 1, head: 1, offsetY: 0 };
    const axes = resolveStageAxes(base, p, identity, basis); // Same correction used by the live child portrait builder.
    return {
      x: positive(base.x, 1) * axes.width,
      y: positive(base.y, 1) * axes.height,
      head: positive(base.head, 1) * positive(p.head, 1),
      offsetY: Number.isFinite(Number(base.offsetY)) ? Number(base.offsetY) : 0,
    }; // Equivalent final body/head proportions: runtime child head bone = head/body, then the already-shrunken portrait supplies body.
  }

  function applyToConfig(modifiers, basis = repositoryBasis) {
    const values = sanitize(modifiers); // Reused for load, Apply and Reset so the live runtime never sees unvalidated values.
    family.phaseScales ||= {};
    for (const [mode, phase] of [['baby', 'basket'], ['toddler', 'toddler']])
      family.phaseScales[phase] = { ...(family.phaseScales[phase] || {}), ...values[mode], body: values[mode].height }; // Legacy consumers still receive the vertical body scale; new portrait builder reads width separately.
    family.childLimbModifiers = { ...(family.childLimbModifiers || {}), hand: values.child.hand, foot: values.child.foot };
    png.childScaleMultiplier = values.child.height; // Existing child scale remains the vertical size for legacy gameplay readers.
    png.childWidthScaleMultiplier = values.child.width; // New independent child width, used only by the portrait builder.
    png.childHeadScaleMultiplier = values.child.head;
    png.childWidthConvergence = values.child.widthConvergence; // Ordinary child portraits read these; family stages carry their own values.
    png.childHeightConvergence = values.child.heightConvergence;
    png.ageConvergenceBasis = sanitizeBasis(basis); // Both family and ordinary children share this frozen deployment reference, even before the game scans art.
    return values;
  }

  function upgradePresetProfiles(profiles, version) {
    const saved = sanitizeProfiles(profiles || {});
    if (Number(version) >= PRESET_VERSION) return saved;
    if (Number(version) >= 5) { // V5 saves keep their authored proportions at the new stage sizes.
      const child = clone(saved.child);
      for (const [key, height] of Object.entries(INTERPOLATED_LONGORAN_CHILD_HEIGHT))
        if (child[key] && Math.abs(child[key].height - height) < 1e-9) child[key].height = repositoryProfiles.child[key]?.height ?? child[key].height;
      return { baby: scaledRows(saved.baby, STAGE_OVERALL.baby), toddler: scaledRows(saved.toddler, STAGE_OVERALL.toddler), child };
    }
    const upgraded = { ...saved, child: clone(repositoryProfiles.child) }; // V5: every pre-V5 child stage (empty/shared or authored) adopts the mao'ao-standard child preset derived from the exported toddlers.
    if (!(Number(version) >= 4)) { // V4: pre-V4 baby/toddler stages adopt the exported toddler preset and its derived babies; V4 saves keep their baby/toddler proportions at the V6 stage sizes.
      upgraded.baby = clone(repositoryProfiles.baby);
      upgraded.toddler = clone(repositoryProfiles.toddler);
    } else {
      upgraded.baby = scaledRows(saved.baby, STAGE_OVERALL.baby);
      upgraded.toddler = scaledRows(saved.toddler, STAGE_OVERALL.toddler);
    }
    return upgraded;
  }

  function upgradePresetModifiers(modifiers, version) {
    const saved = sanitize(modifiers);
    if (Number(version) >= PRESET_VERSION) return saved;
    if (Number(version) >= 4) return { ...saved, baby: scaledProfile(saved.baby, STAGE_OVERALL.baby), toddler: scaledProfile(saved.toddler, STAGE_OVERALL.toddler) }; // Child globals are mao'ao's unchanged child values and survive every preset; V5 changes only baked child profiles.
    return { ...saved, baby: clone(defaults.baby), toddler: clone(defaults.toddler) }; // Same V4 replacement for the baby/toddler global stage multipliers.
  }

  function readApplied() {
    try {
      const data = JSON.parse(localStorage.getItem(APPLIED_KEY) || 'null');
      return data?.schema === SCHEMA && data.modifiers && typeof data.modifiers === 'object'
        ? { modifiers: upgradePresetModifiers(data.modifiers, data.presetVersion), basis: Number(data.presetVersion) >= 5 ? sanitizeBasis(data.convergenceBasis || repositoryBasis) : clone(repositoryBasis) /* Pre-V5 saves adopt the installed convergence reference instead of wiping it. */, profiles: upgradePresetProfiles(data.profiles, data.presetVersion), needsPresetUpgrade: !(Number(data.presetVersion) >= PRESET_VERSION) } : null;
    } catch (error) {
      console.warn('[age-rig] invalid applied authoring data, using repository proportions', error);
      return null;
    }
  }

  let activeProfiles = sanitizeProfiles(repositoryProfiles); // Repository preset is available before any child portrait or family limb builds.
  const stored = readApplied(); // Saved device override is activated once, before family world/spawn initialization.
  let applied = stored ? applyToConfig(stored.modifiers, stored.basis) : null;
  if (stored?.profiles) activeProfiles = stored.profiles;
  if (stored?.needsPresetUpgrade) {
    // Persist the one-time upgrade, without overwriting later deliberate edits or the child stage.
    try { localStorage.setItem(APPLIED_KEY, JSON.stringify({ schema: SCHEMA, presetVersion: PRESET_VERSION, modifiers: applied, convergenceBasis: stored.basis, profiles: activeProfiles })); } catch (_) {}
  }

  function applyOnThisDevice(modifiers, basis = repositoryBasis, profiles = null) {
    const values = sanitize(modifiers); // Explicit editor action only; never triggered by a draft slider or autosave.
    const reference = sanitizeBasis(basis); // Persist measured identity ratios atomically with stage settings for game/editor parity on reload.
    const nextProfiles = profiles ? sanitizeProfiles(profiles) : sanitizeProfiles(repositoryProfiles); // Explicit apply persists baked individual values, not transient slider settings.
    localStorage.setItem(APPLIED_KEY, JSON.stringify({ schema: SCHEMA, presetVersion: PRESET_VERSION, modifiers: values, convergenceBasis: reference, profiles: nextProfiles }));
    activeProfiles = nextProfiles;
    applied = applyToConfig(values, reference);
    return clone(applied);
  }

  function restoreRepositoryOnThisDevice() {
    localStorage.removeItem(APPLIED_KEY); // Does not touch drafts or permanent game saves.
    applied = null;
    activeProfiles = sanitizeProfiles(repositoryProfiles);
    applyToConfig(defaults);
    return clone(defaults);
  }

  function nonFamilyChildLimbsFor(npc) {
    const record = npc || {}; // Only independent child NPCs need the generic attach-time hook; family stages retain FamilyBabyLimbs ownership.
    const tags = Array.isArray(record.tags) ? record.tags.map(tag => String(tag).toLowerCase()) : [];
    const child = record.isChild === true || String(record.role || '').toLowerCase() === 'child' || tags.includes('child');
    if (!child || tags.includes('family') || record.homeId === 'farmhouse') return null;
    const current = applied || defaults; // Follows the same active child proportion used by PNGPlaneAvatar and the family config.
    const individual = profileFor('child', record.appearance?.speciesId || record.speciesId || record.species, record.appearance?.gender || record.gender);
    return { hand: individual?.hand ?? current.child.hand, foot: individual?.foot ?? current.child.foot, phase: 'child', owner: 'generic-child-visuals' };
  }

  window.HobunjiCharacterAgeRigConfig = Object.freeze({
    schema: SCHEMA,
    appliedStorageKey: APPLIED_KEY,
    repositoryDefaults: () => clone(defaults),
    presetVersion: PRESET_VERSION,
    upgradePresetProfiles,
    upgradePresetModifiers, // The editor draft uses exactly the same versioned migration as gameplay.
    repositoryProfiles: () => clone(repositoryProfiles),
    effectiveProfiles: () => clone(activeProfiles),
    sanitizeProfiles, profileFor, scaledProfile, stageConvergenceBasis, convergeProfile, identityKey, rigReference, relativeProfile,
    effectiveValues: () => clone(applied || defaults),
    sanitize,
    composePreviewScale,
    limbHeightFor,
    resolveStageAxes,
    buildConvergenceBasis,
    nonFamilyChildLimbsFor,
    applyOnThisDevice,
    restoreRepositoryOnThisDevice,
    snapshot: () => ({ applied: !!applied, values: clone(applied || defaults), convergenceBasis: clone(png.ageConvergenceBasis || repositoryBasis), profiles: clone(activeProfiles) }),
  }); // Also exposed to existing mobile debug panels; no devtools required.
})();
