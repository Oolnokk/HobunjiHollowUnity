// Longoran inherit Tletingan artwork/rigs but have their own editable proportions,
// a permanently forward-curled spine, and the strongest Maskbound walking lurch.
(() => {
  'use strict';

  const ID = 'longoran'; // Distinct saved/runtime species id so Longoran retain their own whole-rig scale.
  const DONOR = 'tletingan'; // Single appearance/anatomy authority for every non-scale Longoran system.
  const AUTHORED_PERCH_SCALES = Object.freeze({ male: 0.8, female: 0.8 }); // 2026-12-20 starting perch scale (0.8, like every carrier) for hand tuning; independently editable.
  const AUTHORED_PERCH_POSITIONS = Object.freeze({}); // Optional hand-placed literal perch XYZ per gender (no portrait pixel). Empty: inherit the donor's portrait-pixel perch (2026-12-21).
  const GENDERS = Object.freeze(['male', 'female']); // Used by all same-gender inheritance passes below.
  const DEFAULT_GAIT_PROFILE = Object.freeze({ style: 'maskbound-lurch', dragSide: 'right', cadence: 0.66, stance: 0.74, dragLift: 0.09, lurchDegrees: 19 }); // Bulwark's strongest existing forward lurch.
  const DEFAULT_SPINE_PROFILE = Object.freeze({ hunch: 0.15, sway: 0, kyphosis: 1 }); // Slightly worse, lurching posture (Nov 22 pass; was 0.07); independent of walking gait.
  // The approved male/female export starts a new authoring generation: old v1
  // localStorage profiles (including custom edits) must not override this baseline.
  // New editor changes still persist in v2 and are deliberately applied on reload.
  const GAIT_PROFILE = { ...DEFAULT_GAIT_PROFILE }; // Mutable shared object: new avatars and the Animation Author read the same tuned values.
  const SPINE_PROFILE = { ...DEFAULT_SPINE_PROFILE }; // Mutable shared object: CharacterSpine uses these values on build and on preview refresh.
  const TUNING_STORAGE_KEY = 'hobunjiLongoranSpeciesTuning.v2'; // Current approved-generation shared tuning; historical v1 values are ignored.
  const TUNING_LIMITS = Object.freeze({
    hunch: [0, 1], sway: [-1, 1], kyphosis: [0, 1],
    cadence: [0.4, 1.5], stance: [0.52, 0.82], dragLift: [0.01, 0.45], lurchDegrees: [0, 25],
  }); // Matches the procedural-leg solver's clamping contract and CharacterSpine's unit-range inputs.
  const tuningSnapshot = () => ({ gaitProfile: { ...GAIT_PROFILE }, spineProfile: { ...SPINE_PROFILE } }); // Stable JSON shape for the editor and debugging.
  function applyTuning(source = {}, { persist = true } = {}) {
    if (!source || typeof source !== 'object') return false;
    let applied = false; // Records whether any recognized, valid authored setting changed.
    for (const [target, candidate, fields] of [
      [GAIT_PROFILE, source.gaitProfile, ['cadence', 'stance', 'dragLift', 'lurchDegrees']],
      [SPINE_PROFILE, source.spineProfile, ['hunch', 'sway', 'kyphosis']],
    ]) {
      if (!candidate || typeof candidate !== 'object') continue;
      for (const field of fields) {
        if (candidate[field] === undefined || candidate[field] === null || candidate[field] === '') continue;
        const value = Number(candidate[field]); // Reject invalid numbers rather than persisting NaN/null.
        if (!Number.isFinite(value)) continue;
        const [min, max] = TUNING_LIMITS[field];
        const next = Math.max(min, Math.min(max, value));
        if (target[field] !== next) { target[field] = next; applied = true; }
      }
    }
    if (source.gaitProfile?.dragSide === 'left' || source.gaitProfile?.dragSide === 'right') {
      const next = source.gaitProfile.dragSide;
      if (GAIT_PROFILE.dragSide !== next) { GAIT_PROFILE.dragSide = next; applied = true; }
    }
    if (applied && persist) {
      try { window.localStorage?.setItem(TUNING_STORAGE_KEY, JSON.stringify(tuningSnapshot())); }
      catch (error) { console.warn('[LongoranSpecies] could not save tuning:', error); }
    }
    return applied;
  }
  function persistTuning() {
    try { window.localStorage?.setItem(TUNING_STORAGE_KEY, JSON.stringify(tuningSnapshot())); return true; }
    catch (error) { console.warn('[LongoranSpecies] could not save tuning:', error); return false; }
  }
  function resetTuning() {
    Object.assign(GAIT_PROFILE, DEFAULT_GAIT_PROFILE);
    Object.assign(SPINE_PROFILE, DEFAULT_SPINE_PROFILE);
    try { window.localStorage?.removeItem(TUNING_STORAGE_KEY); }
    catch (error) { console.warn('[LongoranSpecies] could not clear tuning:', error); }
    return tuningSnapshot();
  }
  try {
    const saved = window.localStorage?.getItem(TUNING_STORAGE_KEY); // Authoring edits made on this origin carry through into gameplay on reload.
    if (saved) {
      const parsed = JSON.parse(saved);
      applyTuning(parsed, { persist: false }); // Only v2 post-approval user edits can supersede the approved export.
    }
  } catch (error) { console.warn('[LongoranSpecies] ignored invalid saved tuning:', error); }
  const POPULATION_WEIGHTS = Object.freeze({ tletingan: 95 * 5 / 6, nuhongan: 95 / 6, longoran: 5 }); // Per-Slagothim roll: 5% Longoran, Nuhongan at 20% of Tletingan.
  function rollSubspecies(random = Math.random) {
    const unit = Number(random()); // Works with caravans' seeded RNG as well as one-off population sampling.
    const roll = Math.min(1 - Number.EPSILON, Math.max(0, Number.isFinite(unit) ? unit : 0)) * 100;
    return roll < POPULATION_WEIGHTS.longoran ? ID
      : roll < POPULATION_WEIGHTS.longoran + POPULATION_WEIGHTS.nuhongan ? 'nuhongan' : DONOR;
  }
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value)); // Isolates all derived appearance and authoring records.
  const AUTHOR_STORAGE_KEY = 'hobunjiLongoranAuthorTuning.v2'; // Post-approval gender edits; old v1 male/female values are intentionally retired.
  const isAnimationAuthor = typeof location !== 'undefined' && location.pathname.includes('/tools/animation-author/'); // Only editor pages can write gender-specific tuning.
  const authorOverrides = {}; // Species/gender posture and gait authoring edited by Full Character Scale below.
  const clamp = (value, min, max, fallback) => Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Number(value))) : fallback; // Validates imported and slider values.
  const normalizedGender = value => String(value || 'male').toLowerCase() === 'female' ? 'female' : 'male';

  function normalizedSpine(value = {}) {
    return { hunch: clamp(value.hunch, 0, 1, SPINE_PROFILE.hunch), sway: clamp(value.sway, -1, 1, SPINE_PROFILE.sway), kyphosis: clamp(value.kyphosis, 0, 1, SPINE_PROFILE.kyphosis) };
  }
  function normalizedGait(value = {}) {
    return { style: 'maskbound-lurch', dragSide: value.dragSide === 'left' ? 'left' : 'right',
      cadence: clamp(value.cadence, .4, 1.5, GAIT_PROFILE.cadence),
      stance: clamp(value.stance, .52, .82, GAIT_PROFILE.stance),
      dragLift: clamp(value.dragLift, .01, .45, GAIT_PROFILE.dragLift),
      lurchDegrees: clamp(value.lurchDegrees, 0, 25, GAIT_PROFILE.lurchDegrees) };
  }
  function tuningFor(gender) {
    const key = normalizedGender(gender);
    const saved = authorOverrides[key] || null; // Author tuning survives on this origin for later game loads.
    return { spine: normalizedSpine(saved?.spine || SPINE_PROFILE), gait: normalizedGait(saved?.gait || GAIT_PROFILE) }; // Rig anatomy mirrors editor state but is not a competing persisted tuning authority.
  }
  function spineFor(gender) { return tuningFor(gender).spine; } // Used by every Longoran avatar's static skinned portrait.
  function gaitFor(gender) { return tuningFor(gender).gait; } // Used by every Longoran's walking-leg solver.
  function setAuthorTuning(gender, values = {}) {
    if (!isAnimationAuthor) return false;
    const key = normalizedGender(gender);
    const old = tuningFor(key);
    const next = { spine: normalizedSpine({ ...old.spine, ...(values.spine || {}) }), gait: normalizedGait({ ...old.gait, ...(values.gait || {}) }) };
    authorOverrides[key] = next;
    const anatomy = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${ID}::${key}`]?.anatomy;
    if (anatomy) { anatomy.longoranSpine = clone(next.spine); anatomy.longoranGait = clone(next.gait); }
    try { window.localStorage?.setItem(AUTHOR_STORAGE_KEY, JSON.stringify(authorOverrides)); } catch (_) {}
    return true;
  }
  function resetAuthorTuning(gender) {
    if (!isAnimationAuthor) return;
    const genders = gender ? [normalizedGender(gender)] : GENDERS;
    for (const key of genders) {
      delete authorOverrides[key];
      const anatomy = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${ID}::${key}`]?.anatomy;
      if (anatomy) { delete anatomy.longoranSpine; delete anatomy.longoranGait; }
    }
    try { window.localStorage?.setItem(AUTHOR_STORAGE_KEY, JSON.stringify(authorOverrides)); } catch (_) {}
  }
  const snapshotAuthorTuning = () => clone(authorOverrides); // Full Character Scale undo.
  function restoreAuthorTuning(saved = {}) {
    for (const gender of GENDERS) {
      resetAuthorTuning(gender);
      if (saved[gender]) setAuthorTuning(gender, saved[gender]);
    }
  }
  function exportAuthorTuning() {
    return Object.fromEntries(GENDERS.map(gender => [gender, tuningFor(gender)])); // Full Character Scale downloads gender-specific values for review/porting into runtime.
  }
  {
    try {
      const parsed = JSON.parse(window.localStorage?.getItem(AUTHOR_STORAGE_KEY) || '{}');
      for (const gender of GENDERS) if (parsed[gender]) {
        authorOverrides[gender] = { spine: normalizedSpine(parsed[gender].spine), gait: normalizedGait(parsed[gender].gait) }; // Validate post-approval edits independently for each gender.
      }
    } catch (_) { /* Editor remains usable with defaults if storage is unavailable. */ }
  }
  const normalizeSpecies = value => String(value || '').trim().toLowerCase().replace(/_/g, '-');
  const config = window.SCRATCHBONES_CONFIG?.game; // Shared gameplay/editor configuration extended by this bridge.
  const appearance = config?.appearanceEditor; // Parent-species registry read by hands, feet, portrait placement and editor grouping.

  const status = {
    appearanceInstalled: false,
    behindHeadInstalled: false,
    rigProfilesInstalled: 0,
    rigCorrectionsApplied: false,
    handModelKey: null,
    handScale: {},
    footScale: {},
    poseOrbitScale: {},
    armMaskProfilesInstalled: 0,
    mouthInheritanceInstalled: false,
    metalArmorInheritanceInstalled: false,
    nameForgeInheritanceInstalled: false,
    nameAdvisorInheritanceInstalled: false,
    conditionSpeciesRegistered: false,
    creatorPrivateSpeciesTableCaptured: false,
    lastError: null,
  }; // Mobile-readable verification of the inheritance paths most likely to fail from load-order regressions.

  function installAppearanceInheritance() {
    const donorSpecies = appearance?.species?.[DONOR];
    if (!donorSpecies) return false;
    appearance.species[ID] = {
      ...clone(donorSpecies),
      label: 'Longoran',
      parentSpecies: DONOR,
      genders: clone(GENDERS), // Both authored Tletingan rig genders have matching Longoran derivatives.
    };
    if (appearance.bodyPalettes?.[DONOR]) appearance.bodyPalettes[ID] = clone(appearance.bodyPalettes[DONOR]);
    status.appearanceInstalled = appearance.species[ID]?.parentSpecies === DONOR;
    return status.appearanceInstalled;
  }

  function installBehindHeadInheritance() {
    const headUrls = config?.assets?.pngPlaneAvatar?.behindView?.headUrls; // portrait-utils uses a direct species lookup here rather than parentSpecies.
    if (!headUrls?.[DONOR]) return false;
    headUrls[ID] = clone(headUrls[DONOR]);
    status.behindHeadInstalled = true;
    return true;
  }

  function installRigInheritance() {
    const characters = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters; // Shared geometry/attachment source for hands, feet, posterior and shoulder perches.
    if (!characters) return 0;
    let installed = 0;
    for (const gender of GENDERS) {
      const source = characters[`${DONOR}::${gender}`];
      if (!source) continue;
      const profile = clone(source);
      profile.species = ID;
      profile.gender = gender;
      if (profile.anchors?.shoulderPerch) {
        const perchScale = AUTHORED_PERCH_SCALES[gender]; // Used only to author this gender's cloned anchor; the character parent still scales the pet normally.
        profile.anchors.shoulderPerch.scale = { x: perchScale, y: perchScale, z: perchScale };
        const authoredPosition = AUTHORED_PERCH_POSITIONS[gender];
        if (authoredPosition) {
          profile.anchors.shoulderPerch.position = { ...authoredPosition };
          delete profile.anchors.shoulderPerch.sourcePixel;
          profile.shoulderPerchRule = { ...(profile.shoulderPerchRule || {}), positionAuthored: true };
        }
      }
      if (profile.shoulderPerchRule) profile.shoulderPerchRule.appearanceSpeciesId = ID;
      if (profile.posteriorRule) profile.posteriorRule.appearanceSpeciesId = ID;
      profile.anatomy ||= {};
      // Leave body scale to the canonical Longoran defaults and let hands/feet
      // grow along with the whole body, unlike the deliberately smaller Nuhongan.
      for (const key of ['rigScale', 'rigScaleX', 'rigScaleY', 'legLengthScale', 'headScale', 'headOffsetY', 'handScaleAxes', 'footScaleAxes']) delete profile.anatomy[key]; // legLengthScale too: a seeded Tletingan leg length must not override the Longoran default.
      delete profile.anatomy.handScaleAxes; // Limb defaults belong to this species rather than its donor.
      delete profile.anatomy.footScaleAxes;
      characters[`${ID}::${gender}`] = profile;
      installed += 1;
    }
    status.rigProfilesInstalled = installed;
    return installed;
  }

  function installExtremityInheritance() {
    const feet = config?.assets?.pngPlaneAvatar?.proceduralFeet; // Shared foot model/size/bend registries; most consumers also understand parentSpecies.
    for (const table of Object.values(feet || {})) {
      if (table && typeof table === 'object' && table[DONOR] != null) table[ID] = clone(table[DONOR]);
    }

    const handProfiles = window.HobunjiHandModelProfiles; // Shared GLB/model + species/gender hand-scale registry.
    handProfiles?.mutate?.(data => {
      data.speciesModels ||= {};
      if (data.speciesModels[DONOR]) data.speciesModels[ID] = data.speciesModels[DONOR];
    });

    // Re-running the canonical profile correction copies the retained Tletingan
    // anatomy.handScale/footScale from the cloned rig profiles into the runtime
    // scale tables under the Longoran key.
    status.rigCorrectionsApplied = !!window.applyHobunjiAttachmentRigProfileCorrections?.();
    status.handModelKey = handProfiles?.modelKeyForSpecies?.(ID) || handProfiles?.data?.speciesModels?.[ID] || null;
    for (const gender of GENDERS) {
      status.handScale[gender] = handProfiles?.speciesScaleFor?.(ID, gender) ?? handProfiles?.data?.speciesScaleOverrides?.[ID]?.[gender] ?? null;
      status.footScale[gender] = handProfiles?.footScaleFor?.(ID, gender) ?? feet?.footScale?.[ID]?.[gender] ?? null;
    }
  }

  function installPoseOrbitInheritance() {
    const poseScale = window.HobunjiSpeciesPoseScale; // Weapon pose system does not currently walk parentSpecies, so register the donor values explicitly.
    if (!poseScale?.resolveScale || !poseScale?.setScale) return false;
    for (const gender of GENDERS) {
      const donorScale = poseScale.resolveAuthored?.(DONOR, gender) ?? poseScale.resolveScale(DONOR, gender); // Copies per-axis { x, y, z } entries intact, not just their X.
      if (poseScale.setScale(ID, gender, donorScale)) status.poseOrbitScale[gender] = donorScale;
    }
    return Object.keys(status.poseOrbitScale).length > 0;
  }

  function installArmMaskInheritance() {
    const armMask = window.PortraitArmCloudMask; // Exposes the canonical authored per-species arm-cut profiles.
    const portrait = config?.portrait;
    if (!armMask?.authoredProfiles || !portrait) return 0;
    portrait.armOnlyOpacityMask ||= {};
    portrait.armOnlyOpacityMask.profiles ||= {};
    let installed = 0;
    for (const gender of GENDERS) {
      const donorProfile = armMask.authoredProfiles[`${DONOR}:${gender}`];
      if (!donorProfile) continue;
      portrait.armOnlyOpacityMask.profiles[`${ID}:${gender}`] = clone(donorProfile);
      installed += 1;
    }
    status.armMaskProfilesInstalled = installed;
    return installed;
  }

  function installMouthInheritance() {
    // Mouth-expression helpers predate parentSpecies and use a hard-coded map.
    // Wrap only Longoran calls through the Tletingan mapping while delegating all
    // other species unchanged; renderProfile's global bindings observe these assignments.
    const baseUrl = window._getMouthSpriteUrl;
    const baseMask = window._isMouthMask;
    const baseOpacity = window._getMouthExpressionOpacity;
    if (typeof baseUrl !== 'function' || baseUrl.__hobunjiLongoranMouthInheritance) return false;

    const url = function longoranMouthSpriteUrl(expression, speciesId, gender) {
      return baseUrl.call(this, expression, normalizeSpecies(speciesId) === ID ? DONOR : speciesId, gender);
    };
    url.__hobunjiLongoranMouthInheritance = true;
    window._getMouthSpriteUrl = url;

    if (typeof baseMask === 'function') window._isMouthMask = function longoranMouthMask(speciesId) {
      return baseMask.call(this, normalizeSpecies(speciesId) === ID ? DONOR : speciesId);
    };
    if (typeof baseOpacity === 'function') window._getMouthExpressionOpacity = function longoranMouthOpacity(expression, speciesId) {
      return baseOpacity.call(this, expression, normalizeSpecies(speciesId) === ID ? DONOR : speciesId);
    };
    status.mouthInheritanceInstalled = true;
    return true;
  }

  function installMetalArmorInheritance() {
    // Metal armor's authored sprite table is private/frozen and its current-player
    // lookup does not walk parentSpecies. Wrap the public init boundary so only
    // that module sees Longoran as Tletingan when it asks for appearance art.
    const system = window.MetalArmorSystem;
    if (!system || system.__hobunjiLongoranInheritance) return !!system?.__hobunjiLongoranInheritance;
    const baseInit = system.init;
    const baseSpriteForAppearance = system.spriteForBlueprintAppearance;
    if (typeof baseInit !== 'function' || typeof baseSpriteForAppearance !== 'function') return false;

    const donorAppearance = raw => {
      if (!raw || normalizeSpecies(raw.speciesId || raw.species) !== ID) return raw;
      return { ...raw, speciesId: DONOR, species: DONOR };
    };
    const wrapped = {
      ...system,
      __hobunjiLongoranInheritance: true,
      spriteForBlueprintAppearance(blueprintId, rawAppearance) {
        return baseSpriteForAppearance.call(system, blueprintId, donorAppearance(rawAppearance));
      },
      init(injectedDeps) {
        if (!injectedDeps || typeof injectedDeps.getPlayerData !== 'function') return baseInit.call(system, injectedDeps);
        const baseGetPlayerData = injectedDeps.getPlayerData; // Used only inside MetalArmorSystem to choose current-player authored armor art.
        return baseInit.call(system, {
          ...injectedDeps,
          getPlayerData() {
            const data = baseGetPlayerData();
            return data?.appearance && normalizeSpecies(data.appearance.speciesId || data.appearance.species) === ID
              ? { ...data, appearance: donorAppearance(data.appearance) }
              : data;
          },
        });
      },
    };
    window.MetalArmorSystem = Object.freeze(wrapped);
    status.metalArmorInheritanceInstalled = true;
    return true;
  }

  function installFutureGlobalAdapter(globalName, wrapValue, statusKey) {
    // Name systems load after the hand/rig bootstrap on the game page. Install a
    // one-shot assignment hook so Longoran gets Slagothim/Tletingan phonetics
    // without editing or duplicating either naming engine.
    const descriptor = Object.getOwnPropertyDescriptor(window, globalName);
    const current = window[globalName];
    if (current) {
      window[globalName] = wrapValue(current);
      status[statusKey] = true;
      return true;
    }
    if (descriptor && descriptor.configurable === false) return false;
    let pending = null; // Holds the first late-loaded engine until it is wrapped and promoted to a normal writable property.
    Object.defineProperty(window, globalName, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get: () => pending,
      set(value) {
        pending = wrapValue(value);
        Object.defineProperty(window, globalName, {
          configurable: true,
          enumerable: descriptor?.enumerable ?? true,
          writable: true,
          value: pending,
        });
        status[statusKey] = true;
      },
    });
    return true;
  }

  function installNameInheritance() {
    installFutureGlobalAdapter('BanditNameForge', forge => {
      if (!forge || forge.__hobunjiLongoranInheritance) return forge;
      const baseGenerate = forge.generateCulturalIdentity;
      const baseCulture = forge.cultureIdForSpecies;
      return Object.freeze({
        ...forge,
        __hobunjiLongoranInheritance: true,
        generateCulturalIdentity(options = {}) {
          const next = normalizeSpecies(options?.speciesId) === ID ? { ...options, speciesId: DONOR } : options;
          return typeof baseGenerate === 'function' ? baseGenerate.call(forge, next) : null;
        },
        cultureIdForSpecies(speciesId) {
          const next = normalizeSpecies(speciesId) === ID ? DONOR : speciesId;
          return typeof baseCulture === 'function' ? baseCulture.call(forge, next) : null;
        },
      });
    }, 'nameForgeInheritanceInstalled');

    installFutureGlobalAdapter('HobunjiNameAdvisor', advisor => {
      if (!advisor || advisor.__hobunjiLongoranInheritance) return advisor;
      const baseMakeIdeaOptions = advisor.makeIdeaOptions;
      return Object.freeze({
        ...advisor,
        __hobunjiLongoranInheritance: true,
        makeIdeaOptions(speciesId, slot, idea) {
          // Tletingan name suggestions are Slagothim phonetics; use the same
          // semantic family key so the advisor also selects the Slagothim slot.
          if (normalizeSpecies(speciesId) === ID) return baseMakeIdeaOptions?.call(advisor, 'slagothim', slot === 'first' ? 'given' : slot, idea) || [];
          return baseMakeIdeaOptions?.call(advisor, speciesId, slot, idea) || [];
        },
      });
    }, 'nameAdvisorInheritanceInstalled');
    return true;
  }

  function installConditionTaxonomy() {
    const species = window.ConditionRegistry?.PLAYER_SPECIES; // Dialogue/loot condition editor/runtime exposes a mutable shared species list.
    if (!Array.isArray(species)) return false;
    if (!species.includes(ID)) species.push(ID);
    status.conditionSpeciesRegistered = species.includes(ID);
    return status.conditionSpeciesRegistered;
  }

  // onboarding-core keeps its own private SPECIES_DATA. Add Longoran there by
  // cloning Tletingan at the first real table enumeration. The existing
  // Mashtzarr-female bridge may wrap Object.entries after this one; both wrappers
  // deliberately delegate and self-remove cleanly when they see the same table.
  function hydrateOnboardingSpeciesTable(table) {
    const donor = table?.[DONOR];
    const looksLikeCoreSpeciesTable = table?.['mao-ao']?.label === 'Mao-ao'
      && table?.kenkari?.label === 'Kenkari'
      && table?.['engh-sho']?.label === 'Engh-sho'
      && donor?.label === 'Tletingan'
      && Array.isArray(donor?.male?.slots);
    if (!looksLikeCoreSpeciesTable) return false;
    table[ID] = {
      ...clone(donor),
      label: 'Longoran',
      parentSpecies: DONOR,
      genders: clone(GENDERS), // Both genders inherit the donor and have their own editable rig.
      female: clone(donor.female || appearance?.species?.[DONOR]?.female || {}), // onboarding-core's legacy Tletingan table only lists males; preserve the configured female cosmetic slots.
    };
    status.creatorPrivateSpeciesTableCaptured = true;
    return true;
  }

  function installOnboardingSpeciesTableCapture() {
    const originalEntries = Object.entries;
    if (originalEntries.__hobunjiLongoranSpeciesCapture) return false;
    let retired = false; // Returning players may skip creator enumeration; retire the wrapper once gameplay starts.
    const wrappedEntries = function hobunjiLongoranSpeciesEntries(value) {
      if (retired) {
        // A retired layer under a later wrapper could not restore itself when gameplay started; it unhooks the first time it is
        // reached on top, so stacked species captures unwind instead of taxing every Object.entries call for the session.
        if (Object.entries === wrappedEntries) Object.entries = originalEntries;
        return originalEntries(value);
      }
      const captured = hydrateOnboardingSpeciesTable(value);
      if (captured && Object.entries === wrappedEntries) Object.entries = originalEntries;
      return originalEntries(value);
    };
    wrappedEntries.__hobunjiLongoranSpeciesCapture = true;
    Object.entries = wrappedEntries;
    if (typeof document !== 'undefined') document.addEventListener('hobunjiPlayerReady', () => {
      retired = true;
      if (Object.entries === wrappedEntries) Object.entries = originalEntries;
    }, { once: true });
    return true;
  }


  try {
    installAppearanceInheritance();
    installBehindHeadInheritance();
    installRigInheritance();
    installExtremityInheritance();
    installPoseOrbitInheritance();
    installArmMaskInheritance();
    installMouthInheritance();
    installMetalArmorInheritance();
    installNameInheritance();
    installConditionTaxonomy();
    installOnboardingSpeciesTableCapture();
  } catch (error) {
    status.lastError = String(error?.message || error);
    console.warn('[LongoranSpecies] inheritance install failed:', error);
  }

  window.HobunjiLongoranSpecies = Object.freeze({
    speciesId: ID,
    parentSpecies: DONOR,
    gaitProfile: GAIT_PROFILE,
    spineProfile: SPINE_PROFILE,
    spineFor,
    gaitFor,
    tuningFor,
    setAuthorTuning,
    resetAuthorTuning,
    snapshotAuthorTuning,
    restoreAuthorTuning,
    exportAuthorTuning,
    defaultGaitProfile: DEFAULT_GAIT_PROFILE,
    defaultSpineProfile: DEFAULT_SPINE_PROFILE,
    tuningStorageKey: TUNING_STORAGE_KEY,
    authorStorageKey: AUTHOR_STORAGE_KEY, // Allows the in-game mobile debug panel to inspect active authoring generation.
    tuningSnapshot,
    applyTuning,
    persistTuning,
    resetTuning,
    populationWeights: POPULATION_WEIGHTS,
    rollSubspecies,
    hydrateOnboardingSpeciesTable,
    debugSnapshot: () => ({
      ...clone(status),
      speciesId: ID,
      parentSpecies: DONOR,
      rigHeightMultiplier: 1.5,
      rigWidthMultiplier: 1.25,
      headScaleMultiplier: 1,
      inheritedMaleRig: !!window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${ID}::male`],
      inheritedFemaleRig: !!window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters?.[`${ID}::female`],
      gaitProfile: { ...GAIT_PROFILE },
      spineProfile: { ...SPINE_PROFILE },
      populationWeights: { ...POPULATION_WEIGHTS },
      tuningStorageKey: TUNING_STORAGE_KEY,
      authorStorageKey: AUTHOR_STORAGE_KEY,
      ignoredLegacyStorageKeys: ['hobunjiLongoranSpeciesTuning.v1', 'hobunjiLongoranAuthorTuning.v1'], // Current generation deliberately ignores previously authored Longoran values.
      latestChange: 'Approved 7%/100% Longoran spine and right-leg Maskbound lurch are canonical for both genders; legacy v1 overrides are ignored, while fresh v2 authoring persists.',
    }),
  });
})();
