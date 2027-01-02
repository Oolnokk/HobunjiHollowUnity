// Hobunii Hollow — Player character creation onboarding
// Adapted from ScratchbonesGame NPC portrait editor (appearance + collections tabs).
// Fires CustomEvent 'hobunjiPlayerReady' with playerData when the player confirms.
(function () {
  'use strict';

  const STORAGE_KEY    = 'hobunjiPlayerProfile';
  const SAVE_META_KEY  = 'hobunjiSaveMeta';
  const FIVE_BLOSSOM_CROWN_ID = 'appearance::hat::five_blossom_crown'; // Save-select portraits need the quest-only Gear hat, which deliberately has no shop entry.

  // ── Species / cosmetic slot definitions ──────────────────────────────────
  // Adapted from ScratchbonesGame BASE_SPECIES_DATA.
  function bodyPalette(speciesId, gender) {
    return window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.bodyPalettes?.[speciesId]?.[gender] || [];
  }

  const SPECIES_DATA = {
    'mao-ao': {
      label: 'Mao-ao', genders: ['male', 'female'],
      male: {
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_smooth_striped',    label: 'Smooth Striped' },
            { id: 'appearance::Mao-ao_M::mao-ao_tuft',              label: 'Tuft' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_splayedknot_medium', label: 'Splayed Knot' },
            { id: 'appearance::Mao-ao_M::mao-ao_long_ponytail',      label: 'Long Ponytail' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_shoulder_length_drape', label: 'Shoulder Drape' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-R',               label: 'Braid (Right)' },
            { id: 'appearance::Mao-ao_M::mao-ao_braidcluster-R',        label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-L', label: 'Braid (Left)' },
          ]},
          { slot: 'eyes', label: 'Eyes', options: [
            { id: null,  label: 'Default' },
            { id: 'appearance::Mao-ao_M::mao-ao_circled_eyes',   label: 'Circled Eyes' },
            { id: 'appearance::Mao-ao_M::mao-ao_circled_eye_L',  label: 'Circled Eye (L)' },
          ]},
          { slot: 'facialHair', label: 'Facial Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_wildbeard', label: 'Wild Beard' },
            { id: 'appearance::Mao-ao_M::mao-ao_grandbeard', label: 'Grand Beard' },
          ]},
        ],
        colorOptions: bodyPalette('mao-ao', 'male'),
      },
      female: {
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_smooth_striped',    label: 'Smooth Striped' },
            { id: 'appearance::Mao-ao_F::mao-ao_tuft',              label: 'Tuft' },
            { id: 'appearance::Mao-ao_F::mao-ao_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Mao-ao_F::mao-ao_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_splayedknot_medium', label: 'Splayed Knot' },
            { id: 'appearance::Mao-ao_F::mao-ao_long_ponytail',      label: 'Long Ponytail' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_shoulder_length_drape', label: 'Shoulder Drape' },
            { id: 'appearance::Mao-ao_F::mao-ao_braid-R',               label: 'Braid (Right)' },
            { id: 'appearance::Mao-ao_F::mao-ao_braidcluster-R',        label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_braid-L', label: 'Braid (Left)' },
          ]},
          { slot: 'eyes', label: 'Eyes', options: [
            { id: null,  label: 'Default' },
            { id: 'appearance::Mao-ao_F::mao-ao_circled_eyes',   label: 'Circled Eyes' },
            { id: 'appearance::Mao-ao_F::mao-ao_circled_eyes_f', label: 'Circled Eyes (F)' },
            { id: 'appearance::Mao-ao_F::mao-ao_circled_eye_L',  label: 'Circled Eye (L)' },
          ]},
        ],
        colorOptions: bodyPalette('mao-ao', 'female'),
      },
    },
    // Lore name "Slagothim" — same species, just referred to by that name
    // in design discussion; the internal id/label stays 'tletingan'.
    'tletingan': {
      label: 'Tletingan', genders: ['male'],
      male: {
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Tletingan_M::tl_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Tletingan_M::tl_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Tletingan_M::tl_longponytail', label: 'Long Ponytail' },
            { id: 'appearance::Tletingan_M::tl_splayedknot',  label: 'Splayed Knot' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Tletingan_M::tl_braid-R',        label: 'Braid (Right)' },
            { id: 'appearance::Tletingan_M::tl_braidcluster-R', label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Tletingan_M::tl_braid-L', label: 'Braid (Left)' },
          ]},
          { slot: 'facialHair', label: 'Facial Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Tletingan_M::tl_wildbeard', label: 'Wild Beard' },
            { id: 'appearance::Tletingan_M::tl_grandbeard', label: 'Grand Beard' },
          ]},
        ],
        colorOptions: bodyPalette('tletingan', 'male'),
      },
    },
    'kenkari': {
      label: 'Kenkari', genders: ['male', 'female'],
      male: {
        forcedCosmetics: { eyes: 'kenk_eyedisks' },
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_M::kenk_forwardtuft_long', label: 'Forward Tuft (Long)' },
            { id: 'appearance::Kenkari_M::kenk_fowardtuft',       label: 'Forward Tuft' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_M::kenk_splayedknot_high_m', label: 'Splayed Knot (High)' },
            { id: 'appearance::Kenkari_M::kenk_splayedknot_low_m',  label: 'Splayed Knot (Low)' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_M::kenk_braid-R_m',        label: 'Braid (Right)' },
            { id: 'appearance::Kenkari_M::kenk_braidcluster-R_m', label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_M::kenk_braid-L_m', label: 'Braid (Left)' },
          ]},
          { slot: 'facialHair', label: 'Facial Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_M::kenk_wildbeard', label: 'Wild Beard' },
            { id: 'appearance::Kenkari_M::kenk_grandbeard', label: 'Grand Beard' },
          ]},
        ],
        colorOptions: bodyPalette('kenkari', 'male'),
      },
      female: {
        forcedCosmetics: { eyes: 'none' },
        slots: [
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_F::kenk_longponytail_f',     label: 'Long Ponytail' },
            { id: 'appearance::Kenkari_F::kenk_splayedknot_high_f', label: 'Splayed Knot (High)' },
            { id: 'appearance::Kenkari_F::kenk_splayedknot_low_f',  label: 'Splayed Knot (Low)' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_F::kenk_braid-R_f',        label: 'Braid (Right)' },
            { id: 'appearance::Kenkari_F::kenk_braidcluster-R_f', label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Kenkari_F::kenk_braid-L_f', label: 'Braid (Left)' },
          ]},
        ],
        colorOptions: bodyPalette('kenkari', 'female'),
      },
    },
    'engh-sho': {
      label: 'Engh-sho', genders: ['male', 'female'],
      male: {
        forcedCosmetics: { eyes: 'appearance::Engh-sho_M::engh_snowgoggles' },
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_tuft',              label: 'Tuft' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_splayedknot_medium', label: 'Splayed Knot' },
            { id: 'appearance::Mao-ao_M::mao-ao_long_ponytail',      label: 'Long Ponytail' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_shoulder_length_drape', label: 'Shoulder Drape' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-R',               label: 'Braid (Right)' },
            { id: 'appearance::Mao-ao_M::mao-ao_braidcluster-R',        label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-L', label: 'Braid (Left)' },
          ]},
          { slot: 'facialHair', label: 'Facial Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_wildbeard', label: 'Wild Beard' },
            { id: 'appearance::Mao-ao_M::mao-ao_grandbeard', label: 'Grand Beard' },
          ]},
        ],
        colorOptions: bodyPalette('engh-sho', 'male'),
      },
      female: {
        forcedCosmetics: { eyes: 'appearance::Engh-sho_F::engh_snowgoggles' },
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_tuft',              label: 'Tuft' },
            { id: 'appearance::Mao-ao_F::mao-ao_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Mao-ao_F::mao-ao_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_splayedknot_medium', label: 'Splayed Knot' },
            { id: 'appearance::Mao-ao_F::mao-ao_long_ponytail',      label: 'Long Ponytail' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_shoulder_length_drape', label: 'Shoulder Drape' },
            { id: 'appearance::Mao-ao_F::mao-ao_braid-R',               label: 'Braid (Right)' },
            { id: 'appearance::Mao-ao_F::mao-ao_braidcluster-R',        label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_F::mao-ao_braid-L', label: 'Braid (Left)' },
          ]},
        ],
        colorOptions: bodyPalette('engh-sho', 'female'),
      },
    },
    'mashtzarr': {
      label: 'Mashtzarr', genders: ['male'],
      male: {
        slots: [
          { slot: 'hairFront', label: 'Front Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_tuft',              label: 'Tuft' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_short', label: 'Forward Tuft (Short)' },
            { id: 'appearance::Mao-ao_M::mao-ao_forwardtuft_long',  label: 'Forward Tuft (Long)' },
          ]},
          { slot: 'hairBack', label: 'Back Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_splayedknot_medium', label: 'Splayed Knot' },
            { id: 'appearance::Mao-ao_M::mao-ao_long_ponytail',      label: 'Long Ponytail' },
          ]},
          { slot: 'hairSide', label: 'Side Hair (R)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_shoulder_length_drape', label: 'Shoulder Drape' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-R',               label: 'Braid (Right)' },
            { id: 'appearance::Mao-ao_M::mao-ao_braidcluster-R',        label: 'Braid Cluster (Right)' },
          ]},
          { slot: 'hairSideL', label: 'Side Hair (L)', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mao-ao_M::mao-ao_braid-L', label: 'Braid (Left)' },
          ]},
          { slot: 'facialHair', label: 'Facial Hair', options: [
            { id: null,  label: 'None' },
            { id: 'appearance::Mashtzarr_M::mashtz_wildbeard', label: 'Wild Beard' },
            { id: 'appearance::Mashtzarr_M::mashtz_grandbeard', label: 'Grand Beard' },
          ]},
        ],
        colorOptions: bodyPalette('mashtzarr', 'male'),
      },
    },
  };

  SPECIES_DATA.mammakhbuur = JSON.parse(JSON.stringify(SPECIES_DATA.mashtzarr));
  SPECIES_DATA.mammakhbuur.label = 'Mammakhbuur';
  SPECIES_DATA.mammakhbuur.genders = ['male', 'female'];
  SPECIES_DATA.mammakhbuur.female = JSON.parse(JSON.stringify(SPECIES_DATA.mashtzarr.female || SPECIES_DATA.mashtzarr.male));
  for (const gender of SPECIES_DATA.mammakhbuur.genders) {
    const speciesConfig = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species; // Resolve the Mammakhbuur-specific no-front-hair rule before falling back to their Mashtzarr donor.
    const authored = speciesConfig?.mammakhbuur?.[gender] || speciesConfig?.mashtzarr?.[gender];
    if (Array.isArray(authored?.slots)) {
      SPECIES_DATA.mammakhbuur[gender].slots = JSON.parse(JSON.stringify(authored.slots))
        .filter(slot => slot?.slot !== 'hairFront'); // Mammakhbuur never expose front hair, but retain Mashtzarr Grand Beard on males.
    }
    SPECIES_DATA.mammakhbuur[gender].colorOptions = bodyPalette('mashtzarr', gender);
  }

  // Resolve creator options again for returning players. The Mashtzarr and
  // Nuhongan compatibility bridges used to patch this private table only
  // during the first character-creation render; a returning player's first
  // visit may instead be the Grooming Kit, long after those hooks retire.
  function creatorSpeciesData(speciesId) {
    const configured = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species || {}; // Authoritative slots for species/genders missing from the original creator snapshot.
    const key = String(speciesId || '').trim().toLowerCase().replace(/_/g, '-'); // Lookup-only normalization keeps old saved identities unchanged.
    if (!SPECIES_DATA.rakakoan && configured.rakakoan?.male?.slots?.length && configured.rakakoan?.female?.slots?.length) {
      SPECIES_DATA.rakakoan = {
        ...configured.rakakoan,
        genders: [...(configured.rakakoan.genders || ['male', 'female'])],
      }; // Register both Rakako'an genders before any creator species list is rendered, including fresh saves.
    }
    window.hobunjiOnboardingMashtzarrFemale?.hydratePrivateSpeciesTable?.(SPECIES_DATA);
    for (const [key, spec] of Object.entries(SPECIES_DATA)) {
      for (const gender of ['male', 'female']) {
        const authored = configured[key]?.[gender];
        if (Array.isArray(spec[gender]?.slots) && spec[gender].slots.length) continue;
        if (!Array.isArray(authored?.slots) || !authored.slots.length) continue;
        spec[gender] = {
          ...authored,
          colorOptions: authored.colorOptions || bodyPalette(key, gender),
        };
        if (!spec.genders.includes(gender)) spec.genders.push(gender);
      }
    }
    window.HobunjiNuhonganSpecies?.hydrateOnboardingSpeciesTable?.(SPECIES_DATA);
    window.HobunjiLongoranSpecies?.hydrateOnboardingSpeciesTable?.(SPECIES_DATA); // Returning saves reopen the Longoran creator/grooming controls.
    const spec = SPECIES_DATA[key];
    if (spec) return spec;
    const authored = configured[key];
    return authored ? {
      ...authored,
      label: authored.label || key,
      genders: authored.genders || ['male', 'female'].filter(g => Array.isArray(authored[g]?.slots)),
    } : null;
  }

  // A saved or rendered cosmetic may be a short portrait ID; the slot's dropdown holds the full one.
  function creatorOptionId(options, value) {
    return options.find(option => option.id && (option.id === value ||
      (typeof value === 'string' && !value.includes('::') && option.id.split('::').pop() === value)))?.id;
  }

  // Authored defaults identify required creator slots. Match short portrait IDs only within this gender's allowed options.
  function ensureRequiredCreatorCosmetics(appearance) {
    const data = creatorGenderData(appearance.speciesId, appearance.gender);
    for (const [slot, fallback] of Object.entries(data?.defaultCosmetics || {})) {
      const options = data.slots?.find(entry => entry.slot === slot)?.options || []; // Authoritative gender-specific choices.
      const saved = appearance.cosmetics[slot]; // Existing selection may be a short resolved portrait ID.
      appearance.cosmetics[slot] = creatorOptionId(options, saved) || fallback;
    }
  }

  function creatorGenderData(speciesId, gender) {
    const key = String(gender || '').trim().toLowerCase();
    return creatorSpeciesData(speciesId)?.[key === 'f' ? 'female' : key === 'm' ? 'male' : key] || null;
  }

  // Clothing slots for collections tab (mirrors scratchbones shop catalog categories)
  const CLOTHING_SLOTS = [
    { key: 'hat',      label: '🎩 Hat',      category: 'hat' },
    { key: 'hood',     label: '🧣 Hood',     category: 'hood' },
    { key: 'mask',     label: 'Mask',         category: 'mask' },
    { key: 'pauldron', label: '🛡 Pauldrons', category: 'pauldron' },
    { key: 'torso',    label: '👘 Torso',    category: 'torso' },
    { key: 'overwear', label: '🧥 Overwear', category: 'overwear' },
    { key: 'pants',    label: 'Pants',      category: 'pants' },
  ];
  const CLOTHING_USES_B = new Set(['rugged_poncho', 'fine_poncho', 'fine_hood']);

  // ── Module state ──────────────────────────────────────────────────────
  let _state       = null;
  let _cosmetics   = null;
  let _cosLoading  = false;
  let _activeTab   = 'appearance';
  let _colorAIdx   = 0;
  let _colorBIdx   = 0;
  // Clothing dye choice (Collections tab) — deliberately separate from
  // _colorAIdx/_colorBIdx (the body/fur color picker in the Appearance tab).
  // Previously clothing silently reused whichever body-color swatch was
  // selected there; null here means "use the first starter dye" (see
  // selectedClothDye) rather than defaulting to a body color at all.
  let _clothDyeAId = null;
  let _clothDyeBId = null;
  let _pantsDyeId = null; // Independent primary dye for explicitly selected starter pants.
  let _el          = null;
  let _renderTimer = null;
  // In-game creator session (openCreator below): the same creator UI reused
  // for something other than a new save — e.g. js/romance-family.js's dream
  // child. null during ordinary onboarding.
  let _creatorSession = null;

  function mountOnboardingOverlay() {
    document.documentElement?.classList?.add('hobunji-onboarding-foreground'); // Claims the foreground before DOM insertion so loading-screen text cannot flash over the first onboarding paint.
    const overlay = document.createElement('div');
    overlay.id = 'ob-overlay';
    document.body.appendChild(overlay);
    return overlay;
  }

  function removeOnboardingOverlay() {
    _el?.remove();
    _el = null;
    if (!document.getElementById('ob-overlay')) {
      document.documentElement?.classList?.remove('hobunji-onboarding-foreground');
    }
  }

  // Save/load screen state
  let _saveMeta    = null;   // loaded hobunjiSaveMeta object
  let _selCharId   = null;   // selected character id in save-select
  let _selWorldId  = null;   // selected world id, or 'new' for new world
  let _newWorldName = '';
  let _newFarmSettings = window.FarmWorldSettings.normalize(); // Draft colors/specialization survive save-selector renders.    // in-progress name typed for a not-yet-created world
  let _flowStep    = null;   // 'save-select' | 'char-create'
  // Within 'save-select', the wizard sub-step: save source is resolved first
  // (it decides which characters/worlds even exist to pick from), then
  // character, then world — see buildSaveSelectHTML()/rerenderSaveSelect().
  let _saveFlowStep = null;  // 'source' | 'character' | 'world'

  // ── Utilities ─────────────────────────────────────────────────────────
  function esc(s) {
    return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
  }

  function hasEyepatchColor(speciesId) {
    return /^rakako-?an$/.test(String(speciesId || '').trim().toLowerCase().replace(/[_’']/g, '-'));
  }

  function eyepatchColorOptions() {
    return window.getRakakoanEyepatchPalette?.() || []; // Same Body C palette as generated Rakako'an portraits.
  }

  function initialBodyColorC(speciesId, base) {
    if (!hasEyepatchColor(speciesId)) return deriveCFromA(base);
    return { ...(eyepatchColorOptions()[0] || { hex: '#FFF0CC', label: 'Cream' }) }; // Cream is the initial independent eyepatch color.
  }

  function deriveCFromA(a) {
    return {
      h: a.h,
      s: Math.max(-1, Math.min(1, a.s + 0.05)),
      v: Math.max(-1, Math.min(1, a.v + 0.18)),
    };
  }

  function closestColorIdx(opts, target) {
    if (!opts?.length || !target) return 0;
    let best = 0, bestD = Infinity;
    opts.forEach((o, i) => {
      const d = Math.abs(o.h - target.h) * 0.5 + Math.abs(o.v - target.v) * 100;
      if (d < bestD) { bestD = d; best = i; }
    });
    return best;
  }

  function bodyColorSwatchBase(speciesId) {
    const key = speciesId || _state?.appearance?.speciesId;
    const normalizedKey = String(key || '').replace(/_/g, '-');
    const cfgSpecies = window.SCRATCHBONES_CONFIG?.game?.appearanceEditor?.species || {};
    return SPECIES_DATA[key]?.swatchBase
      || SPECIES_DATA[normalizedKey]?.swatchBase
      || cfgSpecies[key]?.swatchBase
      || cfgSpecies[normalizedKey]?.swatchBase
      || window.SCRATCHBONES_CONFIG?.game?.portrait?.tinting?.legacyBodySwatchFallbackBase
      || window.SCRATCHBONES_CONFIG?.game?.dyes?.swatchBase;
  }

  // Dyes a new character starts with for free, independent of any species'
  // body-color palette — the "Dusty" variant of every hue family, plus a
  // handful of practical neutrals (see scratchbones-config.js's dyes.catalog
  // acquisition field; everything else is mystery-pool-gated).
  function starterClothDyes() {
    return (window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || []).filter(d => d.acquisition === 'starter' && (d.group || 'cloth') === 'cloth');
  }

  // Resolves the clothing dye actually chosen for tint slot 'A' or 'B' —
  // falls back to the first starter dye so clothing always has some color
  // even before the player has touched the picker.
  function selectedClothDye(which) {
    if (_creatorSession?.cosmeticsOnly) return null; // Existing clothing dyes remain unchanged in grooming previews and results.
    const dyes = starterClothDyes();
    const id = which === 'PANTS' ? _pantsDyeId : which === 'B' ? _clothDyeBId : _clothDyeAId;
    return dyes.find(d => d.id === id) || (which === 'PANTS' ? dyes.find(d => d.id === 'dye:CLOTH:cream' || d.id === 'cream') : null) || dyes[0] || null;
  }

  function swatchStyle(h, s, v, speciesId) {
    const hueOffset   = (window.SCRATCHBONES_CONFIG?.clothingHueOffset)   ?? 0;
    const satOffset   = (window.SCRATCHBONES_CONFIG?.clothingSatOffset)   ?? 0;
    const lightOffset = (window.SCRATCHBONES_CONFIG?.clothingLightOffset) ?? 0;
    const sat = Math.max(0, 1 + (Number(s) || 0) + satOffset);
    const bri = Math.max(0, 1 + (Number(v) || 0) + lightOffset);
    const finalH = (Number(h) || 0) + hueOffset;
    return `background:${bodyColorSwatchBase(speciesId)};filter:hue-rotate(${finalH}deg) saturate(${sat}) brightness(${bri})`;
  }

  // ── Persistence ───────────────────────────────────────────────────────
  function saveProfile(data) {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(data)); } catch (_) {}
  }

  function loadProfile() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (_) { return null; }
  }

  // ── Save Meta (multi-save system) ─────────────────────────────────────
  function makeSaveMeta() {
    return { version: 1, characters: [], worlds: [] };
  }

  function loadSaveMeta() {
    try { const r = localStorage.getItem(SAVE_META_KEY); return r ? JSON.parse(r) : null; } catch (_) { return null; }
  }


  // Inspect the working copy without writing, migrating or deleting any of its records.
  function inspectSaveSelection(raw, readLayout = () => null) {
    const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
    const validId = id => typeof id === 'string' && id.trim() !== '' && !['__proto__', 'constructor', 'prototype', 'new'].includes(id);
    const textField = value => value == null || typeof value === 'string';
    const numericField = value => value == null || ((typeof value === 'number' || typeof value === 'string') && Number.isFinite(Number(value)));
    const optionalObject = value => value == null || record(value);
    const optionalArray = value => value == null || Array.isArray(value);
    const objects = value => value == null || (Array.isArray(value) && value.every(record));
    const report = { raw, meta: makeSaveMeta(), damaged: [], rootInvalid: false }; // Read-only menu model; never persisted automatically.
    if (raw == null) return report;
    let meta;
    try { meta = JSON.parse(raw); }
    catch (_) { report.rootInvalid = true; report.damaged.push({ kind: 'Save metadata', label: 'Browser save', reason: 'Unreadable JSON' }); return report; }
    if (!record(meta) || !Array.isArray(meta.characters) || !Array.isArray(meta.worlds)) {
      report.rootInvalid = true;
      report.damaged.push({ kind: 'Save metadata', label: 'Browser save', reason: 'Character or world list is missing or invalid' });
      return report;
    }
    const validateFields = (item, fields, predicate) => fields.find(key => !predicate(item[key]));
    function partition(items, kind, validate) {
      const counts = new Map(); // Duplicate identities are ambiguous; neither copy may be selected.
      for (const item of items) if (validId(item?.id)) counts.set(item.id, (counts.get(item.id) || 0) + 1);
      return items.filter((item, i) => {
        let reason = !record(item) || !validId(item.id) ? 'Invalid record or ID' : counts.get(item.id) > 1 ? 'Duplicate ID' : validate(item);
        if (!reason) return true;
        const name = kind === 'Farmer' ? item?.nickname : item?.label;
        report.damaged.push({ kind, label: typeof name === 'string' && name ? name : validId(item?.id) ? item.id : '#' + (i + 1), reason });
        return false;
      });
    }
    const characters = partition(meta.characters, 'Farmer', c => {
      const bad = validateFields(c, ['nickname'], textField)
        || validateFields(c, ['lastPlayed'], numericField)
        || validateFields(c, ['appearance','appliedDyes','stats','gearInventory','equipmentSlots','skillLevels','skillExperience'], optionalObject)
        || validateFields(c, ['equippedCosmetics','combatTechniqueUnlocks'], optionalArray)
        || validateFields(c, ['stable'], objects);
      if (bad) return 'Invalid ' + bad;
      if (c.gearInventory && (!optionalObject(c.gearInventory.tools) || !optionalObject(c.gearInventory.clothing))) return 'Invalid gear inventory';
      if (c.appearance && (!textField(c.appearance.speciesId) || !textField(c.appearance.gender))) return 'Invalid appearance';
      return null;
    });
    const healthyCharacterIds = new Set(characters.map(c => c.id)); // A world depending on a known damaged owner cannot safely be played.
    const damagedCharacterIds = new Set(meta.characters.filter(c => validId(c?.id) && !healthyCharacterIds.has(c.id)).map(c => c.id));
    const worlds = partition(meta.worlds, 'World', w => {
      const bad = validateFields(w, ['label','lastSeason','ownerCharacterId','characterId'], textField)
        || validateFields(w, ['lastPlayed','lastDay'], numericField)
        || validateFields(w, ['farmhands','livestock','breedingPairs'], objects)
        || validateFields(w, ['members','storage'], optionalObject);
      if (bad) return 'Invalid ' + bad;
      if ([w.ownerCharacterId,w.characterId].some(id => id != null && !validId(id))) return 'Invalid owner ID';
      if (damagedCharacterIds.has(w.ownerCharacterId || w.characterId)) return 'Owner save is damaged';
      if ((w.farmhands || []).some(f => !validId(f.characterId) || !optionalObject(f.permissions))) return 'Invalid farmhand grant';
      if ((w.livestock || []).some(a => !textField(a.kind) || !textField(a.name) || !optionalObject(a.genotype))) return 'Invalid livestock record';
      if (Object.entries(w.members || {}).some(([id,m]) => !validId(id) || !record(m)
        || validateFields(m, ['packClothing','packRecent','alchemyKnownRecipes','alchemyActiveEffects','knownFurnitureBlueprints'], optionalArray))) return 'Invalid world membership';
      try {
        const layout = readLayout(w.id);
        if (layout != null) { const value = JSON.parse(layout); if (!value || typeof value !== 'object') return 'Invalid farm layout'; }
      } catch (_) { return 'Unreadable farm layout'; }
      return null;
    });
    // Preserve all unrelated metadata fields and all healthy records, including legacy records.
    report.meta = { ...meta, characters, worlds };
    return report;
  }

  function showDamagedSaveSelection(report) {
    _flowStep = 'save-damaged'; // Normal save-select callbacks must not write the filtered display model.
    _saveMeta = null;
    _selCharId = null; _selWorldId = null;
    if (!_el?.isConnected) _el = mountOnboardingOverlay();
    const healthy = [...report.meta.characters.map(c => ['Farmer', c.nickname || c.id]), ...report.meta.worlds.map(w => ['World', w.label || w.id])];
    const rows = report.damaged.map(d => '<li><strong>' + esc(d.kind + ': ' + d.label) + '</strong> — ' + esc(d.reason) + '</li>').join('');
    const available = healthy.map(([kind,label]) => '<li>' + esc(kind + ': ' + label) + '</li>').join('');
    _el.innerHTML = '<div class="ob-card sl-card"><div class="ob-title">Hobunji Hollow</div>'
      + '<div class="sl-section"><div class="sl-section-label">Damaged saves detected</div>'
      + '<p>Nothing has been deleted or repaired. These entries cannot be loaded safely.</p><ul style="padding-left:22px;color:#ffd39a;overflow-wrap:anywhere">' + rows + '</ul></div>'
      + '<div class="sl-section"><div class="sl-section-label">Available saves</div>'
      + (available ? '<ul style="padding-left:22px;overflow-wrap:anywhere">' + available + '</ul>' : '<p>No independently validated saves found.</p>') + '</div>'
      + '<div class="sl-section"><p>Open Save Recovery, or isolate damaged entries into a separate backup before continuing with the healthy browser saves. Isolation disconnects any primary folder without modifying its files.</p>'
      + '<button type="button" class="ob-start-btn" id="slDamagedRecovery">Save Recovery</button>'
      + (report.rootInvalid || !healthy.length ? '' : '<button type="button" class="ob-start-btn" id="slIsolateDamaged">Archive damaged saves &amp; continue</button>')
      + '<button type="button" class="ob-tab" id="slDownloadDamaged">Download original browser save</button>'
      + '<p id="slDamagedStatus" role="status" style="white-space:pre-wrap;overflow-wrap:anywhere"></p></div></div>';
    const status = _el.querySelector('#slDamagedStatus');
    const recovery = window.HobunjiSaveCheckpoints; // Existing recovery owner supplies archive and download tools.
    _el.querySelector('#slDamagedRecovery')?.addEventListener('click', () => {
      if (recovery?.openRecoveryModal) recovery.openRecoveryModal();
      else status.textContent = 'Save Recovery is unavailable. Download the original data before retrying.';
    });
    _el.querySelector('#slDownloadDamaged')?.addEventListener('click', () => {
      try { recovery.downloadDamagedBrowserSave(captureDamagedBrowserSave(report.raw)); }
      catch (error) { status.textContent = String(error?.message || error); }
    });
    const isolate = _el.querySelector('#slIsolateDamaged');
    isolate?.addEventListener('click', async () => {
      if (!confirm('Archive the exact original browser save, disconnect the primary save folder (if any), and continue using only the healthy browser records? No folder files will be changed.')) return;
      isolate.disabled = true;
      status.textContent = 'Archiving original save in recovery storage…';
      try {
        await isolateDamagedSaveSelection(report);
        status.textContent = 'Original saved in recovery storage. Reloading healthy browser saves…';
        window.HobunjiSessionPersistenceStartupGuard?.suppressExitFlush?.('damaged-save-isolation');
        location.reload();
      } catch (error) {
        status.textContent = 'Isolation stopped: ' + String(error?.message || error);
        isolate.disabled = false;
      }
    });
  }

  function captureDamagedBrowserSave(raw) {
    if (localStorage.getItem(SAVE_META_KEY) !== raw) throw new Error('Browser save changed. Reload and inspect it again.');
    const layoutRaws = Object.create(null); // Preserve exact strings, even for malformed or orphaned layouts.
    const prefix = 'hobunji_farm_layout_v3:';
    const keys = new Set();
    for (let i = 0; i < localStorage.length; i++) { const key = localStorage.key(i); if (key?.startsWith(prefix)) keys.add(key); }
    try { for (const w of JSON.parse(raw)?.worlds || []) if (typeof w?.id === 'string') keys.add(prefix + w.id); } catch (_) {}
    for (const key of keys) { const value = localStorage.getItem(key); if (value != null) layoutRaws[key] = value; }
    return { format: 'hobunji-damaged-browser-save-v1', savedAt: Date.now(), metaRaw: raw, profileRaw: localStorage.getItem(STORAGE_KEY), layoutRaws };
  }

  async function isolateDamagedSaveSelection(report) {
    if (report.rootInvalid || !report.damaged.length || !(report.meta.characters.length || report.meta.worlds.length)) throw new Error('No independently validated save can be isolated.');
    const original = captureDamagedBrowserSave(report.raw);
    const recovery = window.HobunjiSaveCheckpoints;
    if (!recovery?.archiveDamagedBrowserSave) throw new Error('Recovery archive unavailable. Original browser save has not been changed.');
    await recovery.archiveDamagedBrowserSave(original); // Resolve only after IndexedDB transaction commits.
    if (localStorage.getItem(SAVE_META_KEY) !== report.raw) throw new Error('Browser save changed during archive. Reload before continuing.');
    const folder = window.LocalSaveFolder;
    const folderState = folder?.getStatus?.();
    if (folderState?.folderName || folderState?.state === 'ready' || folderState?.autoSyncArmed) {
      if (!folder.forget) throw new Error('Cannot safely disconnect the primary folder.');
      const disconnected = await folder.forget();
      if (disconnected?.folderName || disconnected?.state === 'ready' || disconnected?.autoSyncArmed) throw new Error('Primary folder is still connected.');
    }
    if (localStorage.getItem(SAVE_META_KEY) !== report.raw) throw new Error('Browser save changed during folder disconnect. Reload before continuing.');
    const next = JSON.stringify(report.meta);
    const write = () => localStorage.setItem(SAVE_META_KEY, next);
    if (window.HobunjiStorageQuota?.requireBrowserPersistence) window.HobunjiStorageQuota.requireBrowserPersistence(write);
    else write();
    if (localStorage.getItem(SAVE_META_KEY) !== next) throw new Error('Healthy browser save could not be verified.');
  }

  function saveSaveMeta(m) {
    try { localStorage.setItem(SAVE_META_KEY, JSON.stringify(m)); return true; } catch (_) { return false; }
  }

  function uid(pfx) {
    return pfx + '_' + Math.random().toString(36).slice(2, 10);
  }

  // Hidden multiplayer-ready player identity — generated once at character
  // creation and never shown in any UI. Distinct from the character's local
  // save-slot id so a real network identity can be layered in later without
  // touching save-slot bookkeeping.
  function genPlayerId() {
    if (window.crypto?.randomUUID) return window.crypto.randomUUID();
    return 'player_' + Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
  }

  function specLabel(sid) {
    return SPECIES_DATA[sid]?.label ?? (sid ? String(sid) : 'Unknown');
  }

  function relDate(ts) {
    if (!ts) return 'never';
    const d = Date.now() - ts;
    if (d < 60000)    return 'just now';
    if (d < 3600000)  return Math.floor(d / 60000) + 'm ago';
    if (d < 86400000) return Math.floor(d / 3600000) + 'h ago';
    return Math.floor(d / 86400000) + 'd ago';
  }

  function makeDefaultGear() {
    return {
      // Weakest verdigris metal (Native Copper, tier 1 of 7 — see game.js's
      // VERDIGRIS_METAL_KEYS/METAL_DEFS/toolMetalMultiplier) rather than the
      // old unscaled legacy keys, which fought at a flat, mid-hierarchy 1.0x
      // multiplier with no room to grow into.
      tools:    { hoe_nativeCopper: true, hatchet_nativeCopper: true, fishingmace_nativeCopper: true, fishingspear_nativeCopper: true, pickshovel_nativeCopper: true, flute: true },
      starterFluteGranted: true, // Every newly created character owns their own flute; EquipmentPanel migrates existing characters once.
      clothing: { hat: null, hood: null, mask: null, pauldron: null, torso: null, overwear: null, pants: null },
      charms: [], whistles: [],
      keyItems: [], // Character-scoped progression keys (for example Banubu's War-Paint Kit) travel with this gear save between worlds.
      // Redye system: every dye the character has ever unlocked (see
      // docs/tools' dye catalog under game.dyes.catalog). Starts with the
      // same free "Dusty" hue + neutral set offered at character creation —
      // see starterClothDyes() — so freely redyeing clothing in-game never
      // has fewer options than the picker already shown here.
      dyeCollection: [...starterClothDyes().map(d => d.id), ...(window.ClothingDyeGroups?.starterIds?.() || [])],
      // Mirrors game.js's own makeDefaultGear() — see combat-progression.js
      // for how toolMastery drives per-tool ability upgrades, and
      // toolPlating/toolReinforcement for Sloomi/Kzubug's cosmetic plating
      // and metal-reinforcement services. No starting stipend for motes —
      // earned through play (or the loadout page's dev-mode +1 button).
      toolMastery: {},
      weaponFamilyProficiency: {}, // Stores character-wide kill-earned proficiency by polearms, blades, axes, bludgeons and improvised weapons.
      toolPlating: {},
      toolReinforcement: Object.fromEntries(['hoe_nativeCopper', 'hatchet_nativeCopper', 'fishingmace_nativeCopper', 'fishingspear_nativeCopper', 'pickshovel_nativeCopper'].map(itemKey => [itemKey, { version: 3, rank: 0 }])), // New-character tools begin unreforged (rank 1, the 0.75x minimum).
      motesOfProwess: 0,
    };
  }

  function ensureCharacterStarterFlute(character) {
    if (!character) return false;
    const gear = character.gearInventory || (character.gearInventory = makeDefaultGear()); // Authoritative character gear saved with the character, before any game instance starts.
    if (gear.starterFluteGranted) return false;
    gear.tools ||= {};
    gear.tools.flute = true;
    gear.starterFluteGranted = true;
    character.equipmentSlots ||= {};
    if (!character.equipmentSlots.instrument) character.equipmentSlots.instrument = 'flute'; // Preserve an older player's existing choice.
    return true;
  }

  function starterClothingAllowed(item, appearance = _state?.appearance) {
    if (!item || item.smithOnly || item.craftOnly || item.starterAllowed === false || item.material === 'fur' || !(item.price > 0) || /(?:^|[^a-z])fur(?:[-_\s]|$)/i.test(`${item.id} ${item.label}`)) return false; // Excludes craft-only fur, forged armor and free reward entries, not plain leather.
    return item.category !== 'pants' || !!window.PantsGarmentRenderer?.canWearPants?.(appearance?.speciesId, appearance?.gender, item.id);
  }

  function starterEquippedCosmetics() {
    const catalog = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || []; // Revalidate stale selections when changing species or confirming a new character.
    return _state.equippedCosmetics.filter(id => starterClothingAllowed(catalog.find(item => item.id === id)));
  }

  function makeClothingItem(catalogItem, colorA, colorB) {
    const materialGroup = window.ClothingDyeGroups?.groupFor(catalogItem) || 'cloth';
    if (materialGroup !== 'cloth') colorA = window.ClothingDyeGroups.colorOf(window.ClothingDyeGroups.defaultFor(materialGroup)) || colorA; // Starter material finish does not borrow the shirt dye.
    const usesB = catalogItem.usesB === true || CLOTHING_USES_B.has(catalogItem.id);
    const dyeLabel = usesB && colorB ? (colorA.label + ' & ' + colorB.label) : colorA.label;
    return {
      cosmeticId: catalogItem.id,
      slot:       catalogItem.category,
      label:      dyeLabel + ' ' + catalogItem.label,
      baseLabel:  catalogItem.label,
      colorA:     { h: colorA.h, s: colorA.s, v: colorA.v, hex: colorA.hex, dyeId: colorA.dyeId, label: colorA.label },
      colorB:     usesB && colorB ? { h: colorB.h, s: colorB.s, v: colorB.v, hex: colorB.hex, dyeId: colorB.dyeId, label: colorB.label } : null,
    };
  }

  // Character stats — plain persisted values with no gameplay effect yet.
  function makeDefaultStats() {
    return { deadliness: 0, control: 0, agility: 0, stamina: 0, intelligence: 0, resistance: 0 };
  }

  // Default per-character-in-this-world data. This is world-scoped: it stays
  // behind when a character leaves the world, unlike gear/perk plans/stats which
  // travel with the character between worlds.
  function makeDefaultMemberState() {
    return {
      skillLevels:      {},           // Earned skill levels for this world member only.
      skillExperience:  {},           // Cumulative XP for this world member only.
      nonGearInventory: {},           // general resource inventory (seeds/crops/gold/etc.)
      packClothing:     [],           // unequipped clothing sitting in this world's pack
      packRecent:       [],           // recently acquired Pack identities, scoped to this member
      npcRelationships: {},           // { [npcId]: { favor, memory: [{event, day, ts}] } }
      questProgress:    {},           // { [questId]: { status, progress, completedAt } }
      alcoholBottleSwigs: {},         // { [itemKey]: remainingSwigs } for the currently open bottle in each stack
      npcAlcoholState: {},            // { [npcId]: { sobriety, blackoutUntilMinute, lastDrinkKey } }
      alchemyKnownEffects: {},        // { [reagentKey]: [effectIndex, ...] } — discovered reagent effects
      alchemyFavoriteRecipes: [],     // Exact saved reagent combinations for this member.
      alchemyPotionBatches: { version: 1, stacks: {} }, // Provenance counts and majority tint for each potion inventory key.
      alchemyActiveEffects: [],       // [{ key, remainingS }] — still-active buffs/debuffs at last save
      alchemyReagentState: {},        // { [zoneMapId]: { day, placements: [{col,row,key}] } }
      cookingState: {},               // quality buckets, generated meals, and active food effects
      rootledootState: null,           // Persistent wilderness locale attempt/clear ledger.
      animalHides: { version: 1, pack: {} }, // Exact coat/genotype records for the count-based world-member hide inventory.
      // A brand-new member has no legacy favor to fix, so it starts already
      // "migrated" — see game.js's DialogueContent.loadNpcRelationships/
      // _applyLegacyFavorRescale. A member saved before this field existed
      // reads it back as undefined/falsy, which is what triggers the
      // one-time favor reset.
      npcFavorRescaleApplied: true,
      joinedAt:         Date.now(),
    };
  }

  // Default farmhand permission flags. The world owner always has full
  // permissions implicitly and is never represented in the farmhands list.
  // 'livestock' gates adding creatures to the farm and setting/breaking
  // breeding pairs — separate from 'alterFarm' (till/plant/dig) since a
  // farmhand may be trusted with crops but not with the animals.
  function makeDefaultFarmhandPermissions() {
    return window.FarmMembership.permissions(null, null);
  }

  function makeDefaultWorld(characterId) {
    const world = {
      id:                uid('world'),
      label:             window.FarmWorldSettings.randomName(),
      ownerCharacterId:  characterId,
      farmhands:         [],   // [{ characterId, permissions }] — non-owner members with farm access grants
      members:           {},   // { [characterId]: memberState } — world-scoped data per character who has joined
      livestock:         [],   // [{ id, kind, col, row, releasedAt, name, genotype }] — belongs to the world itself, not any character
      breedingPairs:     [],   // [{ id, parentA, parentB, startedDay, readyDay }] — parentA/B are { source: 'world'|'stable', id, characterId? } refs; resolved on day-tick
      storage:           { growthTonic: 4, needlegrainSeeds: 6, heftrootSeeds: 4, garlinkSeeds: 4,
        ongyumsSeeds: 4, blackMustardSeed: 3, greenMustardSeed: 3, uumkaoiiCrate: 1 }, // Original starter stacks now teach withdrawal; specialization grants are additive.
      keyItems:          [],
      wagonBlueprints:   [],   // Permanent upgrade knowledge belongs to the farm, not its current player.
      lastDay:           1,
      lastSeason:        'Stormtide',
      createdAt:         Date.now(),
      lastPlayed:        Date.now(),
      openingStory:      { opening: '', farmTourComplete: false, farmTourCompletedAtHours: null, jubmirFeyComplete: false },
    };
    window.FarmWorldSettings.initializeWorld(world, _newFarmSettings);
    world.members[characterId] = makeDefaultMemberState();
    window.FarmMembership.ensureResidence(world, characterId, makeDefaultMemberState);
    return world;
  }

  // ── World ownership / membership helpers ────────────────────────────────
  function isWorldOwner(world, characterId) {
    return !!world && world.ownerCharacterId === characterId;
  }

  // Owner and farmhand grants are separate from a visitor's membership.
  function getFarmhandPermissions(world, characterId) {
    return window.FarmMembership.permissions(world, characterId);
  }

  function ensureWorldMember(world, characterId) {
    if (!world.members) world.members = {};
    if (!world.members[characterId]) world.members[characterId] = makeDefaultMemberState();
    return world.members[characterId];
  }

  function removeFarmhand(world, characterId) {
    world.farmhands = (world.farmhands || []).filter(f => f.characterId !== characterId);
  }

  // Worlds a character can currently open: their own, visited or accepted.
  function worldsForCharacter(meta, characterId) {
    return (meta.worlds || []).filter(w =>
      window.FarmMembership.roleOf(w, characterId) !== 'none'
    );
  }

  // Local worlds this character has not joined. The same visitor/acceptance
  // flow is available when switching local characters, without networking.
  function otherLocalWorlds(meta, characterId) {
    return (meta.worlds || []).filter(w =>
      window.FarmMembership.roleOf(w, characterId) === 'none'
    );
  }

  // ── Default state ─────────────────────────────────────────────────────
  function makeDefaultState(speciesId, gender) {
    _clothDyeAId = null; _clothDyeBId = null; _pantsDyeId = null; // Fresh characters must not inherit the previous creator session's dyes.
    speciesId = speciesId || 'mao-ao';
    gender    = gender    || 'male';
    const spec = creatorSpeciesData(speciesId) || SPECIES_DATA['mao-ao'];
    if (!spec.genders.includes(gender)) gender = spec.genders[0];
    const gData = spec[gender];
    const opts  = gData?.colorOptions || [];
    const base  = opts[0] || { h: 0, s: -0.70, v: -0.30 };
    return {
      nickname: '',
      appearance: {
        speciesId,
        gender,
        cosmetics: { ...(gData?.defaultCosmetics || {}) }, // Seed mandatory authored cosmetics for fresh appearances.
        bodyColors: {
          A: { h: base.h, s: base.s, v: base.v },
          B: { h: base.h, s: base.s, v: base.v },
          C: initialBodyColorC(speciesId, base),
        },
      },
      equippedCosmetics: [],
      appliedDyes:       {},
    };
  }

  function currentGenderData() {
    return _state ? creatorGenderData(_state.appearance.speciesId, _state.appearance.gender) : null;
  }

  // ── Portrait rendering ────────────────────────────────────────────────
  async function ensureCosmetics() {
    if (_cosmetics) return _cosmetics;
    if (_cosLoading) return null;
    _cosLoading = true;
    try {
      if (window.setPortraitAssetBase) window.setPortraitAssetBase('./assets/');
      if (window.loadPortraitCosmetics) _cosmetics = await window.loadPortraitCosmetics('./config/');
    } catch (e) {
      console.warn('[onboarding] cosmetics load failed:', e);
    }
    _cosLoading = false;
    return _cosmetics;
  }

  // Build a portrait profile from current _state using the same approach as
  // the ScratchbonesGame NPC portrait editor's buildPreviewProfile().
  function buildPreviewProfile() {
    const cosm = _cosmetics;
    if (!cosm || !window.getPortraitFighters || !window.randomPortraitProfileSeeded) return null;
    const ap = _state.appearance;
    const { speciesId, gender, cosmetics: saved, bodyColors } = ap;
    const {
      optionCache, hairFrontOptions, hairBackOptions, hairSideOptions, hairSideLOptions,
      eyesOptions, upperFaceOptions, facialHairOptions, hatOptions, hoodOptions,
      torsoPortraitOptions, armPortraitOptions, bodyColorRangesByGender,
      allowedCosmeticsByFighter, cosmeticWeightsByFighter,
      forcedCosmeticsByFighter, conditionalCosmeticsByFighter,
      mandatoryCosmeticSlotsByFighter, exclusiveCosmeticsByFighter,
    } = cosm;

    const fighters = window.getPortraitFighters();
    if (!fighters?.length) return null;

    const norm = s => s.replace(/-/g, '_');
    const fighterGender = f => f.gender ?? (f.id === 'M' ? 'male' : f.id === 'F' ? 'female' : null);
    const fighter = fighters.find(f =>
      (f.speciesId === speciesId || f.speciesId === norm(speciesId)) && fighterGender(f) === gender
    ) || fighters[0];
    if (!fighter) return null;

    let rngS = 0x9e3779b9;
    const rng = () => {
      rngS = (Math.imul(rngS ^ (rngS >>> 16), 0x45d9f3b) >>> 0);
      rngS = (Math.imul(rngS ^ (rngS >>> 16), 0x45d9f3b) >>> 0);
      return (rngS >>> 0) / 0x100000000;
    };

    const profile = window.randomPortraitProfileSeeded(
      rng, [fighter],
      hairFrontOptions, hairBackOptions, hairSideOptions, hairSideLOptions,
      eyesOptions, upperFaceOptions, facialHairOptions, bodyColorRangesByGender,
      allowedCosmeticsByFighter, hatOptions, hoodOptions, cosmeticWeightsByFighter,
      torsoPortraitOptions, armPortraitOptions, forcedCosmeticsByFighter, conditionalCosmeticsByFighter, undefined,
      mandatoryCosmeticSlotsByFighter, exclusiveCosmeticsByFighter
    );
    if (!profile) return null;

    // Apply saved cosmetic selections
    const forced      = forcedCosmeticsByFighter?.[fighter.id] ?? {};
    const forcedSlots = new Set(Object.keys(forced));
    const mandatorySlots = new Set(mandatoryCosmeticSlotsByFighter?.[fighter.id] || []);
    const exclusiveBySlot = exclusiveCosmeticsByFighter?.[fighter.id] || {};
    const lookup = id => id ? (optionCache?.get(id) ?? null) : null;
    const isAllowedSavedCosmetic = (slot, id) => {
      const exclusive = exclusiveBySlot?.[slot]; // Portrait loader stores short IDs; creator saves use the registered full IDs.
      return !Array.isArray(exclusive) || !exclusive.length || exclusive.includes(id) || exclusive.includes(lookup(id)?.id);
    };
    for (const [slot, key] of Object.entries({
      hairFront: 'hairFront', hairBack: 'hairBack', hairSide: 'hairSide', hairSideL: 'hairSideL',
      eyes: 'eyes', upperFace: 'upperFace', facialHair: 'facialHair',
    })) {
      if (saved[slot] === undefined || forcedSlots.has(slot) || !isAllowedSavedCosmetic(slot, saved[slot])) continue;
      const selected = lookup(saved[slot]); // Unknown or None cannot clear a mandatory portrait slot.
      if (mandatorySlots.has(slot) && (!selected || selected.id === 'none')) continue;
      profile[key] = selected;
    }
    if (bodyColors) profile.bodyColors = { ...(profile.bodyColors || {}), ...bodyColors };
    if (ap.eyeLook) profile.eyeLook = ap.eyeLook; // Custom neutral eyes (js/custom-eyes.js).

    // Apply equipped clothing (collections tab)
    const catalog    = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [];
    const equipped   = _state.equippedCosmetics.map(id => window.canonicalRiverlandKasaId?.(id) || id); // Render old Kenkari kasa saves with the canonical hat.
    const none       = { id: 'none', tintSlot: null, layers: [] };
    const resolveVar = (cat, eqId) => {
      if (!eqId) return null;
      const base = catalog.find(i => i.id === eqId);
      if (!base) return eqId;
      const cands = catalog.filter(i =>
        i.category === cat && i.label === base.label &&
        (i.material || null) === (base.material || null) &&
        i.species === speciesId && (!i.gender || i.gender === gender)
      );
      return [eqId, ...cands.map(i => i.id)].find(id => optionCache?.has(id)) ?? eqId;
    };
    const applyEquip = (cat, key, fallback) => {
      const prizeHat = cat === 'hat' && equipped.includes(FIVE_BLOSSOM_CROWN_ID) && optionCache?.has(FIVE_BLOSSOM_CROWN_ID)
        ? FIVE_BLOSSOM_CROWN_ID : null; // A quest reward takes precedence over stale creator shop-hat selections in saved previews.
      const eqId = prizeHat || catalog.find(i => i.category === cat && !i.smithOnly && equipped.includes(i.id))?.id || null;
      const rid  = resolveVar(cat, eqId);
      profile[key] = (rid && optionCache?.has(rid)) ? optionCache.get(rid) : (fallback ?? none);
    };
    applyEquip('hat',      'hat',           hatOptions?.[0]);
    applyEquip('hood',     'hood',          hoodOptions?.[0]);
    applyEquip('mask',     'mask',          cosm.maskOptions?.[0]);
    applyEquip('pauldron', 'pauldron',      none);
    applyEquip('torso',    'torsoCosmetic', torsoPortraitOptions?.[0]);
    applyEquip('overwear', 'armCosmetic',   armPortraitOptions?.[0]);

    // Collar-locked facial hair constraint (from ScratchbonesGame collections logic)
    const portraitCfg       = window.SCRATCHBONES_CONFIG?.game?.portrait?.cosmetics || {};
    const collaredTag        = portraitCfg.collaredTag;
    const collarLockedIds    = portraitCfg.collarLockedFacialHairIds || portraitCfg.shirtbeardIds || [];
    const hasCollared        = collaredTag
      ? [profile.torsoCosmetic, profile.armCosmetic].some(c => c?.tags?.includes(collaredTag))
      : false;
    if (!hasCollared && collarLockedIds.includes(profile.facialHair?.id)) {
      profile.facialHair = optionCache?.get('none') || none;
    }

    const dyeCatalog = window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog || [];
    for (const [tintKey, dyeId] of Object.entries(_state.appliedDyes || {})) {
      if (!dyeId) continue;
      const dye = dyeCatalog.find(d => d.id === dyeId);
      if (dye) {
        profile.bodyColors = {
          ...(profile.bodyColors || {}),
          [tintKey]: { ...(dye.color || {}), ...(dye.hex ? { hex: dye.hex, tintMode: 'hexShadeFill' } : {}) }
        };
      }
    }

    // Clothing pieces preview-tint from the chosen clothing dyes (Collections
    // tab), not from the character's own body color — a separate tint-slot
    // namespace (see clothingTintKeysForSlot/applyGearClothingToPlayerData in
    // game.js, the real in-game equivalent of this preview-only step) so
    // picking a dye here never touches profile.bodyColors.A/B/C.
    const clothDyeA = selectedClothDye('A');
    const clothDyeB = selectedClothDye('B');
    const clothDyeColor = (dye) => ({ ...(dye.color || {}), ...(dye.hex ? { hex: dye.hex, tintMode: 'hexShadeFill' } : {}) });
    if (clothDyeA) {
      profile.bodyColors = {
        ...(profile.bodyColors || {}),
        HAT: clothDyeColor(clothDyeA), HOOD: clothDyeColor(clothDyeA), MASK: clothDyeColor(clothDyeA),
        PAULDRON: clothDyeColor(clothDyeA), TORSO: clothDyeColor(clothDyeA), CLOTH: clothDyeColor(clothDyeA),
      };
    }
    if (clothDyeA && !Object.hasOwn(_state, 'previewGearInventory') && window.ClothingDyeGroups) {
      for (const id of starterEquippedCosmetics()) {
        const group = window.ClothingDyeGroups.groupFor(id);
        if (group !== 'cloth') {
          const key = /mask/.test(id) ? 'MASK' : /bandolier/.test(id) ? 'TORSO' : 'HAT';
          const dye = window.ClothingDyeGroups.defaultFor(group);
          if (dye) profile.bodyColors = { ...(profile.bodyColors || {}), [key]: clothDyeColor(dye) };
        }
      }
    }
    if (clothDyeB) {
      profile.bodyColors = {
        ...(profile.bodyColors || {}),
        HOOD_B: clothDyeColor(clothDyeB), MASK_B: clothDyeColor(clothDyeB), CLOTH_B: clothDyeColor(clothDyeB),
      };
    }

    const pantsRenderer = window.PantsGarmentRenderer; // The 3D preview uses the gameplay garment mesh, not a baked portrait layer.
    if (pantsRenderer) {
      const isSavedPreview = Object.hasOwn(_state, 'previewGearInventory'); // Saved gear is authoritative even when explicitly unequipped.
      const pantsId = pantsRenderer.garmentForCosmetics(equipped);
      const pantsDye = selectedClothDye('PANTS') || { hex: '#FFF0CC', dyeId: 'dye:CLOTH:cream', label: 'Cream' }; // Match the persisted starter garment when dye configuration is unavailable.
      const pantsCatalogItem = catalog.find(item => item.id === pantsId); // Use the catalog's actual single/dual-dye rules in the preview as well as the save.
      const creatorPants = !isSavedPreview && !_creatorSession?.cosmeticsOnly && pantsId && starterClothingAllowed(pantsCatalogItem)
        ? makeClothingItem(pantsCatalogItem, pantsDye, clothDyeB || pantsDye) : null;
      profile.pantsPresentation = pantsRenderer.resolvePresentation({ speciesId, gender,
        item: isSavedPreview ? _state.previewGearInventory?.clothing?.pants : creatorPants,
        cosmetics: !isSavedPreview && _creatorSession?.cosmeticsOnly ? equipped : null,
        bodyColors: profile.bodyColors });
    }
    return profile;
  }

  function schedulePreviewRender() {
    if (_renderTimer) return;
    _renderTimer = setTimeout(() => { _renderTimer = null; _doPreviewRender(); }, 80);
  }

  async function _doPreviewRender() {
    const canvas = _el?.querySelector('#ob-portrait-canvas');
    if (!canvas) return;
    if (!_cosmetics) {
      const loaded = await ensureCosmetics();
      if (!loaded) return;
    }
    const profile = buildPreviewProfile();
    if (!profile) return;
    const renderFn = window.renderPortraitProfile || window.renderProfile;
    if (renderFn) {
      try { await renderFn(canvas, profile); } catch(e) { console.warn('[onboarding] render error', e); }
    }
  }

  // Build a portrait profile for a given appearance object (used for save-select cards)
  function buildPreviewProfileFromAppearance(appearance, equippedCosmetics, appliedDyes, gearInventory = null) {
    const prev = _state;
    const previewCosmetics = Array.isArray(equippedCosmetics) ? equippedCosmetics.filter(id => id !== FIVE_BLOSSOM_CROWN_ID) : []; // Keeps source metadata unchanged and rejects a stale unequipped crown.
    const wornHat = gearInventory?.clothing?.hat; // Only the currently equipped physical reward belongs on the save-select portrait.
    if (wornHat?.prizeCosmeticId === FIVE_BLOSSOM_CROWN_ID || wornHat?.cosmeticId === FIVE_BLOSSOM_CROWN_ID) previewCosmetics.push(FIVE_BLOSSOM_CROWN_ID);
    _state = { appearance: appearance || {}, equippedCosmetics: previewCosmetics, appliedDyes: appliedDyes || {}, previewGearInventory: gearInventory };
    try { return buildPreviewProfile(); }
    finally { _state = prev; }
  }

  // ── Save Select Screen ─────────────────────────────────────────────────
  // Same controls as game.js's in-game Settings pane "Local Save Folder"
  // row (see docs/js/local-save-folder.js), surfaced here too so a
  // completely fresh browser profile can pull characters/worlds back in
  // from a previously-chosen folder before ever reaching a character to
  // play — the in-game settings pane can't help with that since it only
  // exists once you're already past this screen.
  function _localSaveFolderSectionHtml() {
    const lsf = window.LocalSaveFolder;
    if (!lsf) return '';
    const status = lsf.getStatus();
    if (!status.supported) {
      return `<div class="sl-section sl-local-save-section">
        <div class="sl-section-label">Local Save Folder</div>
        <div class="sl-local-save-row"><span class="sl-local-save-status">Not supported in this browser (Chrome/Edge only).</span></div>
      </div>`;
    }
    let statusText;
    if (status.state === 'ready') {
      const when = status.lastSyncedAt ? new Date(status.lastSyncedAt).toLocaleTimeString() : 'never';
      statusText = `Saving to "${esc(status.folderName)}" — last synced ${when}.`;
    } else if (status.state === 'needs-permission') {
      statusText = `Folder "${esc(status.folderName)}" needs permission again this session.`;
    } else if (status.state === 'error') {
      statusText = 'Error: ' + esc(status.lastError || 'unknown');
    } else {
      statusText = 'No folder chosen yet.';
    }
    const buttons = [
      (status.state === 'not-configured' || status.state === 'error')
        ? `<button type="button" id="slLocalSaveChoose" class="sl-local-save-btn">Choose Folder</button>` : '',
      status.folderName ? `<button type="button" id="slLocalSaveChange" class="sl-local-save-btn">Change Folder</button>` : '',
      status.state === 'needs-permission' ? `<button type="button" id="slLocalSaveReconnect" class="sl-local-save-btn">Reconnect</button>` : '',
      status.state === 'ready' ? `<button type="button" id="slLocalSaveLoad" class="sl-local-save-btn">Load From Folder</button>` : '',
    ].join('');
    return `<div class="sl-section sl-local-save-section">
      <div class="sl-section-label">Local Save Folder</div>
      <div class="sl-local-save-row"><span class="sl-local-save-status">${statusText}</span>${buttons}</div>
    </div>`;
  }

  // ── Database Source (window.LocalDBOverrides) ──────────────────────────
  // Lets a locally-edited database (attack-values.json / loot-pools.json /
  // shop-stock.json, saved from their respective docs/tools/ editors — see
  // docs/js/local-db-overrides.js) be tested in-game before it's ever
  // committed to the repo. "Repo" is the default and only real behavior
  // change; "Local overrides" only actually swaps in a database that has a
  // saved override, so leaving it on Local with nothing saved yet behaves
  // identically to Repo.
  function _dbSourceSectionHtml() {
    const ldb = window.LocalDBOverrides;
    if (!ldb) return '';
    const mode = ldb.getSourceMode();
    const rows = ldb.listStatuses().map(s => {
      const statusTxt = s.hasOverride
        ? `override saved ${esc(new Date(s.savedAt).toLocaleString())}`
        : 'no local override';
      const clearBtn = s.hasOverride
        ? `<button type="button" class="sl-local-save-btn" data-dbsrc-clear="${esc(s.id)}">Clear</button>` : '';
      return `<div class="sl-dbsrc-row"><span class="sl-dbsrc-name">${esc(s.label)}</span><span class="sl-local-save-status">${statusTxt}</span>${clearBtn}</div>`;
    }).join('');
    return `<details class="sl-dev-details">
      <summary>🛠 Dev: Database Source <span class="sl-char-ref">— edited via docs/tools, test here before committing</span></summary>
      <div class="sl-local-save-row">
        <label class="sl-dbsrc-toggle"><input type="radio" name="sl-dbsrc-mode" value="repo"${mode === 'repo' ? ' checked' : ''}> Repo (committed)</label>
        <label class="sl-dbsrc-toggle"><input type="radio" name="sl-dbsrc-mode" value="local"${mode === 'local' ? ' checked' : ''}> Local overrides</label>
      </div>
      ${rows}
    </details>`;
  }

  // Numbered progress strip shown at the top of every save-select step —
  // the whole point of splitting this into steps is that the player always
  // knows where they are in Source → Character → World, so this renders on
  // all three.
  function _stepIndicatorHtml(step) {
    const steps = [
      { key: 'source',    label: 'Save Source' },
      { key: 'character', label: 'Character' },
      { key: 'world',     label: 'World' },
    ];
    const idx = steps.findIndex(s => s.key === step);
    return `<div class="sl-steps">${steps.map((s, i) => `
      <div class="sl-step${i === idx ? ' sl-step-active' : ''}${i < idx ? ' sl-step-done' : ''}">
        <span class="sl-step-num">${i + 1}</span><span class="sl-step-label">${esc(s.label)}</span>
      </div>`).join('<div class="sl-step-sep"></div>')}</div>`;
  }

  function buildSaveSelectHTML() {
    if (_saveFlowStep === 'character') return buildCharacterStepHTML();
    if (_saveFlowStep === 'world')     return buildWorldStepHTML();
    return buildSaveSourceStepHTML();
  }

  // ── Step 1: where do this session's saves come from ──────────────────
  // Resolved before character/world even render, since restoring from Cloud
  // or a Local Folder replaces the whole character/world list those later
  // steps read from (both restore actions end in a page reload, re-entering
  // here with the restored data now living in "This Browser").
  function buildSaveSourceStepHTML() {
    const meta        = _saveMeta || makeSaveMeta();
    const chars       = meta.characters || [];
    const resumeChar  = chars.find(c => c.id === _selCharId) || null;
    const resumeWorlds = resumeChar ? worldsForCharacter(meta, resumeChar.id) : [];
    const resumeWorld  = (_selWorldId && _selWorldId !== 'new') ? resumeWorlds.find(w => w.id === _selWorldId) : null;

    const resumeHtml = (resumeChar && resumeWorld) ? `
      <div class="sl-section sl-resume-section">
        <button class="ob-start-btn sl-resume-btn" id="slQuickResume" type="button">▶ Resume — ${esc(resumeChar.nickname || 'Farmer')} on ${esc(resumeWorld.label || 'Hobunji Hollow')}</button>
      </div>` : '';

    return `<div class="ob-card sl-card">
      <div class="ob-title">🌿 Hobunji Hollow</div>
      ${_stepIndicatorHtml('source')}
      ${resumeHtml}
      <div class="sl-section">
        <div class="sl-section-label">This Browser</div>
        <div style="padding:4px 4px 8px;line-height:1.45;color:var(--ob-muted,#aeb9bd);">${
          chars.length ? `${chars.length} farmer${chars.length === 1 ? '' : 's'} saved in this browser.` : `No farmers saved in this browser yet.`
        }</div>
        <a href="tools/preview-map/index.html" class="ob-tab" id="slOpenPreviewMap"
          style="display:inline-flex;align-items:center;margin:2px 4px 6px;text-decoration:none;min-height:44px;">
          🧪 Explore tiny preview map
        </a>
      </div>
      ${_localSaveFolderSectionHtml()}
      ${_dbSourceSectionHtml()}
      <div class="sl-footer">
        ${window.CoopJoinButton?.label() ? `<button class="ob-tab ob-back-tab" id="slJoinFriend" type="button">${esc(window.CoopJoinButton.label())}</button>` : '<span></span>'}
        <button class="ob-start-btn" id="slSourceContinue" type="button">Choose Your Farmer →</button>
      </div>
    </div>`;
  }

  // ── Step 2: character ─────────────────────────────────────────────────
  function buildCharacterStepHTML() {
    const meta  = _saveMeta || makeSaveMeta();
    const chars = (meta.characters || []).filter(c => !c.coopHostOnly); // The host's people are only there to name them.

    const charCardsHtml = chars.map(c => `
      <button class="sl-char-card${c.id === _selCharId ? ' sl-selected' : ''}" data-sl-char="${esc(c.id)}" type="button">
        <div class="sl-char-portrait-wrap">
          <canvas class="sl-portrait-canvas" data-char-id="${esc(c.id)}" width="80" height="80"></canvas>
        </div>
        <div class="sl-char-name">${esc(c.nickname || 'Farmer')}</div>
        <div class="sl-char-meta">${esc(specLabel(c.appearance?.speciesId))} · ${c.appearance?.gender === 'female' ? '♀' : '♂'}</div>
      </button>`
    ).join('');

    const newCharHtml = `<button class="sl-char-card sl-new-card" id="slNewChar" type="button">
      <div class="sl-new-plus">＋</div>
      <div class="sl-char-name">New Farmer</div>
    </button>`;

    return `<div class="ob-card sl-card">
      <div class="ob-title">🌿 Hobunji Hollow</div>
      ${_stepIndicatorHtml('character')}
      <div class="sl-section">
        <div class="sl-section-label">Choose Your Farmer</div>
        <div class="sl-char-grid">${charCardsHtml}${newCharHtml}</div>
      </div>
      <div class="sl-footer">
        <button class="ob-tab ob-back-tab" id="slBackToSource" type="button">← Back</button>
        <span style="display:flex;gap:8px;align-items:center;">
          ${_selCharId ? `<button class="sl-delete-btn" id="slDeleteChar" type="button">🗑 Delete</button>` : ''}
          <button class="ob-start-btn" id="slCharNext" type="button"${_selCharId ? '' : ' disabled'}>Choose Your World →</button>
        </span>
      </div>
    </div>`;
  }

  // ── Step 3: world ──────────────────────────────────────────────────────
  function buildWorldStepHTML() {
    const meta    = _saveMeta || makeSaveMeta();
    const chars   = meta.characters || [];
    const selChar = chars.find(c => c.id === _selCharId) || null;
    if (!selChar) {
      // Next is disabled on the character step without a selection, so this
      // shouldn't normally happen — fall back rather than render a broken card.
      _saveFlowStep = 'character';
      return buildCharacterStepHTML();
    }
    const worlds   = worldsForCharacter(meta, selChar.id);
    const selWorld = (_selWorldId && _selWorldId !== 'new') ? worlds.find(w => w.id === _selWorldId) : null;

    let worldSectionHtml;
    {
      const worldCardsHtml = worlds.map(w => {
        const owner = isWorldOwner(w, selChar.id);
        const role = window.FarmMembership.roleOf(w, selChar.id); // Labels the actual resident/visitor status.
        const actionBtn = owner
          ? `<button class="sl-world-action sl-world-delete" data-sl-world-delete="${esc(w.id)}" type="button" title="Delete world">🗑</button>`
          : `<button class="sl-world-action sl-world-leave" data-sl-world-leave="${esc(w.id)}" type="button" title="Leave world">↩</button>`;
        return `
        <div class="sl-world-card-wrap">
          <button class="sl-world-card${w.id === _selWorldId ? ' sl-selected' : ''}" data-sl-world="${esc(w.id)}" type="button">
            <div class="sl-world-icon">🌿</div>
            <div class="sl-world-info">
              <div class="sl-world-name">${esc(w.label || 'Hobunji Hollow')}${owner ? '' : ` <span class="sl-world-role">(${role === 'farmhand' ? 'Farmhand' : 'Visitor'})</span>`}</div>
              <div class="sl-world-meta">Day ${w.lastDay ?? 1} · ${esc(w.lastSeason ?? '—')}</div>
              <div class="sl-world-date">${relDate(w.lastPlayed)}</div>
            </div>
          </button>
          ${actionBtn}
        </div>`;
      }).join('');

      const newWorldSelected = _selWorldId === 'new' || worlds.length === 0;
      if (newWorldSelected && !_newWorldName) _newWorldName = window.FarmWorldSettings.randomName();
      const newWorldHtml = `
        <div class="sl-world-card-wrap">
          <div class="sl-world-card${newWorldSelected ? ' sl-selected' : ''}" id="slNewWorld" role="button" tabindex="0">
            <div class="sl-world-icon">＋</div>
            <div class="sl-world-info">
              <div class="sl-world-name">New World</div>
              ${newWorldSelected
                ? `<input type="text" id="slNewWorldName" class="sl-world-name-input" aria-label="Farm name" placeholder="Farm name" value="${esc(_newWorldName)}" maxlength="40" />`
                : `<div class="sl-world-meta">Fresh start</div>`}
            </div>
          </div>
        </div>`;

      worldSectionHtml = `
        <div class="sl-section">
          <div class="sl-section-label">Choose Your World <span class="sl-char-ref">— ${esc(selChar.nickname || 'Farmer')}</span></div>
          <div class="sl-world-grid">${worldCardsHtml}${window.HobunjiCoopGuest?.online ? '' : newWorldHtml}</div>
        </div>`;

      // Join as a visitor; the owner may explicitly accept a resident from
      // the Farm tab after that character has visited.
      const joinable = otherLocalWorlds(meta, selChar.id);
      if (joinable.length) {
        const joinCardsHtml = joinable.map(w => {
          const owner = chars.find(c => c.id === w.ownerCharacterId);
          return `
          <div class="sl-world-card-wrap">
            <button class="sl-world-card sl-world-joinable" data-sl-world-join="${esc(w.id)}" type="button">
              <div class="sl-world-icon">🌿</div>
              <div class="sl-world-info">
                <div class="sl-world-name">${esc(w.label || 'Hobunji Hollow')}</div>
                <div class="sl-world-meta">${esc(owner?.nickname || 'Unknown')}'s farm · Day ${w.lastDay ?? 1}</div>
                <div class="sl-world-date">${relDate(w.lastPlayed)}</div>
              </div>
              <div class="sl-world-join-badge">＋ Join</div>
            </button>
          </div>`;
        }).join('');
        worldSectionHtml += `
        <div class="sl-section">
          <div class="sl-section-label">Join a Local World <span class="sl-char-ref">— visit first; the owner can accept you as a farmhand</span></div>
          <div class="sl-world-grid">${joinCardsHtml}</div>
        </div>`;
      }
    }

    const canPlay = _selWorldId === 'new' || selWorld || worlds.length === 0;
    const playLabel = (!selWorld && _selWorldId !== 'new' && worlds.length === 0) ? '🌱 Start New World' : '▶ Play';

    return `<div class="ob-card sl-card">
      <div class="ob-title">🌿 Hobunji Hollow</div>
      ${_stepIndicatorHtml('world')}
      ${worldSectionHtml}
      ${(_selWorldId === 'new' || worlds.length === 0) ? buildFarmCreationSettingsHTML() : ''}
      <div class="sl-footer">
        <button class="ob-tab ob-back-tab" id="slBackToCharacter" type="button">← Back</button>
        <button class="ob-start-btn" id="slPlay" type="button"${canPlay ? '' : ' disabled'}>${playLabel}</button>
      </div>
    </div>`;
  }

  function farmPresetDescriptionHTML(preset) {
    const split = preset.description.indexOf('. '); // Separate the activity summary from its complementary playstyle paragraph.
    const activities = split < 0 ? preset.description : preset.description.slice(0,split+1); // Larger highlighted activity text.
    const playstyle = split < 0 ? '' : preset.description.slice(split+2); // Softer secondary playstyle text stays readable on mobile.
    return `<span class="sl-farm-activities">${esc(activities)}</span>${playstyle ? `<span class="sl-farm-playstyle">${esc(playstyle)}</span>` : ''}`;
  }

  function buildFarmCreationSettingsHTML() {
    return `<div class="sl-section" style="display:grid;gap:10px">
      <div class="sl-section-label">Farm buildings</div>
      ${window.FarmWorldSettings.colorSelect('stone', _newFarmSettings.stone, 'slFarmStone')}
      ${window.FarmWorldSettings.colorSelect('wood', _newFarmSettings.wood, 'slFarmWood')}
      ${window.FarmWorldSettings.colorSelect('log', _newFarmSettings.log, 'slFarmLog')}
      <label>Starting farm specialization <select id="slFarmSpecialization">${Object.entries(window.FARM_SPECIALIZATIONS_CONFIG.specializations).map(([key, value]) => `<option value="${key}"${key === _newFarmSettings.specialization ? ' selected' : ''}>${value.label}</option>`).join('')}</select></label>
      <div id="slFarmSpecializationDescription" aria-live="polite">${farmPresetDescriptionHTML(window.FARM_SPECIALIZATIONS_CONFIG.specializations[_newFarmSettings.specialization])}</div>
      <div id="slFarmSpecializationSupplies" class="sl-farm-supplies">${window.FARM_SPECIALIZATIONS_CONFIG.specializations[_newFarmSettings.specialization].starterDescription}</div>
      <button id="slFarmRerollName" class="sl-world-action" type="button">Randomize farm name</button>
    </div>`;
  }

  function _renderSaveSelectPortraits() {
    if (!_el || !_saveMeta || !_cosmetics) return;
    (_saveMeta.characters || []).forEach(char => {
      try {
        const canvas = Array.from(_el.querySelectorAll('[data-char-id]')).find(node => node.dataset.charId === char.id);
        if (!canvas) return;
        const profile = buildPreviewProfileFromAppearance(char.appearance, char.equippedCosmetics, char.appliedDyes, char.gearInventory);
        if (!profile) return;
        const renderFn = window.renderPortraitProfile || window.renderProfile;
        const renderCard = window.HobunjiSaveSelectPortraits?.render || renderFn; // Prepare saved gear before invoking the shared portrait compositor.
        if (renderCard) Promise.resolve(renderCard(canvas, profile)).catch(error => console.warn('[save-select] portrait render failed', error));
      } catch (_) { /* One damaged portrait must never block the remaining save cards. */ }
    });
  }

  // ── Step 1 listeners: save source ─────────────────────────────────────
  function attachSaveSourceListeners() {
    if (!_el) return;

    _el.querySelector('#slQuickResume')?.addEventListener('click', _playSaveSelect);

    _el.querySelector('#slJoinFriend')?.addEventListener('click', event => window.CoopJoinButton.open(event.currentTarget));

    _el.querySelector('#slSourceContinue')?.addEventListener('click', () => {
      _saveFlowStep = 'character';
      rerenderSaveSelect();
    });

    // Local Save Folder controls — see _localSaveFolderSectionHtml above and
    // docs/js/local-save-folder.js for the actual folder/IndexedDB/File
    // System Access API work.
    const lsf = window.LocalSaveFolder;
    if (lsf) {
      _el.querySelector('#slLocalSaveChoose')?.addEventListener('click', () => lsf.chooseFolder());
      _el.querySelector('#slLocalSaveChange')?.addEventListener('click', () => lsf.changeFolder());
      _el.querySelector('#slLocalSaveReconnect')?.addEventListener('click', () => lsf.reconnect());
      _el.querySelector('#slLocalSaveLoad')?.addEventListener('click', async () => {
        if (!confirm('Load characters and worlds from your local folder? This overwrites your current browser save and reloads the page.')) return;
        const result = await lsf.loadFromFolder();
        alert(result.message);
        if (result.ok) location.reload();
      });
    }

    // Database Source controls — see _dbSourceSectionHtml above and
    // docs/js/local-db-overrides.js. Changing the mode takes effect on the
    // NEXT load (game.js/combat-config-loader.js only read it at boot), so a
    // reload is needed to actually see it in-game.
    const ldb = window.LocalDBOverrides;
    if (ldb) {
      _el.querySelectorAll('input[name="sl-dbsrc-mode"]').forEach(radio => radio.addEventListener('change', () => {
        ldb.setSourceMode(radio.value);
        rerenderSaveSelect();
      }));
      _el.querySelectorAll('[data-dbsrc-clear]').forEach(btn => btn.addEventListener('click', () => {
        ldb.clearOverride(btn.dataset.dbsrcClear);
        rerenderSaveSelect();
      }));
    }
  }

  // ── Step 2 listeners: character ───────────────────────────────────────
  function attachCharacterListeners() {
    if (!_el) return;

    _el.querySelectorAll('[data-sl-char]').forEach(btn => btn.addEventListener('click', () => {
      const newId = btn.dataset.slChar;
      if (_selCharId !== newId) { _selCharId = newId; _selWorldId = null; _newWorldName = ''; }
      rerenderSaveSelect();
    }));

    const newCharBtn = _el.querySelector('#slNewChar');
    if (newCharBtn) newCharBtn.addEventListener('click', () => {
      _state     = makeDefaultState('mao-ao', 'male');
      _activeTab = 'appearance';
      _colorAIdx = 0;
      _colorBIdx = 0;
      _flowStep  = 'char-create';
      rerender();
      ensureCosmetics().then(() => schedulePreviewRender());
    });

    const deleteBtn = _el.querySelector('#slDeleteChar');
    if (deleteBtn) deleteBtn.addEventListener('click', () => {
      if (!_selCharId || !_saveMeta) return;
      if ((_saveMeta.worlds || []).some(world => world.ownerCharacterId !== _selCharId && (world.members?.[_selCharId] || window.FarmMembership.grantFor(world, _selCharId)) && !canLeaveHousehold(world, _selCharId))) {
        alert('Resolve this character’s households or engagements in other worlds before deleting them.'); return;
      }
      if (!confirm('Delete this character and all worlds they own? This cannot be undone.')) return;
      _saveMeta.characters = (_saveMeta.characters || []).filter(c => c.id !== _selCharId);
      window.CoopKeptFarmers?.forget(_selCharId);
      // Worlds this character owns are deleted outright; worlds where they were
      // only a farmhand keep going for the owner, minus this character's membership.
      _saveMeta.worlds     = (_saveMeta.worlds || []).filter(w => w.ownerCharacterId !== _selCharId);
      _saveMeta.worlds.forEach(w => {
        removeFarmhand(w, _selCharId);
        if (w.members) delete w.members[_selCharId];
      });
      saveSaveMeta(_saveMeta);
      _selCharId  = _saveMeta.characters[0]?.id ?? null;
      _selWorldId = null;
      if (!_saveMeta.characters.length) {
        _state = makeDefaultState('mao-ao', 'male');
        _activeTab = 'appearance'; _colorAIdx = 0; _colorBIdx = 0;
        _flowStep = 'char-create';
        rerender();
        ensureCosmetics().then(() => schedulePreviewRender());
      } else {
        rerenderSaveSelect();
      }
    });

    _el.querySelector('#slBackToSource')?.addEventListener('click', () => {
      _saveFlowStep = 'source';
      rerenderSaveSelect();
    });

    _el.querySelector('#slCharNext')?.addEventListener('click', () => {
      if (!_selCharId) return;
      _saveFlowStep = 'world';
      rerenderSaveSelect();
    });
  }

  function canLeaveHousehold(world, characterId) {
    try {
      const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
      return window.FarmMembership.canLeave(world, characterId, layout);
    } catch { return false; } // If the layout cannot be read, do not orphan a home.
  }

  // ── Step 3 listeners: world ────────────────────────────────────────────
  function attachWorldListeners() {
    if (!_el) return;

    _el.querySelectorAll('[data-sl-world]').forEach(btn => btn.addEventListener('click', () => {
      _selWorldId = btn.dataset.slWorld;
      _newWorldName = '';
      rerenderSaveSelect();
    }));

    _el.querySelectorAll('[data-sl-world-delete]').forEach(btn => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!_saveMeta) return;
      const worldId = btn.dataset.slWorldDelete;
      const world = (_saveMeta.worlds || []).find(w => w.id === worldId);
      if (!world) return;
      if (!confirm(`Delete "${world.label || 'Hobunji Hollow'}"? This cannot be undone.`)) return;
      _saveMeta.worlds = (_saveMeta.worlds || []).filter(w => w.id !== worldId);
      saveSaveMeta(_saveMeta);
      if (_selWorldId === worldId) _selWorldId = null;
      rerenderSaveSelect();
    }));

    // Non-owners leave rather than delete a world. Preserve established
    // households until their residence and family can be explicitly resolved.
    _el.querySelectorAll('[data-sl-world-leave]').forEach(btn => btn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (!_saveMeta || !_selCharId) return;
      const worldId = btn.dataset.slWorldLeave;
      const world = (_saveMeta.worlds || []).find(w => w.id === worldId);
      if (!world) return;
      if (!canLeaveHousehold(world, _selCharId)) { alert('Resolve your household or engagement before leaving this world.'); return; }
      if (!confirm(`Leave "${world.label || 'Hobunji Hollow'}"? This removes this character’s progress in this world. You may rejoin later as a visitor.`)) return;
      removeFarmhand(world, _selCharId);
      if (world.members) delete world.members[_selCharId];
      saveSaveMeta(_saveMeta);
      if (_selWorldId === worldId) _selWorldId = null;
      rerenderSaveSelect();
    }));

    _el.querySelectorAll('[data-sl-world-join]').forEach(btn => btn.addEventListener('click', () => {
      if (!_saveMeta || !_selCharId) return;
      const worldId = btn.dataset.slWorldJoin;
      // Join against a detached candidate so a failed browser write cannot create a phantom visitor card.
      const candidate = JSON.parse(JSON.stringify(_saveMeta));
      const world = (candidate.worlds || []).find(w => w.id === worldId);
      if (!world) return;
      window.FarmMembership.joinVisitor(world, _selCharId, makeDefaultMemberState); // Visiting never creates a farmhand grant or cabin.
      if (!saveSaveMeta(candidate)) {
        alert('Could not save your visit. Free up browser save space or check your save folder, then try Join again.');
        return;
      }
      _saveMeta = candidate;
      _selWorldId = worldId;
      rerenderSaveSelect();
    }));

    const newWorldBtn = _el.querySelector('#slNewWorld');
    if (newWorldBtn) {
      const selectNewWorld = () => { _selWorldId = 'new'; rerenderSaveSelect(); };
      newWorldBtn.addEventListener('click', selectNewWorld);
      newWorldBtn.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectNewWorld(); }
      });
    }

    [['slFarmStone', 'stone'], ['slFarmWood', 'wood'], ['slFarmLog', 'log'], ['slFarmSpecialization', 'specialization']].forEach(([id, key]) => {
      _el.querySelector('#' + id)?.addEventListener('change', event => {
        _newFarmSettings[key] = event.target.value;
        const description = _el.querySelector('#slFarmSpecializationDescription'); // Draft description follows the selected starter package.
        const preset = window.FARM_SPECIALIZATIONS_CONFIG.specializations[_newFarmSettings.specialization]; // Shared activities/playstyle and supply copy for the selected facility.
        const supplies = _el.querySelector('#slFarmSpecializationSupplies'); // Keep starting equipment visible alongside the playstyle description.
        if (description) description.innerHTML = farmPresetDescriptionHTML(preset);
        if (supplies) supplies.textContent = preset.starterDescription;
      });
    });
    _el.querySelector('#slFarmRerollName')?.addEventListener('click', () => { _newWorldName = window.FarmWorldSettings.randomName(); const input = _el.querySelector('#slNewWorldName'); if (input) input.value = _newWorldName; });
    const newWorldNameInput = _el.querySelector('#slNewWorldName');
    if (newWorldNameInput) {
      newWorldNameInput.addEventListener('input', () => { _newWorldName = newWorldNameInput.value; });
      newWorldNameInput.addEventListener('click', (e) => e.stopPropagation());
      newWorldNameInput.addEventListener('keydown', (e) => {
        e.stopPropagation();
        if (e.key === 'Enter') { e.preventDefault(); _playSaveSelect(); }
      });
      newWorldNameInput.focus();
    }

    _el.querySelector('#slBackToCharacter')?.addEventListener('click', () => {
      _saveFlowStep = 'character';
      rerenderSaveSelect();
    });

    const playBtn = _el.querySelector('#slPlay');
    if (playBtn) playBtn.addEventListener('click', _playSaveSelect);
  }

  function rerenderSaveSelect() {
    if (!_el) return;
    if (!_saveFlowStep) _saveFlowStep = 'source';
    _el.innerHTML = buildSaveSelectHTML();
    if (_saveFlowStep === 'character')      attachCharacterListeners();
    else if (_saveFlowStep === 'world')     attachWorldListeners();
    else                                    attachSaveSourceListeners();
    if (_cosmetics) {
      _renderSaveSelectPortraits();
    } else {
      ensureCosmetics().then(cos => { if (cos) _renderSaveSelectPortraits(); });
    }
  }

  function _showSaveSelect() {
    _flowStep = 'save-select';
    if (!_saveFlowStep) _saveFlowStep = 'source';
    rerenderSaveSelect();
  }

  function _playSaveSelect() {
    if (!_selCharId || !_saveMeta) return;
    const candidate = JSON.parse(JSON.stringify(_saveMeta)); // A rejected Play must retain the menu's last saved membership and new-world draft.
    const char = (candidate.characters || []).find(c => c.id === _selCharId);
    if (!char) return;
    if (!char.playerId) char.playerId = genPlayerId();     // migrate pre-existing characters
    if (!char.stats)    char.stats    = makeDefaultStats();

    const worlds = worldsForCharacter(candidate, char.id);
    let world, isNewWorld;
    if (_selWorldId === 'new' || (!_selWorldId && worlds.length === 0)) {
      world = makeDefaultWorld(char.id);
      world.label = _newWorldName.trim().slice(0, 40) || window.FarmWorldSettings.randomName();
      candidate.worlds.push(world);
      isNewWorld = true;
    } else {
      world = worlds.find(w => w.id === _selWorldId);
      if (!world) return;
      world.lastPlayed = Date.now();
      isNewWorld = false;
    }
    if (world.vacantCabins?.length) {
      try {
        const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
        window.FarmMembership.reconcileCabinDemolitions(world,layout);
      } catch (_) {} // Physical removal receipts can safely be retried; never infer demolition from a missing layout.
    }
    const memberState = ensureWorldMember(world, char.id);
    const calendar = world.calendar; // Settle all expired dates in the same saved play handoff, before any new session can court their NPCs.
    if (Number.isFinite(calendar?.day) && Number.isFinite(calendar?.time01)) {
      const now = calendar.day * 24 + 6 + calendar.time01 * 24; // CalendarSystem's 06:00-based absolute clock.
      window.FarmMembership.stageInactiveDates(world, char.id, now);
      window.FarmMembership.settleExpiredDate(memberState.romanceState, now);
    }
    // A successful Play, not choosing the character or Join, ends a missing
    // report. Its reunion and spouse exclusivity share the same atomic save.
    const savedHour = Number.isFinite(calendar?.day) && Number.isFinite(calendar?.time01) ? calendar.day * 24 + 6 + calendar.time01 * 24 : NaN;
    window.FarmMembership.returnMissing(world,char.id,savedHour);
    if (memberState.displacedHousehold && window.FarmMembership.roleOf(world,char.id) === 'farmhand') {
      try {
        const layout = JSON.parse(localStorage.getItem(window.FarmMembership.farmLayoutKey(world.id)) || 'null');
        window.FarmMembership.rehouseDisplaced(world,char.id,layout,savedHour);
      } catch (_) {} // Unavailable physical layout leaves the family safely in town.
    }
    char.lastPlayed = Date.now();
    ensureCharacterStarterFlute(char); // Persist the flute before constructing the live player snapshot; no dependency on Gear UI opening.
    if (!saveSaveMeta(candidate)) {
      alert('Could not save this session. Free up browser save space or check your save folder, then try Play again.');
      return;
    }
    _saveMeta = candidate;
    if (isNewWorld) _newWorldName = '';

    const playerData = {
      nickname:          char.nickname || 'Farmer',
      appearance:        { ...(char.appearance || {}) },
      equippedCosmetics: [...(char.equippedCosmetics || [])],
      appliedDyes:       { ...(char.appliedDyes || {}) },
      gearInventory:     { ...(char.gearInventory  || makeDefaultGear()) },
      combatLoadout:     { ...(char.combatLoadout  || {}) },
      instrumentPatternLoadout: { ...(char.instrumentPatternLoadout || {}) }, // Restore character-owned pattern slots just like combat weapon loadouts.
      learnedPickingPatterns: [...(char.learnedPickingPatterns || [])], // Picking patterns learned in the world (js/howl-stone.js).
      abilityProgression: { ...(char.abilityProgression || {}) },
      combatTechniqueUnlocks: [...(char.combatTechniqueUnlocks || [])],
      equipmentSlots:    { ...(char.equipmentSlots || {}) },
      activeTool:        char.activeTool || null,
      skillLevels:       { ...(memberState.skillLevels || {}) },
      skillExperience:   { ...(memberState.skillExperience || {}) },
      perkRanks:         { ...(char.perkRanks || {}) },
      perkPlan:          char.perkPlan || null, // Ordered character build, independent of the world's earned points.
      stats:             { ...char.stats },
      // Character-scoped personal livestock collection (companions) — travels
      // with the character between worlds, unlike farm livestock which
      // belongs to the world. Empty/missing is backfilled with the starter
      // dabinggi-hound lazily in game.js, same as gearInventory.whistles.
      stable:            (char.stable || []).map(s => ({ ...s })),
      activeCompanionId: char.activeCompanionId ?? null,
      activeMountId:     char.activeMountId ?? null,
      activeShoulderPetId: char.activeShoulderPetId ?? null,
      playerId:          char.playerId,
      characterId:       char.id,
      worldId:           world.id,
      worldLabel:        world.label,
      worldOwnerCharacterId: world.ownerCharacterId,
      isWorldOwner:      isWorldOwner(world, char.id),
      membershipRole:    window.FarmMembership.roleOf(world, char.id), // Role is independent of farmwork permission flags.
      residence:         memberState.residence || null,
      displacedMarriage: !!memberState.displacedHousehold?.spouse,
      farmhandReunion: memberState.departure?.reunion || null,
      farmhandPermissions: getFarmhandPermissions(world, char.id),
      nonGearInventory:  { ...(memberState.nonGearInventory || {}) },
      packClothing:      [...(memberState.packClothing || [])],
      packRecent:        [...(memberState.packRecent || [])],
      npcRelationships:  { ...(memberState.npcRelationships || {}) },
      npcFavorRescaleApplied: !!memberState.npcFavorRescaleApplied,
      questProgress:     { ...(memberState.questProgress || {}) },
      alcoholBottleSwigs: { ...(memberState.alcoholBottleSwigs || {}) },
      npcAlcoholState: { ...(memberState.npcAlcoholState || {}) },
      npcWardrobeState: { ...(memberState.npcWardrobeState || {}) },
      jailSentence: memberState.jailSentence || null, // World-member custody deadline.
      festivals:         { ...(memberState.festivals || {}) },
      npcDiscoveredGiftTraits: { ...(memberState.npcDiscoveredGiftTraits || {}) },
      alchemyKnownEffects: { ...(memberState.alchemyKnownEffects || {}) },
      alchemyKnownRecipes: [...(memberState.alchemyKnownRecipes || [])],
      alchemyFavoriteRecipes: Array.isArray(memberState.alchemyFavoriteRecipes) ? [...memberState.alchemyFavoriteRecipes] : [],
      alchemyPotionBatches: memberState.alchemyPotionBatches || { version: 1, stacks: {} }, // Restore counted recipes in a world member's potion stacks.
      alchemyActiveEffects: [...(memberState.alchemyActiveEffects || [])],
      alchemyReagentState: { ...(memberState.alchemyReagentState || {}) },
      knownFurnitureBlueprints: [...(memberState.knownFurnitureBlueprints || [])],
      cookingState:      { ...(memberState.cookingState || {}) },
      rootledootState: memberState.rootledootState || null,
      animalHides:       memberState.animalHides || { version: 1, pack: {} }, // Pass saved per-hide genetics from the world member into game.js restore.
      // These were being saved by game.js's saveMemberWorldData() but never
      // actually read back out here — every one of them silently reset on
      // a real browser close+reopen (a fresh page load re-runs this whole
      // flow from saved meta) despite surviving fine within one continuous
      // session, since nothing here re-derives them from anywhere else.
      wildBerryState:    { ...(memberState.wildBerryState || {}) },
      zoneTreasureState: { ...(memberState.zoneTreasureState || {}) },
      wildernessChunkState: { ...(memberState.wildernessChunkState || {}) },
      felledTreeState:   { ...(memberState.felledTreeState || {}) },
      minedRockState:    { ...(memberState.minedRockState || {}) },
      wildernessCampfireState: memberState.wildernessCampfireState || null,
      townMineState:     memberState.townMineState || null,
      doorstepVisitState: { ...(memberState.doorstepVisitState || {}) },
      romanceState:      memberState.romanceState || null,
      npcFarmPlotState:  memberState.npcFarmPlotState || null, // Includes this member's work points, wages and farm-work history.
      lastPosition:      memberState.lastPosition || null,
      isNewWorld,
    };
    saveProfile(playerData);
    window.__hobunjiPlayerProfile = playerData;

    _el.classList.add('ob-fade-out');
    setTimeout(removeOnboardingOverlay, 420);
    document.dispatchEvent(new CustomEvent('hobunjiPlayerReady', { detail: playerData }));
  }

  // ── HTML renderers ────────────────────────────────────────────────────
  function renderAppearanceBody() {
    const ap        = _state.appearance;
    const specData  = creatorSpeciesData(ap.speciesId);
    const gData     = creatorGenderData(ap.speciesId, ap.gender);
    const activeSpecies = String(ap.speciesId || '').trim().toLowerCase().replace(/_/g, '-'); // Keeps the selected species button accurate for old saved spellings in the grooming preview.
    const activeGender = /^(female|f)$/i.test(String(ap.gender || '')) ? 'female' : 'male'; // Mirrors the creator's gender resolution for saved abbreviated values.
    const colorOpts = gData?.colorOptions || [];

    const speciesBtns = Object.entries(SPECIES_DATA).map(([sid, sd]) =>
      `<button class="ob-sel-btn${activeSpecies === sid ? ' ob-active' : ''}" data-ob-species="${esc(sid)}">${esc(sd.label)}</button>`
    ).join('');

    const availGenders = specData?.genders || ['male'];
    const genderBtns = ['male', 'female'].map(g => {
      const avail = availGenders.includes(g);
      return `<button class="ob-sel-btn${activeGender === g ? ' ob-active' : ''}${!avail ? ' ob-disabled' : ''}"
                       data-ob-gender="${g}"${!avail ? ' disabled' : ''}>${g === 'male' ? 'Male' : 'Female'}</button>`;
    }).join('');

    let slotsHtml = '';
    for (const slotDef of (gData?.slots || [])) {
      const cur  = ap.cosmetics[slotDef.slot] || '';
      const opts = slotDef.options.map(o =>
        `<option value="${esc(o.id || '')}"${cur === (o.id || '') ? ' selected' : ''}>${esc(o.label)}</option>`
      ).join('');
      slotsHtml += `<div class="ob-row">
        <label class="ob-row-label">${esc(slotDef.label)}</label>
        <select class="ob-select" data-ob-slot="${slotDef.slot}">${opts}</select>
      </div>`;
    }

    const swatchRow = (opts, selIdx, attr) => opts.map((o, i) =>
      `<button class="ob-swatch${i === selIdx ? ' ob-active' : ''}" ${attr}="${i}"
               style="${swatchStyle(o.h, o.s, o.v, ap.speciesId)}" title="${esc(`${i + 1}. ${o.label}`)}"
               aria-label="${esc(`${i + 1}. ${o.label}`)}"><span>${i + 1}</span></button>`
    ).join('');

    return `
      <div class="ob-col ob-col-left">
        <canvas id="ob-portrait-canvas" class="ob-portrait" width="200" height="200"></canvas>
        <div class="ob-preview-hint">Live preview</div>
      </div>
      <div class="ob-col ob-col-right">
        ${_creatorSession?.hideName ? '<div hidden>' : ''}<div class="ob-section-label">${_creatorSession ? 'Name' : 'Farmer name'}</div>
        <input class="ob-input" id="ob-nickname" type="text" maxlength="32"
               value="${esc(_state.nickname || '')}" placeholder="Your name…"
               autocomplete="off" spellcheck="false" />${_creatorSession?.hideName ? '</div>' : ''}

        <div class="ob-section-label" style="margin-top:12px;">Species</div>
        <div class="ob-group">${speciesBtns}</div>

        <div class="ob-section-label" style="margin-top:10px;">Gender</div>
        <div class="ob-group">${genderBtns}</div>

        <div class="ob-section-label" style="margin-top:10px;">Cosmetics</div>
        <div class="ob-cosmetics">${slotsHtml || '<div class="ob-muted">None available.</div>'}</div>

        <div id="ob-eyes" style="margin-top:10px;"></div>

        <div class="ob-section-label" style="margin-top:10px;">Primary Color</div>
        <div class="ob-swatches">${swatchRow(colorOpts, _colorAIdx, 'data-ob-a')}</div>
        <div class="ob-section-label" style="margin-top:8px;">Secondary Color</div>
        <div class="ob-swatches">${swatchRow(colorOpts, _colorBIdx, 'data-ob-b')}</div>
        ${hasEyepatchColor(ap.speciesId) ? `<div class="ob-section-label" style="margin-top:8px;">Eyepatch Color</div>
        <div class="ob-swatches">${eyepatchColorOptions().map((color, i) =>
          `<button type="button" class="ob-swatch${color.hex.toLowerCase() === String(ap.bodyColors?.C?.hex || '').toLowerCase() ? ' ob-active' : ''}" data-ob-c="${i}" style="background:${esc(color.hex)}" title="${esc(color.label)}" aria-label="${esc(color.label)}"><span>${i + 1}</span></button>`
        ).join('')}</div>` : ''}
      </div>`;
  }

  function renderCollectionsBody() {
    const catalog   = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [];
    const equipped  = _state.equippedCosmetics.map(id => window.canonicalRiverlandKasaId?.(id) || id); // The Collections selector shows old purchases under Riverland Kasa.
    const ap        = _state.appearance;

    let slotsHtml = '';
    for (const slot of CLOTHING_SLOTS) {
      const byCategory  = catalog.filter(i => i.category === slot.category && starterClothingAllowed(i, ap));
      const equippedId  = catalog.find(i => i.category === slot.category && !i.smithOnly && equipped.includes(i.id))?.id ?? null;
      // Deduplicate by label+material, prefer species/gender match
      const deduped = new Map();
      for (const item of byCategory) {
        const key  = `${item.label}::${item.material || ''}`;
        const prev = deduped.get(key);
        if (!prev) { deduped.set(key, item); continue; }
        const score = x => (x.species === ap.speciesId ? 2 : 0) + (x.gender === ap.gender ? 1 : 0);
        if (score(item) > score(prev) || item.id === equippedId) deduped.set(key, item);
      }
      const items = [...deduped.values()];
      const opts  = [
        `<option value="">${slot.category === 'pants' && window.PantsGarmentRenderer?.allowsDefaultPants?.(ap.speciesId, ap.gender) ? 'Default (Cream Basic Pants)' : 'None'}</option>`,
        ...items.map(i => `<option value="${esc(i.id)}"${i.id === equippedId ? ' selected' : ''}>${esc(i.label)}</option>`),
      ].join('');
      slotsHtml += `<div class="ob-row">
        <label class="ob-row-label">${esc(slot.label)}</label>
        <select class="ob-select ob-equip-sel" data-ob-equip-cat="${slot.category}"${!items.length ? ' disabled' : ''}>${opts}</select>
      </div>`;
    }

    const dyes = starterClothDyes();
    const dyeA = selectedClothDye('A');
    const dyeB = selectedClothDye('B');
    const pantsDye = selectedClothDye('PANTS'); // Separate swatches keep trouser dye independent of the upper garments.
    const dyeSwatchRow = (selected, attr) => dyes.map(d =>
      `<button class="ob-swatch${d.id === selected?.id ? ' ob-active' : ''}" ${attr}="${esc(d.id)}"
               style="background:${esc(d.hex)}" title="${esc(d.label)}"></button>`
    ).join('');
    return `
      <div class="ob-col ob-col-left">
        <canvas id="ob-portrait-canvas" class="ob-portrait" width="200" height="200"></canvas>
        <div class="ob-preview-hint">Live preview</div>
      </div>
      <div class="ob-col ob-col-right">
        <div class="ob-section-label">Clothing &amp; Equipment</div>
        <div class="ob-cosmetics">
          ${slotsHtml || '<div class="ob-muted">No items in shop catalog.</div>'}
        </div>
        <div class="ob-section-label" style="margin-top:10px;">Primary Dye</div>
        <div class="ob-swatches">${dyeSwatchRow(dyeA, 'data-ob-cloth-dye-a')}</div>
        <div class="ob-section-label" style="margin-top:8px;">Secondary Dye</div>
        <div class="ob-swatches">${dyeSwatchRow(dyeB, 'data-ob-cloth-dye-b')}</div>
        ${window.PantsGarmentRenderer?.canWearPants?.(ap.speciesId, ap.gender) ? `<div class="ob-section-label" style="margin-top:8px;">Pants Dye</div><div class="ob-swatches">${dyeSwatchRow(pantsDye, 'data-ob-pants-dye')}</div>` : ''}
        <div class="ob-muted" style="font-size:10px;margin-top:6px;">Rugged Poncho, Fine Poncho and Fine Hood use both dyes. Draped Pants use Pants Dye and Secondary Dye. Default pants stay Cream. Dusty shades are free; brighter/darker variants unlock later.</div>
      </div>`;
  }

  function renderOverlay() {
    const hasExistingChars = !_creatorSession && _saveMeta && (_saveMeta.characters || []).length > 0;
    const body = _activeTab === 'appearance' ? renderAppearanceBody() : renderCollectionsBody();
    return `<div class="ob-card${_creatorSession ? ' ob-creator-session' : ''}">
      <div class="ob-title">${_creatorSession ? esc(_creatorSession.title) : '🌿 Create Your Farmer'}</div>
      ${_creatorSession?.subtitle ? `<div class="ob-muted" style="margin:-4px 0 8px;">${esc(_creatorSession.subtitle)}</div>` : ''}
      <div class="ob-tabs">
        ${hasExistingChars ? `<button class="ob-tab ob-back-tab" id="ob-back-btn" type="button">← Back</button>` : ''}
        <button class="ob-tab${_activeTab === 'appearance'   ? ' ob-active' : ''}" data-ob-tab="appearance">✨ Appearance</button>
        <button class="ob-tab${_activeTab === 'collections'  ? ' ob-active' : ''}" data-ob-tab="collections">🧺 Collections</button>
      </div>
      <div class="ob-two-col">${body}</div>
      <div class="ob-footer">
        <span class="ob-footer-hint">${_creatorSession ? esc(_creatorSession.hint || '') : 'Saved automatically — you can change this later.'}</span>
        ${_creatorSession?.cosmeticsOnly ? '<button class="ob-sel-btn" id="ob-cancel-btn" data-ctrl-cancel>Cancel</button>' : ''}
        <button class="ob-start-btn" id="ob-start-btn">${_creatorSession ? esc(_creatorSession.confirmLabel) : '🌱 Start Farming'}</button>
      </div>
    </div>`;
  }

  function rerender() {
    if (!_el) return;
    if (_flowStep === 'save-select') { rerenderSaveSelect(); return; }
    _el.innerHTML = renderOverlay();
    if (_creatorSession?.cosmeticsOnly) {
      _el.querySelectorAll('[data-ob-species], [data-ob-gender]').forEach(button => { button.disabled = true; });
      _el.querySelector('[data-ob-tab="collections"]')?.remove();
    }
    attachListeners();
    schedulePreviewRender();
  }

  // ── Event binding ─────────────────────────────────────────────────────
  function attachListeners() {
    if (!_el) return;

    const backBtn = _el.querySelector('#ob-back-btn');
    if (backBtn) backBtn.addEventListener('click', () => {
      _flowStep = 'save-select';
      rerender();
    });

    _el.querySelectorAll('[data-ob-tab]').forEach(btn => btn.addEventListener('click', () => {
      if (_creatorSession?.cosmeticsOnly && btn.dataset.obTab !== 'appearance') return;
      _activeTab = btn.dataset.obTab;
      rerender();
    }));

    _el.querySelectorAll('[data-ob-species]').forEach(btn => btn.addEventListener('click', () => {
      if (_creatorSession?.cosmeticsOnly) return;
      const sid   = btn.dataset.obSpecies;
      const spec  = SPECIES_DATA[sid];
      if (!spec) return;
      const newG  = spec.genders.includes(_state.appearance.gender) ? _state.appearance.gender : spec.genders[0];
      const gData = spec[newG];
      const opts  = gData?.colorOptions || [];
      const base  = opts[0] || { h: 0, s: -0.70, v: -0.30 };
      delete _state.appearance.eyeLook; // Eye shapes and their ranges belong to one species and gender.
      _state.appearance.speciesId = sid;
      _state.appearance.gender    = newG;
      _state.appearance.cosmetics = { ...(gData?.defaultCosmetics || {}) }; // Keep the mandatory eyepatch selected when changing species or gender.
      _state.appearance.bodyColors = {
        A: { h: base.h, s: base.s, v: base.v },
        B: { h: base.h, s: base.s, v: base.v },
        C: initialBodyColorC(_state.appearance.speciesId, base),
      };
      _colorAIdx = 0; _colorBIdx = 0;
      rerender();
    }));

    _el.querySelectorAll('[data-ob-gender]').forEach(btn => btn.addEventListener('click', () => {
      if (_creatorSession?.cosmeticsOnly) return;
      if (btn.disabled) return;
      const g = btn.dataset.obGender;
      const gData = SPECIES_DATA[_state.appearance.speciesId]?.[g];
      const opts  = gData?.colorOptions || [];
      const base  = opts[0] || { h: 0, s: -0.70, v: -0.30 };
      delete _state.appearance.eyeLook;
      _state.appearance.gender    = g;
      _state.appearance.cosmetics = { ...(gData?.defaultCosmetics || {}) }; // Keep the mandatory eyepatch selected when changing species or gender.
      _state.appearance.bodyColors = {
        A: { h: base.h, s: base.s, v: base.v },
        B: { h: base.h, s: base.s, v: base.v },
        C: initialBodyColorC(_state.appearance.speciesId, base),
      };
      _colorAIdx = 0; _colorBIdx = 0;
      rerender();
    }));

    _el.querySelectorAll('[data-ob-slot]').forEach(sel => sel.addEventListener('change', () => {
      const slot = sel.dataset.obSlot;
      const val  = sel.value || undefined;
      if (val) { _state.appearance.cosmetics[slot] = val; }
      else     { _state.appearance.cosmetics[slot] = null; } // Explicit None must clear the slot instead of re-enabling randomized defaults.
      schedulePreviewRender();
    }));

    window.HobunjiCustomEyesControls?.mount(_el.querySelector('#ob-eyes'), {
      flipped: window.PNGPlaneAvatar?.getPortraitsFlipped?.() ?? true,
      focusPreview: () => window.hobunjiOnboardingCharacterCreationRedesign?.focusEyePreview?.(),
      speciesId: _state.appearance.speciesId, gender: _state.appearance.gender,
      getLook: () => _state.appearance.eyeLook,
      setLook: look => { if (look) _state.appearance.eyeLook = look; else delete _state.appearance.eyeLook; schedulePreviewRender(); },
    });

    _el.querySelectorAll('[data-ob-a]').forEach(btn => btn.addEventListener('click', () => {
      const i    = parseInt(btn.dataset.obA);
      const opts = currentGenderData()?.colorOptions || [];
      if (!opts[i]) return;
      _colorAIdx = i;
      const c = opts[i];
      _state.appearance.bodyColors.A = { h: c.h, s: c.s, v: c.v };
      if (!hasEyepatchColor(_state.appearance.speciesId)) _state.appearance.bodyColors.C = deriveCFromA(c);
      _el.querySelectorAll('[data-ob-a]').forEach((b, bi) => b.classList.toggle('ob-active', bi === i));
      schedulePreviewRender();
    }));

    _el.querySelectorAll('[data-ob-b]').forEach(btn => btn.addEventListener('click', () => {
      const i    = parseInt(btn.dataset.obB);
      const opts = currentGenderData()?.colorOptions || [];
      if (!opts[i]) return;
      _colorBIdx = i;
      const c = opts[i];
      _state.appearance.bodyColors.B = { h: c.h, s: c.s, v: c.v };
      _el.querySelectorAll('[data-ob-b]').forEach((b, bi) => b.classList.toggle('ob-active', bi === i));
      schedulePreviewRender();
    }));

    _el.querySelectorAll('[data-ob-c]').forEach(btn => btn.addEventListener('click', () => {
      if (!hasEyepatchColor(_state.appearance.speciesId)) return;
      const color = eyepatchColorOptions()[Number(btn.dataset.obC)]; // Persist the exact selected hex in Body C.
      if (!color) return;
      _state.appearance.bodyColors.C = { ...color };
      _el.querySelectorAll('[data-ob-c]').forEach(b => b.classList.toggle('ob-active', b === btn));
      schedulePreviewRender();
    }));

    _el.querySelectorAll('.ob-equip-sel').forEach(sel => sel.addEventListener('change', () => {
      const cat     = sel.dataset.obEquipCat;
      const val     = sel.value;
      const catalog = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [];
      _state.equippedCosmetics = _state.equippedCosmetics.filter(id => {
        const item = catalog.find(i => i.id === id);
        return item?.category !== cat;
      });
      if (val && starterClothingAllowed(catalog.find(i => i.id === val))) _state.equippedCosmetics.push(val);
      if (cat === 'pants' && !val) {
        _pantsDyeId = null;
        const cream = selectedClothDye('PANTS'); // Keep the live swatch aligned with the fallback without replacing the randomizer's select elements.
        _el.querySelectorAll('[data-ob-pants-dye]').forEach(btn => btn.classList.toggle('ob-active', btn.dataset.obPantsDye === cream?.id));
      }
      schedulePreviewRender();
    }));

    _el.querySelectorAll('[data-ob-cloth-dye-a]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.obClothDyeA;
      if (!starterClothDyes().some(d => d.id === id)) return;
      _clothDyeAId = id;
      rerender();
    }));

    _el.querySelectorAll('[data-ob-cloth-dye-b]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.obClothDyeB;
      if (!starterClothDyes().some(d => d.id === id)) return;
      _clothDyeBId = id;
      rerender();
    }));

    _el.querySelectorAll('[data-ob-pants-dye]').forEach(btn => btn.addEventListener('click', () => {
      const id = btn.dataset.obPantsDye;
      if (!starterClothDyes().some(d => d.id === id)) return;
      _pantsDyeId = id;
      // Dyeing the visible fallback makes it an explicitly selected starter garment.
      if (!window.PantsGarmentRenderer?.garmentForCosmetics(_state.equippedCosmetics) && window.PantsGarmentRenderer?.canWearPants(_state.appearance.speciesId, _state.appearance.gender)) {
        _state.equippedCosmetics.push('pants_basic');
      }
      rerender();
    }));

    const nicknameEl = _el.querySelector('#ob-nickname');
    if (nicknameEl) nicknameEl.addEventListener('input', () => { _state.nickname = nicknameEl.value; });

    _el.querySelector('#ob-cancel-btn')?.addEventListener('click', cancelCreator);
    const startBtn = _el.querySelector('#ob-start-btn');
    if (startBtn) startBtn.addEventListener('click', _complete);
  }

  // ── Completion ────────────────────────────────────────────────────────
  function _complete() {
    if (_creatorSession) { _completeCreatorSession(); return; }
    const playerData = {
      nickname:          (_state.nickname || '').trim() || 'Farmer',
      appearance:        { ..._state.appearance, cosmetics: { ..._state.appearance.cosmetics }, bodyColors: { ..._state.appearance.bodyColors } },
      equippedCosmetics: starterEquippedCosmetics(),
      appliedDyes:       { ..._state.appliedDyes },
    };

    // Register new character + world in save meta
    if (_saveMeta) {
      const charId = uid('char');
      const newChar = {
        id:               charId,
        playerId:         genPlayerId(),
        nickname:         playerData.nickname,
        appearance:       playerData.appearance,
        equippedCosmetics: playerData.equippedCosmetics,
        appliedDyes:      playerData.appliedDyes,
        gearInventory:    (() => {
          const gear    = makeDefaultGear();
          const catalog = window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [];
          // Clothing is dyed from the Collections tab's own dye picker, not
          // the character's body-color swatches (see selectedClothDye) — the
          // two used to be conflated, so newly-equipped clothing always came
          // out tinted to match skin/fur color instead of a real choice.
          const dyeA   = selectedClothDye('A');
          const dyeB   = selectedClothDye('B');
          const colorA = dyeA ? { ...dyeA.color, hex: dyeA.hex, dyeId: dyeA.id, label: dyeA.label } : { h: 0, s: -0.70, v: -0.30, label: 'Default' };
          const colorB = dyeB ? { ...dyeB.color, hex: dyeB.hex, dyeId: dyeB.id, label: dyeB.label } : colorA;
          const pantsDye = selectedClothDye('PANTS'); // The saved garment matches the creator's independent primary dye.
          const pantsColor = pantsDye ? { ...pantsDye.color, hex: pantsDye.hex, dyeId: pantsDye.id, label: pantsDye.label } : { hex: '#FFF0CC', dyeId: 'dye:CLOTH:cream', label: 'Cream' };
          for (const slot of ['hat', 'hood', 'pauldron', 'torso', 'overwear', 'pants']) {
            const catItem = catalog.find(i => i.category === slot && !i.smithOnly && playerData.equippedCosmetics.includes(i.id));
            if (catItem) gear.clothing[slot] = makeClothingItem(catItem, slot === 'pants' ? pantsColor : colorA, colorB);
          }
          return gear;
        })(),
        equipmentSlots:  { // Assign the owned starter kit before saving or emitting player-ready.
          hoe: 'hoe_nativeCopper',
          shovel: 'pickshovel_nativeCopper',
          axe: 'hatchet_nativeCopper',
          pick: 'pickshovel_nativeCopper',
          harpoon: 'fishingspear_nativeCopper',
          weapon: 'hatchet_nativeCopper', // Fallback; the creator's preview weapon selection may replace this.
          // Leave ranged unassigned here; game boot grants and equips the existing starter Crossbow.
          instrument: 'flute',
        },
        instrumentPatternLoadout: {}, // This character starts with independent instrument slots, filled lazily from legacy/default patterns.
        combatTechniqueUnlocks: [],
        perkRanks:        {},
        perkPlan:         {},
        stats:            makeDefaultStats(),
        stable:           [],   // backfilled with the starter dabinggi-hound lazily in game.js
        activeCompanionId: null,
        activeMountId:     null,
        activeShoulderPetId: null,
        createdAt:        Date.now(),
        lastPlayed:       Date.now(),
      };
      const newWorld = makeDefaultWorld(charId);
      const memberState = newWorld.members[charId];
      _saveMeta.characters.push(newChar);
      _saveMeta.worlds.push(newWorld);
      saveSaveMeta(_saveMeta);
      playerData.characterId    = charId;
      playerData.playerId       = newChar.playerId;
      playerData.worldId        = newWorld.id;
      playerData.worldLabel     = newWorld.label;
      playerData.worldOwnerCharacterId = newWorld.ownerCharacterId;
      playerData.isWorldOwner   = true;
      playerData.membershipRole = 'owner';
      playerData.residence = memberState.residence;
      playerData.farmhandPermissions = getFarmhandPermissions(newWorld, charId);
      playerData.gearInventory  = newChar.gearInventory;
      playerData.equipmentSlots = { ...newChar.equipmentSlots }; // Carry all starter equipment assignments into the just-created live player.
      playerData.instrumentPatternLoadout = { ...newChar.instrumentPatternLoadout }; // Match returning-character load state before the player-ready event.
      playerData.combatTechniqueUnlocks = [...(newChar.combatTechniqueUnlocks || [])];
      playerData.skillLevels    = { ...memberState.skillLevels };
      playerData.skillExperience = { ...memberState.skillExperience };
      playerData.perkRanks       = {};
      playerData.perkPlan        = {};
      playerData.stats          = newChar.stats;
      playerData.stable         = newChar.stable;
      playerData.activeCompanionId = newChar.activeCompanionId;
      playerData.activeMountId = newChar.activeMountId;
      playerData.activeShoulderPetId = newChar.activeShoulderPetId;
      playerData.nonGearInventory = { ...memberState.nonGearInventory };
      playerData.packClothing   = [...memberState.packClothing];
      playerData.packRecent     = [...(memberState.packRecent || [])];
      playerData.npcRelationships = { ...memberState.npcRelationships };
      playerData.npcFavorRescaleApplied = !!memberState.npcFavorRescaleApplied;
      playerData.questProgress  = { ...memberState.questProgress };
      playerData.alcoholBottleSwigs = { ...(memberState.alcoholBottleSwigs || {}) };
      playerData.npcAlcoholState = { ...(memberState.npcAlcoholState || {}) };
      playerData.npcWardrobeState = { ...(memberState.npcWardrobeState || {}) };
      playerData.jailSentence = memberState.jailSentence || null;
      playerData.festivals = { ...(memberState.festivals || {}) };
      playerData.npcDiscoveredGiftTraits = { ...(memberState.npcDiscoveredGiftTraits || {}) };
      playerData.alchemyKnownEffects = { ...(memberState.alchemyKnownEffects || {}) };
      playerData.alchemyKnownRecipes = [...(memberState.alchemyKnownRecipes || [])];
      playerData.alchemyFavoriteRecipes = Array.isArray(memberState.alchemyFavoriteRecipes) ? [...memberState.alchemyFavoriteRecipes] : [];
      playerData.alchemyPotionBatches = memberState.alchemyPotionBatches || { version: 1, stacks: {} }; // Preserve ingredient provenance when creating/switching worlds.
      playerData.alchemyActiveEffects = [...(memberState.alchemyActiveEffects || [])];
      playerData.alchemyReagentState = { ...(memberState.alchemyReagentState || {}) };
      playerData.knownFurnitureBlueprints = [...(memberState.knownFurnitureBlueprints || [])];
      playerData.cookingState = { ...(memberState.cookingState || {}) };
      playerData.rootledootState = memberState.rootledootState || null;
      playerData.animalHides = memberState.animalHides || { version: 1, pack: {} }; // New characters use the same saved-hide payload shape.
      // Same fields as the returning-player branch above, for consistency —
      // memberState here is always freshly empty (a brand-new world/member),
      // so these are no-ops today, but keep the two branches' playerData
      // shape identical rather than leaving these undefined on this path.
      playerData.wildBerryState = { ...(memberState.wildBerryState || {}) };
      playerData.zoneTreasureState = { ...(memberState.zoneTreasureState || {}) };
      playerData.wildernessChunkState = { ...(memberState.wildernessChunkState || {}) };
      playerData.felledTreeState = { ...(memberState.felledTreeState || {}) };
      playerData.minedRockState = { ...(memberState.minedRockState || {}) };
      playerData.wildernessCampfireState = memberState.wildernessCampfireState || null;
      playerData.townMineState = memberState.townMineState || null;
      playerData.doorstepVisitState = { ...(memberState.doorstepVisitState || {}) };
      playerData.romanceState = memberState.romanceState || null;
      playerData.npcFarmPlotState = memberState.npcFarmPlotState || null;
      playerData.lastPosition = memberState.lastPosition || null;
      playerData.isNewWorld     = true;
    }

    saveProfile(playerData);
    window.__hobunjiPlayerProfile = playerData;

    if (_el) {
      _el.classList.add('ob-fade-out');
      setTimeout(removeOnboardingOverlay, 420);
    }

    document.dispatchEvent(new CustomEvent('hobunjiPlayerReady', { detail: playerData }));
  }

  // Lightweight fallback name/genotype for livestock saved before naming and
  // genetics existed. The real generation logic (random fur/plate colors,
  // sell value, breeding) lives in game.js's fuller livestock genetics
  // module — this only needs to produce *a* valid shape so old saves load.
  function defaultLivestockName(kind) {
    return kind === 'uumkaoii' ? "Uumkao'ii" : (kind ? kind[0].toUpperCase() + kind.slice(1) : 'Livestock');
  }
  function makeDefaultGenotype(kind) {
    if (kind === 'uumkaoii') {
      return {
        base: { color: '#8a6d4b', copies: 2, inheritance: 'dominant' },
        shell: { color: '#4b6d5f', copies: 2, inheritance: 'dominant', enabled: true },
      };
    }
    return {};
  }

  // Brings save data created before the character/world data split up to the
  // current schema: hidden player ids + stats on characters, and
  // ownerCharacterId/farmhands/members on worlds.
  function migrateSaveMeta(meta) {
    (meta.characters || []).forEach(c => {
      if (!c.playerId) c.playerId = genPlayerId();
      if (!c.stats)    c.stats    = makeDefaultStats();
      if (!c.stable)   c.stable   = []; // backfilled with the starter dabinggi-hound lazily in game.js
      if (c.activeCompanionId === undefined) c.activeCompanionId = null;
      if (c.activeMountId === undefined) c.activeMountId = null;
      if (c.activeShoulderPetId === undefined) c.activeShoulderPetId = null;
      if (!Array.isArray(c.combatTechniqueUnlocks)) c.combatTechniqueUnlocks = [];
      delete c.npcFavor; // moved to world.members[charId].npcRelationships
    });
    (meta.worlds || []).forEach(w => {
      if (!w.ownerCharacterId && w.characterId) w.ownerCharacterId = w.characterId;
      delete w.characterId;
      delete w.packInventory; // dead stub field, superseded by per-member nonGearInventory
      if (!w.farmhands) w.farmhands = [];
      if (!w.members)   w.members   = {};
      if (Object.values(w.members).some(member => member?.doorstepVisitState?.done?.newcomers_introduced)) w.newcomersIntroduced = true;
      if (!w.livestock) w.livestock = [];
      if (!w.breedingPairs) w.breedingPairs = [];
      if (!w.storage)   w.storage   = {};
      if (!Array.isArray(w.wagonBlueprints)) {
        // Preserve legacy lessons from the farm's existing owner/residents and upgrades already installed.
        // New farms start with an empty ledger; a later visitor/farmhand cannot import character knowledge.
        const residents = new Set([w.ownerCharacterId, ...w.farmhands.map(grant => grant.characterId)]);
        const legacy = (meta.characters || []).filter(char => residents.has(char.id))
          .flatMap(char => Array.isArray(char.wagonBlueprints) ? char.wagonBlueprints : []);
        const installed = (Array.isArray(w.wagons) ? w.wagons : [])
          .flatMap(wagon => Array.isArray(wagon?.upgrades) ? wagon.upgrades : []);
        w.wagonBlueprints = [...new Set([...legacy, ...installed].filter(id => typeof id === 'string'))];
      }
      w.farmhands.forEach(f => { f.permissions = { ...makeDefaultFarmhandPermissions(), ...f.permissions }; });
      w.livestock.forEach(entry => {
        if (!entry.name) entry.name = defaultLivestockName(entry.kind);
        if (!entry.genotype) entry.genotype = makeDefaultGenotype(entry.kind);
      });
      // Breeding pairs used to store flat parentAId/parentBId (always
      // world-livestock ids); wrap old entries as source-tagged refs so a
      // parent can now also point into a character's personal stable.
      w.breedingPairs.forEach(pair => {
        if (pair.parentA && pair.parentB) return; // already migrated
        if (pair.parentAId) pair.parentA = { source: 'world', id: pair.parentAId };
        if (pair.parentBId) pair.parentB = { source: 'world', id: pair.parentBId };
        delete pair.parentAId;
        delete pair.parentBId;
      });
    });

    // Migrate every legacy character before save-select can add memberships
    // or create empty owner records. Existing world-scoped fields win.
    for (const char of meta.characters || []) {
      if (!char.skillLevels && !char.skillExperience) continue;
      for (const world of meta.worlds || []) {
        const previous = world.members?.[char.id]; // Old farmhand grants may predate member records too.
        if (!previous && world.ownerCharacterId !== char.id && !world.farmhands.some(f => f.characterId === char.id)) continue;
        const member = previous || ensureWorldMember(world, char.id);
        if (!previous || !Object.hasOwn(member, 'skillLevels')) member.skillLevels = { ...(char.skillLevels || {}) };
        if (!previous || !Object.hasOwn(member, 'skillExperience')) member.skillExperience = { ...(char.skillExperience || {}) };
      }
      delete char.skillLevels;
      delete char.skillExperience;
    }
    for (const world of meta.worlds || []) {
      if (world.ownerCharacterId) {
        ensureWorldMember(world, world.ownerCharacterId);
        window.FarmMembership.ensureResidence(world, world.ownerCharacterId, makeDefaultMemberState);
      }
      for (const grant of world.farmhands) window.FarmMembership.ensureResidence(world, grant.characterId, makeDefaultMemberState);
    }
    return meta;
  }

  // ── Public API ────────────────────────────────────────────────────────
  function init(options) {
    // Cutscene Director "Preview in game": index.html's boot handoff script
    // (runs before game.js) already synthesized window.__hobunjiPlayerProfile
    // for this session, so the save-select/character-creation overlay would
    // just be unnecessary UI sitting on top of the preview — skip it.
    if (window.__hobunjiCutscenePreview || window.__hobunjiPrecreatorArena) return;

    // Re-renders the save-select screen's Local Save Folder row whenever its
    // status changes (e.g. a folder picker resolving, or the periodic
    // auto-sync ticking) — subscribed once here rather than inside the
    // per-step attach*Listeners functions (which rerun on every
    // rerenderSaveSelect and would otherwise stack a fresh subscription
    // each time).
    window.LocalSaveFolder?.onChange(() => { if (_flowStep === 'save-select') rerenderSaveSelect(); });
    let existingEmptyMeta = null; // Preserve world-only/empty metadata instead of replacing its unrelated fields during creation.
    if (!options?.resetProfile) {
      // New multi-save system: show save select if any characters exist
      let raw;
      try { raw = localStorage.getItem(SAVE_META_KEY); }
      catch (error) {
        window.FolderSaveOnboarding?.showStartupFailure?.('Browser save could not be read: ' + String(error?.message || error));
        return;
      }
      const inspected = inspectSaveSelection(raw, id => localStorage.getItem('hobunji_farm_layout_v3:' + id));
      if (inspected.damaged.length) { showDamagedSaveSelection(inspected); return; }
      const meta = raw == null ? null : inspected.meta;
      existingEmptyMeta = meta;
      if (meta && (meta.characters.length || meta.worlds.length)) {
        try { migrateSaveMeta(meta); }
        catch (error) {
          inspected.rootInvalid = true;
          inspected.damaged.push({ kind: 'Save metadata', label: 'Browser save', reason: 'Migration failed: ' + String(error?.message || error) });
          showDamagedSaveSelection(inspected);
          return;
        }
        _saveMeta   = meta;
        if (window.HobunjiCoopGuest?.online) { // Joined somebody else's world: every own farmer may visit it, and there is nothing else to choose.
          for (const c of meta.characters) for (const w of meta.worlds) if (!c.coopHostOnly && window.FarmMembership.roleOf(w, c.id) === 'none') window.FarmMembership.joinVisitor(w, c.id, makeDefaultMemberState);
          _saveFlowStep = 'character';
        }
        // Auto-select: most recently played character + their most recent world
        const sortedChars = (meta.characters || []).filter(c => !c.coopHostOnly).sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
        _selCharId  = sortedChars[0]?.id ?? null;
        _selWorldId = null;
        if (_selCharId) {
          const charWorlds = worldsForCharacter(meta, _selCharId)
            .sort((a, b) => (b.lastPlayed ?? 0) - (a.lastPlayed ?? 0));
          if (charWorlds.length) _selWorldId = charWorlds[0].id;
        }
        _el = mountOnboardingOverlay();
        _showSaveSelect();
        // Dev Companion quick load / backup swap: re-enter the same save
        // without stopping at the save-select screen (js/quick-save.js).
        const autoPlay = window.HobunjiQuickSave?.takeAutoPlay?.();
        if (autoPlay && (meta.characters || []).some(c => c.id === autoPlay.characterId)
            && worldsForCharacter(meta, autoPlay.characterId).some(w => w.id === autoPlay.worldId)) {
          _selCharId = autoPlay.characterId;
          _selWorldId = autoPlay.worldId;
          _playSaveSelect();
        }
        return;
      }

      // Legacy migration: old single-profile key exists, no save meta yet
      let saved = null;
      if (raw == null) { // A present metadata save must never be replaced by legacy migration.
        try {
          const legacyRaw = localStorage.getItem(STORAGE_KEY);
          if (legacyRaw != null) {
            saved = JSON.parse(legacyRaw);
            if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('Invalid legacy profile');
            const legacy = inspectSaveSelection(JSON.stringify({ characters: [{ ...saved, id: 'legacy-profile' }], worlds: [] }));
            if (legacy.damaged.length) throw new Error(legacy.damaged[0].reason);
          }
        } catch (error) {
          inspected.rootInvalid = true;
          inspected.damaged.push({ kind: 'Legacy profile', label: 'Browser save', reason: String(error?.message || error) });
          showDamagedSaveSelection(inspected);
          return;
        }
      }
      if (saved) {
        _saveMeta = makeSaveMeta();
        const charId = uid('char');
        _saveMeta.characters.push({
          id:               charId,
          playerId:         genPlayerId(),
          nickname:         saved.nickname || 'Farmer',
          appearance:       saved.appearance || {},
          equippedCosmetics: saved.equippedCosmetics || [],
          appliedDyes:      saved.appliedDyes || {},
          gearInventory:    makeDefaultGear(),
          perkRanks:        saved.perkRanks || {},
          perkPlan:         saved.perkPlan || null,
          combatTechniqueUnlocks: Array.isArray(saved.combatTechniqueUnlocks) ? [...saved.combatTechniqueUnlocks] : [],
          stats:            makeDefaultStats(),
          createdAt:        Date.now(),
          lastPlayed:       Date.now(),
        });
        const newWorld = makeDefaultWorld(charId);
        Object.assign(newWorld.members[charId], {
          skillLevels: { ...(saved.skillLevels || {}) },
          skillExperience: { ...(saved.skillExperience || {}) },
        }); // Preserve any progression in the original single-profile save.
        _saveMeta.worlds.push(newWorld);
        saveSaveMeta(_saveMeta);
        _selCharId  = charId;
        _selWorldId = newWorld.id;
        _el = mountOnboardingOverlay();
        _showSaveSelect();
        return;
      }
    }

    // Fresh start: no saves — go straight to character creation
    _saveMeta  = existingEmptyMeta || makeSaveMeta();
    _flowStep  = 'char-create';
    _state     = makeDefaultState('mao-ao', 'male');
    _activeTab = 'appearance';
    _colorAIdx = 0;
    _colorBIdx = 0;

    _el = mountOnboardingOverlay();
    rerender();

    ensureCosmetics().then(() => schedulePreviewRender());
  }

  // ── In-game creator sessions ──────────────────────────────────────────
  // Reopens this same creator (species/subspecies, gender, every cosmetic
  // slot, body colors, Collections clothing + dyes, and the redesign/life
  // preview add-ons, which re-arm on the 'hobunji-creator-session' event)
  // for something other than a new save. The result goes to onComplete; no
  // save meta, world, or hobunjiPlayerReady is touched.
  //   openCreator({ title, subtitle, confirmLabel, hint, hideName,
  //                 speciesId, gender, child, onComplete(result) })
  // result: { nickname, appearance, equippedCosmetics, appliedDyes }
  function openCreator(options = {}) {
    if (_el || _creatorSession) return false;
    _creatorSession = {
      title: String(options.title || '✨ Create a Character'),
      subtitle: options.subtitle ? String(options.subtitle) : '',
      confirmLabel: String(options.confirmLabel || 'Done'),
      hint: options.hint != null ? String(options.hint) : '',
      hideName: options.hideName === true,
      child: options.child === true,
      mode: String(options.mode || 'custom'),
      cosmeticsOnly: options.cosmeticsOnly === true, // Grooming keeps character identity and equipped clothing fixed.
      onComplete: typeof options.onComplete === 'function' ? options.onComplete : null,
      onCancel: typeof options.onCancel === 'function' ? options.onCancel : null, // Lets in-game editors release their movement/pause ownership without applying edits.
    };
    _flowStep = 'char-create';
    _state = makeDefaultState(options.speciesId || 'mao-ao', options.gender || 'male');
    if (options.appearance) {
      const initialAppearance = JSON.parse(JSON.stringify(options.appearance)); // Old/imported appearances may omit cosmetic or color maps.
      _state.appearance = { ..._state.appearance, ...initialAppearance,
        cosmetics: { ...(initialAppearance.cosmetics || {}) },
        bodyColors: { ...(initialAppearance.bodyColors || options.resolvedProfile?.bodyColors || _state.appearance.bodyColors) },
      };
    }
    if (Array.isArray(options.equippedCosmetics)) _state.equippedCosmetics = [...options.equippedCosmetics];
    if (options.appliedDyes) _state.appliedDyes = JSON.parse(JSON.stringify(options.appliedDyes));
    if (_creatorSession.cosmeticsOnly && options.gearInventory) _state.previewGearInventory = options.gearInventory; // Grooming previews literal worn pants including their weave, without modifying the item.
    if (_creatorSession.cosmeticsOnly && options.resolvedProfile) {
      for (const { slot, options: choices = [] } of currentGenderData()?.slots || []) {
        // The saved choice wins (a hat hides hair in the rendered profile). Only slots never saved are frozen
        // from what is on screen, so editing one cosmetic cannot reroll untouched ones.
        let value = _state.appearance.cosmetics[slot];
        if (value === undefined) value = options.resolvedProfile[slot]?.id;
        _state.appearance.cosmetics[slot] = !value || value === 'none' ? null : creatorOptionId(choices, value) || value;
      }
    }
    ensureRequiredCreatorCosmetics(_state.appearance); // Restore or canonicalize required eyepatches after loading a saved or resolved appearance.
    _activeTab = 'appearance';
    const palette = currentGenderData()?.colorOptions || []; // Find active grooming swatches without replacing custom body colors.
    const colorIndex = key => palette.findIndex(color => ['h', 's', 'v'].every(component => color[component] === _state.appearance.bodyColors?.[key]?.[component])); // Custom colors remain unselected but preserved.
    _colorAIdx = options.appearance ? colorIndex('A') : 0;
    _colorBIdx = options.appearance ? colorIndex('B') : 0;
    _clothDyeAId = null;
    _clothDyeBId = null;
    _pantsDyeId = null;
    _el = mountOnboardingOverlay();
    _el.classList.add('ob-in-game-session');
    document.dispatchEvent(new CustomEvent('hobunji-creator-session', { detail: { phase: 'open', mode: _creatorSession.mode, child: _creatorSession.child } }));
    rerender();
    ensureCosmetics().then(() => schedulePreviewRender());
    return true;
  }

  function cancelCreator() {
    if (!_creatorSession) return false;
    const session = _creatorSession; // Cancel applies no appearance or other character mutations.
    _creatorSession = null;
    _flowStep = null;
    removeOnboardingOverlay();
    document.dispatchEvent(new CustomEvent('hobunji-creator-session', { detail: { phase: 'close', mode: session.mode } }));
    session.onCancel?.();
    return true;
  }

  function creatorSessionInfo() {
    return _creatorSession ? { mode: _creatorSession.mode, child: _creatorSession.child, cosmeticsOnly: _creatorSession.cosmeticsOnly } : null;
  }

  function _completeCreatorSession() {
    const session = _creatorSession;
    const dyeA = selectedClothDye('A');
    const dyeB = selectedClothDye('B') || dyeA;
    // NPC records carry clothing dyes as tint-slot → dye id (the same tint
    // namespace buildPreviewProfile previews them in).
    const clothDyes = dyeA ? { HAT: dyeA.id, HOOD: dyeA.id, MASK: dyeA.id, PAULDRON: dyeA.id, TORSO: dyeA.id, CLOTH: dyeA.id, HOOD_B: dyeB.id, MASK_B: dyeB.id, CLOTH_B: dyeB.id } : {};
    if (dyeA && window.ClothingDyeGroups) {
      for (const id of starterEquippedCosmetics()) {
        const group = window.ClothingDyeGroups.groupFor(id);
        if (group !== 'cloth') {
          const key = /mask/.test(id) ? 'MASK' : /bandolier/.test(id) ? 'TORSO' : 'HAT';
          const dye = window.ClothingDyeGroups.defaultFor(group);
          if (dye) clothDyes[key] = dye.id;
        }
      }
    }
    const pantsDye = selectedClothDye('PANTS'); // NPC/dream-child sessions persist the same selected pants dyes.
    if (pantsDye && window.PantsGarmentRenderer?.garmentForCosmetics(starterEquippedCosmetics())) {
      clothDyes.PANTS = pantsDye.id;
      clothDyes.PANTS_B = (dyeB || pantsDye).id;
    }
    const result = {
      nickname: (_state.nickname || '').trim(),
      appearance: { ..._state.appearance, cosmetics: { ..._state.appearance.cosmetics }, bodyColors: { ..._state.appearance.bodyColors } },
      equippedCosmetics: (_creatorSession?.cosmeticsOnly ? _state.equippedCosmetics : starterEquippedCosmetics()).map(id => window.canonicalRiverlandKasaId?.(id) || id),
      appliedDyes: { ...(_state.appliedDyes || {}), ...clothDyes },
    };
    _creatorSession = null;
    _flowStep = null;
    _el?.classList.add('ob-fade-out');
    setTimeout(removeOnboardingOverlay, 420);
    document.dispatchEvent(new CustomEvent('hobunji-creator-session', { detail: { phase: 'close', mode: session.mode } }));
    try { session.onComplete?.(result); } catch (error) { console.warn('[onboarding] creator session callback failed', error); }
  }

  function reset() {
    try { localStorage.removeItem(STORAGE_KEY); }   catch (_) {}
    try { localStorage.removeItem(SAVE_META_KEY); } catch (_) {}
    window.__hobunjiPlayerProfile = null;
    _saveMeta   = null;
    _selCharId  = null;
    _selWorldId = null;
    _flowStep   = null;
    _saveFlowStep = null;
  }

  window.HobunjiOnboarding = { init, reset, loadProfile, loadSaveMeta, openCreator, cancelCreator, creatorSessionInfo };
  window.HobunjiOnboarding.hasDamagedSaveSelection = () => _flowStep === 'save-damaged'; // Folder writer must not publish a read-only damaged-save session.
})();
