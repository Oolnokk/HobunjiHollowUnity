// Shoulder-spline species registration and fallbacks.
//
// Eight ground-creature shoulder rigs are independently authored in
// animal-head-rig-authored.js. Their preexisting head paint is retained.
(() => {
  'use strict';

  const STORAGE_KEY = window.AnimalHeadRigRuntime?.STORAGE_KEY || 'hobunji_animal_head_rigs_v1';
  const SPECIES = Object.freeze(['grehlr', 'voorg-ass', 'uumkaoii', 'gar-wolf', 'dabinggi-hound', 'puktuk', 'moot', 'nelk', 'drenkirra', 'nazgraku']);
  const SPECIES_SET = new Set(SPECIES);
  const GREHLR_BEFORE = Object.freeze([
    Object.freeze({ x: 0.5423902927484727, y: 0.5694472546137244 }),
    Object.freeze({ x: 0.6186585216238391, y: 0.5699873777199718 }),
    Object.freeze({ x: 0.6949267504992058, y: 0.5705275018262192 }),
    Object.freeze({ x: 0.7711949793745724, y: 0.5710676259324666 }),
    Object.freeze({ x: 0.8474632082499391, y: 0.5716077500387129 }),
    Object.freeze({ x: 0.9237314371253056, y: 0.5721478741449592 }),
    Object.freeze({ x: 0.9999996666666666, y: 0.572691993389205 }),
  ]);
  const GREHLR_AFTER = Object.freeze([
    Object.freeze({ x: 0.5423902927484727, y: 0.5694472546137244 }),
    Object.freeze({ x: 0.579994260541451, y: 0.6169784772869725 }),
    Object.freeze({ x: 0.6084907256392884, y: 0.6754227565965308 }),
    Object.freeze({ x: 0.6278317471892272, y: 0.7447892691279848 }),
    Object.freeze({ x: 0.6379693486738414, y: 0.8250870055447984 }),
    Object.freeze({ x: 0.6388555185871044, y: 0.9163247704588463 }),
    Object.freeze({ x: 0.6304422111109205, y: 1.0185111823033606 }),
  ]);
  const FALLBACK_GREHLR_SHOULDER = Object.freeze({
    enabled: true, useSpline: true, useRun1: false, splitFrame: true,
    splitRightUsesIdle: true, frameShiftX: 0.52, followFrameShiftX: true,
    beforePoints: GREHLR_BEFORE, afterPoints: GREHLR_AFTER,
  });

  function normalizeKind(value) {
    return String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  }
  function canonicalKind(value) {
    const normalized = normalizeKind(value);
    if (normalized === 'uumkao-ii' || normalized === 'uumkaoii') return 'uumkaoii';
    if (normalized === 'dabinggi-hound') return 'dabinggi-hound';
    if (normalized === 'gar-wolf') return 'gar-wolf';
    if (normalized === 'voorg-ass') return 'voorg-ass';
    if (normalized === 'grehlr') return 'grehlr';
    if (normalized === 'puktuk') return 'puktuk';
    const aliases = window.CreatureGenetics?.SPECIES_ALIAS || {}, aliased = normalizeKind(aliases[normalized]);
    return SPECIES_SET.has(aliased) ? aliased : normalized;
  }
  function deepClone(value) { return value == null ? value : JSON.parse(JSON.stringify(value)); }

  // Preserve the old generic fallback curve; changing Grehlr must not reshape unpainted species.
  const LEGACY_GENERIC_SHOULDER = Object.freeze({"enabled":true,"useSpline":true,"useRun1":false,"splitFrame":true,"splitRightUsesIdle":false,"frameShiftX":0.55,"followFrameShiftX":true,"beforePoints":[{"x":0.4625794930295689,"y":0.5463868424105978},{"x":0.5538161886357519,"y":0.5507710342403657},{"x":0.6450528842419347,"y":0.5551552260701335},{"x":0.7362895798481177,"y":0.5595394178999014},{"x":0.8275262754543007,"y":0.5639236097296693},{"x":0.9187629710604835,"y":0.568307801559437},{"x":1.0099996666666664,"y":0.572691993389205}],"afterPoints":[{"x":0.4625794930295689,"y":0.5463868424105978},{"x":0.45273197437284163,"y":0.4900334842987353},{"x":0.5514465295970908,"y":0.6531468078931923},{"x":0.5291661710343062,"y":0.7196699260160628},{"x":0.46590469124098366,"y":0.7637089938841506},{"x":0.3783945445138369,"y":0.7677857424363619},{"x":0.28986559587202887,"y":0.7251297737999658}],"separatorRotationDeg":0,"separatorAspect":1.3333333333333333});
  function defaultShoulderRest(kind) {
    if (canonicalKind(kind) === 'grehlr') {
      const rest = window.HobunjiAuthoredAnimalHeadRigs?.get?.('grehlr')?.shoulderRest || window.HobunjiGrehlrHeadRigCorrection?.authored?.shoulderRest;
      if (rest) return deepClone(rest);
    }
    const authored = window.HobunjiGrehlrHeadRigCorrection?.authored?.shoulderRest ? LEGACY_GENERIC_SHOULDER : null;
    const normalized = window.AnimalShoulderSpline?.normalizeRest?.({ shoulderRest: authored });
    if (normalized) {
      const rest = {
        enabled: true, useSpline: true, useRun1: false, splitFrame: true,
        splitRightUsesIdle: true, frameShiftX: normalized.frameShiftX,
        separatorRotationDeg: normalized.separatorRotationDeg,
        separatorAspect: normalized.separatorAspect,
        followFrameShiftX: true,
        beforePoints: deepClone(normalized.beforePoints),
        afterPoints: deepClone(normalized.afterPoints),
      };
      if (normalized.weightMap) rest.weightMap = deepClone(normalized.weightMap);
      if (normalized.compressibilityMap) rest.compressibilityMap = deepClone(normalized.compressibilityMap);
      if (normalized.stretchabilityMap) rest.stretchabilityMap = deepClone(normalized.stretchabilityMap);
      return rest;
    }
    return deepClone(FALLBACK_GREHLR_SHOULDER);
  }
  function bodyOnlyRig() {
    return {
      enabled: true, coordinateSpace: 'sprite-normalized-top-left', pivot: { x: 0.5, y: 0.5 },
      weightMap: { width: 2, height: 2, encoding: 'rle-u9', unsetValue: 256, data: [4, 0] },
      minDeg: -30, maxDeg: 30, restDeg: 0, turnSpeedDeg: 120, meshResolution: 48,
      shoulderRest: defaultShoulderRest(),
    };
  }
  function readPreviewRigs() {
    try { const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}'); return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; }
    catch (_) { return {}; }
  }
  function kindFromOptions(options = {}, spriteUrl = '') {
    const explicit = canonicalKind(options.creatureId || options.animalId || options.kind);
    if (SPECIES_SET.has(explicit)) return explicit;
    const name = normalizeKind(options.name);
    for (const species of SPECIES) if (name === species || name.startsWith(species + '-')) return species;
    const sprite = normalizeKind(spriteUrl);
    if (sprite.includes('uumkaoii')) return 'uumkaoii';
    for (const species of SPECIES) if (sprite.includes(species)) return species;
    return explicit || '';
  }

  const renderer = window.CreatureGeneticsRender;
  const previousHeadRigForKind = typeof renderer?.headRigForKind === 'function' ? renderer.headRigForKind.bind(renderer) : null;
  function withDefaultShoulder(kind, rawRig) {
    const canonical = canonicalKind(kind);
    if (!SPECIES_SET.has(canonical)) return rawRig || null;
    const rig = deepClone(rawRig || bodyOnlyRig());
    if (!rawRig?.shoulderRest) rig.shoulderRest = defaultShoulderRest(canonical);
    return rig;
  }
  function resolveForKind(kind) {
    const canonical = canonicalKind(kind);
    if (!canonical) return null;
    const preview = readPreviewRigs(), previewRig = preview[kind] || preview[canonical];
    if (previewRig) return withDefaultShoulder(canonical, previewRig);
    const committed = previousHeadRigForKind?.(canonical) || renderer?.ANIMAL_HEAD_RIGS?.[canonical] || null;
    if (committed) return withDefaultShoulder(canonical, committed);
    return SPECIES_SET.has(canonical) ? withDefaultShoulder(canonical, null) : null;
  }
  function resolveForOptions(options = {}, spriteUrl = '') {
    const kind = kindFromOptions(options, spriteUrl), direct = options?.headRig || options?.animal?.headRig || null;
    if (direct) return SPECIES_SET.has(kind) ? withDefaultShoulder(kind, direct) : direct;
    return kind ? resolveForKind(kind) : null;
  }
  function install() {
    if (!renderer || renderer.__shoulderSplineProfilesInstalled) return !!renderer;
    renderer.headRigForKind = resolveForKind;
    renderer.__shoulderSplineProfilesInstalled = true;
    for (const kind of ['grehlr', 'gar-wolf', 'dabinggi-hound', 'puktuk']) {
      const rig = renderer.ANIMAL_HEAD_RIGS?.[kind];
      if (rig && !rig.shoulderRest) rig.shoulderRest = defaultShoulderRest(kind);
    }
    return true;
  }

  window.HobunjiShoulderSplineProfiles = {
    version: 5, species: SPECIES, allows: kind => SPECIES_SET.has(canonicalKind(kind)), canonicalKind, kindFromOptions,
    defaultShoulderRest, bodyOnlyRig, supportRigFor: resolveForKind, resolveForOptions, install,
  };
  install();
})();
