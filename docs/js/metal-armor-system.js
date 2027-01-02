// Smith-crafted metal armor lifecycle: recipe identity, Temper XP,
// physical outfit weight, verdigris/plating visuals, and smith treatments.
(() => {
  'use strict';

  if (window.MetalArmorSystem) return;

  const VERSION = 4;
  const CRAFT_ID_MARKER = '#smith:';
  const DEFAULT_CRAFT_BAR_COST = 3;
  const DEFAULT_CRAFT_LABOR_GOLD = 15;
  const HELM_BLUEPRINT_ID = 'replica_bzabag_helm'; // The prize and smith copies share a single cosmetic identity with separate cloth/metal layers.
  const HELM_WOOL_VARIANTS = Object.freeze({ light: Object.freeze({ key: 'lightWool', label: 'Light Wool', weightUnits: 0.60 }), heavy: Object.freeze({ key: 'puktukWool', label: 'Heavy Wool', weightUnits: 1.50 }) }); // Same material keys/weight multipliers used by ClothingWeavingSystem.
  const HELM_WOOL_COST = 2; // Both smith-crafted helmet variants need two units of their respective wool.
  const TREATMENT_BAR_COST = 1;
  const TREATMENT_LABOR_GOLD = 8;
  const TEMPER_XP_THRESHOLDS = Object.freeze([40, 90, 150, 220, 300]); // Mirrors ordinary tool/weapon Mastery pacing; Temper itself never changes combat stats.
  const MAX_TEMPER_XP = TEMPER_XP_THRESHOLDS.at(-1);
  const REFERENCE_STEEL_DENSITY_G_CM3 = 7.85;
  const STANDARD_WOOL_OVERWEAR_KG = 1.60; // Existing ordinary overwear is 4 weight units; a ~1.6 kg wool cloak makes one outfit-weight unit ~0.4 kg.
  const STANDARD_WOOL_OVERWEAR_UNITS = 4;
  const KG_PER_WEIGHT_UNIT = STANDARD_WOOL_OVERWEAR_KG / STANDARD_WOOL_OVERWEAR_UNITS;
  const OXIDATION_CACHE_STEP = 0.10; // Matches the tool/weapon metal cache granularity, so Temper uses the same visible verdigris progression cadence.
  const PORTRAIT_MARKER_KEY = '__hobunjiMetalArmor'; // Temporary bodyColors metadata for literal equipped metal articles; ordinary/non-metal clothing in the same slots never gets this marker.

  const DENSITY_G_CM3 = Object.freeze({
    nativeCopper: 8.94,
    lowTinBronze: 8.80,
    tinBronze: 8.70,
    highTinBronze: 8.55,
    arsenicalBronze: 8.65,
    leadedBronze: 8.90,
  });

  const METAL_VISUAL_FALLBACKS = Object.freeze({
    nativeCopper: Object.freeze({ label: 'Copper', hex: '#B87333', verdigrisHex: '#3FAF9F', tier: 1 }),
    lowTinBronze: Object.freeze({ label: 'Low-Tin Bronze', hex: '#B66A2E', verdigrisHex: '#4EAA86', tier: 2 }),
    tinBronze: Object.freeze({ label: 'Tin Bronze', hex: '#CD7F32', verdigrisHex: '#57B38B', tier: 3 }),
    highTinBronze: Object.freeze({ label: 'High-Tin Bronze', hex: '#BAA06A', verdigrisHex: '#78BFA5', tier: 4 }),
    arsenicalBronze: Object.freeze({ label: 'Arsenical Bronze', hex: '#B4A78E', verdigrisHex: '#8ABFB0', tier: 5 }),
    leadedBronze: Object.freeze({ label: 'Leaded Bronze', hex: '#997047', verdigrisHex: '#4E9672', tier: 6 }),
    tin: Object.freeze({ label: 'Tin', hex: '#B8C0C7', verdigrisHex: null, tier: null }),
    lead: Object.freeze({ label: 'Lead', hex: '#5E6670', verdigrisHex: null, tier: null }),
    silver: Object.freeze({ label: 'Silver', hex: '#D7DCE0', verdigrisHex: null, tier: null }),
    gold: Object.freeze({ label: 'Gold', hex: '#D8AA2E', verdigrisHex: null, tier: null }),
    electrum: Object.freeze({ label: 'Electrum', hex: '#C7B65C', verdigrisHex: null, tier: null }),
    pewter: Object.freeze({ label: 'Pewter', hex: '#8C979B', verdigrisHex: null, tier: null }),
  });

  // Metal behavior belongs to these smith recipes, not to a clothing slot.
  // Future helmets, cuirasses, greaves, etc. can reuse existing slots by
  // registering another blueprint here. Non-metal items in those slots remain
  // ordinary clothing and keep their own dye/material behavior.
  const ARMOR_BLUEPRINTS = Object.freeze({
    rounded_pauldron: Object.freeze({
      id: 'rounded_pauldron',
      label: 'Rounded Pauldrons',
      slot: 'pauldron',
      icon: '🛡',
      referenceSteelMassKg: 1.19, // Representative single field pauldron; density scaling swaps only the alloy.
      craftBarCost: DEFAULT_CRAFT_BAR_COST,
      craftLaborGold: DEFAULT_CRAFT_LABOR_GOLD,
      sourceHex: '#7DC89A',
      hueToleranceDeg: 55,
      saturationTolerance: 0.55,
      spriteByAppearance: Object.freeze({
        'mao-ao::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_m.png',
        'mao-ao::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_f.png',
        'tletingan::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_tl_m.png',
        'tletingan::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_tl_f.png',
        'kenkari::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_kenk_m.png',
        'kenkari::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_kenk_f.png',
        'rakakoan::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_kenk_m.png',
        'rakakoan::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_kenk_f.png',
        'harlyao-skeleton::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_m.png',
        'harlyao::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_m.png',
        'harlyao::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_f.png',
        'harlyao-skeleton::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_f.png',
        'engh-sho::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_m.png',
        'engh-sho::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_engh_f.png',
        'mashtzarr::male': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_mashtz_m.png',
        'mashtzarr::female': 'assets/cosmetics/clothes/pauldrons/rounded_pauldron_mashtz_f.png',
      }),
    }),
    replica_bzabag_helm: Object.freeze({
      id: HELM_BLUEPRINT_ID, label: 'Replica Helm of Bzabag', slot: 'hat', icon: '🪖',
      referenceSteelMassKg: 0.70, // Faceguard metal only; the independent cap weight is added by the wool variant.
      craftBarCost: DEFAULT_CRAFT_BAR_COST, craftLaborGold: DEFAULT_CRAFT_LABOR_GOLD,
      woolOptions: Object.freeze(['light', 'heavy']), woolCost: HELM_WOOL_COST,
      wearSlots: Object.freeze(['hat', 'mask']), // Also wearable as a faceplate in the mask slot (look: the cosmetic's alternateSlots).
      allowDuplicates: true, strictAppearance: true,
      clothLayerRoles: Object.freeze(['base']), metalLayerRoles: Object.freeze(['trim']),
      sourceHex: '#4F6F6C', hueToleranceDeg: 35, saturationTolerance: 0.22, // Sampled from the actual faceguard PNG. Excludes the separate black ink outlines from metal and verdigris masks.
      spriteByAppearance: Object.freeze({
        'mao-ao::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_m.png",
        'mao-ao::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_m.png",
        'tletingan::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_m.png",
        'tletingan::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_f.png",
        'nuhongan::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_m.png",
        'nuhongan::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_f.png",
        'longoran::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_m.png",
        'longoran::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_tletingan_f.png",
        'engh-sho::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_m.png",
        'engh-sho::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_m.png",
        'mashtzarr::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_mashtz_m.png",
        'mashtzarr::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_mashtz_m.png",
        'kenkari::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_kenkari_m.png",
        'kenkari::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_kenkari_m.png",
        'rakakoan::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_kenkari_m.png",
        'rakakoan::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_kenkari_m.png",
        'mammakhbuur::male': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_mashtz_m.png",
        'mammakhbuur::female': "assets/cosmetics/clothes/hat/replica_bzabag's_helm-faceguard_mashtz_m.png",
      }),
    }),
    tangedcirclet: Object.freeze({
      id: 'tangedcirclet', label: 'Tanged Circlet', slot: 'hat', icon: '👑',
      referenceSteelMassKg: 0.20, // Circlet mass used for alloy-density outfit weight.
      craftBarCost: 1, craftLaborGold: DEFAULT_CRAFT_LABOR_GOLD,
      sourceHex: '#50726E', hueToleranceDeg: 55, saturationTolerance: 0.55,
      spriteByAppearance: Object.freeze({
        "mao-ao::male": "assets/cosmetics/clothes/hat/tangedcirclet_m.png",
        "mao-ao::female": "assets/cosmetics/clothes/hat/tangedcirclet_m.png",
        "tletingan::male": "assets/cosmetics/clothes/hat/tl_tangedcirclet_m.png",
        "tletingan::female": "assets/cosmetics/clothes/hat/tl_tangedcirclet_f.png",
        "kenkari::male": "assets/cosmetics/clothes/hat/kenk_tangedcirclet_m.png",
        "kenkari::female": "assets/cosmetics/clothes/hat/kenk_tangedcirclet_f.png",
        "rakakoan::male": "assets/cosmetics/clothes/hat/kenk_tangedcirclet_m.png",
        "rakakoan::female": "assets/cosmetics/clothes/hat/kenk_tangedcirclet_f.png",
        "engh-sho::male": "assets/cosmetics/clothes/hat/engh_tangedcirclet_m.png",
        "engh-sho::female": "assets/cosmetics/clothes/hat/engh_tangedcirclet_m.png",
        "harlyao::male": "assets/cosmetics/clothes/hat/engh_tangedcirclet_m.png",
        "harlyao::female": "assets/cosmetics/clothes/hat/engh_tangedcirclet_m.png",
        "harlyao-skeleton::male": "assets/cosmetics/clothes/hat/hskel_tangedcirclet_m.png",
        "harlyao-skeleton::female": "assets/cosmetics/clothes/hat/hskel_tangedcirclet_f.png",
        "mashtzarr::male": "assets/cosmetics/clothes/hat/mashtz_tangedcirclet_m.png",
        "mashtzarr::female": "assets/cosmetics/clothes/hat/mashtz_tangedcirclet_m.png"
      }),
    }),
  });

  let deps = null;
  let skillXpListenerInstalled = false;
  let skillXpUnsubscribe = null; // Used to detach the prior SkillSystem subscription if the runtime ever replaces the skill module during a character/world reload.
  let hookedSkillSystem = null; // Used to avoid duplicate Temper awards when MetalCraftShop reinitializes against the same SkillSystem object.
  let lastError = null;
  let lastTemperReason = null;
  let visualRefreshes = 0;
  const processedLayerUrlPromises = new Map(); // Used to reuse final metal/verdigris PNG data URLs across repeated world/dialogue portrait renders.
  const iconDataUrlByCanvas = new WeakMap(); // ToolMetalRecolor returns the same cached canvas per visual state; re-encoding it to PNG on every gear/inventory rebuild was wasted work.
  const portraitResolutionDebug = new Map(); // Used by Pixel Probe to show whether an equipped metal cosmetic resolved to drawable portrait layers on the current species/gender.

  function clone(value) {
    if (value == null || typeof value !== 'object') return value;
    try { return JSON.parse(JSON.stringify(value)); } catch { return value; }
  }

  function normalizeSpecies(value) {
    return String(value || 'mao-ao').trim().toLowerCase().replace(/_/g, '-');
  }

  function normalizeGender(value) {
    return String(value || 'male').toLowerCase() === 'female' ? 'female' : 'male';
  }

  function metalDef(metalKey) {
    return deps?.METAL_DEFS?.[metalKey] || METAL_VISUAL_FALLBACKS[metalKey] || METAL_VISUAL_FALLBACKS.nativeCopper;
  }

  function baseCosmeticId(item) {
    if (!item) return '';
    if (item.baseCosmeticId) return String(item.baseCosmeticId);
    const id = String(item.cosmeticId || '');
    const markerAt = id.indexOf(CRAFT_ID_MARKER);
    return markerAt >= 0 ? id.slice(0, markerAt) : id;
  }

  function blueprintForId(id) {
    return ARMOR_BLUEPRINTS[String(id || '')] || null;
  }

  function blueprintForItem(item) {
    return blueprintForId(baseCosmeticId(item));
  }

  // Most articles only wear in their own `slot`; a blueprint's wearSlots adds others. item.slot stays the home slot,
  // and the key in gear.clothing says where the article is actually worn.
  function wearSlotsFor(item) {
    return blueprintForItem(item)?.wearSlots || (item?.slot ? [item.slot] : []);
  }

  function wornSlotOf(clothing, uid) {
    return (uid && Object.keys(clothing || {}).find(slot => clothing[slot]?.uid === uid)) || null;
  }

  // Worn articles as render/weight data sees them: one worn outside its home slot is a copy naming the worn slot.
  function wornArticles(clothing) {
    return Object.entries(clothing || {}).filter(([, item]) => item).map(([slot, item]) =>
      (slot !== item.slot && wearSlotsFor(item).includes(slot) ? { ...item, slot, wornAlternate: true } : item));
  }

  // Cosmetic id of the article these portrait colors say is worn in `slot` outside its home slot, or null.
  function portraitAlternateArticle(bodyColors, slot) {
    return (bodyColors?.[PORTRAIT_MARKER_KEY] || []).find(state => state?.slot === slot
      && blueprintForId(state.blueprintId)?.wearSlots?.includes(slot) && blueprintForId(state.blueprintId).slot !== slot)?.blueprintId || null;
  }

  function isLegacySmithMetalItem(item) {
    const blueprint = blueprintForItem(item);
    if (!blueprint || !item?.metalKey) return false;
    return String(item.cosmeticId || '').includes(CRAFT_ID_MARKER)
      || String(item.uid || '').startsWith('gcloth_smith_');
  }

  function isMetalArmor(item) {
    if (!item || !blueprintForItem(item)) return false;
    return baseCosmeticId(item) === HELM_BLUEPRINT_ID || item.materialKind === 'metal' || item.smithMaterial?.kind === 'metal' || isLegacySmithMetalItem(item); // Legacy festival prizes were generic cosmetics; recognize and hydrate them too.
  }

  function temperXp(itemOrState) {
    return Math.max(0, Math.min(MAX_TEMPER_XP, Number(itemOrState?.temperXp) || 0));
  }

  function temperLevelForXp(xp) {
    const value = Math.max(0, Number(xp) || 0);
    let level = 0;
    while (level < TEMPER_XP_THRESHOLDS.length && value >= TEMPER_XP_THRESHOLDS[level]) level++;
    return level;
  }

  function temperLevel(itemOrState) {
    return temperLevelForXp(temperXp(itemOrState));
  }

  function verdigrisFraction(itemOrState) {
    return MAX_TEMPER_XP > 0 ? temperXp(itemOrState) / MAX_TEMPER_XP : 0;
  }

  function quantizedVerdigrisFraction(itemOrState) {
    const raw = verdigrisFraction(itemOrState);
    return Math.round(raw / OXIDATION_CACHE_STEP) * OXIDATION_CACHE_STEP;
  }

  function weightForBlueprintMetal(blueprintId, metalKey, weaveMaterial = 'light') {
    const blueprint = blueprintForId(blueprintId);
    if (!blueprint) return { blueprintId, metalKey, densityGcm3: 0, massKg: 0, weightUnits: 0 };
    const density = Number(DENSITY_G_CM3[metalKey] || DENSITY_G_CM3.nativeCopper);
    const referenceMass = Number(blueprint.referenceSteelMassKg) || 0;
    const metalMassKg = referenceMass * (density / REFERENCE_STEEL_DENSITY_G_CM3); // Only the helm's faceguard is alloy; the textile cap has independent weight.
    const woolWeightUnits = blueprint.woolOptions ? (HELM_WOOL_VARIANTS[weaveMaterial] || HELM_WOOL_VARIANTS.light).weightUnits : 0;
    const massKg = metalMassKg + woolWeightUnits * KG_PER_WEIGHT_UNIT;
    const weightUnits = massKg / KG_PER_WEIGHT_UNIT;
    return {
      blueprintId,
      metalKey,
      densityGcm3: Math.round(density * 100) / 100,
      massKg: Math.round(massKg * 100) / 100,
      weightUnits: Math.round(weightUnits * 100) / 100,
    };
  }

  function weightForItem(item) {
    return weightForBlueprintMetal(baseCosmeticId(item), item?.metalKey || 'nativeCopper', item?.weaveMaterial || 'light');
  }

  function spriteForBlueprintAppearance(blueprintId, appearance) {
    const blueprint = blueprintForId(blueprintId);
    if (!blueprint) return null;
    const speciesId = normalizeSpecies(appearance?.speciesId || appearance?.species);
    const gender = normalizeGender(appearance?.gender);
    const sprites = blueprint.spriteByAppearance || {};
    if (blueprint.strictAppearance) return sprites[`${speciesId}::${gender}`] || null; // Only species explicitly listed for the helm get its art.
    return sprites[`${speciesId}::${gender}`]
      || sprites[`mao-ao::${gender}`]
      || sprites['mao-ao::male']
      || Object.values(sprites)[0]
      || null;
  }

  function currentPlayerSprite(blueprintId) {
    return spriteForBlueprintAppearance(blueprintId, deps?.getPlayerData?.()?.appearance);
  }

  function treatment(itemOrState) {
    return itemOrState?.smithTreatment && typeof itemOrState.smithTreatment === 'object'
      ? itemOrState.smithTreatment
      : null;
  }

  function portraitStateForItem(item) {
    const blueprintId = baseCosmeticId(item);
    const metalKey = String(item?.metalKey || 'nativeCopper');
    const metal = metalDef(metalKey);
    return {
      blueprintId,
      slot: item?.slot || blueprintForId(blueprintId)?.slot || '',
      metalKey,
      temperXp: temperXp(item),
      smithTreatment: clone(treatment(item)),
      hex: metal.hex,
      tintMode: 'metalArmor',
    };
  }

  function defaultBlueprintId() {
    return Object.keys(ARMOR_BLUEPRINTS)[0] || '';
  }

  function defaultPortraitState(blueprintId = defaultBlueprintId()) {
    const blueprint = blueprintForId(blueprintId);
    return portraitStateForItem({
      baseCosmeticId: blueprintId,
      slot: blueprint?.slot,
      materialKind: 'metal',
      metalKey: 'nativeCopper',
      temperXp: 0,
      smithTreatment: null,
    });
  }

  function metalArmorDescriptors(items = []) {
    return (items || []).filter(isMetalArmor).map(item => portraitStateForItem(item));
  }

  function decorateBodyColorsWithMetalArmor(bodyColors, items = []) {
    const out = { ...(bodyColors || {}) };
    const descriptors = metalArmorDescriptors(items);
    if (descriptors.length) out[PORTRAIT_MARKER_KEY] = descriptors;
    else delete out[PORTRAIT_MARKER_KEY];
    return out;
  }

  function decorateAvatarDataWithMetalArmor(avatarData, items = []) {
    const out = avatarData && typeof avatarData === 'object' ? avatarData : {};
    return {
      ...out,
      appearance: {
        ...(out.appearance || {}),
        bodyColors: decorateBodyColorsWithMetalArmor(out?.appearance?.bodyColors, items),
      },
    };
  }

  function portraitStateForGroup(group, bodyColors) {
    if (!group) return null;
    const descriptors = Array.isArray(bodyColors?.[PORTRAIT_MARKER_KEY]) ? bodyColors[PORTRAIT_MARKER_KEY] : [];
    const ids = [group.id, group.originalId].filter(Boolean).map(String);
    const slot = String(group.slot || '');
    const matched = descriptors.find(state =>
      ids.includes(String(state?.blueprintId || ''))
      && (!state?.slot || !slot || String(state.slot) === slot)
    );
    if (matched) return matched;
    const blueprintId = ids.find(id => !!blueprintForId(id));
    return blueprintId && String(group.materialTag || '').toLowerCase() === 'metal'
      ? defaultPortraitState(blueprintId)
      : null;
  }

  function normalizeItem(item) {
    if (!item || (!isMetalArmor(item) && !isLegacySmithMetalItem(item))) return false;
    const blueprint = blueprintForItem(item);
    if (!blueprint) return false;
    let changed = false;
    if (item.baseCosmeticId !== blueprint.id) { item.baseCosmeticId = blueprint.id; changed = true; }
    if (item.slot !== blueprint.slot) { item.slot = blueprint.slot; changed = true; }
    if (item.materialKind !== 'metal') { item.materialKind = 'metal'; changed = true; }
    if (!item.metalKey || !DENSITY_G_CM3[item.metalKey]) { item.metalKey = blueprint.woolOptions ? treasureEligibleMetalKey() : 'nativeCopper'; changed = true; }
    if (blueprint.woolOptions && !HELM_WOOL_VARIANTS[item.weaveMaterial]) { item.weaveMaterial = 'light'; changed = true; }
    const normalizedXp = temperXp(item);
    if (Number(item.temperXp) !== normalizedXp) { item.temperXp = normalizedXp; changed = true; }
    const weight = weightForItem(item);
    if (Number(item.weightUnits) !== weight.weightUnits) { item.weightUnits = weight.weightUnits; changed = true; }
    if (Number(item.physicalMassKg) !== weight.massKg) { item.physicalMassKg = weight.massKg; changed = true; }
    if (blueprint.woolOptions) {
      if (item.dyeable !== true) { item.dyeable = true; changed = true; }
      if (!item.colorA) { item.colorA = { hex: '#ded8c8', label: 'Natural Wool' }; changed = true; } // Cloth-cap tint retained through gear, loom, and portrait serialization.
      if (!Array.isArray(item.articleDyeIds)) { item.articleDyeIds = []; changed = true; }
    } else {
      if (item.dyeable !== false) { item.dyeable = false; changed = true; }
      if (item.colorA != null) { item.colorA = null; changed = true; }
      if (item.colorB != null) { item.colorB = null; changed = true; }
      if (item.colorC != null) { item.colorC = null; changed = true; }
      if (!Array.isArray(item.articleDyeIds) || item.articleDyeIds.length) { item.articleDyeIds = []; changed = true; }
    }
    if (item.baseLabel !== blueprint.label) { item.baseLabel = blueprint.label; changed = true; }
    return changed;
  }

  function equippedMetalArmorItems() {
    const clothing = deps?.getGearInventory?.()?.clothing || {};
    const seen = new Set();
    return Object.values(clothing).filter(item => {
      if (!isMetalArmor(item)) return false;
      normalizeItem(item);
      const identity = item.uid || item.cosmeticId || item;
      if (seen.has(identity)) return false;
      seen.add(identity);
      return true;
    });
  }

  function ownedMetalArmor() {
    return (deps?.getGearInventory?.()?.clothingItems || []).filter(isMetalArmor);
  }

  function ownedForBlueprintMetal(blueprintId, metalKey) {
    return ownedMetalArmor().find(item => baseCosmeticId(item) === blueprintId && item.metalKey === metalKey) || null;
  }

  function treatmentText(itemOrState) {
    const active = treatment(itemOrState);
    if (!active) return `Live verdigris: ${Math.round(verdigrisFraction(itemOrState) * 100)}%`;
    if (active.mode === 'cosmetic') return `Plated: ${metalDef(active.metalKey)?.label || active.metalKey}`;
    if (active.mode === 'pattern') return 'Authored verdigris-removal pattern';
    if (active.mode === 'painted') return `${metalDef(active.metalKey || 'silver')?.label || 'Silver'}-plated, painted with a guardian pattern`;
    if (active.mode === 'resistant') return 'Verdigris-resistant coat';
    return 'Smith-treated';
  }

  function detailText(item) {
    if (!isMetalArmor(item)) return '';
    const blueprint = blueprintForItem(item);
    const mass = weightForItem(item);
    return `${metalDef(item.metalKey).label} · Temper ${temperLevel(item)}/5 · ${treatmentText(item)} · ~${mass.massKg.toFixed(2)} kg · ${mass.weightUnits.toFixed(2)} outfit-weight units · ${blueprint?.label || 'Metal armor'}.`;
  }

  function treatmentSignature(active) {
    if (!active) return 'live';
    const pattern = active.pattern || null;
    let patternHash = '';
    if (pattern) {
      const text = JSON.stringify(pattern);
      let hash = 2166136261;
      for (let i = 0; i < text.length; i++) {
        hash ^= text.charCodeAt(i);
        hash = Math.imul(hash, 16777619) >>> 0;
      }
      patternHash = hash.toString(16);
    }
    return `${active.mode || 'unknown'}:${active.metalKey || ''}:${active.patternLibraryId || ''}:${active.paintHex || ''}:${patternHash}`;
  }

  function visualOptions(itemOrState) {
    const state = itemOrState || defaultPortraitState();
    const blueprintId = state.blueprintId || baseCosmeticId(state);
    const blueprint = blueprintForId(blueprintId) || blueprintForId(defaultBlueprintId());
    const metalKey = String(state.metalKey || 'nativeCopper');
    const baseMetal = metalDef(metalKey);
    const active = treatment(state);
    const sourceOptions = {
      sourceHex: blueprint.sourceHex,
      hueToleranceDeg: blueprint.hueToleranceDeg,
      saturationTolerance: blueprint.saturationTolerance,
    };
    if (active?.mode === 'cosmetic') {
      const platedMetal = metalDef(active.metalKey);
      return { ...sourceOptions, targetHex: platedMetal.hex, verdigrisHex: null, oxidationAmount: 0 };
    }
    if (active?.mode === 'resistant') {
      return { ...sourceOptions, targetHex: baseMetal.hex, verdigrisHex: null, oxidationAmount: 0 };
    }
    if (active?.mode === 'painted') {
      // Guardian plating: silver metal PAINTED with an authored pattern. The recolorer's "bare metal" motif pixels take the paint color and
      // the rest takes the plating metal, so the painted motif can be re-dyed (paintHex) without ever re-authoring it.
      const authoredPattern = active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null;
      const plating = metalDef(active.metalKey || 'silver');
      if (authoredPattern) {
        const motifUrl = authoredPattern.motifUrl;
        const resolvedPattern = motifUrl && !/^(?:[a-z]+:|\/\/)/i.test(motifUrl) && window.resolvePortraitAssetUrl
          ? { ...authoredPattern, motifUrl: window.resolvePortraitAssetUrl(motifUrl.replace(/^\.?\/?assets\//, '')) }
          : authoredPattern;
        return { ...sourceOptions, targetHex: active.paintHex || plating.hex, verdigrisHex: plating.hex, oxidationAmount: 1, authoredPattern: resolvedPattern };
      }
      return { ...sourceOptions, targetHex: plating.hex, verdigrisHex: null, oxidationAmount: 0 };
    }
    if (active?.mode === 'pattern') {
      const authoredPattern = active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null;
      if (authoredPattern) {
        const motifUrl = authoredPattern.motifUrl; // Repository snapshots use docs-relative asset paths instead of the current page's directory.
        const resolvedPattern = motifUrl && !/^(?:[a-z]+:|\/\/)/i.test(motifUrl) && window.resolvePortraitAssetUrl
          ? { ...authoredPattern, motifUrl: window.resolvePortraitAssetUrl(motifUrl.replace(/^\.?\/?assets\//, '')) }
          : authoredPattern; // Resolves the render copy without changing saved treatment data.
        return { ...sourceOptions, targetHex: baseMetal.hex, verdigrisHex: baseMetal.verdigrisHex, oxidationAmount: 1, authoredPattern: resolvedPattern };
      }
    }
    return { ...sourceOptions, targetHex: baseMetal.hex, verdigrisHex: baseMetal.verdigrisHex, oxidationAmount: quantizedVerdigrisFraction(state) };
  }

  async function processedLayerUrl(sourceUrl, state) {
    if (!sourceUrl || !window.ToolMetalRecolor?.getRecoloredCanvas) return sourceUrl;
    const opts = visualOptions(state);
    const key = [
      sourceUrl,
      String(state?.blueprintId || ''),
      String(state?.metalKey || 'nativeCopper'),
      Number(opts.oxidationAmount || 0).toFixed(2),
      treatmentSignature(treatment(state)),
      opts.targetHex || '',
      opts.verdigrisHex || '',
    ].join('|');
    if (!processedLayerUrlPromises.has(key)) {
      if (processedLayerUrlPromises.size > 80) processedLayerUrlPromises.clear(); // Small bounded visual-state cache; old Temper/plating states are not useful once superseded.
      const resolvedSourceUrl = window.resolvePortraitAssetUrl?.(sourceUrl) || sourceUrl; // Portrait layers are stored asset-root-relative; ToolMetalRecolor otherwise interprets them relative to document.baseURI and misses the PNG.
      processedLayerUrlPromises.set(key, window.ToolMetalRecolor.getRecoloredCanvas(resolvedSourceUrl, opts)
        .then(canvas => canvas?.toDataURL?.('image/png') || sourceUrl)
        .catch(error => {
          lastError = String(error?.message || error);
          return sourceUrl;
        }));
    }
    return processedLayerUrlPromises.get(key);
  }

  function reportResolvedPortraitGroup(group, state, layerCount) {
    if (!state?.blueprintId) return;
    portraitResolutionDebug.set(state.blueprintId, {
      slot: state.slot || group?.slot || '',
      groupId: group?.id || group?.originalId || '',
      layerCount: Math.max(0, Number(layerCount) || 0),
    });
  }

  function isMetalPortraitLayer(layer, state) {
    if (!state?.blueprintId || !layer) return false;
    return layer.materialKind !== 'cloth'; // Explicit hybrid cloth remains in the normal dye/reweaving pipeline; other metal armor remains unchanged.
  }

  async function preparePortraitLayers(layers, state) {
    if (!Array.isArray(layers) || !layers.length || !state?.blueprintId) return layers || [];
    const normalizedState = state;
    return Promise.all(layers.map(async layer => {
      if (!layer?.url || !isMetalPortraitLayer(layer, normalizedState)) return layer;
      const url = await processedLayerUrl(layer.url, normalizedState);
      return url === layer.url ? layer : { ...layer, url };
    }));
  }

  function applyImageVisual(img, sourceUrl, item) {
    if (!img || !sourceUrl || !isMetalArmor(item) || !window.ToolMetalRecolor?.getRecoloredCanvas) return false;
    const state = portraitStateForItem(item);
    const token = `metal-armor:${item.uid || item.cosmeticId || 'item'}:${Date.now()}:${Math.random().toString(36).slice(2, 7)}`;
    img.dataset.clothingTintToken = token;
    window.ToolMetalRecolor.getRecoloredCanvas(sourceUrl, visualOptions(state)).then(canvas => {
      if (!canvas || img.dataset.clothingTintToken !== token) return;
      let url = iconDataUrlByCanvas.get(canvas);
      if (!url) { url = canvas.toDataURL('image/png'); iconDataUrlByCanvas.set(canvas, url); }
      img.src = url;
    }).catch(error => { lastError = String(error?.message || error); });
    return true;
  }

  function refreshVisuals({ rerenderSmith = true } = {}) {
    processedLayerUrlPromises.clear();
    visualRefreshes++;
    try {
      const result = deps?.refreshPlayerAvatar?.();
      Promise.resolve(result).catch(error => { lastError = String(error?.message || error); });
    } catch (error) {
      lastError = String(error?.message || error);
    }
    deps?.buildEquipmentSlots?.();
    deps?.buildInventoryGrid?.();
    if (rerenderSmith) deps?.rerenderSmith?.(); // Keep active arrow-button/controller focus during rapid instance placement tweaks.
  }

  function awardExperience(amount, reason = 'experience', options = {}) {
    const gain = Math.max(0, Number(amount) || 0);
    if (!(gain > 0)) return false;
    const items = equippedMetalArmorItems().filter(item => temperXp(item) < MAX_TEMPER_XP);
    if (!items.length) return false;
    const rankUps = [];
    let visualChanged = false;
    for (const item of items) {
      const beforeLevel = temperLevel(item);
      const beforeVisual = quantizedVerdigrisFraction(item);
      item.temperXp = Math.min(MAX_TEMPER_XP, temperXp(item) + gain);
      const afterLevel = temperLevel(item);
      const afterVisual = quantizedVerdigrisFraction(item);
      if (afterLevel > beforeLevel) rankUps.push({ item, level: afterLevel });
      if (afterVisual !== beforeVisual || afterLevel !== beforeLevel) visualChanged = true;
    }
    lastTemperReason = reason;
    if (options.save !== false) deps?.saveGearInventory?.();
    if (visualChanged) refreshVisuals();
    if (rankUps.length === 1) {
      const hit = rankUps[0];
      deps?.showToast?.(`🛡 ${hit.item.baseLabel || blueprintForItem(hit.item)?.label || 'Metal armor'} reached Temper ${hit.level}/5.`, true);
    } else if (rankUps.length > 1) {
      deps?.showToast?.(`🛡 ${rankUps.length} equipped metal armor pieces advanced in Temper.`, true);
    }
    return true;
  }

  function installSkillXpListener() {
    const skillSystem = window.SkillSystem;
    if (!skillSystem || typeof skillSystem.onAward !== 'function') {
      skillXpListenerInstalled = false;
      return false;
    }
    if (hookedSkillSystem === skillSystem && typeof skillXpUnsubscribe === 'function') {
      skillXpListenerInstalled = true;
      return true;
    }
    if (typeof skillXpUnsubscribe === 'function') skillXpUnsubscribe();
    hookedSkillSystem = skillSystem;
    skillXpUnsubscribe = skillSystem.onAward(event => {
      const gained = Math.max(0, Number(event?.amount) || 0);
      if (gained <= 0) return;
      const defer = event?.deferSave && window.Combat?.deps?.scheduleCombatGearSave; // Combat kills coalesce the gear write with Motes and weapon mastery.
      if (awardExperience(gained, `${event?.skillKey || 'skill'} skill XP`, { save: !defer }) && defer) defer();
    });
    skillXpListenerInstalled = typeof skillXpUnsubscribe === 'function';
    return skillXpListenerInstalled;
  }

  // Inventory keys are deleted when a stack reaches 0 (game.js's
  // clampInventoryStack), so a missing key must read as 0 — a bare
  // Number(undefined) is NaN and `NaN < cost` is false, which used to let a
  // player with no bars smith and treat armor for free.
  function inventoryCount(key) {
    return Math.max(0, Number(deps?.inventory?.[key]) || 0);
  }

  function consumeSmithyWool(wool, amount) {
    if (!wool) return true;
    if (inventoryCount(wool.key) < amount) return false;
    const consumeQuality = window.CookingSystem?.consumeQualityByPolicy; // Smithy and loom must debit the same quality-star inventory buckets.
    if (typeof consumeQuality === 'function') {
      return !!consumeQuality.call(window.CookingSystem, wool.key, amount, 'lowest'); // Protects the highest-quality wool, matching other automatic crafting.
    }
    deps.inventory[wool.key] = inventoryCount(wool.key) - amount; // Bootstrap fallback when CookingSystem has not loaded.
    deps.clampInventoryStack?.(wool.key);
    return true;
  }

  function makeCraftedItem(blueprintId, metalKey, weaveMaterial = 'light') {
    const blueprint = blueprintForId(blueprintId);
    if (!blueprint) return null;
    const metal = metalDef(metalKey);
    const weight = weightForBlueprintMetal(blueprintId, metalKey, weaveMaterial);
    const uid = `gcloth_smith_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    return {
      uid,
      cosmeticId: `${blueprint.id}${CRAFT_ID_MARKER}${uid}`,
      baseCosmeticId: blueprint.id,
      slot: blueprint.slot,
      label: `${metal.label} ${blueprint.label}`,
      baseLabel: blueprint.label,
      description: `Smith-forged ${metal.label.toLowerCase()} ${blueprint.label.toLowerCase()}. Temper records use and experience cosmetically; it never changes the armor's stats.`,
      sprite: currentPlayerSprite(blueprint.id),
      sellPrice: 0,
      materialKind: 'metal',
      metalKey,
      temperXp: 0,
      smithTreatment: null,
      weightUnits: weight.weightUnits,
      physicalMassKg: weight.massKg,
      dyeable: !!blueprint.woolOptions,
      ...(blueprint.woolOptions ? { weaveMaterial, colorA: { hex: '#ded8c8', label: 'Natural Wool' } } : {}), // Cap dye belongs to the garment, never to its faceguard alloy.
      articleDyeIds: [],
      craftedAt: Date.now(),
    };
  }

  function learnBlueprints(items = []) {
    const gear = deps?.getGearInventory?.(); // Permanent knowledge lives with the player's gear save.
    if (!gear) return [];
    const known = Array.isArray(gear.knownMetalArmorBlueprints) ? gear.knownMetalArmorBlueprints : (gear.knownMetalArmorBlueprints = []); // Blueprint IDs remain known after selling an article.
    const candidates = [...items, ...(gear.clothingItems || []), ...Object.values(gear.clothing || {}), ...(deps?.getPackClothing?.() || [])]; // Gear and pack both count as acquisition, as they do at the loom.
    let changed = false; // Saves only when a new article type is learned.
    for (const item of candidates) {
      const id = baseCosmeticId(item); // Normalizes unique smith article IDs to their blueprint.
      if (!blueprintForId(id) || known.includes(id)) continue;
      known.push(id);
      changed = true;
    }
    if (changed) deps?.saveGearInventory?.();
    return known;
  }

  function craft(blueprintId, metalKey, weaveMaterial = 'light') {
    const blueprint = blueprintForId(blueprintId);
    if (!deps || !blueprint || !deps.VERDIGRIS_METAL_KEYS?.includes(metalKey)) return false;
    if (!learnBlueprints().includes(blueprintId)) {
      deps.showToast?.(`Acquire ${blueprint.label} as loot to learn how to smith them.`, false);
      return false;
    }
    if (blueprint.woolOptions && !HELM_WOOL_VARIANTS[weaveMaterial]) return false;
    if (!blueprint.allowDuplicates && ownedForBlueprintMetal(blueprintId, metalKey)) {
      deps.showToast?.(`You already own ${metalDef(metalKey).label} ${blueprint.label}.`, false);
      return false;
    }
    const barCost = Number(blueprint.craftBarCost) || DEFAULT_CRAFT_BAR_COST;
    const laborGold = Number(blueprint.craftLaborGold) || DEFAULT_CRAFT_LABOR_GOLD;
    const wool = blueprint.woolOptions ? HELM_WOOL_VARIANTS[weaveMaterial] : null; // One exact wool choice distinguishes each smith-only helm recipe.
    if (wool && inventoryCount(wool.key) < blueprint.woolCost) {
      deps.showToast?.(`Need ${blueprint.woolCost} ${wool.label}.`, false);
      return false;
    }
    const metal = metalDef(metalKey);
    const barKey = deps.metalBarItemKey?.(metalKey);
    if (!barKey || inventoryCount(barKey) < barCost) {
      deps.showToast?.(`Not enough ${metal.label} bars.`, false);
      return false;
    }
    if (inventoryCount('gold') < laborGold) {
      deps.showToast?.("Not enough gold for the smith's labor.", false);
      return false;
    }
    const gear = deps.getGearInventory?.();
    if (!gear) return false;
    if (!gear.clothing || typeof gear.clothing !== 'object') gear.clothing = {};
    if (!Array.isArray(gear.clothingItems)) gear.clothingItems = [];
    if (wool && !consumeSmithyWool(wool, blueprint.woolCost)) {
      deps.showToast?.(`Could not consume ${blueprint.woolCost} ${wool.label}.`, false);
      return false; // Do not charge metal or labor when tracked wool consumption fails.
    }
    deps.inventory[barKey] = inventoryCount(barKey) - barCost;
    deps.clampInventoryStack?.(barKey);
    deps.inventory.gold = inventoryCount('gold') - laborGold;
    const item = makeCraftedItem(blueprintId, metalKey, weaveMaterial);
    gear.clothingItems.push(item);
    gear.clothing[blueprint.slot] = item;
    deps.saveGearInventory?.();
    deps.saveMemberWorldData?.();
    refreshVisuals();
    deps.showToast?.(`Smithed ${metal.label} ${blueprint.label}${wool ? ' (' + wool.label + ')' : ''} and equipped it.`, true);
    return true;
  }

  function canTreat(item) {
    return isMetalArmor(item) && temperLevel(item) >= 5;
  }

  function refundTreatmentBar(item, active) {
    if (!active || !deps?.inventory) return;
    const metalKey = active.mode === 'cosmetic' ? active.metalKey : item.metalKey;
    const barKey = deps.metalBarItemKey?.(metalKey);
    if (barKey) deps.inventory[barKey] = Math.min(window.InventoryStacks.MAX_TOTAL, (Number(deps.inventory[barKey]) || 0) + TREATMENT_BAR_COST);
  }

  function commitTreatment(item, nextTreatment, toastText, options = {}) {
    item.smithTreatment = nextTreatment ? clone(nextTreatment) : null;
    deps.saveGearInventory?.();
    deps.saveMemberWorldData?.();
    refreshVisuals(options);
    if (toastText) deps.showToast?.(toastText, true);
    return true;
  }

  function applyTreatment(item, choice) {
    if (!canTreat(item)) {
      deps?.showToast?.('Temper 5 is required for smithy cosmetic treatments.', false);
      return false;
    }
    const active = treatment(item);
    if (active?.mode === 'painted') {
      deps?.showToast?.('Guardian plating is painted on and cannot be reworked at the smithy.', false);
      return false;
    }
    if (choice === 'clear') {
      if (!active) { deps.showToast?.('No metal-armor treatment to clear.', false); return false; }
      refundTreatmentBar(item, active);
      return commitTreatment(item, null, 'Cleared armor treatment — live verdigris restored, materials returned.');
    }
    if (choice !== 'resistant' && !String(choice || '').startsWith('cosmetic:')) return false;
    const targetMetalKey = choice === 'resistant' ? item.metalKey : String(choice).slice('cosmetic:'.length);
    const targetMetal = metalDef(targetMetalKey);
    const barKey = deps.metalBarItemKey?.(targetMetalKey);
    if (!barKey || inventoryCount(barKey) < TREATMENT_BAR_COST) {
      deps.showToast?.(`Not enough ${targetMetal.label} bars.`, false);
      return false;
    }
    if (inventoryCount('gold') < TREATMENT_LABOR_GOLD) {
      deps.showToast?.('Not enough gold.', false);
      return false;
    }
    deps.inventory[barKey] = inventoryCount(barKey) - TREATMENT_BAR_COST;
    deps.clampInventoryStack?.(barKey);
    deps.inventory.gold = inventoryCount('gold') - TREATMENT_LABOR_GOLD;
    refundTreatmentBar(item, active); // Replacing a treatment returns the old one's bar, same as clearing it does.
    const next = { mode: choice === 'resistant' ? 'resistant' : 'cosmetic', metalKey: targetMetalKey };
    return commitTreatment(item, next, choice === 'resistant'
      ? 'Applied a verdigris-resistant coat to the armor.'
      : `Plated the armor with ${targetMetal.label}.`);
  }

  async function resolvedForEditing(pattern) {
    if (!pattern || pattern.motifDataUrl || !pattern.customMotifId) return pattern;
    const motifDataUrl = await window.MotifStore?.loadMotif?.(pattern.customMotifId);
    return motifDataUrl ? { ...pattern, motifDataUrl } : pattern;
  }

  // Both direct library selection and custom authoring use the existing paid treatment transaction.
  function applyVerdigrisPattern(item, patternData, sourceLibraryId) {
    if (!patternData || !canTreat(item) || treatment(item)?.mode === 'painted') return false;
    const baseMetal = metalDef(item.metalKey); // Used to report the unchanged material requirement.
    const barKey = deps.metalBarItemKey?.(item.metalKey);
    if (!barKey || inventoryCount(barKey) < TREATMENT_BAR_COST) {
      deps.showToast?.(`Not enough ${baseMetal.label} bars.`, false);
      return false;
    }
    if (inventoryCount('gold') < TREATMENT_LABOR_GOLD) {
      deps.showToast?.('Not enough gold.', false);
      return false;
    }
    deps.inventory[barKey] = inventoryCount(barKey) - TREATMENT_BAR_COST;
    deps.clampInventoryStack?.(barKey);
    deps.inventory.gold = inventoryCount('gold') - TREATMENT_LABOR_GOLD;
    refundTreatmentBar(item, treatment(item)); // Replacing a treatment returns the old one's bar, same as clearing it does.
    return commitTreatment(item, {
      mode: 'pattern',
      metalKey: item.metalKey,
      pattern: clone(patternData),
      patternLibraryId: sourceLibraryId || null,
    }, 'Verdigris carefully stripped into an armor pattern.');
  }

  async function openVerdigrisPatternEditor(item) {
    if (treatment(item)?.mode === 'painted') {
      deps?.showToast?.('Guardian plating is painted on and cannot be re-patterned.', false);
      return false;
    }
    if (!canTreat(item)) {
      deps?.showToast?.('Temper 5 is required to author a verdigris-removal pattern.', false);
      return false;
    }
    if (!window.PatternAuthoring?.openEditor || !window.ToolMetalRecolor?.getRecoloredCanvas) {
      deps?.showToast?.('Pattern authoring is unavailable.', false);
      return false;
    }
    const baseMetal = metalDef(item.metalKey);
    const active = treatment(item);
    const initialPattern = await resolvedForEditing(active?.mode === 'pattern'
      ? (active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null)
      : null);
    window.PatternAuthoring.openEditor({
      title: `Author verdigris removal — ${baseMetal.label} ${blueprintForItem(item)?.label || 'Metal Armor'}`,
      motifHint: 'Draw the motif to strip back to bare metal — everything else stays fully oxidized.',
      initialPattern,
      initialPatternLibraryId: active?.mode === 'pattern' ? (active.patternLibraryId || null) : null,
      library: window.PatternLibrary ? {
        list: () => window.PatternLibrary.listAvailable(),
        get: id => window.PatternLibrary.getById(id),
        save: (label, patternData) => window.PatternLibrary.saveToLibrary(label, patternData),
        remove: id => window.PatternLibrary.removeSaved(id),
      } : null,
      renderPreview: patternData => window.ToolMetalRecolor.getRecoloredCanvas(item.sprite || currentPlayerSprite(baseCosmeticId(item)), {
        ...visualOptions({ blueprintId: baseCosmeticId(item), metalKey: item.metalKey, temperXp: MAX_TEMPER_XP, smithTreatment: null }),
        oxidationAmount: 1,
        authoredPattern: patternData,
      }),
      onSave: (patternData, sourceLibraryId) => applyVerdigrisPattern(item, patternData, sourceLibraryId),
    });
    return true;
  }

  function treasureEligibleMetalKey() {
    const metalKeys = (deps?.VERDIGRIS_METAL_KEYS || Object.keys(DENSITY_G_CM3)).filter(key => DENSITY_G_CM3[key]);
    const townValue = window.TownMine?.getTownValue?.(); // Uses the same town-value eligibility gate as wilderness treasure and fishing chests.
    const eligible = window.TownMine?.filterMetalKeysForTownValue?.(metalKeys, townValue) || metalKeys.slice(0, 1); // Without town progression loaded, never award a high-tier alloy that treasure chests would prohibit.
    const keys = eligible.filter(key => DENSITY_G_CM3[key]);
    if (!keys.length) return 'nativeCopper';
    const index = Math.min(keys.length - 1, Math.floor(Math.pow(Math.random(), 2.2) * keys.length)); // Same low-tier-biased distribution as chest metal bars.
    return keys[index];
  }

  function prepareFestivalHelmPrize() {
    const gear = deps?.getGearInventory?.();
    const owned = [...(deps?.getPackClothing?.() || []), ...(gear?.clothingItems || []), ...Object.values(gear?.clothing || {})]; // Festival prizes can be held in Pack, owned Gear, or a directly equipped slot after a save migration.
    const prize = owned.find(item => baseCosmeticId(item) === HELM_BLUEPRINT_ID && !item.metalKey)
      || owned.find(item => baseCosmeticId(item) === HELM_BLUEPRINT_ID); // An already-upgraded prize still counts as successfully prepared.
    if (!prize) return false;
    const changed = normalizeItem(prize); // Roll chest-eligible starting metal only for an uninitialized reward, once per physical article.
    learnBlueprints([prize]);
    if (changed) {
      deps?.saveGearInventory?.();
      deps?.saveMemberWorldData?.();
      refreshVisuals();
    }
    return true;
  }

  function armorPreview(item, choice, label) {
    const blueprintId = baseCosmeticId(item); // Current artwork and the existing metal-layer visual policy.
    let state = portraitStateForItem(item);
    let note = 'Current finish';
    if (choice === 'clear') { state.smithTreatment = null; note = 'Proposed: live verdigris'; }
    else if (choice === 'resistant') { state.smithTreatment = { mode: 'resistant' }; note = 'Proposed: resistant coat'; }
    else if (choice?.startsWith('cosmetic:')) { state.smithTreatment = { mode: 'cosmetic', metalKey: choice.slice(9) }; note = 'Proposed: cosmetic plating'; }
    else if (choice?.startsWith('library-pattern:')) {
      state.smithTreatment = { mode: 'pattern', patternLibraryId: choice.slice('library-pattern:'.length) };
      note = 'Proposed: verdigris removal';
    }
    return { label, sprite: item.sprite || currentPlayerSprite(blueprintId), options: visualOptions(state),
      note: blueprintId === HELM_BLUEPRINT_ID ? note + ' · metal faceguard' : note };
  }

  // Smith counter "Armor" tab: one compact recipe card per known blueprint
  // (choose wool and metal from dropdowns) instead of a row per wool×metal.
  const craftSelection = {}; // blueprintId → { metal, wool }; survives shop rerenders.
  function renderSmithyCraftSection(list) {
    const ui = window.SmithyMenuUI;
    if (!list || !deps || !ui) return false;
    const blueprints = Object.values(ARMOR_BLUEPRINTS);
    if (!blueprints.length) return false;
    const known = learnBlueprints(); // UI and craft() share the permanent acquisition gate.
    const locked = blueprints.filter(blueprint => !known.includes(blueprint.id));
    const metals = deps.VERDIGRIS_METAL_KEYS || [];
    for (const blueprint of blueprints.filter(entry => known.includes(entry.id))) {
      const barCost = Number(blueprint.craftBarCost) || DEFAULT_CRAFT_BAR_COST;
      const laborGold = Number(blueprint.craftLaborGold) || DEFAULT_CRAFT_LABOR_GOLD;
      const picked = craftSelection[blueprint.id] ||= {};
      if (!metals.includes(picked.metal)) picked.metal = metals[0];
      const woolIds = blueprint.woolOptions || [null];
      if (!woolIds.includes(picked.wool)) picked.wool = woolIds[0];
      const metalKey = picked.metal, woolId = picked.wool;
      if (!metalKey) continue;
      const metal = metalDef(metalKey);
      const wool = woolId ? HELM_WOOL_VARIANTS[woolId] : null; // Each alloy offers both independently weighted wool-cap recipes.
      const barKey = deps.metalBarItemKey(metalKey);
      const ownedBars = inventoryCount(barKey);
      const affordable = ownedBars >= barCost && inventoryCount('gold') >= laborGold && (!wool || inventoryCount(wool.key) >= blueprint.woolCost); // Mirrors craft()'s own checks so the button never offers an impossible recipe.
      const alreadyOwned = !blueprint.allowDuplicates && !!ownedForBlueprintMetal(blueprint.id, metalKey);
      const weight = weightForBlueprintMetal(blueprint.id, metalKey, woolId || 'light');
      const card = ui.el('div', 'shop-row smithy-card mc-metal-armor-craft-row');
      const info = ui.el('div', 'sh-info');
      info.appendChild(ui.el('div', 'sh-name', `${blueprint.icon || '🛡'} ${blueprint.label}`));
      const fields = ui.el('div', 'smithy-fields');
      fields.appendChild(ui.metalSelect({ label: 'Metal', keys: metals, metals: deps.METAL_DEFS, value: metalKey,
        optionLabel: key => metalDef(key).label + (!blueprint.allowDuplicates && ownedForBlueprintMetal(blueprint.id, key) ? ' ✓ owned' : ''),
        onChange: value => { picked.metal = value; window.SmithyItemPreview?.saved('armor-forge:' + blueprint.id); deps.rerenderSmith?.(); } }));
      if (blueprint.woolOptions) {
        const label = ui.el('label', 'smithy-metal-select');
        label.appendChild(ui.el('span', 'smithy-field-label', 'Lining'));
        const select = document.createElement('select');
        select.setAttribute('aria-label', 'Lining');
        for (const id of woolIds) {
          const option = ui.el('option', '', `${HELM_WOOL_VARIANTS[id].label} (${inventoryCount(HELM_WOOL_VARIANTS[id].key)} owned)`);
          option.value = id; select.appendChild(option);
        }
        select.value = woolId;
        select.onchange = () => { picked.wool = select.value; window.SmithyItemPreview?.saved('armor-forge:' + blueprint.id); deps.rerenderSmith?.(); };
        label.appendChild(select);
        fields.appendChild(label);
      }
      info.appendChild(fields);
      info.appendChild(ui.el('div', 'sh-desc', `~${weight.massKg.toFixed(2)} kg · ${metal.label} bars: ${ownedBars}/${barCost}`));
      info.appendChild(ui.el('div', 'sh-price', `${barCost} bars${wool ? ' + ' + blueprint.woolCost + ' ' + wool.label : ''} + ${laborGold}g`));
      card.appendChild(info);
      const button = ui.el('button', 'shop-buy-btn', alreadyOwned ? 'Owned' : 'Smith');
      button.type = 'button';
      button.dataset && (button.dataset.metalArmorBlueprint = blueprint.id);
      button.disabled = alreadyOwned || !affordable;
      button.onclick = () => craft(blueprint.id, metalKey, woolId || 'light');
      card.appendChild(button);
      window.SmithyItemPreview?.register(card, 'armor-forge:' + blueprint.id, () => {
        const preview = armorPreview({ baseCosmeticId: blueprint.id, slot: blueprint.slot, metalKey, temperXp: 0 }, undefined,
          metal.label + ' ' + blueprint.label + (wool ? ' — ' + wool.label : ''));
        preview.note = blueprint.id === HELM_BLUEPRINT_ID ? 'Newly forged · metal faceguard' : 'Newly forged';
        return preview;
      });
      list.appendChild(card);
    }
    if (locked.length) list.appendChild(ui.el('p', 'smithy-hint', `Not yet learned: ${locked.map(entry => entry.label).join(', ')} — find one as loot to learn its pattern.`));
    else if (!known.length) list.appendChild(ui.el('p', 'smithy-hint', 'No metal clothing patterns learned yet.'));
    return true;
  }

  function currentTreatmentValue(item) {
    const active = treatment(item);
    if (!active) return 'clear';
    if (active.mode === 'resistant') return 'resistant';
    if (active.mode === 'cosmetic') return 'cosmetic:' + active.metalKey;
    if (active.mode === 'pattern') return active.patternLibraryId ? 'library-pattern:' + active.patternLibraryId : 'keep';
    return 'keep';
  }

  // Owned metal clothing for the smith's "My Gear" tab: picture, label, and a
  // detail panel with Temper status and the finish chooser.
  function smithyGearItems() {
    if (!deps) return [];
    const equipped = window.EquipmentPanel?.equippedGearSnapshot?.(); // Distinguish worn articles from identical owned copies.
    return ownedMetalArmor().map(item => {
      normalizeItem(item);
      const blueprint = blueprintForItem(item);
      const label = metalDef(item.metalKey).label + ' ' + (blueprint?.label || item.baseLabel || 'Metal Armor');
      const previewKey = 'armor:' + (item.uid || item.cosmeticId); // Duplicate armor recipes still have distinct saved articles.
      return { key: previewKey, label, equipped: equipped?.clothingKeys.has(item.uid || item), icon: blueprint?.icon || '🛡', visual: choice => armorPreview(item, choice, label),
        renderDetail: host => renderSmithyGearDetail(host, item, previewKey, label) };
    });
  }

  function renderSmithyGearDetail(host, item, previewKey, label) {
    const ui = window.SmithyMenuUI;
    const level = temperLevel(item);
    const weight = weightForItem(item);
    const active = treatment(item);
    const card = ui.el('div', 'shop-row smithy-card smithy-detail mc-metal-armor-treatment-row');
    const info = ui.el('div', 'sh-info');
    info.appendChild(ui.el('div', 'sh-name', label));
    info.appendChild(ui.el('div', 'sh-desc', `Temper ${level}/5 · ~${weight.massKg.toFixed(2)} kg`));
    const finish = ui.el('div', 'smithy-subsection');
    finish.appendChild(ui.el('div', 'smithy-subsection-title', 'Finish'));
    finish.appendChild(ui.el('div', 'smithy-current', 'Now: ' + treatmentText(item)));
    if (active?.mode === 'painted') {
      finish.appendChild(ui.el('div', 'sh-desc', 'Guardian plating is painted on and cannot be reworked here.'));
    } else if (level < 5) {
      finish.appendChild(ui.el('div', 'sh-desc', `Finishes unlock at Temper 5 (now ${level}). Wear it while you work to temper it.`));
    } else {
      const current = currentTreatmentValue(item);
      const cosmetic = Object.keys(deps?.METAL_DEFS || METAL_VISUAL_FALLBACKS)
        .filter(key => metalDef(key).tier == null && ((Number(deps?.inventory?.[deps?.metalBarItemKey?.(key)]) || 0) > 0 || current === 'cosmetic:' + key))
        .map(key => ({ value: 'cosmetic:' + key, label: 'Plate in ' + metalDef(key).label }));
      const library = (window.PatternLibrary?.listAvailable?.() || []).map(entry => ({ value: 'library-pattern:' + entry.id, label: entry.label || entry.id }));
      if (current.startsWith('library-pattern:') && !library.some(option => option.value === current)) library.unshift({ value: current, label: 'Current pattern' });
      const chooser = ui.finishChooser({
        ariaLabel: 'Armor finish',
        current, currentPattern: active?.mode === 'pattern' ? active.pattern : null,
        groups: [
          { label: 'Plain', options: [{ value: 'clear', label: 'Live verdigris (no treatment)' }, { value: 'resistant', label: 'Resistant coat — stays clean' }] },
          { label: 'Plating (uses that metal\'s bars)', options: cosmetic },
          { label: 'Verdigris patterns', options: [...(current === 'keep' ? [{ value: 'keep', label: 'Current pattern (adjusted)' }] : []), ...library, { value: 'pattern', label: 'Draw / edit a pattern…' }] },
        ],
        describe: value => value === 'pattern' ? { label: 'Open pattern editor…' }
          : !value || value === current || value === 'keep' ? { label: 'Current finish', disabled: true }
          : value === 'clear' ? { label: 'Remove treatment (bar refunded)' }
          : { label: `Apply — ${TREATMENT_BAR_COST} bar + ${TREATMENT_LABOR_GOLD}g` },
        onPreview: value => window.SmithyItemPreview?.choose(previewKey, value),
        onApply: choice => {
          window.SmithyItemPreview?.choose(previewKey, choice);
          if (choice === 'pattern') openVerdigrisPatternEditor(item);
          else if (choice?.startsWith('library-pattern:')) {
            const patternId = choice.slice('library-pattern:'.length); // Selected owned library motif; no authoring panel is needed.
            const pattern = window.PatternLibrary?.getById?.(patternId);
            if (pattern) applyVerdigrisPattern(item, pattern, patternId);
            else deps.showToast?.('That pattern is unavailable.', false);
          } else applyTreatment(item, choice);
        },
      });
      finish.appendChild(chooser.element);
      if (active?.mode === 'pattern') {
        const placement = ui.el('div', 'smithy-pattern-placement');
        placement.appendChild(ui.el('div', 'smithy-subsection-title', 'Pattern placement'));
        placement.appendChild(ui.el('div', 'smithy-hint', 'Changes here apply instantly and are free — no Apply needed.'));
        finish.appendChild(placement);
        window.PatternQuickControls?.mount(placement, {
          title: 'Armor pattern placement',
          summary: 'Fine-tune scale, position and rotation',
          randomLabel: 'Randomize framing',
          getPattern: () => {
            const active = treatment(item);
            return active?.mode === 'pattern' ? (active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null) : null;
          },
          onChange: pattern => {
            const active = treatment(item);
            if (active?.mode !== 'pattern') return;
            commitTreatment(item, { ...active, pattern: clone(pattern) }, null, { rerenderSmith: false }); // Keeps the paid treatment and library provenance, editing only this armor's placement.
            window.SmithyItemPreview?.saved(previewKey);
          },
        });
      }
    }
    info.appendChild(finish);
    card.appendChild(info);
    window.SmithyItemPreview?.register(card, previewKey, choice => armorPreview(item, choice, label));
    host.appendChild(card);
    return card;
  }

  function debugSnapshot() {
    const worn = equippedMetalArmorItems();
    return {
      version: VERSION,
      initialized: !!deps,
      skillXpListenerInstalled,
      thresholds: [...TEMPER_XP_THRESHOLDS],
      lastTemperReason,
      visualRefreshes,
      processedVisualCacheSize: processedLayerUrlPromises.size,
      portraitAssetResolverReady: typeof window.resolvePortraitAssetUrl === 'function', // Pixel Probe exposes whether metal source art can resolve through the portrait asset root.
      portraitResolution: Object.fromEntries(portraitResolutionDebug),
      hybridHelmRules: { id: HELM_BLUEPRINT_ID, woolCost: HELM_WOOL_COST, woolVariants: HELM_WOOL_VARIANTS, townEligibleMetal: (deps?.VERDIGRIS_METAL_KEYS || []).filter(key => DENSITY_G_CM3[key] && (window.TownMine?.filterMetalKeysForTownValue?.(deps.VERDIGRIS_METAL_KEYS, window.TownMine?.getTownValue?.()) || deps.VERDIGRIS_METAL_KEYS).includes(key)) }, // Pixel Probe/mobile debugging reveals smith recipes and chest-eligible alloys.
      worn: worn.map(item => ({
        uid: item.uid,
        blueprintId: baseCosmeticId(item),
        slot: item.slot,
        metalKey: item.metalKey,
        temperXp: temperXp(item),
        temperLevel: temperLevel(item),
        verdigrisFraction: verdigrisFraction(item),
        treatment: clone(treatment(item)),
        weight: weightForItem(item),
        visual: {
          sourceHex: blueprintForItem(item)?.sourceHex || null, // Pixel Probe confirms which authored source-key family is being replaced.
          targetHex: metalDef(item.metalKey)?.hex || null, // Used to verify the selected alloy color reached the material renderer.
        },
      })),
      owned: ownedMetalArmor().map(item => ({
        uid: item.uid,
        blueprintId: baseCosmeticId(item),
        slot: item.slot,
        metalKey: item.metalKey,
        temperXp: temperXp(item),
        temperLevel: temperLevel(item),
        weightUnits: Number(item.weightUnits) || 0,
      })),
      knownBlueprints: learnBlueprints(), // Included in mobile Pixel Probe reports.
      lastError,
    };
  }

  function diagnosticsText() {
    const snapshot = debugSnapshot();
    if (!snapshot.worn.length) return `Metal armor blueprints: ${snapshot.knownBlueprints.join(', ') || 'none'} · Temper: none equipped · skill listener ${skillXpListenerInstalled ? 'ready' : 'missing'}`;
    const items = snapshot.worn.map(item => `${item.blueprintId}@${item.slot} ${item.metalKey} ${item.temperXp}/${MAX_TEMPER_XP}xp T${item.temperLevel}/5 ${Math.round(item.verdigrisFraction * 100)}%v ${item.weight.weightUnits.toFixed(2)}wu source=${item.visual?.sourceHex || '-'}→target=${item.visual?.targetHex || '-'}`).join(' | ');
    const renderState = Object.entries(snapshot.portraitResolution || {}).map(([id, rec]) => `${id}@${rec.slot || '?'} layers=${rec.layerCount}`).join(' | ') || 'no resolved metal portrait groups yet';
    const resolverState = snapshot.portraitAssetResolverReady ? 'asset-resolver=ready' : 'asset-resolver=MISSING';
    const errorState = snapshot.lastError ? ` error="${snapshot.lastError}"` : '';
    return `Metal armor Temper: ${items} · portrait ${renderState} · ${resolverState} · skill listener ${skillXpListenerInstalled ? 'ready' : 'missing'}${errorState}`;
  }

  function init(injectedDeps) {
    deps = injectedDeps || deps;
    installSkillXpListener();
    const gear = deps?.getGearInventory?.();
    let changed = false;
    for (const item of (gear?.clothingItems || [])) if (normalizeItem(item)) changed = true;
    let packChanged = false; // Festival prizes can enter the world-scoped pack before any equipment interaction.
    for (const item of (deps?.getPackClothing?.() || [])) if (normalizeItem(item)) packChanged = true;
    for (const item of Object.values(gear?.clothing || {})) if (normalizeItem(item)) changed = true;
    if (changed) deps?.saveGearInventory?.();
    if (packChanged) deps?.saveMemberWorldData?.();
    return true;
  }

  window.MetalArmorSystem = Object.freeze({
    version: VERSION,
    CRAFT_ID_MARKER,
    TREATMENT_BAR_COST,
    TREATMENT_LABOR_GOLD,
    TEMPER_XP_THRESHOLDS,
    MAX_TEMPER_XP,
    DENSITY_G_CM3,
    KG_PER_WEIGHT_UNIT,
    PORTRAIT_MARKER_KEY,
    ARMOR_BLUEPRINTS,
    METAL_VISUAL_FALLBACKS, // Rank-tier alloy catalog shared with Statue Author (no duplicate weapon-metal list).
    init,
    baseCosmeticId,
    blueprintForId,
    blueprintForItem,
    isMetalArmor,
    normalizeItem,
    temperXp,
    temperLevel,
    verdigrisFraction,
    weightForBlueprintMetal,
    weightForItem,
    spriteForBlueprintAppearance,
    portraitStateForItem,
    portraitStateForGroup,
    wearSlotsFor,
    wornSlotOf,
    wornArticles,
    portraitAlternateArticle,
    isMetalPortraitLayer,
    reportResolvedPortraitGroup,
    defaultPortraitState,
    metalArmorDescriptors,
    decorateBodyColorsWithMetalArmor,
    decorateAvatarDataWithMetalArmor,
    visualOptions,
    preparePortraitLayers,
    applyImageVisual,
    awardExperience,
    equippedMetalArmorItems,
    ownedMetalArmor,
    ownedForBlueprintMetal,
    detailText,
    makeCraftedItem,
    treasureEligibleMetalKey,
    prepareFestivalHelmPrize,
    learnBlueprints,
    renderSmithyCraftSection,
    smithyGearItems,
    debugSnapshot,
    diagnosticsText,
    __test: Object.freeze({
      baseCosmeticId,
      temperLevelForXp,
      quantizedVerdigrisFraction,
      treatmentText,
      makeCraftedItem,
      treatmentSignature,
      isLegacySmithMetalItem,
      craft,
      applyTreatment,
    }),
  });
  window.__metalArmorDebug = debugSnapshot;
})();
