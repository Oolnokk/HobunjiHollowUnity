// Mammakhbuur reuse the authored Mashtzarr anatomy; only the canonical whole-rig height differs by 5%.
(() => {
  'use strict';
  const ID = 'mammakhbuur'; // Shared species identity for player/NPC appearance, scale and attachment registries.
  const DONOR = 'mashtzarr'; // Authored cosmetic, palette, hand/foot and anatomy authority.
  const AUTHORED_PERCH_SCALES = Object.freeze({ male: 0.8, female: 0.8 }); // 2026-12-20 starting perch scale (0.8, like every carrier) for hand tuning; independently editable.
  const AUTHORED_PERCH_POSITIONS = Object.freeze({ male: Object.freeze({ x: 0.32194209257565054, y: 0.49431561773995825, z: -0.0262008863433445 }) }); // 2026-12-21 rig export (41): hand-placed literal XYZ; the game uses it as-is (no portrait pixel).
  const clone = value => JSON.parse(JSON.stringify(value)); // Copies donor data so edits never mutate Mashtzarr definitions.
  const withoutFrontHair = genderData => { // Mammakhbuur do not expose or retain any front-hair cosmetic, while every other Mashtzarr cosmetic remains inherited.
    const data = clone(genderData || {});
    if (Array.isArray(data.slots)) data.slots = data.slots.filter(slot => slot?.slot !== 'hairFront');
    data.defaultCosmetics = { ...(data.defaultCosmetics || {}) };
    data.defaultCosmetics.hairFront = null; // Explicitly clears seeded random front hair for every Mammakhbuur appearance.
    data.forcedCosmetics = { ...(data.forcedCosmetics || {}), hairFront: null }; // Blocks stale saved front-hair selections from rendering on existing Mammakhbuur NPCs.
    return data;
  };
  const config = window.SCRATCHBONES_CONFIG?.game; // All installed aliases use the existing runtime registries.
  const appearance = config?.appearanceEditor; // Adds the species to the ordinary editor and creator palette registries.
  if (appearance?.species?.[DONOR]) {
    const donorSpecies = clone(appearance.species[DONOR]);
    appearance.species[ID] = {
      ...donorSpecies,
      label: 'Mammakhbuur',
      parentSpecies: DONOR,
      genders: ['male', 'female'],
      male: withoutFrontHair(donorSpecies.male),
      female: withoutFrontHair(donorSpecies.female || donorSpecies.male),
    };
  }
  if (appearance?.bodyPalettes?.[DONOR]) appearance.bodyPalettes[ID] = clone(appearance.bodyPalettes[DONOR]);
  const characters = window.HOBUNJI_ATTACHMENT_RIG_PROFILES?.characters; // Same profile library consumed by hands, feet, posterior and rig tools.
  for (const gender of ['male', 'female']) {
    const source = characters?.[`${DONOR}::${gender}`]; // Reads the fully corrected donor profile after the authored snapshot loads.
    if (!source) continue;
    const profile = clone(source); // Keeps local anatomy independent of the donor.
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
    for (const key of ['rigScale', 'rigScaleX', 'rigScaleY', 'headScale']) delete profile.anatomy[key];
    characters[`${ID}::${gender}`] = profile;
  }
  const feet = config?.assets?.pngPlaneAvatar?.proceduralFeet; // Donates foot models and their authored per-gender calibration, without adding a second parent scale.
  for (const table of Object.values(feet || {})) if (table && typeof table === 'object' && table[DONOR]) table[ID] = clone(table[DONOR]);
  window.HobunjiHandModelProfiles?.mutate?.(data => {
    data.speciesModels ||= {};
    if (data.speciesModels[DONOR]) data.speciesModels[ID] = data.speciesModels[DONOR];
  });
  window.applyHobunjiAttachmentRigProfileCorrections?.();

  const inAnimationAuthor = typeof location !== 'undefined' && /\/tools\/animation-author\/(?:index\.html)?$/.test(location.pathname); // Gates the comparison-only identity adapter away from normal gameplay and other tools.
  let fullScaleAdapter = null; // Exposed through debugSnapshot so mobile testing can prove the comparison adapter installed.
  if (inAnimationAuthor) {
    const SCALE_COMPARE_MODE = 'scale-compare'; // Scopes every override below to the Full Character Scale workspace only.
    const NPC_DB_SUFFIX = '/config/npcs/hobunji-starter-npc-database.json'; // Limits the fetch adapter to the comparison's representative-NPC database.
    const normalizeSpecies = value => String(value || '').trim().toLowerCase().replace(/[’']/g, '').replace(/_/g, '-').replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, ''); // Normalizes authored species ids before comparison.
    const normalizeGender = value => { // Normalizes representative genders before donor matching.
      const gender = String(value || '').trim().toLowerCase();
      return gender === 'f' ? 'female' : gender === 'm' ? 'male' : gender;
    };
    const inComparison = () => typeof document !== 'undefined' && document.body?.dataset?.animationAuthorMode === SCALE_COMPARE_MODE; // Prevents comparison-specific behavior leaking into Multi, Single, or Rig modes.

    const baseTransformSpeciesId = window.hobunjiTransformSpeciesId; // Preserves the repository's normal Mammakhbuur→Mashtzarr transform alias outside Full Character Scale.
    if (typeof baseTransformSpeciesId === 'function' && !baseTransformSpeciesId.__mammakhbuurScaleCompareWrapped) {
      const transformSpeciesId = value => { // Keeps an explicitly registered Mammakhbuur profile from deduplicating into Mashtzarr in the comparison lineup.
        const species = normalizeSpecies(value);
        if (inComparison() && species === ID) return ID;
        return baseTransformSpeciesId(value);
      };
      transformSpeciesId.__mammakhbuurScaleCompareWrapped = true;
      transformSpeciesId.__mammakhbuurScaleCompareBase = baseTransformSpeciesId;
      window.hobunjiTransformSpeciesId = transformSpeciesId;
    }

    const npcSpecies = npc => normalizeSpecies(npc?.appearance?.speciesId || npc?.species); // Finds exact Mammakhbuur and same-gender Mashtzarr representatives.
    const npcGender = npc => normalizeGender(npc?.appearance?.gender || npc?.gender); // Matches representatives to the requested comparison gender.
    const retargetAppearance = (target, gender) => { // Retargets nested exported appearances so preview rendering resolves Mammakhbuur head assets.
      if (!target || typeof target !== 'object') return;
      target.speciesId = ID;
      target.gender = gender;
    };
    const retargetRepresentative = (source, gender) => { // Creates a preview-only representative when no authored Mammakhbuur NPC exists for a gender.
      const npc = clone(source);
      npc.id = `full_scale_${ID}_${gender}_preview`;
      npc.name = `Mammakhbuur ${gender} comparison`;
      npc.species = 'Mammakhbuur';
      npc.gender = gender;
      npc.ageBand = 'adult';
      npc.appearance = { ...(npc.appearance || {}), speciesId: ID, gender };
      const raw = npc.avatarEditor?.rawExport; // Carries Character Studio appearance data used by NpcAvatarPreview.
      if (raw && typeof raw === 'object') {
        raw.appearance = { ...(raw.appearance || {}), speciesId: ID, gender };
        retargetAppearance(raw.profile?.appearance, gender);
        retargetAppearance(raw.profile?.visuals?.appearance, gender);
        retargetAppearance(raw.avatarProfile?.appearance, gender);
        retargetAppearance(raw.avatarProfile?.visuals?.appearance, gender);
        retargetAppearance(raw.npcProfile?.appearance, gender);
        retargetAppearance(raw.npcProfile?.visuals?.appearance, gender);
      }
      return npc;
    };
    const ensureRepresentatives = data => { // Guarantees both Mammakhbuur genders can be rendered without adding fake NPCs to the shipping database.
      const npcs = Array.isArray(data?.npcs) ? data.npcs : null; // Mutable clone of the fetched comparison database only.
      if (!npcs) return data;
      for (const gender of ['male', 'female']) {
        if (npcs.some(npc => npcSpecies(npc) === ID && npcGender(npc) === gender)) continue;
        const donor = npcs.find(npc => npcSpecies(npc) === DONOR && npcGender(npc) === gender && String(npc?.ageBand || '').toLowerCase() !== 'child')
          || npcs.find(npc => npcSpecies(npc) === DONOR && npcGender(npc) === gender); // Same-gender Mashtzarr supplies appearance only when an authored Mammakhbuur representative is absent.
        if (donor) npcs.push(retargetRepresentative(donor, gender));
      }
      return data;
    };

    const baseFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null; // Delegates every request unchanged except the comparison representative database.
    if (baseFetch && typeof Response === 'function' && typeof Headers === 'function' && !window.__hobunjiMammakhbuurScaleCompareFetchWrapped) {
      window.__hobunjiMammakhbuurScaleCompareFetchWrapped = true;
      window.fetch = async (...args) => {
        const response = await baseFetch(...args);
        const request = args[0]; // Resolves either a URL string or a Request-like object.
        const rawUrl = typeof request === 'string' ? request : request?.url; // Supplies the request URL to the path guard below.
        let url = null; // Safely holds the parsed URL without affecting malformed or opaque requests.
        try { url = new URL(rawUrl, location.href); } catch (_) {}
        if (!inComparison() || !url?.pathname?.endsWith(NPC_DB_SUFFIX) || !response?.ok) return response;
        let data = null; // Holds the cloned database while preview-only representatives are injected.
        try { data = await response.clone().json(); } catch (_) { return response; }
        ensureRepresentatives(data);
        const headers = new Headers(response.headers); // Preserves original response metadata while replacing only its JSON body.
        headers.set('content-type', 'application/json');
        return new Response(JSON.stringify(data), { status: response.status, statusText: response.statusText, headers });
      };
    }

    fullScaleAdapter = Object.freeze({
      speciesId: ID,
      donorSpeciesId: DONOR,
      debugSnapshot: () => ({
        active: inComparison(),
        speciesId: ID,
        donorSpeciesId: DONOR,
        latestChange: 'Full Character Scale keeps Mammakhbuur distinct from Mashtzarr and creates a preview-only same-gender Mashtzarr representative when an authored Mammakhbuur NPC is missing.',
      }),
    });
    window.HobunjiMammakhbuurScaleCompareAdapter = fullScaleAdapter;
  }

  window.HobunjiMammakhbuurSpecies = Object.freeze({
    speciesId: ID, parentSpecies: DONOR,
    debugSnapshot: () => ({
      speciesId: ID,
      parentSpecies: DONOR,
      rigHeightMultiplier: 1.05,
      rigWidthMultiplier: 1,
      headScaleMultiplier: 1,
      verticalPlacementMultiplier: 1,
      frontHairOptions: 0,
      fullCharacterScaleDistinctIdentity: !!fullScaleAdapter,
      fullCharacterScaleRepresentativeFallback: fullScaleAdapter ? 'mashtzarr-same-gender-preview-only' : null,
      latestChange: 'Mammakhbuur inherit Mashtzarr anatomy and non-front-hair cosmetics, with front hair disabled for both genders; Animation Author Full Character Scale keeps Mammakhbuur separately visible beside Mashtzarr.',
    }),
  });
})();
