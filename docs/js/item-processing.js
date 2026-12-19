(() => {
  'use strict';

  // Processing-station recipe resolution (getProcessingOutput/
  // getProcessingOutputs), berry/dew/alcohol key & color derivation, and
  // item-wheel eligibility (isWheelEligible), extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern as its
  // siblings. Every dependency here is a `const` never reassigned
  // wholesale or a stable `function` declaration, except `inventoryItems`
  // (declared later in game.js than this cluster originally sat, so it's
  // a getter to stay forward-reference-safe regardless of init() timing).
  let deps = null;
  const processedDefinitions = new Map(); // Records completed output definitions so their processing stages survive reloading the member.
  function init(injectedDeps) { deps = injectedDeps; }

  // Unmodified hours for a single manually operated processor. Used by production jobs and every ingredient-stage buff.
  const BASE_PROCESS_HOURS = Object.freeze({
    mashing: 0.5, squeezing: 1, grinding: 1, churning: 2,
    drying: 24, smoking: 8, barrelAging: 168, vaseAging: 72,
    grindingFeed: 1, composting: 72, teaGrinding: 0.5, cooking: 0.75, alchemyBrewing: 2,
  });
  function baseProcessHours(methodId) { return BASE_PROCESS_HOURS[methodId] || 1; }
  function processBuffMultiplier(methodId) {
    // Slower manual work has diminishing per-step returns, but chained steps multiply (no artificial overall cap).
    return 1 + Math.log2(1 + baseProcessHours(methodId)) / 2;
  }
  // Cooking is terminal, including saved oil or margarine produced from a cooked dish before this guard existed.
  function hasCookedOrigin(inputKey, input = deps?.ITEM_DEFS?.[inputKey]) {
    if (!input) return false;
    const tags = Array.isArray(input.tags) ? input.tags : []; // Older saved cooked items may have only their tag, rather than isCookedFood.
    if (input.isCookedFood || tags.some(tag => String(tag).toLowerCase() === 'cooked food')) return true;
    const ancestors = [inputKey, input.cookingProcessSourceKey, ...(Array.isArray(input.ingredientKeys) ? input.ingredientKeys : [])]; // Used to recover cooked ancestry even when older saves lost the explicit source field.
    return ancestors.some(key => typeof key === 'string' && (/^food_/i.test(key) || deps?.ITEM_DEFS?.[key]?.isCookedFood));
  }

  // Every manual and automated station uses this shared eligibility gate.
  function canProcess(methodId, inputKey, input = deps?.ITEM_DEFS?.[inputKey]) {
    if (!input || !methodId || hasCookedOrigin(inputKey, input)) return false;
    const tags = Array.isArray(input.tags) ? input.tags : []; // Used to recognize legacy processed fats without saved provenance.
    const steps = Array.isArray(input.cookingProcessSteps) ? input.cookingProcessSteps : []; // Persisted history blocks repeating any previous method, not just the most recent one.
    if (steps.some(step => step?.method === methodId) || input.cookingProcessLastMethod === methodId) return false;
    if (methodId === 'squeezing' && (
      input.cookingCategories?.includes('oil') || tags.some(tag => ['oil', 'lard', 'rendered fat'].includes(String(tag).toLowerCase())) ||
      (input.cat === 'processed' && /(?:Oil|Lard)$/i.test(inputKey))
    )) return false; // Old fish oils retain a Fish tag, but rendered fat is never fresh fish to squeeze again.
    return true;
  }

  function gameHour() {
    return window.CalendarSystem?.getAbsoluteGameHour?.() ?? NaN;
  }
  function formatProcessHours(hours) {
    const n = Math.max(0, Number(hours) || 0); // Used by station actions and Farm tab countdowns.
    return `${Number(n.toFixed(1))} in-game h`;
  }
  // Shared product names are not stack identities: their source, buffs and history can differ.
  const SHARED_PRODUCT_KEYS = new Set(['butter', 'margarine', 'stinkButter', 'uumkaoiiCheese']); // Legacy keys remain valid for existing saves and pending jobs.
  function stableProductSignature(value) {
    return JSON.stringify(value, (_key, part) => part && typeof part === 'object' && !Array.isArray(part)
      ? Object.fromEntries(Object.keys(part).sort().map(key => [key, part[key]])) : part);
  }
  function withProductIdentity(output, inputKey) {
    if (!SHARED_PRODUCT_KEYS.has(output.key)) return output;
    const productKey = output.key; // Used for the legacy product family without merging unlike batches.
    const variant = {
      ...output,
      processingProductKey: productKey,
      ingredientKeys: output.ingredientKeys?.length ? output.ingredientKeys : [inputKey],
      giftIngredientKeys: output.giftIngredientKeys?.length ? output.giftIngredientKeys : [inputKey],
    };
    const signature = stableProductSignature(variant); // Independent of query order, current stock, input star tier and save/load timing.
    let hashA = 2166136261, hashB = 5381; // Two independent compact hashes for the persistent variant key.
    for (let index = 0; index < signature.length; index++) {
      const code = signature.charCodeAt(index);
      hashA = Math.imul(hashA ^ code, 16777619);
      hashB = Math.imul(hashB, 33) ^ code;
    }
    return { ...variant, key: productKey + '__p' + (hashA >>> 0).toString(36) + '_' + (hashB >>> 0).toString(36) };
  }

  function enrichOutputs(methodId, inputKey, outputs) {
    if (!canProcess(methodId, inputKey) || !Array.isArray(outputs) || !outputs.length ||
        outputs.some(output => output?.key === inputKey)) return null; // No repeats, cooked inputs, or zero-change recipes can create new buff steps.
    const input = deps?.ITEM_DEFS?.[inputKey]; // Used to propagate the original ingredient's buffs through each production step.
    const tier = window.HobunjiCookingData?.processingTiers?.[input?.cookingProcessingTier];
    const inherited = Number.isFinite(Number(input?.cookingProcessMultiplier)) && input?.cookingProcessMultiplier != null
      ? Number(input.cookingProcessMultiplier) : (Number(tier?.multiplier) || 1);
    const factor = processBuffMultiplier(methodId); // Each independent processor multiplies, never adds, its buff contribution.
    return outputs.map(output => {
      if (!output || ['grindingFeed', 'composting'].includes(methodId) || output.cat === 'material') return output;
      if (output.cookingProcessSourceKey === inputKey && output.cookingProcessLastMethod === methodId) return output;
      return withProductIdentity({
        ...output,
        ...(input?.cookingPrimaryEffect && !output.cookingPrimaryEffect ? { cookingPrimaryEffect: input.cookingPrimaryEffect } : {}),
        ...(input?.foodEffects && !output.foodEffects ? { foodEffects: { ...input.foodEffects } } : {}),
        ...(input?.cookingBaseBoost && !output.cookingBaseBoost ? { cookingBaseBoost: input.cookingBaseBoost } : {}),
        ...(input?.cookingCategories?.length && !output.cookingCategories?.length ? { cookingCategories: [...input.cookingCategories] } : {}),
        cookingProcessMultiplier: inherited * factor,
        cookingProcessSteps: [...(Array.isArray(input?.cookingProcessSteps) ? input.cookingProcessSteps : []), { method: methodId, baseHours: baseProcessHours(methodId), multiplier: factor }],
        cookingProcessSourceKey: inputKey,
        cookingProcessLastMethod: methodId,
        cookingProcessingTier: output.cookingProcessingTier || input?.cookingProcessingTier || 'raw', // Keep legacy tier labels for existing consumers; the explicit stage multiplier takes precedence in buff math.
      }, inputKey);
    });
  }

  function processButtonLabel(methodId, inputKey, output) {
    const methodVerb = ({ mashing: 'Mash', squeezing: 'Squeeze', grinding: 'Grind', drying: 'Dry', smoking: 'Smoke', barrelAging: 'Age', vaseAging: 'Age' })[methodId] || 'Process';
    return methodVerb + ' → ' + output.icon + ' · ' + formatProcessHours(baseProcessHours(methodId));
  }

  function methodIdleLabel(methodId) {
    return ({
      mashing: 'Needs mashable item', squeezing: 'Needs squeezable item', grinding: 'Needs grindable item',
      drying: 'Needs wet/fresh item', smoking: 'Needs meat/fish', barrelAging: 'Needs juice/dew', vaseAging: 'Needs milk/curd'
    })[methodId] || 'Needs ingredient';
  }

  function isBerryKey(key) {
    return ['redberries', 'blueberries', 'yellowberries', 'whiteberries', 'blackberries'].includes(key);
  }

  function berryBaseName(key) {
    return ({ redberries: 'Redberry', blueberries: 'Blueberry', yellowberries: 'Yellowberry', whiteberries: 'Whiteberry', blackberries: 'Blackberry' })[key] || (deps.ITEM_DEFS[key]?.label || key);
  }

  // Berries literally have their color in their name — used to recolor
  // their Jam (jar_liquid.png) and Wine (bottle_wine.png) sprites.
  const BERRY_COLORS = {
    redberries: 0xD93A3A, blueberries: 0x3F63D9, yellowberries: 0xE0C93A,
    whiteberries: 0xF2EFE6, blackberries: 0x241A2E,
  };

  // Ingredient colors used by alcohol recipes whose raw item has no
  // recolorable sprite of its own. These feed mixedIngredientColor below.
  const ALCOHOL_INGREDIENT_COLORS = {
    // Fallbacks mirror the sampled edible/body colors from crop-sprite-art.js
    // in case a processor resolves before that presentation bridge patches the
    // canonical crop definition.
    needlegrain: 0x293827,
    heftroot: 0xAAA07C,
    garlink: 0xD1D1CB,
    ongyums: 0x627F20,
  };
  // Alcohol words accepted by normalizeAlcoholItemDef, shared with the
  // drinking system's classification so every alcoholic output gets the
  // same bottle treatment even when a new recipe is added later.
  const ALCOHOL_ITEM_TERMS = new Set(['alcohol', 'wine', 'sake', 'vodka', 'nectar', 'airag', 'liquor', 'spirit', 'spirits', 'beer', 'ale', 'mead', 'cider']);

  function isAlcoholItemDef(def) {
    if (!def) return false;
    // Normalized tags are checked exactly before the label/tag text fallback.
    const tags = (def.tags || []).map(tag => String(tag).toLowerCase());
    if (tags.some(tag => ALCOHOL_ITEM_TERMS.has(tag))) return true;
    // The fallback catches authored alcohol labels that omitted a canonical tag.
    const searchable = `${def.label || ''} ${tags.join(' ')}`.toLowerCase();
    return /\b(alcohol|wine|sake|vodka|nectar|airag|liquor|spirits?|beer|ale|mead|cider)\b/.test(searchable);
  }

  function ingredientColorForItem(key) {
    // ingredientColor is the semantic food/material color; spriteColor remains
    // presentation-only and may be absent when an authored source PNG must not
    // be recolored (notably the four harvested crop sprites).
    const def = deps.ITEM_DEFS[key];
    return def?.ingredientColor ?? def?.spriteColor ?? BERRY_COLORS[key] ?? ALCOHOL_INGREDIENT_COLORS[key] ?? null;
  }

  function mixedIngredientColor(ingredientKeys, fallback = 0x8A5FB0) {
    // Valid ingredient colors are averaged here for multi-ingredient alcohol.
    const colors = (ingredientKeys || []).map(ingredientColorForItem).filter(color => Number.isFinite(color));
    if (!colors.length) return fallback;
    // RGB totals are consumed by the average returned below.
    const totals = colors.reduce((sum, color) => ({
      r: sum.r + ((color >> 16) & 255),
      g: sum.g + ((color >> 8) & 255),
      b: sum.b + (color & 255),
    }), { r: 0, g: 0, b: 0 });
    // Count keeps each channel's ingredient average consistent.
    const count = colors.length;
    return (Math.round(totals.r / count) << 16)
      | (Math.round(totals.g / count) << 8)
      | Math.round(totals.b / count);
  }

  function normalizeAlcoholItemDef(def) {
    if (!isAlcoholItemDef(def)) return def;
    def.swigsPerBottle = Math.max(1, Math.round(Number(def.swigsPerBottle) || 4));
    def.spriteIcon = 'bottle_wine.png';
    def.spriteMode = 'keyed';
    def.spriteColor = mixedIngredientColor(def.ingredientKeys, def.spriteColor ?? 0x8A5FB0);
    return def;
  }

  // The 7 Uumkao'ii dew colors and their per-color processed-item keys —
  // shared by getProcessingOutputs (squeezing dew -> milk+curds) and
  // getProcessingOutput's barrelAging branch (milk -> nectar). "white"
  // uses the uumkaoii-prefixed key spelling from the reference cooking
  // spec (avoids colliding with any future generic "white dairy" family).
  const DEW_COLOR_KEYS = ['yellow', 'green', 'blue', 'orange', 'red', 'purple', 'white'];
  function dewItemKey(color) { return color + 'Dew'; }
  function dewMilkKey(color) { return color === 'white' ? 'uumkaoiiWhiteDewMilk' : color + 'DewMilk'; }
  function dewCurdsKey(color) { return color === 'white' ? 'uumkaoiiWhiteDewCurds' : color + 'DewCurds'; }
  function dewColorFromMilkOrCurdsKey(key) {
    for (const color of DEW_COLOR_KEYS) {
      if (key === dewMilkKey(color) || key === dewCurdsKey(color)) return color;
    }
    return null;
  }

  // Processed-good sale values scale with their input so a processor is
  // worth its time at every input price (a flat +5 was ~60% on a cheap
  // berry but ~8% on a rare fish). `floor` keeps tiny/unknown inputs sane.
  // Balance guardrails: scripts/test-economy-progression.js.
  const PROCESSING_VALUE = Object.freeze({
    juice: { mult: 1.4, floor: 4 },
    jam: { mult: 1.6, floor: 5 },
    driedBerry: { mult: 1.5, floor: 4 },
    wine: { mult: 1.6, floor: 10 }, // Applied to the juice, so ~2.25x the raw berry.
    mash: { mult: 1.25, floor: 3 },
    flour: { mult: 1.5, floor: 4 },
    spirit: { mult: 2.5, floor: 10 }, // Barrel-aged sake/vodka straight from the raw crop.
    preservedProtein: { mult: 1.4, floor: 4, minGain: 7 }, // Smoked/dried/jerky; minGain preserves the old +7 on cheap meat.
    dewMilk: { mult: 0.7, floor: 6 }, // Squeezing yields Milk AND Curds from one dew, so each output is under 1x.
    dewCurds: { mult: 0.75, floor: 6 },
    nectar: { mult: 1.6, floor: 14 },
    dairy: { mult: 1.4, floor: 6 }, // Gar-wolf butter/cream.
    cheese: { mult: 2.2, floor: 20 }, // Vase-aged; slowest processor.
    airag: { mult: 2.2, floor: 20 },
  });
  function processedValue(kind, inputValue) {
    const rule = PROCESSING_VALUE[kind];
    const base = Math.max(0, Number(inputValue) || 0);
    const scaled = Math.round(base * rule.mult);
    return Math.max(rule.floor, rule.minGain ? Math.max(scaled, base + rule.minGain) : scaled);
  }

  // Cooking metadata for a processed good, so it can fill the same recipe slots
  // as the ingredient it came from. The source's primary effect and base boost
  // carry over, and the higher processing tier (see HobunjiCookingData
  // .processingTiers) is what makes a processed ingredient contribute more
  // buff than the raw one. Items already authored in cooking-data.js keep
  // their own metadata and must not be passed through here.
  const PROTEIN_CATEGORIES = ['meat', 'poultry', 'fish', 'mollusk'];
  function cookingFromSource(input, categories, tier, fallbackEffect) {
    return {
      cookingCategories: [...new Set(categories)],
      cookingPrimaryEffect: input.cookingPrimaryEffect || fallbackEffect,
      cookingBaseBoost: Math.max(1, Number(input.cookingBaseBoost) || 1),
      cookingProcessingTier: tier,
      cookingDefaultStars: Math.max(1, Math.min(5, Number(input.cookingDefaultStars) || 3)),
      ...(input.foodEffects ? { foodEffects: { ...input.foodEffects } } : {}), // Hybrid ingredient traits persist through grinding, mashing and preserving.
    };
  }

  // Meat/fish/mollusk categories of a raw protein: its cooking categories when it has them, else derived from tags (not every butchered meat is in cooking-data yet).
  const proteinFallbackEffect = input => (proteinCategories(input).includes('fish') || proteinCategories(input).includes('mollusk') ? 'fishing' : 'strength'); // Same fallbacks as the authored smokedMeat / fish ingredients.
  function proteinCategories(input) {
    const fromCooking = (input.cookingCategories || []).filter(category => PROTEIN_CATEGORIES.includes(category));
    if (fromCooking.length) return fromCooking;
    const tags = (input.tags || []).map(tag => String(tag).toLowerCase());
    return PROTEIN_CATEGORIES.filter(category => tags.includes(category));
  }

  // Single-output recipes. getProcessingOutputs (below) wraps this for
  // the common case and special-cases the one recipe — squeezing
  // Uumkao'ii dew — that jointly produces two outputs from one input.
  function getProcessingOutput(methodId, inputKey) {
    const input = deps.ITEM_DEFS[inputKey];
    if (!canProcess(methodId, inputKey, input)) return null;
    if (methodId === 'squeezing' && isBerryKey(inputKey)) {
      const base = berryBaseName(inputKey);
      return { key: inputKey + 'Juice', icon: '🧃', label: base + ' Juice', cat: 'processed', sellPrice: processedValue('juice', input.sellPrice), tags: ['Processed', 'Juice', 'Fruit'], desc: 'Sweet liquid squeezed from ' + input.label.toLowerCase() + '.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, ['sweetLiquid'], 'quick', 'cooking') };
    }
    if (methodId === 'squeezing' && inputKey === 'garWolfMilk') {
      return { key: 'garWolfButter', icon: '🧈', label: 'Gar-wolf Butter', cat: 'processed', sellPrice: processedValue('dairy', input.sellPrice), tags: ['Processed', 'Butter', 'Gar-wolf'], desc: 'Butter pressed from gar-wolf milk.', giftIngredientKeys: [inputKey], spriteIcon: 'cheese.png', spriteColor: input.spriteColor, spriteMode: 'direct', ...cookingFromSource(input, ['butter'], 'quick', 'cooking') };
    }
    if (methodId === 'mashing' && isBerryKey(inputKey)) {
      const base = berryBaseName(inputKey);
      return { key: inputKey + 'Jam', icon: input.icon, label: base + ' Jam', cat: 'processed', sellPrice: processedValue('jam', input.sellPrice), tags: ['Processed', 'Jam', 'Sweet Paste'], desc: 'Thick berry preserve made at a pestle station.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, ['sweetPaste', 'fruit'], 'medium', 'cooking'), spriteIcon: 'jar_liquid.png', spriteColor: BERRY_COLORS[inputKey], spriteMode: 'keyed' };
    }
    if (methodId === 'mashing' && inputKey === 'garWolfMilk') {
      return { key: 'garWolfCream', icon: '🍦', label: 'Gar-wolf Cream', cat: 'processed', sellPrice: processedValue('dairy', input.sellPrice), tags: ['Processed', 'Cream', 'Gar-wolf'], desc: 'Cream worked from gar-wolf milk.', giftIngredientKeys: [inputKey], spriteIcon: 'cheese.png', spriteColor: input.spriteColor, spriteMode: 'direct' };
    }
    if (methodId === 'mashing' && inputKey === 'blackMustardSeed') return { key: 'blackMustardPaste', icon: '🟤', label: 'Black Mushtard Paste', cat: 'processed', sellPrice: 13, tags: ['Processed', 'Pungent Paste', 'Spice'], desc: 'Hot pungent paste made from black mushtard seed.', giftIngredientKeys: [inputKey] };
    if (methodId === 'mashing' && inputKey === 'greenMustardSeed') return { key: 'greenMustardPaste', icon: '🟢', label: 'Green Mushtard Paste', cat: 'processed', sellPrice: 12, tags: ['Processed', 'Pungent Paste', 'Spice'], desc: 'Fresh pungent paste made from green mushtard seed.', giftIngredientKeys: [inputKey] };
    if (methodId === 'mashing' && ['heftroot', 'garlink', 'ongyums', 'blackMustard', 'greenMustard'].includes(inputKey)) return { key: inputKey + 'Mash', icon: '🥣', label: 'Mashed ' + input.label, cat: 'processed', sellPrice: processedValue('mash', input.sellPrice), tags: ['Processed', 'Mash'], desc: 'Mashed crop base for future cooking recipes.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, input.cookingCategories?.length ? input.cookingCategories : ['vegetable'], 'quick', 'cooking') };
    if (methodId === 'grinding' && inputKey === 'needlegrain') return { key: 'needlegrainFlour', icon: '🌾', label: 'Needlegrain Flour', cat: 'processed', sellPrice: processedValue('flour', input.sellPrice), tags: ['Processed', 'Flour', 'Grain'], desc: 'Ground needlegrain flour for noodles and bread.', giftIngredientKeys: [inputKey] , ...cookingFromSource(input, ['flour', 'processedCrop'], 'quick', 'cooking') };
    if (methodId === 'grinding' && inputKey === 'heftroot') return { key: 'heftrootFlour', icon: '🟡', label: 'Heftroot Flour', cat: 'processed', sellPrice: processedValue('flour', input.sellPrice), tags: ['Processed', 'Flour', 'Starch'], desc: 'Ground heftroot flour for yellow noodles and bread.', giftIngredientKeys: [inputKey] , ...cookingFromSource(input, ['flour', 'processedCrop'], 'quick', 'cooking') };
    if (methodId === 'grinding' && inputKey === 'blackMustardSeed') return { key: 'blackMustardPowder', icon: '⚫', label: 'Black Mushtard Powder', cat: 'processed', sellPrice: 11, tags: ['Processed', 'Powder', 'Spice'], desc: 'Ground black mushtard powder.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, ['spice'], 'quick', 'cooking') };
    if (methodId === 'grinding' && inputKey === 'greenMustardSeed') return { key: 'greenMustardPowder', icon: '🥬', label: 'Green Mushtard Powder', cat: 'processed', sellPrice: 10, tags: ['Processed', 'Powder', 'Spice'], desc: 'Ground green mushtard powder.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, ['spice'], 'quick', 'cooking') };
    // Feed Grinder (barn interior fixture) — harvested crops grind into
    // Plant Fodder, raw meat and fish grind into Meat Fodder. Mulch is
    // deliberately not a valid input (it's clearing waste, not feed).
    // Checked live off cropData/ITEM_DEFS tags rather than a Set
    // snapshotted at load — fish items in particular only get merged
    // into ITEM_DEFS asynchronously (see fish-catalog.js's
    // registerItems), well after this file's own top-level code runs.
    // Reuses this same generic "hold a valid item, interact" processing
    // pipeline rather than a one-off — see PROCESSING_FURNITURE_DEFS.feedGrinder.
    if (methodId === 'grindingFeed' && deps.cropData[inputKey]) {
      return { key: 'plantFodder', icon: deps.ITEM_DEFS.plantFodder.icon, label: deps.ITEM_DEFS.plantFodder.label, cat: 'material', sellPrice: deps.ITEM_DEFS.plantFodder.sellPrice, tags: deps.ITEM_DEFS.plantFodder.tags, desc: deps.ITEM_DEFS.plantFodder.desc };
    }
    if (methodId === 'grindingFeed' && (input.tags?.includes('Meat') || input.tags?.includes('Fish'))) {
      return { key: 'meatFodder', icon: deps.ITEM_DEFS.meatFodder.icon, label: deps.ITEM_DEFS.meatFodder.label, cat: 'material', sellPrice: deps.ITEM_DEFS.meatFodder.sellPrice, tags: deps.ITEM_DEFS.meatFodder.tags, desc: deps.ITEM_DEFS.meatFodder.desc };
    }
    const tags = input.tags || []; // Raw meat/fish preservation is shared by furniture and farm buildings.
    const rawProtein = !tags.includes('Processed') && (tags.includes('Meat') || tags.includes('Fish') || tags.includes('Mollusk'));
    if ((methodId === 'smoking' || methodId === 'drying') && rawProtein) {
      const jerky = methodId === 'drying' && tags.includes('Meat'); // Meat drying yields jerky; fish/mollusks remain dried goods.
      const prefix = jerky ? 'Jerky' : (methodId === 'smoking' ? 'Smoked' : 'Dried'); // The source ingredient identity survives processing.
      return { key: inputKey + prefix, icon: input.icon, label: jerky ? input.label + ' Jerky' : prefix + ' ' + input.label,
        cat: 'processed', sellPrice: processedValue('preservedProtein', input.sellPrice),
        tags: [...new Set(['Processed', prefix, 'Food', 'Ingredient', ...tags.filter(tag => ['Meat', 'Fish', 'Mollusk'].includes(tag))])],
        desc: 'Preserved ' + input.label + '.', giftIngredientKeys: [inputKey], spriteIcon: input.spriteIcon, spriteColor: input.spriteColor, spriteMode: input.spriteMode,
        ...cookingFromSource(input, proteinCategories(input), 'medium', proteinFallbackEffect(input)) };
    }
    if (methodId === 'composting' && (deps.cropData[inputKey] || ['crop', 'food', 'meal', 'cooked'].includes(input.cat) || tags.some(tag => ['Food', 'Ingredient', 'Meal', 'Fruit', 'Meat', 'Fish', 'Egg', 'Vegetable', 'Grain'].includes(tag)))) {
      return { key: 'compostFertilizer', icon: '🍂', label: 'Compost Fertilizer', cat: 'material', sellPrice: 2, tags: ['Fertilizer'], desc: 'Apply from a compost bin to planted farm crops; 25% faster growth for one harvest.' };
    }
    if (methodId === 'drying' && isBerryKey(inputKey)) return { key: inputKey + 'Dried', icon: input.icon, label: 'Dried ' + input.label, cat: 'processed', sellPrice: processedValue('driedBerry', input.sellPrice), tags: ['Processed', 'Dried', 'Fruit'], desc: 'Dried berries. Dry-default crops are not valid drying inputs.', giftIngredientKeys: [inputKey], ...cookingFromSource(input, ['fruit'], 'quick', 'cooking') };
    if (methodId === 'barrelAging' && /Juice$/.test(inputKey)) {
      const berryKey = inputKey.replace(/Juice$/, '');
      return { key: inputKey.replace(/Juice$/, 'Wine'), icon: '🍷', label: input.label.replace(/ Juice$/, ' Wine'), cat: 'processed', sellPrice: processedValue('wine', input.sellPrice), tags: ['Processed', 'Wine', 'Aged'], desc: 'Barrel-aged fruit wine.', ingredientKeys: [berryKey], giftIngredientKeys: [berryKey], spriteIcon: 'bottle_wine.png', spriteColor: BERRY_COLORS[berryKey], spriteMode: 'keyed' };
    }
    if (methodId === 'barrelAging' && dewColorFromMilkOrCurdsKey(inputKey) && /Milk$/.test(inputKey)) {
      const color = dewColorFromMilkOrCurdsKey(inputKey);
      const properLabel = color.charAt(0).toUpperCase() + color.slice(1);
      return { key: inputKey.replace(/Milk$/, 'Nectar'), icon: '🍷', label: properLabel + " Uumkao'ii Nectar", cat: 'processed', sellPrice: processedValue('nectar', input.sellPrice), tags: ['Processed', 'Nectar', "Uumkao'ii", 'Aged'], desc: 'Barrel-aged Uumkao\'ii milk.', ingredientKeys: [inputKey], giftIngredientKeys: [inputKey], spriteIcon: 'bottle_wine.png', spriteColor: input.spriteColor, spriteMode: 'keyed' };
    }
    if (methodId === 'barrelAging' && inputKey === 'needlegrain') {
      return { key: 'needlegrainSake', icon: '🍶', label: 'Needlegrain Sake', cat: 'processed', sellPrice: processedValue('spirit', input.sellPrice), tags: ['Processed', 'Sake', 'Aged', 'Needlegrain'], desc: 'Barrel-aged needlegrain liquor, colored like dark pine needles.', ingredientKeys: [inputKey], giftIngredientKeys: [inputKey], spriteIcon: 'bottle_wine.png', spriteColor: 0x293827, spriteMode: 'keyed' };
    }
    if (methodId === 'barrelAging' && inputKey === 'heftroot') {
      return { key: 'heftrootVodka', icon: '🥃', label: 'Heftroot Vodka', cat: 'processed', sellPrice: processedValue('spirit', input.sellPrice), tags: ['Processed', 'Vodka', 'Aged', 'Heftroot'], desc: 'Barrel-aged heftroot spirit, yellow-tan like ripe heftroot.', ingredientKeys: [inputKey], giftIngredientKeys: [inputKey], spriteIcon: 'bottle_wine.png', spriteColor: 0xAAA07C, spriteMode: 'keyed' };
    }
    if (methodId === 'barrelAging' && inputKey === 'garWolfMilk') {
      return { key: 'garWolfAirag', icon: '🍶', label: 'Gar-wolf Airag', cat: 'processed', sellPrice: processedValue('airag', input.sellPrice), tags: ['Processed', 'Airag', 'Aged', 'Gar-wolf'], desc: 'Barrel-fermented gar-wolf milk.', ingredientKeys: [inputKey], giftIngredientKeys: [inputKey], spriteIcon: 'bottle_wine.png', spriteColor: input.spriteColor, spriteMode: 'keyed' };
    }
    if (methodId === 'vaseAging' && dewColorFromMilkOrCurdsKey(inputKey) && /Curds$/.test(inputKey)) {
      return { key: 'uumkaoiiCheese', icon: '🧀', label: "Uumkao'ii Cheese", cat: 'processed', sellPrice: processedValue('cheese', input.sellPrice), tags: ['Processed', 'Cheese', "Uumkao'ii", 'Aged'], desc: 'Vase-aged ' + input.label.toLowerCase() + '.', spriteIcon: 'cheese.png', spriteColor: 0xD9A441, spriteMode: 'direct', ...cookingFromSource(input, ['cheese', 'uumkaoiiCheese'], 'long', 'farming') };
    }
    if (methodId === 'vaseAging' && inputKey === 'garWolfMilk') {
      return { key: 'garWolfCheese', icon: '🧀', label: 'Gar-wolf Cheese', cat: 'processed', sellPrice: processedValue('cheese', input.sellPrice), tags: ['Processed', 'Cheese', 'Gar-wolf', 'Aged'], desc: 'Vase-aged gar-wolf milk.', giftIngredientKeys: [inputKey], spriteIcon: 'cheese.png', spriteColor: input.spriteColor, spriteMode: 'direct', ...cookingFromSource(input, ['cheese'], 'long', 'cooking') };
    }
    return null;
  }

  // Wraps getProcessingOutput in an array, except for the one recipe that
  // jointly produces two items from a single input in a single action:
  // squeezing raw Uumkao'ii dew into both Milk and Curds at once.
  function getProcessingOutputs(methodId, inputKey) {
    const input = deps.ITEM_DEFS[inputKey];
    if (!canProcess(methodId, inputKey, input)) return null;
    if (inputKey === 'feyHeftroot') {
      const baseOutput = getProcessingOutput(methodId, 'heftroot'); // Share the ordinary root's entire processing recipe list.
      if (baseOutput) {
        if (methodId === 'composting' || methodId === 'grindingFeed') return [baseOutput];
        const suffix = baseOutput.key.startsWith('heftroot') ? baseOutput.key.slice('heftroot'.length) : null; // Keep Fey products separate from ordinary Fortitude stacks.
        if (suffix) return enrichOutputs(methodId, inputKey, [{
          ...baseOutput, key: inputKey + suffix,
          label: baseOutput.label.replace(/heftroot/i, 'Fey Heftroot'),
          ingredientKeys: [inputKey], giftIngredientKeys: [inputKey],
          ...cookingFromSource(input, baseOutput.cookingCategories?.length ? baseOutput.cookingCategories : input.cookingCategories || [], baseOutput.cookingProcessingTier || 'quick', 'feySight'),
        }]);
      }
    }
    const cultivar = window.CropVarieties?.ensure?.(inputKey); // Only harvested variety keys resolve; seeds remain ineligible.
    if (cultivar) {
      const baseOutput = getProcessingOutput(methodId, cultivar.family); // Existing species recipes stay the one authoritative recipe list.
      if (baseOutput) {
        if (methodId === 'composting' || methodId === 'grindingFeed') return [baseOutput]; // Fodder and fertilizer are generic, not genetic.
        const suffix = baseOutput.key.startsWith(cultivar.family) ? baseOutput.key.slice(cultivar.family.length) : null;
        if (suffix) {
          return enrichOutputs(methodId, inputKey, [{
            ...baseOutput, key: inputKey + suffix,
            label: baseOutput.label.replace(deps.ITEM_DEFS[cultivar.family]?.label || cultivar.family, input.label),
            ingredientKeys: [inputKey], giftIngredientKeys: [inputKey], spriteColor: cultivar.color,
            ...cookingFromSource(input, baseOutput.cookingCategories?.length ? baseOutput.cookingCategories : input.cookingCategories || [], baseOutput.cookingProcessingTier || 'quick', 'cooking'),
          }]); // Distinct processed keys retain the inherited food-effect pair and never collapse into ordinary flour/jam.
        }
      }
    }
    const dewColorMatch = DEW_COLOR_KEYS.find(color => dewItemKey(color) === inputKey);
    if (methodId === 'squeezing' && dewColorMatch) {
      const color = dewColorMatch;
      const properLabel = color.charAt(0).toUpperCase() + color.slice(1);
      const dewColorHex = input.spriteColor;
      return enrichOutputs(methodId, inputKey, [
        { key: dewMilkKey(color), icon: '🥛', label: properLabel + " Uumkao'ii Milk", cat: 'processed', sellPrice: processedValue('dewMilk', input.sellPrice), tags: ['Processed', 'Milk', "Uumkao'ii", 'Squeezed', 'Not Animal Milk'], desc: 'Milk squeezed from ' + input.label.toLowerCase() + '.', giftIngredientKeys: [inputKey], spriteIcon: 'jar_liquid.png', spriteColor: dewColorHex, spriteMode: 'keyed' },
        { key: dewCurdsKey(color), icon: '🧀', label: properLabel + " Uumkao'ii Curds", cat: 'processed', sellPrice: processedValue('dewCurds', input.sellPrice), tags: ['Processed', 'Curds', "Uumkao'ii", 'Squeezed', 'Not Dairy'], desc: 'Curds squeezed from ' + input.label.toLowerCase() + '.', giftIngredientKeys: [inputKey], spriteIcon: 'cheese.png', spriteColor: dewColorHex, spriteMode: 'direct' },
      ]);
    }
    const modularOutputs = window.HobunjiFoodProcessing?.getProcessingOutputs?.(methodId, inputKey, input); // Used for decoupled nut-oil, lard, and fish-oil vat recipes.
    if (modularOutputs?.length) return enrichOutputs(methodId, inputKey, modularOutputs);
    const single = getProcessingOutput(methodId, inputKey);
    return single ? enrichOutputs(methodId, inputKey, [single]) : null;
  }

  // World-object placement items whose only "held" action is being set
  // up on the ground — see the campfireKitFurniture check in
  // computeActionButtons' held-item branch. Small and hand-maintained
  // because nothing else in the file currently follows this pattern
  // (see the isWheelEligible callers' own audit notes below).
  const HELD_PLACEMENT_ITEM_KEYS = new Set(['campfireKitFurniture']);

  // Whether `key` belongs on the item wheel/scroller at all — i.e.
  // whether selecting it as the held item does anything, either
  // directly (eat/drink/play/plant/flask-throw/read/place) or as the
  // chosen ingredient for a nearby processing station (press, mill,
  // drying rack, smoker, aging barrel/vase, feed grinder). Pure
  // sell-fodder/crafting materials (wood, ore, hides, scrap, treasure
  // tokens, mystery dyes, uncrafted tools, ...) fail every check here —
  // they're still fully visible/usable from the Inventory grid (sell,
  // craft, gift via its own Hold button), just not wheel-cyclable.
  //
  // Every consumer of getActiveInventoryItem()/getInventoryStackItems()
  // was audited before adding this filter (see the commit that
  // introduced it) to confirm nothing legitimately needs a
  // wheel-ineligible item wheel-selected — cooking and alchemy brewing
  // both have their own dedicated ingredient pickers, independent of
  // the wheel.
  function isWheelEligible(key) {
    const def = deps.ITEM_DEFS[key];
    if (!def) return false;
    if (def.useMode === 'gift') return false; // Perfumes must be held with the Inventory Hold action for NPC gifting, not mistaken for edible wheel items.
    if (def.useMode === 'livestock') return true; // Livestock potions are selectable on the ordinary item arch for contextual administration.
    if (def.trinketId) return false; // Collection articles are not wheel-use ingredients.
    if (def.masteryUnlock || def.battleTacticUnlock) return false; // Mastery tablets/scrolls are readable lessons, never wheel ingredients; skip processor discovery on Pack selection.
    if (def.isCookedFood || def.isInstrument) return true;
    if (def.alchemyRecipeScrollId) return true;
    if (HELD_PLACEMENT_ITEM_KEYS.has(key)) return true;
    if (window.AlchemySystem?.REAGENT_DEFS?.[key]) return true;
    const potionPayload = window.AlchemySystem?.POTION_ITEMS?.[key] || (key.startsWith('alchemy_') ? window.AlchemySystem?.parseBrewedItemKey?.(key) : null); // Saved brewed keys can recover their mode before the payload registry is repopulated.
    if (potionPayload) {
      const recipe = window.AlchemySystem?.RECIPE_DEFS?.[potionPayload.recipeId];
      if (recipe?.useMode === 'throw' || recipe?.useMode === 'drink' || recipe?.useMode === 'livestock' || potionPayload.legacyEffects) return true; // Registered recipes also cover older definitions without useMode metadata.
    }
    const bridge = window.HobunjiDrunkGameplayBridge;
    if (bridge?.isFood?.(def) || bridge?.isPotionOrDrink?.(key, def)) return true;
    if (def.seedFor || deps.getInventoryItems().find(item => item.key === key)?.seedFor) return true;
    if (deps.PROCESSING_METHODS.some(method => getProcessingOutputs(method, key))) return true;
    return false;
  }

  // Smoked/dried/jerky stacks and queued batches saved before processed goods carried cooking
  // metadata hold output snapshots (or no definition at all after a reload) without
  // cookingCategories, so the hearth never offered them. The current recipe is the authority.
  const PRESERVED_SUFFIX = /^(.+?)(Smoked|Dried|Jerky)$/;
  function currentPreservedOutput(key, sourceKey) {
    if (!sourceKey || !deps.ITEM_DEFS[sourceKey]) return null;
    for (const method of ['smoking', 'drying']) {
      const current = getProcessingOutputs(method, sourceKey)?.find(output => output?.key === key);
      if (current) return current; // Preserve smoking/drying stage provenance so recovered definitions persist on later saves.
    }
    return null;
  }

  // stock: { itemKey: count }; reconstructs legacy preserved foods and inherited
  // variety flours whose processedDefinitions snapshot was absent or incomplete.
  function repairPreservedDefs(stock) {
    if (!deps?.ITEM_DEFS) return 0; // Late source registration retries after ItemProcessing.init instead of losing older stacks.
    let repaired = 0;
    for (const key of Object.keys(stock || {})) {
      if (!(Number(stock[key]) > 0)) continue;
      const match = PRESERVED_SUFFIX.exec(key); // Existing smoked/dried/jerky recovery retains its original provenance.
      const flourSource = /^(.+)Flour$/.exec(key)?.[1]; // Matches an actual harvested cultivar, not a seed or a generic flour item.
      const flourFamily = flourSource?.startsWith('cv_') ? window.CropVarieties?.produceFamily?.(flourSource) : null;
      const cultivarFlour = flourFamily === 'heftroot' || flourFamily === 'needlegrain'; // Only species with an existing mill recipe can be recovered.
      if ((!match && !cultivarFlour) || (deps.ITEM_DEFS[key]?.cookingCategories?.length && processedDefinitions.has(key))) continue;
      if (cultivarFlour) window.CropVarieties?.ensure?.(flourSource); // Flour may be the only remaining evidence of its parent genotype in this saved bag.
      const current = match ? currentPreservedOutput(key, match[1])
        : getProcessingOutputs('grinding', flourSource)?.find(output => output?.key === key); // Recreate the real mill output, including the inherited Perception trait.
      if (!current?.cookingCategories?.length) continue;
      ensureProcessedItemDef(current);
      repaired++;
    }
    return repaired;
  }

  function isTrackedProcessedOutput(output) {
    return !!output && typeof output.key === 'string' && /^[\w-]+$/.test(output.key) && !Object.hasOwn(Object.prototype, output.key)
      && Number.isFinite(output.cookingProcessMultiplier) && output.cookingProcessMultiplier > 0
      && Array.isArray(output.cookingProcessSteps) && output.cookingProcessSteps.length > 0
      && output.cookingProcessSteps.every(step => step && typeof step.method === 'string')
      && ['tags', 'cookingCategories', 'ingredientKeys', 'giftIngredientKeys'].every(field =>
        output[field] == null || Array.isArray(output[field]));
  }

  // Old pending jobs have their own output snapshots, unlike already mixed legacy bag stock.
  function migrateQueuedOutput(output) {
    if (!SHARED_PRODUCT_KEYS.has(output?.key) || !isTrackedProcessedOutput(output) ||
        typeof output.cookingProcessSourceKey !== 'string' || !output.cookingProcessSourceKey) return output;
    const { stars, count, familyOwned, ...definition } = output; // Buffer quantity and grade must not enter the product identity hash.
    if (definition.key === 'uumkaoiiCheese') {
      definition.cookingCategories = ['cheese', 'uumkaoiiCheese']; // Repair old curd-category snapshots without recomputing their frozen effect or multiplier.
    }
    const migrated = withProductIdentity(definition, definition.cookingProcessSourceKey);
    return { ...migrated, ...(stars == null ? {} : { stars }), ...(count == null ? {} : { count }), ...(familyOwned ? { familyOwned: true } : {}) };
  }

  function serializeProcessedDefinitions() {
    return JSON.parse(JSON.stringify([...processedDefinitions.values()]));
  }

  function getProcessedDefinition(key) {
    const definition = processedDefinitions.get(key); // Shared storage snapshots one identity rather than serializing the entire registry.
    return definition ? JSON.parse(JSON.stringify(definition)) : null;
  }

  function importProcessedDefinition(output) {
    if (!isTrackedProcessedOutput(output)) return false;
    ensureProcessedItemDef(output);
    return true;
  }

  function restoreProcessedDefinitions(saved) {
    processedDefinitions.clear();
    for (const output of Array.isArray(saved) ? saved : []) importProcessedDefinition(output);
  }

  function ensureProcessedItemDef(output) {
    const savedFlour = output?.cookingProcessLastMethod === 'grinding' && output?.tags?.includes('Flour'); // Old cultivar mills saved the vegetable category instead of the result's flour category.
    if (savedFlour && !output.cookingCategories?.includes('flour')) {
      output = { ...output, cookingCategories: ['flour', 'processedCrop'] }; // Repair already-produced Heftroot/Needlegrain flour without changing its key, quality or inherited buffs.
    }
    if (!output?.cookingCategories?.length) { // Saved batch snapshots predate cooking metadata.
      const current = currentPreservedOutput(output?.key, output?.giftIngredientKeys?.[0]);
      if (current) output = { ...output, ...current, ingredientKeys: output.ingredientKeys, giftIngredientKeys: output.giftIngredientKeys };
    }
    const tags = (output?.tags || []).map(tag => String(tag).toLowerCase()); // Used to migrate fish oils saved when Fish tags also granted the raw-fish cooking category.
    const isFishOil = (tags.includes('fish') || output?.cookingCategories?.includes('fish')) &&
      (tags.includes('oil') || output?.cookingCategories?.includes('oil') || (output?.cat === 'processed' && /Oil$/i.test(output?.key || '')));
    if (isFishOil) {
      output = { ...output, cookingCategories: [...new Set([...(output.cookingCategories || []).filter(category => category !== 'fish'), 'oil'])] };
    } // Keep legacy fats useful as oil without turning them back into fish after a save/load cycle.
    const presentationMetadata = {
      ...(output.icon ? { icon: output.icon } : {}),
      ...(output.label ? { label: output.label } : {}),
      ...(output.cat ? { cat: output.cat } : {}),
      ...(output.sellPrice ? { sellPrice: output.sellPrice } : {}),
      ...(output.tags ? { tags: [...output.tags] } : {}),
      ...(output.desc ? { desc: output.desc } : {}),
      ...(output.spriteIcon ? { spriteIcon: output.spriteIcon, spriteColor: output.spriteColor, spriteMode: output.spriteMode } : {}),
    }; // Used to replace future-source placeholders once an item gains a real processor recipe.
    const cookingMetadata = {
      ...(output.cookingCategories ? { cookingCategories: [...output.cookingCategories] } : {}),
      ...(output.cookingPrimaryEffect ? { cookingPrimaryEffect: window.CookingSystem?.canonicalFoodEffectKey?.(output.cookingPrimaryEffect) || output.cookingPrimaryEffect } : {}),
      ...(output.cookingBaseBoost ? { cookingBaseBoost: output.cookingBaseBoost } : {}),
      ...(output.cookingProcessingTier ? { cookingProcessingTier: output.cookingProcessingTier } : {}),
      ...(output.cookingDefaultStars ? { cookingDefaultStars: output.cookingDefaultStars } : {}),
      ...(output.foodEffects ? { foodEffects: window.CookingSystem?.normalizeFoodEffects?.(output.foodEffects) || { ...output.foodEffects } } : {}), // Canonicalize old Clarity while preserving the full food-buff strengths.
      ...(Number.isFinite(Number(output.cookingProcessMultiplier)) ? { cookingProcessMultiplier: Number(output.cookingProcessMultiplier) } : {}),
      ...(Array.isArray(output.cookingProcessSteps) ? { cookingProcessSteps: output.cookingProcessSteps.map(step => ({ ...step })) } : {}),
      ...(typeof output.cookingProcessSourceKey === 'string' ? { cookingProcessSourceKey: output.cookingProcessSourceKey } : {}),
      ...(typeof output.cookingProcessLastMethod === 'string' ? { cookingProcessLastMethod: output.cookingProcessLastMethod } : {}),
      ...(SHARED_PRODUCT_KEYS.has(output.processingProductKey) ? { processingProductKey: output.processingProductKey } : {}), // Preserve variant family through saved batches and item registration.
    }; // Used to make dynamically generated fats valid hearth ingredients immediately.
    if (isTrackedProcessedOutput(output)) {
      processedDefinitions.set(output.key, { key: output.key, ...presentationMetadata, ...cookingMetadata,
        ingredientKeys: [...(output.ingredientKeys || [])], giftIngredientKeys: [...(output.giftIngredientKeys || [])] });
    }
    if (deps.ITEM_DEFS[output.key]) {
      if (output.ingredientKeys?.length) deps.ITEM_DEFS[output.key].ingredientKeys = [...output.ingredientKeys];
      if (output.giftIngredientKeys?.length) deps.ITEM_DEFS[output.key].giftIngredientKeys = [...output.giftIngredientKeys];
      Object.assign(deps.ITEM_DEFS[output.key], presentationMetadata, cookingMetadata);
      normalizeAlcoholItemDef(deps.ITEM_DEFS[output.key]);
      return;
    }
    deps.ITEM_DEFS[output.key] = normalizeAlcoholItemDef({
      icon: output.icon,
      label: output.label,
      cat: output.cat || 'processed',
      sellPrice: output.sellPrice || 1,
      tags: output.tags || ['Processed'],
      desc: output.desc || 'Processed food item.',
      ingredientKeys: output.ingredientKeys || [],
      giftIngredientKeys: output.giftIngredientKeys || [],
      ...cookingMetadata,
      ...(output.spriteIcon ? { spriteIcon: output.spriteIcon, spriteColor: output.spriteColor, spriteMode: output.spriteMode } : {}),
    });
  }

  window.ItemProcessing = {
    init,
    processButtonLabel,
    methodIdleLabel,
    isBerryKey,
    berryBaseName,
    BERRY_COLORS,
    isAlcoholItemDef,
    ingredientColorForItem,
    mixedIngredientColor,
    normalizeAlcoholItemDef,
    dewItemKey,
    dewMilkKey,
    dewCurdsKey,
    dewColorFromMilkOrCurdsKey,
    PROCESSING_VALUE,
    processedValue,
    getProcessingOutput: (methodId, inputKey) => getProcessingOutputs(methodId, inputKey)?.[0] || null, // Both public APIs resolve enriched, stable identities.
    getProcessingOutputs,
    canProcess, hasCookedOrigin,
    isWheelEligible,
    ensureProcessedItemDef,
    serializeProcessedDefinitions,
    restoreProcessedDefinitions, getProcessedDefinition, importProcessedDefinition,
    repairPreservedDefs, migrateQueuedOutput,
    BASE_PROCESS_HOURS, baseProcessHours, processBuffMultiplier, gameHour, formatProcessHours, enrichOutputs,
  };
})();
