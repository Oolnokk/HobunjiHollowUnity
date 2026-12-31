(() => {
  'use strict';

  const FOOD_DURATION_HOURS = 24; // Used as the shared in-game duration for every cooked-food effect.
  const ITEM_ALIASES = { uumkaoiiEggs: 'uumkaoiiEgg', drenkirraEggs: 'drenkirraEgg' }; // Used to reuse existing singular inventory items from the prototype's plural ids.
  const NON_INGREDIENT_CATEGORIES = new Set(['wool', 'mineral', 'material']); // Used to omit prototype reference materials that are not edible/cookable ingredients.
  const CATEGORY_ICONS = {
    mineral: '💎', material: '🔩', wool: '🧶', sweetPaste: '🍯', sweetLiquid: '🫙', liquor: '🍶', grain: '🌾', teaBlend: '🍃', powder: '🥣', curds: '🥛', mayonnaise: '🥚', mustardSeed: '🌱', pungentPaste: '🧄', noodleBase: '🍜', cheese: '🧀', poultry: '🍗', meat: '🥩', whiteMilk: '🥛', seeds: '🌱', spice: '🌶️', fish: '🐟', mollusk: '🐚', starchVegetable: '🥔', butter: '🧈', vegetable: '🥬', brothBase: '🫕', berry: '🫐', fruit: '🍎', flour: '🥣', bread: '🍞', oil: '🫗', nut: '🥜', egg: '🥚', dairy: '🥛', sauce: '🫙', juice: '🧃', wine: '🍷', mead: '🍯', herb: '🌿', crop: '🌾', processedCrop: '🥣', processedProtein: '🍖', uumkaoiiDew: '💧', uumkaoiiMilk: '🥛', uumkaoiiCurds: '🥣', uumkaoiiCheese: '🧀', whiteCurds: '🥣', whiteCheese: '🧀',
  }; // Used to give every prototype ingredient an inventory and picker icon.
  const EFFECT_ICONS = { strength: '💪', fortitude: '🛡️', vigor: '⚡', speed: '🏃', perception: '👁️', combat: '⚔️', farming: '🌾', fishing: '🎣', foraging: '🌿', cooking: '🍲', mining: '⛏️', feySight: '✨' }; // Used by food previews and the shared buff bar.

  const FOOD_EFFECT_BENEFITS = Object.freeze({
    strength: 'Increases outgoing damage.', fortitude: 'Reduces incoming Health damage.',
    vigor: 'Improves Stamina recovery.', speed: 'Increases movement speed.',
    perception: 'Improves Perception checks, rare-fish encounters, and the chance to save cooking ingredients.',
    combat: 'Improves Combat skill bonuses.', farming: 'Improves Farming skill bonuses.',
    fishing: 'Improves Fishing skill bonuses.', foraging: 'Improves Foraging skill bonuses.',
    cooking: 'Improves Cooking skill bonuses.', mining: 'Improves Mining skill bonuses.',
    feySight: 'Increases fey encounter chance by 100% per stack until a fey reward is received.',
  }); // Food effect keys translated into explanations for the active buff menu.
  let deps = null; // Used as the only bridge to inventory, saving, and the host game's UI refreshes.
  let selectedRecipeId = null; // Used to preserve the selected recipe while rerendering.
  let selectedSlots = {}; // Used to hold one item-quality choice per recipe slot.
  let heldQuality = null; // Explicit Pack Hold selection; automatic consumption uses this tier while available.
  let qualityBuckets = {}; // Used to persist actual 1–5-star quantities without changing the game's stack inventory shape.
  let cookedDefinitions = {}; // Used to restore procedurally named food item definitions on reload.
  const feyEncounterMultipliers = new Map(); // Future equipment, prayer and other providers can register independent chance multipliers.
  let feySightStacks = 0; // Persistent member-world stacks; only a successful fey reward consumes them.
  let activeFoodEffects = []; // Used as an independent timed effect source beside alchemy.
  let lastFoodConsumption = null; // Most recent successful consumption for the existing mobile cooking diagnostics.
  const externalFoodProviders = new Map(); // Independent festival meals augment cooked-food stats without refreshing or replacing real meal timers.
  let unlockedRecipeIds = new Set(); // Used to persist opt-in recipe templates such as Banubu's Three-Fish Pie.
  let favoriteRecipes = []; // Per-character assembled ingredient combinations, saved without fixed quality tiers.
  let activeFavoriteId = null; // Used to refill a loaded favorite with the best available stars after each cooking batch.
  let cookTimer = null; // Used to prevent duplicate cooks during the hearth animation.
  let pantryEnabled = false; // A farmhouse hearth may also cook from the household pantry (js/family-meals.js); campfires may not.
  let pantryStore = null; // Detached pantry snapshot, only while the cooking menu is open.
  let maxIngredientsLimit = null; // Used by the Foraging Survivalist perk to cap recipes when cooking away from an indoor hearth.

  const data = () => window.HobunjiCookingData || { items: {}, recipes: [] }; // Used to keep this module inert if content fails to load.
  const canonicalKey = key => ITEM_ALIASES[key] || key; // Used whenever prototype ids cross into the game's inventory.
  const FOOD_EFFECT_ALIASES = Object.freeze({ clarity: 'perception' }); // Legacy food keys migrate into the existing Perception stat, never a separate Clarity buff.
  function canonicalFoodEffectKey(key) {
    return FOOD_EFFECT_ALIASES[key] || key; // Shared by ingredient previews, restored meals, timed buffs, and festival rewards.
  }
  function normalizeFoodEffects(effects) {
    const normalized = {}; // Canonical saved/processed food effects, summing any legacy Clarity and existing Perception stacks.
    if (!effects || typeof effects !== 'object') return normalized;
    for (const [effect, rawStacks] of Object.entries(effects)) {
      const stacks = Number(rawStacks); // Keep valid processed fractional values while rejecting malformed old saves.
      if (!Number.isFinite(stacks) || stacks <= 0) continue;
      const canonical = canonicalFoodEffectKey(effect); // Legacy Clarity is never exposed as a second buff.
      normalized[canonical] = (normalized[canonical] || 0) + stacks;
    }
    return normalized;
  }
  const esc = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' })[character]); // Used for all generated cooking markup.

  function currentGameHour() {
    const calendar = window.CalendarSystem; // Shared monotonic calendar clock; food timers must pause with the game.
    if (!calendar || calendar.isInitialized?.() === false) return NaN;
    const absolute = calendar.getAbsoluteGameHour?.(); // Use the same monotonic clock as processing deadlines.
    if (Number.isFinite(absolute)) return absolute;
    const snapshot = calendar.getRawClock?.() ?? calendar.timeDebugSnapshot?.(); // Compatibility with older clock providers.
    const rawDay = Number(snapshot?.rawDay);
    const rawTime01 = Number(snapshot?.time01 ?? snapshot?.rawTime01);
    if (Number.isFinite(rawDay) && Number.isFinite(rawTime01)) {
      return rawDay * 24 + rawTime01 * 24; // Raw-day fractions never jump backwards at midnight.
    }
    const hour = Number(calendar.getHour?.());
    const year = Number(calendar.aotYearNumber?.());
    const month = Number(calendar.monthNumber?.());
    const date = Number(calendar.dayOfMonth?.());
    const ordinal = Number(window.FestivalCalendar?.ordinal?.(month, date));
    if ([year, ordinal, hour].every(Number.isFinite)) return (year * 336 + ordinal - 1) * 24 + hour;
    return NaN;
  }

  function hydratePendingFoodTimers(now = currentGameHour()) {
    if (!Number.isFinite(now)) return false;
    for (const effect of activeFoodEffects) {
      if (!Number.isFinite(effect.expiresAtGameHour) && Number.isFinite(effect.remainingHours)) {
        effect.expiresAtGameHour = now + Math.max(0, effect.remainingHours);
        delete effect.remainingHours;
      }
    }
    return true;
  }

  function recipeCategorySet() {
    const categories = new Set(); // Used to register only ingredients reachable by the 17 cooking recipes.
    data().recipes.forEach(recipe => recipe.slots.forEach(slot => slot.accepts.forEach(category => categories.add(category))));
    return categories;
  }

  function itemMetadataFor(key) {
    const original = Object.entries(ITEM_ALIASES).find(([, modern]) => modern === key)?.[0]; // Used to find prototype metadata for singular existing egg ids.
    return data().items[key] || (original ? data().items[original] : null) || null;
  }

  function defaultStarsFor(item) {
    return Math.max(1, Math.min(5, ((Number(item?.quality) || 1) - 1) * 2 + 2)); // Used to map prototype quality 1–3 onto the game's 2/4/5-star range.
  }

  function registerIngredientItems() {
    const accepted = recipeCategorySet(); // Used to identify ingredients consumed by current recipes while still registering future food categories.
    Object.values(data().items).forEach(item => {
      if (!item.categories?.some(category => accepted.has(category) || !NON_INGREDIENT_CATEGORIES.has(category))) return;
      const key = canonicalKey(item.id); // Used to avoid duplicate Uumkao'ii/Drenkirra egg stacks.
      const categories = [...new Set(item.categories)]; // Used by recipe-slot compatibility checks.
      const icon = CATEGORY_ICONS[categories[0]] || '🥕'; // Used in inventory and cooking UI when no bespoke art exists yet.
      const authoredSellPrice = Math.max(0, Number(item.sellPrice) || 0); // Rare ingredients like the infertile Tzatzul Egg keep their explicitly authored value in all normal pack/shipping contexts.
      if (!deps.ITEM_DEFS[key]) {
        deps.ITEM_DEFS[key] = {
          icon, label: item.name, cat: 'food', sellPrice: Math.max(1, authoredSellPrice, Math.round(2 + defaultStarsFor(item) * 2)),
          tags: ['Ingredient', ...categories.map(category => data().categoryLabels[category] || category), ...(item.tags || [])],
          desc: item.description || 'Cooking ingredient. Its source will be added in a future content pass.',
        };
      }
      if (authoredSellPrice > 0) deps.ITEM_DEFS[key].sellPrice = Math.max(authoredSellPrice, Number(deps.ITEM_DEFS[key].sellPrice) || 0); // Preserve rarer authored ingredient resale on later registry rebuilds.
      if (item.description && (!deps.ITEM_DEFS[key].desc || deps.ITEM_DEFS[key].desc.includes('source will be added'))) deps.ITEM_DEFS[key].desc = item.description;
      Object.assign(deps.ITEM_DEFS[key], {
        cookingCategories: categories,
        cookingPrimaryEffect: canonicalFoodEffectKey(item.primaryEffect),
        cookingBaseBoost: Number(item.baseBoost) || 1,
        cookingProcessingTier: item.processingTier || 'raw',
        cookingDefaultStars: defaultStarsFor(item),
        ...(typeof item.edible === 'boolean' ? { edible: item.edible } : {}),
        ...(typeof item.requiresPreparation === 'boolean' ? { requiresPreparation: item.requiresPreparation } : {}),
      });
      if (key === 'feyHeftroot') {
        const ordinary = deps.ITEM_DEFS.heftroot; // Match ordinary root art and economics without inheriting its Fortitude effect.
        Object.assign(deps.ITEM_DEFS[key], { icon: ordinary?.icon || icon, cat: ordinary?.cat || 'food', spriteIcon: ordinary?.spriteIcon || 'heftroot.png', spriteColor: ordinary?.spriteColor, spriteMode: ordinary?.spriteMode, ingredientColor: ordinary?.ingredientColor || 0xAAA07C, sellPrice: ordinary?.sellPrice || deps.ITEM_DEFS[key].sellPrice });
      }
      if (!deps.inventoryItems.some(entry => entry.key === key)) deps.inventoryItems.push({ key, icon: deps.ITEM_DEFS[key].icon || icon, label: item.name.toUpperCase(), max: 99 });
    });

    Object.entries(deps.ITEM_DEFS).forEach(([key, definition]) => {
      if (!definition.tags?.some(tag => String(tag).toLowerCase() === 'fish')) return;
      const tags = (definition.tags || []).map(tag => String(tag).toLowerCase()); // Fish-tagged cooking oils must not gain a second role as raw fish ingredients.
      const isFat = definition.cookingCategories?.includes('oil') || tags.some(tag => ['oil', 'lard', 'rendered fat'].includes(tag)) ||
        (definition.cat === 'processed' && /(?:Oil|Lard)$/i.test(key));
      if (isFat) {
        definition.cookingCategories = (definition.cookingCategories || []).filter(category => category !== 'fish'); // Repair old stacks whose fish category was added by the legacy catalog pass.
        return;
      }
      definition.cookingCategories = [...new Set([...(definition.cookingCategories || []), 'fish'])];
      definition.cookingPrimaryEffect ||= 'fishing';
      definition.cookingBaseBoost ||= 1;
      definition.cookingProcessingTier ||= 'raw';
      definition.cookingDefaultStars ||= 3;
      if (!deps.inventoryItems.some(entry => entry.key === key)) deps.inventoryItems.push({ key, icon: definition.icon || '🐟', label: String(definition.label || key).toUpperCase(), max: 99 });
    });
  }

  function registerCookedDefinition(key, definition) {
    const recipeId = definition.recipeId || data().recipes.find(recipe => key.startsWith(`food_${recipe.id}_`))?.id; // Used to migrate reusable foods saved before recipe ids were persisted.
    const recipe = data().recipes.find(candidate => candidate.id === recipeId); // Used to restore recipe-owned ingredient categories.
    const normalized = {
      ...definition,
      ...(definition.foodEffects ? { foodEffects: normalizeFoodEffects(definition.foodEffects) } : {}),
      ...(Object.prototype.hasOwnProperty.call(definition.foodEffects || {}, 'clarity')
        ? { desc: String(definition.desc || '').replace(/\bClarity\b/g, 'Perception') } : {}),
      icon: definition.icon || recipe?.icon || '🍲', // Restores useful placeholders for legacy saved foods without an icon.
      ...(recipeId ? { recipeId } : {}),
      cookingCategories: definition.cookingCategories || recipe?.inventoryCategories || [],
    }; // Used to make noodles, mayonnaise, bread, and future bases reusable after reload.
    cookedDefinitions[key] = { ...normalized }; // Used to serialize the generated name, effects, and quality.
    deps.ITEM_DEFS[key] = { ...normalized, isCookedFood: true };
    if (!deps.inventoryItems.some(entry => entry.key === key)) deps.inventoryItems.push({ key, icon: normalized.icon, label: definition.label.toUpperCase(), max: 99 });
  }

  const QUALITY_TIERS = [1, 2, 3, 4, 5]; // Shared by Pack and farm-storage quality accounting.
  const STORAGE_FOOD_KEY = '__foodStock'; // Reserved world-storage sidecar; each entry holds grades and optional generated identity.
  let lastStorageTransfer = null; // Latest transfer outcome for the existing cooking diagnostics.

  function defaultItemQuality(key) {
    return Math.max(1, Math.min(5, Math.round(Number(deps.ITEM_DEFS[key]?.cookingDefaultStars) || 3)));
  }

  function reconcileQualityBucket(bucket, count, fallback) {
    let tracked = 0; // Normalizes malformed saved counts before matching authoritative stock.
    for (const stars of QUALITY_TIERS) {
      const raw = Number(bucket[stars]); // Used to repair legacy or corrupted quality quantities.
      if (Number.isSafeInteger(raw) && raw > 0) { bucket[stars] = raw; tracked += raw; }
      else delete bucket[stars]; // Keep sparse records; ungraded Pack items must not gain five empty save fields.
    }
    if (tracked < count) bucket[fallback] = (bucket[fallback] || 0) + count - tracked;
    else if (tracked > count) {
      let excess = tracked - count; // Preserve highest known grades when an older count-only path removed stock.
      for (const stars of QUALITY_TIERS) {
        const remove = Math.min(excess, bucket[stars] || 0); // Used to trim untracked removals consistently in both containers.
        if (remove) bucket[stars] -= remove;
        excess -= remove;
        if (!excess) break;
      }
    }
    return bucket;
  }

  function reconcileQuality(key) {
    const count = Math.max(0, Math.floor(Number(deps.inventory[key]) || 0)); // Pack count remains authoritative.
    const bucket = qualityBuckets[key] || (qualityBuckets[key] = {}); // Existing character-scoped grade ledger.
    return reconcileQualityBucket(bucket, count, defaultItemQuality(key));
  }

  function recordItemQuality(key, stars, amount = 1) {
    if (!key || !Number.isSafeInteger(amount) || amount <= 0) return;
    const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || 3))); // Used to keep quality bucket keys supported.
    const bucket = qualityBuckets[key] || (qualityBuckets[key] = {}); // Used to create the first quality record lazily.
    bucket[safeStars] = (Number(bucket[safeStars]) || 0) + Math.floor(amount);
  }

  // Compute capacity without touching quality records; shared by production previews and mutations.
  function admissibleStock(key, amount) {
    if (!deps?.ITEM_DEFS?.[key] || !Number.isSafeInteger(amount) || amount <= 0) return 0;
    const capacity = window.InventoryStacks.MAX_TOTAL - (Number(deps.inventory[key]) || 0); // Space in the existing Pack stack.
    return Math.min(amount, Math.max(0, Math.floor(capacity)));
  }

  function addQualityStock(key, stars, amount = 1) {
    const admitted = admissibleStock(key, amount); // Only real inventory additions receive quality records.
    if (!admitted) return 0;
    reconcileQuality(key); // Repair legacy stock before adding new units, not after; otherwise a high-quality new unit can be mistaken for an old default unit.
    deps.inventory[key] = (Number(deps.inventory[key]) || 0) + admitted;
    recordItemQuality(key, stars, admitted);
    return admitted;
  }

  function availableQualityEntries(key) {
    const bucket = reconcileQuality(key); // Used so pre-system items immediately appear in the picker.
    return [5, 4, 3, 2, 1].filter(stars => (bucket[stars] || 0) > 0).map(stars => ({ stars, count: bucket[stars] }));
  }

  function consumeQuality(key, stars, amount = 1) {
    stars = Number(stars); // Exact-star menu selections can originate from a string-valued dataset.
    if (!Number.isSafeInteger(amount) || amount <= 0 || !Number.isInteger(stars) || stars < 1 || stars > 5) return false;
    const bucket = reconcileQuality(key); // Used to make consumption safe for migrated inventories.
    if ((bucket[stars] || 0) < amount) return false;
    bucket[stars] -= amount;
    deps.inventory[key] = Math.max(0, (deps.inventory[key] || 0) - amount);
    deps.clampInventoryStack(key);
    return true;
  }

  const VALUE_MULTIPLIERS = { 1: 0.70, 2: 0.85, 3: 1.00, 4: 1.25, 5: 1.60 }; // Used to make star quality worth something everywhere an item is priced.

  function valueMultiplierForStars(stars) {
    const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || 3)));
    return VALUE_MULTIPLIERS[safeStars] || 1;
  }

  function setHeldQuality(key, stars) {
    const tier = Number(stars); // Normalize menu dataset values before constructing a unique numeric withdrawal order.
    heldQuality = key && Number.isInteger(tier) && tier >= 1 && tier <= 5 ? { key, stars: tier } : null;
  }

  function lowestQualityOrder(key) {
    const order = [1, 2, 3, 4, 5]; // Ordinary automatic actions protect the highest tiers unless the player explicitly holds one.
    const held = heldQuality?.key === key && (typeof deps?.getHeldItemKey !== 'function' || deps.getHeldItemKey() === key); // A put-down item reverts to protecting its best stacks.
    return held ? [heldQuality.stars, ...order.filter(stars => stars !== heldQuality.stars)] : order;
  }

  function peekLowestQuality(key) {
    const bucket = reconcileQuality(key); // Used so callers can preview quality without consuming it (e.g. opening a fresh bottle).
    const tier = lowestQualityOrder(key).find(stars => (bucket[stars] || 0) > 0);
    return tier || Math.max(1, Math.min(5, Math.round(Number(deps.ITEM_DEFS[key]?.cookingDefaultStars) || 3)));
  }

  // Consumes `amount` units of `key`, filling from the requested end of the
  // quality range first ('lowest' protects the player's best stock for
  // ordinary/automatic consumption; 'highest' matches Cooking's deliberate
  // Auto-fill-best behavior). Returns the consumed { stars, amount } groups
  // (a stack can span multiple tiers) or null if not enough stock exists.
  function consumeQualityGroups(key, amount = 1, policy = 'lowest') {
    if (!Number.isSafeInteger(amount) || amount <= 0) return null;
    const requested = amount; // Validated whole units, shared by policy-based withdrawals.
    if ((deps.inventory[key] || 0) < requested) return null;
    const order = policy === 'highest' ? [5, 4, 3, 2, 1] : lowestQualityOrder(key);
    const bucket = reconcileQuality(key); // One reconciliation per multi-tier withdrawal.
    const groups = planQualityGroups(bucket, requested, order); // Same selection logic used by storage transfers.
    if (!groups) return null;
    for (const group of groups) bucket[group.stars] -= group.amount;
    deps.inventory[key] -= requested;
    deps.clampInventoryStack(key);
    return groups;
  }

  function consumeQualityByPolicy(key, amount = 1, policy = 'lowest') {
    const groups = consumeQualityGroups(key, amount, policy);
    if (!groups) return null;
    const totalAmount = groups.reduce((sum, group) => sum + group.amount, 0);
    const stars = Math.max(1, Math.min(5, Math.round(groups.reduce((sum, group) => sum + group.stars * group.amount, 0) / totalAmount)));
    return { stars, groups };
  }

  function consumeBestQuality(key, amount = 1) {
    return consumeQualityByPolicy(key, amount, 'highest')?.stars ?? null;
  }

  function consumeLowestQuality(key, amount = 1) {
    return consumeQualityByPolicy(key, amount, 'lowest')?.stars ?? null;
  }

  function planQualityGroups(bucket, amount, order) {
    let remaining = amount; // Used to plan the entire debit before any stock mutation.
    const groups = []; // Exact per-grade units, never an averaged grade.
    for (const stars of order) {
      const take = Math.min(remaining, Math.max(0, Number(bucket[stars]) || 0)); // Available units in this tier.
      if (take) groups.push({ stars, amount: take });
      remaining -= take;
      if (!remaining) return groups;
    }
    return null;
  }

  function isQualityTrackedItem(definition) {
    if (!definition) return false;
    if (definition.cat === 'crop' || definition.cat === 'processed' || definition.isCookedFood) return true;
    if (definition.cookingDefaultStars != null || definition.cookingCategories?.length) return true;
    if (window.HobunjiDrunkGameplayBridge?.isAlcoholDef?.(definition)) return true;
    const tags = (definition.tags || []).map(tag => String(tag).toLowerCase()); // Mirrors the Pack's existing quality eligibility.
    return tags.includes('meat') || tags.includes('fish');
  }

  function storageFoodEntry(store, key) {
    return Object.hasOwn(store?.[STORAGE_FOOD_KEY] || {}, key) ? store[STORAGE_FOOD_KEY][key] : null;
  }

  function storageDefinition(key) {
    if (Object.hasOwn(cookedDefinitions, key)) return { kind: 'cooked', value: cookedDefinitions[key] };
    const processed = window.ItemProcessing?.getProcessedDefinition?.(key); // Look up only this identity, not the entire dynamic catalog.
    return processed ? { kind: 'processed', value: processed } : null;
  }

  function stableDefinitionJson(value) {
    // Compare saved definitions without depending on property insertion order.
    if (Array.isArray(value)) return '[' + value.map(stableDefinitionJson).join(',') + ']';
    if (value && typeof value === 'object') return '{' + Object.keys(value).filter(key => value[key] !== undefined).sort().map(key => JSON.stringify(key) + ':' + stableDefinitionJson(value[key])).join(',') + '}';
    return JSON.stringify(value);
  }

  function sameStorageDefinition(a, b) {
    return !a || !b || stableDefinitionJson(a) === stableDefinitionJson(b);
  }

  function hydrateStorageDefinition(store, key) {
    const saved = storageFoodEntry(store, key)?.definition; // Generated foods belong to the world while in shared storage.
    if (!saved) return true; // Legacy count-only stock has no frozen identity to restore.
    if (!(Number(store[key]) > 0) || !/^[\w-]+$/.test(key) || Object.hasOwn(Object.prototype, key)) return false;
    const current = storageDefinition(key); // Never replace a different identity while personal copies still exist.
    if (current && sameStorageDefinition(current, saved)) return true;
    if (current && Number(deps.inventory[key]) > 0) return false;
    if (saved.kind === 'cooked' && saved.value && typeof saved.value.label === 'string' &&
        saved.value.foodEffects && typeof saved.value.foodEffects === 'object' && !Array.isArray(saved.value.foodEffects)) {
      registerCookedDefinition(key, saved.value);
      return true;
    }
    if (saved.kind === 'processed' && saved.value?.key === key) return !!window.ItemProcessing?.importProcessedDefinition?.(saved.value);
    return false;
  }

  function hydrateStorageDefinitions(store) {
    if (!deps) return;
    for (const key of Object.keys(store?.[STORAGE_FOOD_KEY] || {})) hydrateStorageDefinition(store, key);
  }

  function storageQualityBucket(store, key) {
    const entry = storageFoodEntry(store, key); // Copy only the affected grade record; saved storage snapshots stay detached.
    const count = Math.max(0, Math.floor(Number(store[key]) || 0)); // Legacy storage counts are authoritative.
    return reconcileQualityBucket({ ...entry?.quality }, count, defaultItemQuality(key));
  }

  function storedFoodLabel(store, key) {
    return storageFoodEntry(store, key)?.definition?.value?.label || deps.ITEM_DEFS[key]?.label || key;
  }

  function storageQualityEntries(store, key) {
    if (!storageFoodEntry(store, key) && !isQualityTrackedItem(deps.ITEM_DEFS[key])) return [];
    const bucket = storageQualityBucket(store, key); // Shared display of legacy and explicitly stored grades.
    return [5, 4, 3, 2, 1].filter(stars => bucket[stars] > 0).map(stars => ({ stars, count: bucket[stars] }));
  }

  function writeStorageFoodEntry(store, key, bucket, definition) {
    const records = { ...store[STORAGE_FOOD_KEY] }; // Copy-on-write prevents rollback snapshots sharing mutable grade objects.
    if (store[key] > 0) {
      const quality = Object.fromEntries(QUALITY_TIERS.filter(stars => bucket[stars] > 0).map(stars => [stars, bucket[stars]])); // Persist only nonempty tiers.
      records[key] = { quality, ...(definition ? { definition: JSON.parse(JSON.stringify(definition)) } : {}) };
    } else delete records[key];
    store[STORAGE_FOOD_KEY] = records;
  }

  // Mutate only the caller's detached storage snapshot; the caller owns its save/rollback.
  function takeStorageQuality(store, key, amount, stars = null) {
    if (!deps || typeof key !== 'string' || key.startsWith('__') || Object.hasOwn(Object.prototype, key) || !Number.isSafeInteger(amount) || amount <= 0 || !Number.isSafeInteger(Number(store?.[key])) || Number(store[key]) < amount) return null;
    const selected = stars == null ? null : Number(stars); // Explicit grade selection must never silently consume another tier.
    if (selected != null && !QUALITY_TIERS.includes(selected)) return null;
    const entry = storageFoodEntry(store, key); // Retain the stored identity until the last unit is withdrawn.
    const bucket = storageQualityBucket(store, key);
    const groups = planQualityGroups(bucket, amount, selected == null ? QUALITY_TIERS : [selected]);
    if (!groups) return null;
    for (const group of groups) bucket[group.stars] -= group.amount;
    store[key] = Number(store[key]) - amount;
    if (isFarmFoodStock(store, key)) writeStorageFoodEntry(store, key, bucket, entry?.definition);
    return groups;
  }

  function isFarmFoodStock(store, key) {
    if (!deps || typeof key !== 'string' || key.startsWith('__') || Object.hasOwn(Object.prototype, key)) return false;
    if (window.AlchemySystem?.parseBrewedItemKey?.(key) || window.AlchemySystem?.getPotionEffectsFromKey?.(key)) return false;
    return !!storageFoodEntry(store, key) || isQualityTrackedItem(deps.ITEM_DEFS[key]);
  }

  // Stage newly produced units directly into detached shared stock, never through the Pack.
  function stageStorageOutput(store, key, stars, amount) {
    if (!deps || !store || typeof key !== 'string' || key.startsWith('__') || Object.hasOwn(Object.prototype, key) ||
        !deps.ITEM_DEFS[key] || !QUALITY_TIERS.includes(stars) || !Number.isSafeInteger(amount) || amount <= 0) return false;
    if (window.AlchemySystem?.parseBrewedItemKey?.(key) || window.AnimalHides?.isHide?.(key)) return false;
    const held = Number(store[key] ?? 0); // The world ledger has no character Pack stack ceiling.
    if (!Number.isSafeInteger(held) || held < 0 || !Number.isSafeInteger(held + amount)) return false;
    if (isFarmFoodStock(store, key)) {
      const entry = storageFoodEntry(store, key), definition = storageDefinition(key); // Preserve a generated recipe's frozen identity.
      if (held && !sameStorageDefinition(entry?.definition, definition)) return false;
      const bucket = storageQualityBucket(store, key);
      bucket[stars] = (bucket[stars] || 0) + amount;
      store[key] = held + amount;
      writeStorageFoodEntry(store, key, bucket, entry?.definition || definition);
    } else store[key] = held + amount; // Ungraded materials (e.g. fertilizer) keep their normal inventory semantics.
    return true;
  }

  // Returns null for non-food inventory, so existing alchemy/furniture paths retain ownership.
  function transferFarmFood(store, key, amount, direction, save, stars = null) {
    if (!deps || !store || typeof save !== 'function' || typeof key !== 'string' || key.startsWith('__') || Object.hasOwn(Object.prototype, key)) return null;
    const entry = storageFoodEntry(store, key); // Current world entry, if this stock was previously graded.
    if (!isFarmFoodStock(store, key)) return null;
    const fail = message => (lastStorageTransfer = { ok: false, key, direction, message }); // Mobile-readable failure without a silent grade conversion.
    if (!Number.isSafeInteger(amount) || amount <= 0 || !['deposit', 'withdraw'].includes(direction)) return fail('Invalid food transfer.');
    const selected = stars == null ? null : Number(stars); // Exact tier selected by the Farm Storage row.
    if (selected != null && !QUALITY_TIERS.includes(selected)) return fail('Invalid food quality.');
    const next = { ...store }; // The pending storage snapshot is committed together with the planned Pack delta.
    let groups;
    if (direction === 'deposit') {
      const definition = storageDefinition(key); // Freeze generated meal or processed-product identity beside its grades.
      if (Number(store[key]) > 0 && !sameStorageDefinition(entry?.definition, definition)) return fail('Different food identities share this legacy item key; keep them separate.');
      const bucket = { ...reconcileQuality(key) }; // Planning must not debit Pack until the storage save succeeds.
      const bottle = window.HobunjiDrunkGameplayBridge?.getBottleSwigStatus?.(key, deps.ITEM_DEFS[key]); // Preserve an already-open bottle in the character who opened it.
      if (bottle && bottle.remaining < bottle.total) bucket[bottle.stars] = Math.max(0, (bucket[bottle.stars] || 0) - 1);
      groups = planQualityGroups(bucket, amount, selected == null ? lowestQualityOrder(key) : [selected]);
      if (!groups) return fail('Not enough unopened food of that quality.');
      const storedBucket = storageQualityBucket(store, key);
      for (const group of groups) storedBucket[group.stars] = (storedBucket[group.stars] || 0) + group.amount;
      next[key] = (Number(store[key]) || 0) + amount;
      writeStorageFoodEntry(next, key, storedBucket, entry?.definition || definition);
    } else {
      if (entry?.definition && !hydrateStorageDefinition(store, key)) return fail('This food identity conflicts with personal stock or could not be restored.');
      if (admissibleStock(key, amount) !== amount) return fail('Make room in your bag to take this food.');
      groups = takeStorageQuality(next, key, amount, selected);
      if (!groups) return fail('Not enough stored food of that quality.');
    }
    const priorCount = deps.inventory[key]; // Rollback restores the exact key presence as well as quantity.
    const priorBucket = Object.hasOwn(qualityBuckets, key) ? { ...qualityBuckets[key] } : null; // Snapshot only the affected ledger entry.
    try {
      if (direction === 'deposit') {
        const bucket = reconcileQuality(key); // Stage the exact Pack debit before the canonical save captures both sides.
        for (const group of groups) bucket[group.stars] -= group.amount;
        deps.inventory[key] -= amount;
        deps.clampInventoryStack(key);
      } else {
        for (const group of groups) {
          if (addQualityStock(key, group.stars, group.amount) !== group.amount) throw new Error('Pack capacity changed during transfer.');
        }
      }
      if (save(next, store) === false) throw new Error('Food transfer save rejected.');
    } catch (_) {
      if (priorCount === undefined) delete deps.inventory[key]; else deps.inventory[key] = priorCount;
      if (priorBucket === null) delete qualityBuckets[key]; else qualityBuckets[key] = priorBucket;
      return fail('Could not save food transfer; your stock was restored.');
    }
    return (lastStorageTransfer = { ok: true, key, direction, groups, amount });
  }

  function favoriteId(recipe, slots) {
    return recipe.id + '|' + recipe.slots.map(slot => slot.id + ':' + (slots[slot.id]?.key || slots[slot.id] || '')).join('|');
  }
  function bestAvailableSelection(recipe, desired = null) {
    const used = {}; // Prevents the same item-quality unit being assigned to two recipe slots.
    const result = {}; // Used by Auto-fill best and by saved recipes that store only ingredient identities.
    for (const slot of recipe.slots) {
      const choices = ingredientCandidates(slot)
        .filter(([key]) => !desired || key === desired[slot.id])
        .flatMap(([key]) => ingredientEntries(key))
        .sort((a, b) => Number(!!a.pantry) - Number(!!b.pantry) || b.stars - a.stars || a.key.localeCompare(b.key)); // The Pack first, then the pantry.
      const chosen = choices.find(entry => (used[stockId(entry)] || 0) < entry.count);
      if (!chosen) continue;
      result[slot.id] = { key: chosen.key, stars: chosen.stars, ...(chosen.pantry ? { pantry: true } : {}) };
      used[stockId(chosen)] = (used[stockId(chosen)] || 0) + 1;
    }
    return result;
  }
  function loadFavorite(id) {
    const favorite = favoriteRecipes.find(entry => entry.id === id); // A stored assembly can be recalled even when some inputs are currently missing.
    if (!favorite) return false;
    const recipe = data().recipes.find(entry => entry.id === favorite.recipeId);
    if (!recipe || !recipeAllowed(recipe)) return false;
    selectedRecipeId = recipe.id;
    activeFavoriteId = favorite.id;
    selectedSlots = bestAvailableSelection(recipe, favorite.ingredients);
    return true;
  }
  function toggleFavorite() {
    const recipe = selectedRecipe();
    if (!selectionIsValid(recipe)) return false;
    const ingredients = Object.fromEntries(recipe.slots.filter(slot => selectedSlots[slot.id])
      .map(slot => [slot.id, selectedSlots[slot.id].key])); // Exact assembly; quality deliberately resolved afresh each time.
    const id = favoriteId(recipe, ingredients);
    const index = favoriteRecipes.findIndex(entry => entry.id === id);
    if (index >= 0) {
      favoriteRecipes.splice(index, 1);
      if (activeFavoriteId === id) activeFavoriteId = null;
    } else {
      favoriteRecipes.push({ id, recipeId: recipe.id, ingredients });
      activeFavoriteId = id;
    }
    deps?.saveMemberWorldData?.();
    render();
    return true;
  }

  function isUncookedIngredient(definition, key = '') {
    if (!definition || definition.isCookedFood || definition.tags?.some(tag => String(tag).toLowerCase() === 'cooked food')) return false;
    if (window.ItemProcessing?.hasCookedOrigin?.(key, definition)) return false;
    const ancestors = [key, definition.cookingProcessSourceKey, ...(Array.isArray(definition.ingredientKeys) ? definition.ingredientKeys : [])]; // Older oil snapshots may retain only ingredientKeys, so never reuse a cooked dish's boosted effects.
    return !ancestors.some(source => typeof source === 'string' && /^food_/i.test(source));
  }

  function isBasicNoodleBase(definition) {
    return definition?.isCookedFood === true && definition.recipeId === 'basicNoodles' &&
      definition.cookingCategories?.includes('noodleBase');
  }

  function ingredientMatchesSlot(definition, key, slot) {
    // Only the authored noodle base may pass the cooked-food gate, and only in a noodle slot.
    if (slot.accepts.includes('noodleBase')) return !!isBasicNoodleBase(definition);
    return isUncookedIngredient(definition, key) &&
      definition.cookingCategories?.some(category => slot.accepts.includes(category));
  }

  // Re-read on every open, render and cook, never per slot: the pantry lives in the saved farm record.
  function refreshPantry() {
    pantryStore = pantryEnabled ? window.FamilyMeals?.pantryStock?.() || null : null;
    if (pantryStore) hydrateStorageDefinitions(pantryStore);
  }
  const pantryCount = key => Math.max(0, Number(pantryStore?.[key]) || 0);
  const stockId = entry => `${entry.pantry ? 'pantry' : 'pack'}:${entry.key}:${entry.stars}`;
  // Every usable grade of one ingredient, from the Pack and (marked `pantry`) from the household pantry.
  function ingredientEntries(key) {
    const own = (deps.inventory[key] || 0) > 0 ? availableQualityEntries(key).map(entry => ({ key, ...entry })) : [];
    const stored = pantryCount(key) ? storageQualityEntries(pantryStore, key).map(entry => ({ key, ...entry, pantry: true })) : [];
    return [...own, ...stored];
  }

  function ingredientCandidates(slot) {
    return Object.entries(deps.ITEM_DEFS).filter(([key, definition]) =>
      ((deps.inventory[key] || 0) > 0 || pantryCount(key) > 0) && ingredientMatchesSlot(definition, key, slot)
    ).sort(([, a], [, b]) => String(a.label).localeCompare(String(b.label))); // Used to populate each category-constrained slot picker.
  }

  function recipeAllowed(recipe) {
    if (recipe?.lockedByDefault && !unlockedRecipeIds.has(recipe.id)) return false;
    return !maxIngredientsLimit || recipe.slots.length <= maxIngredientsLimit;
  }

  function unlockRecipe(recipeId) {
    const recipe = data().recipes.find(entry => entry?.id === recipeId); // Used to reject typos while authoring unlock actions.
    if (!recipe) return { ok: false, message: 'Unknown cooking recipe.' };
    const wasKnown = unlockedRecipeIds.has(recipeId); // Used to make repeated dialogue actions idempotent.
    unlockedRecipeIds.add(recipeId);
    if (selectedRecipeId && !recipeAllowed(data().recipes.find(entry => entry.id === selectedRecipeId) || {})) selectedRecipeId = null;
    if (isOpen()) render();
    deps.saveMemberWorldData?.();
    return { ok: true, unlocked: !wasKnown, recipeId };
  }

  function isRecipeUnlocked(recipeId) {
    const recipe = data().recipes.find(entry => entry?.id === recipeId); // Used to distinguish ordinary always-known recipes from locked templates.
    return !!recipe && (!recipe.lockedByDefault || unlockedRecipeIds.has(recipeId));
  }

  function listIngredientDefinitions(category = null) {
    return Object.entries(deps?.ITEM_DEFS || {}).filter(([key, definition]) => {
      const categories = definition?.cookingCategories || []; // Used to filter the full registered ingredient catalog by an optional cooking category.
      if (isBasicNoodleBase(definition)) return !category || category === 'noodleBase';
      return isUncookedIngredient(definition, key) && categories.length && (!category || categories.includes(category));
    }).map(([key, definition]) => ({ key, definition }));
  }

  function listCookedInventory() {
    return Object.entries(cookedDefinitions).filter(([key]) => (deps?.inventory?.[key] || 0) > 0)
      .map(([key, definition]) => ({ key, count: deps.inventory[key], definition }));
  }

  function consumeCookedInventoryItem(key, amount = 1) {
    const requested = Math.max(1, Math.floor(Number(amount) || 1)); // Used to validate the quest/feature caller's requested serving count.
    if (!cookedDefinitions[key] || (deps?.inventory?.[key] || 0) < requested) return { ok: false, message: 'That cooked food is no longer in your bag.' };
    const consumed = consumeQualityByPolicy(key, requested, 'lowest'); // Used to preserve higher-quality servings while consuming quest turn-ins.
    if (!consumed) return { ok: false, message: 'That cooked food stack could not be consumed.' };
    deps.refreshItemScroll?.();
    deps.buildInventoryGrid?.();
    deps.refreshActionBar?.();
    deps.saveMemberWorldData?.();
    return { ok: true, key, amount: requested, consumed };
  }

  const FOOD_EFFECT_STRENGTH_TIERS = Object.freeze([ // Used anywhere cooking needs a culinary description for a numeric buff-stack amount.
    Object.freeze({ minStacks: 5, label: 'Exceptional' }),
    Object.freeze({ minStacks: 4, label: 'Potent' }),
    Object.freeze({ minStacks: 3, label: 'Concentrated' }),
    Object.freeze({ minStacks: 2, label: 'Hearty' }),
    Object.freeze({ minStacks: 1, label: 'Mild' }),
  ]);

  function effectLabel(effectKey) {
    const canonical = canonicalFoodEffectKey(effectKey); // Legacy callers also see the Perception label.
    return canonical === 'feySight' ? 'Fey-sight' : data().effectLabels?.[canonical] || String(canonical || ''); // Used by quests and diagnostics to present canonical cooking-effect names.
  }

  function effectStrengthLabel(stacks) {
    const amount = Math.max(0, Number(stacks) || 0); // Used to choose the highest cooking-strength tier satisfied by this exact stack count.
    return FOOD_EFFECT_STRENGTH_TIERS.find(tier => amount >= tier.minStacks)?.label || 'Trace';
  }

  function formatEffectStrength(effectKey, stacks) {
    const amount = Math.max(0, Number(stacks) || 0); // Used by cooking UI/descriptions so numeric stacks and their shared culinary tier never drift apart.
    return `${effectStrengthLabel(amount)} ${effectLabel(effectKey)} (+${amount})`;
  }

  function ingredientEffectTotals(definition, stars) {
    const effects = {}; // Used by picker labels and meal totals so an ingredient's displayed buff always matches its cooked contribution.
    if (!definition) return effects;
    if (definition.isCookedFood) return normalizeFoodEffects(definition.foodEffects); // Meals already contain their quality and cooking multipliers.
    const tier = data().processingTiers?.[definition.cookingProcessingTier] || data().processingTiers?.raw || { multiplier: 1 }; // Legacy products still have their old tier estimate.
    const recordedMultiplier = Number(definition.cookingProcessMultiplier); // Used for migrated goods and to recover any pre-history processing factor.
    const totalMultiplier = Number.isFinite(recordedMultiplier) && recordedMultiplier > 0 ? recordedMultiplier : (tier.multiplier || 1);
    const steps = Array.isArray(definition.cookingProcessSteps) ? definition.cookingProcessSteps : []; // Each independent processor rounds its own output upward.
    const stepFactors = steps.map(step => Number(step.multiplier) || window.ItemProcessing?.processBuffMultiplier?.(step.method) || 1);
    const product = stepFactors.reduce((factor, value) => factor * value, 1); // Used to avoid applying inherited stage multipliers twice.
    const inheritedFactor = Math.max(1, totalMultiplier / Math.max(0.001, product)); // Legacy one-shot tier value precedes explicitly recorded steps.
    function roundedProcessedBuff(base) {
      let amount = Math.max(1, Number(base) || 1); // Kept fractional until the first actual processing step.
      if (inheritedFactor > 1 + 1e-8) amount = Math.ceil(amount * inheritedFactor);
      if (!stepFactors.length) return Math.max(1, Math.ceil(amount * totalMultiplier / Math.max(1, inheritedFactor)));
      for (const factor of stepFactors) amount = Math.ceil(amount * factor); // A 1.2× stage rounds up before the next, possibly much longer stage.
      return Math.max(1, amount);
    }
    if (definition.foodEffects && Object.keys(definition.foodEffects).length) {
      Object.entries(definition.foodEffects).forEach(([effect, amount]) => {
        const canonical = canonicalFoodEffectKey(effect); // Collapses processed legacy Clarity into its Perception contribution.
        effects[canonical] = (effects[canonical] || 0) + roundedProcessedBuff(amount);
      });
      return effects;
    }
    if (!definition.cookingPrimaryEffect) return effects;
    const safeStars = Math.max(1, Math.min(5, Math.round(Number(stars) || Number(definition.cookingDefaultStars) || 3))); // Keep the original quality curve.
    const prototypeQuality = 1 + (safeStars - 1) / 2;
    const canonical = canonicalFoodEffectKey(definition.cookingPrimaryEffect); // Old raw/processed definitions retain their strengths, not their obsolete effect key.
    effects[canonical] = roundedProcessedBuff((definition.cookingBaseBoost || 1) * prototypeQuality);
    return effects;
  }

  function ingredientBuffText(definition, stars) {
    const effects = ingredientEffectTotals(definition, stars); // Used to keep every ingredient label on the same canonical effect calculation as meal previews.
    return Object.entries(effects).map(([effect, amount]) => `${EFFECT_ICONS[effect] || '✦'} ${formatEffectStrength(effect, amount)}`).join(', ');
  }

  function ingredientBuffMarkup(definition, stars, contributesEffects = true) {
    const summary = contributesEffects ? ingredientBuffText(definition, stars) : 'No buff in this recipe'; // Used to explain structural slots that intentionally suppress an ingredient's normal cooking buff.
    return `<small class="cooking-ingredient-buff">Cooking buff: ${esc(summary || 'None')}</small>`;
  }

  function selectedRecipe() {
    const explicit = data().recipes.find(recipe => recipe.id === selectedRecipeId);
    if (explicit && recipeAllowed(explicit)) return explicit;
    return data().recipes.find(recipeAllowed) || data().recipes[0] || null;
  }

  function selectionIsValid(recipe = selectedRecipe(), slots = selectedSlots) {
    if (!recipe || !recipe.slots.every(slot => {
      const selected = slots[slot.id]; // Validate saved/favorited slot choices at the actual cook boundary, not only in the picker.
      const definition = selected ? deps.ITEM_DEFS[selected.key] : null;
      return (!slot.required || !!selected) && (!selected || ingredientMatchesSlot(definition, selected.key, slot));
    })) return false;
    const required = {}; // Used to prevent one inventory unit from filling multiple recipe slots.
    recipe.slots.forEach(slot => {
      const selected = slots[slot.id];
      if (!selected) return;
      const id = stockId(selected);
      required[id] = required[id] || { selected, amount: 0 };
      required[id].amount++;
    });
    return Object.values(required).every(({ selected, amount }) =>
      (ingredientEntries(selected.key).find(entry => stockId(entry) === stockId(selected))?.count || 0) >= amount);
  }

  function effectTotals(recipe = selectedRecipe(), slots = selectedSlots) {
    const totals = {}; // Used to preview and persist the chosen ingredients' food buffs.
    if (!recipe) return totals;
    recipe.slots.forEach(slot => {
      if (slot.contributesEffects === false) return; // Structural ingredients such as Nine Leaf Tea's milk can be required without adding an unrelated food buff.
      const selected = slots[slot.id];
      const definition = selected ? deps.ITEM_DEFS[selected.key] : null;
      if (!ingredientMatchesSlot(definition, selected?.key, slot)) return; // Preview uses the same slot-specific eligibility as cooking.
      const ingredientEffects = ingredientEffectTotals(definition, selected?.stars); // Used to ensure the meal preview consumes the exact same per-ingredient buff math shown beside the ingredient.
      Object.entries(ingredientEffects).forEach(([effect, amount]) => {
        totals[effect] = (totals[effect] || 0) + amount;
      });
    });
    const cookingMultiplier = window.ItemProcessing?.processBuffMultiplier?.('cooking') || 1; // The final cooking step adds its own fractional multiplier, rounded up only after assembly.
    Object.keys(totals).forEach(effect => { totals[effect] = Math.max(1, Math.ceil(totals[effect] * cookingMultiplier)); });
    return totals;
  }

  function itemNameToken(key) {
    return data().itemNameTokenOverrides[key] || deps.ITEM_DEFS[key]?.label || key; // Used by recipe identity patterns.
  }

  function foodName(recipe, effects, slots) {
    const identity = data().identityNameRules[recipe.id]; // Used to retain the prototype's ingredient-led dish names.
    let base = recipe.baseOutputName || recipe.name;
    if (identity) {
      base = identity.pattern.replace(/\{([^}]+)\}/g, (_, slotId) => {
        const selected = slots[slotId];
        return selected ? itemNameToken(selected.key) : slotId;
      });
    }
    const strongest = Object.entries(effects).sort((a, b) => b[1] - a[1])[0]; // Used to add a deterministic stat-flavor prefix.
    if (!strongest) return base;
    const variants = data().effectPrefixVariants[strongest[0]] || [];
    const signature = recipe.slots.map(slot => slots[slot.id]?.key || '').join('|'); // Used to choose a stable prefix for the same ingredient combination.
    const index = [...signature].reduce((sum, character) => sum + character.charCodeAt(0), 0) % Math.max(1, variants.length);
    return variants.length ? `${variants[index]} ${base}` : base;
  }

  function hash(value) {
    let result = 2166136261; // Used as a compact deterministic FNV-1a-style key for cooked item stacks.
    for (let index = 0; index < value.length; index++) result = Math.imul(result ^ value.charCodeAt(index), 16777619);
    return (result >>> 0).toString(36);
  }

  function outputQuality(recipe, slots) {
    const selections = recipe.slots.map(slot => slots[slot.id]).filter(Boolean); // Used to average actual input quality.
    const average = selections.reduce((sum, selected) => sum + selected.stars, 0) / Math.max(1, selections.length);
    const cookingLift = Math.max(0, (window.SkillSystem?.effectiveLevel?.('cooking') || 0) / (window.SkillSystem?.MAX_LEVEL || 20) * 1.2); // Used to let Cooking improve food quality.
    const jitter = ((deps.random || Math.random)() - 0.5) * 0.8; // Used to keep cooking outcomes from being fully deterministic.
    return Math.max(1, Math.min(5, Math.round(average + cookingLift + jitter)));
  }

  // A dish's base value is its ingredients' base values times a cooking
  // premium, never less than the old flat slot/star value, so cooking adds
  // value instead of destroying it once crops are priced to compete with
  // fishing. Star quality is applied at sale time by
  // valueMultiplierForStars(), so this base is kept star-neutral.
  // Balance guardrails: scripts/test-economy-progression.js.
  const COOKED_VALUE_PREMIUM = 1.3;
  function cookedSellPrice(recipe, selections, stars, itemDefs = deps?.ITEM_DEFS) {
    const flat = Math.max(4, (recipe?.slots?.length || 0) * 4 + stars * 3);
    const ingredientValue = (selections || []).reduce((sum, { selected }) => sum + Math.max(0, Number(itemDefs?.[selected?.key]?.sellPrice) || 0), 0);
    return Math.max(flat, Math.round(ingredientValue * COOKED_VALUE_PREMIUM));
  }

  function recipeOutputIcon(recipe) {
    if (recipe?.outputIcon) return String(recipe.outputIcon); // Used by bespoke recipes such as Three-Fish Pie and Nine Leaf Tea without special-casing their ids here.
    const categories = recipe.inventoryCategories || []; // Used to visually distinguish reusable bases from finished meals.
    if (categories.includes('noodleBase')) return '🍜';
    if (categories.includes('mayonnaise')) return '🥣';
    if (categories.includes('bread')) return '🍞';
    return '🍲';
  }

  // The finished dish for one assembly: stable item key, name, buffs, quality and saved definition.
  function buildDish(recipe, batchSlots, selections, stars = outputQuality(recipe, batchSlots)) {
    const effects = effectTotals(recipe, batchSlots);
    const contestIngredients = selections.map(({slot,selected}) => ({
      key:selected.key,stars:selected.stars,slotId:slot.id,contributesEffects:slot.contributesEffects !== false,
      rarityMultiplier:window.FestivalPotluckContest?.ingredientRarity?.(selected.key,deps.ITEM_DEFS)
        ?? window.ItemAcquisitionRarity?.foodRarity?.(selected.key,deps.ITEM_DEFS)?.factor ?? 1,
      processingMultiplier:window.FestivalPotluckContest?.processingMultiplier?.(selected.key,deps.ITEM_DEFS),
    })); // Freeze source rarity with each ingredient before this dish becomes an inventory/save item.
    const signature = JSON.stringify(contestIngredients.map(({slotId,key,stars,rarityMultiplier,processingMultiplier})=>[slotId,key,stars,rarityMultiplier,processingMultiplier])); // Used to stack identical dishes only.
    const key = `food_${recipe.id}_${hash(signature + `|${stars}|${JSON.stringify(effects)}`)}`;
    const label = foodName(recipe, effects, batchSlots);
    const effectText = Object.entries(effects).map(([effect, amount]) => formatEffectStrength(effect, amount)).join(', ');
    const definition = {
      icon: recipeOutputIcon(recipe), label, cat: 'food', sellPrice: cookedSellPrice(recipe, selections, stars),
      tags: ['Cooked Food', ...recipe.outputTags, `${stars} Star`],
      desc: `${recipe.description} Eat it for ${effectText || 'a satisfying meal'}.`,
      recipeId: recipe.id,
      cookingCategories: [...(recipe.inventoryCategories || [])],
      foodEffects: effects, foodQuality: stars, cookingDefaultStars: stars,
      ingredientKeys: selections.map(({ selected }) => selected.key), // Used by ordinary item-trait inheritance for this cooked stack.
      giftIngredientKeys: selections.map(({ selected }) => selected.key), // Used by specific NPC food preferences; cooked stack identity is unique to this exact ingredient signature.
      festivalIngredientQuality:contestIngredients, // Source quality, slot effects and rarity snapshots all survive cooked-food saves.
      festivalContestScore:window.FestivalPotluckContest?.scoreIngredients?.(contestIngredients,deps.ITEM_DEFS), // Judge the same frozen ingredient factors later shown in the festival inspector.
    };
    return { key, label, stars, effects, definition };
  }

  // A saved favorite cooked out of someone else's ledger (the farm pantry, js/family-meals.js): best grades first,
  // nothing enters the Pack. `store` is a detached storage snapshot the caller saves; it is only changed on success.
  const recipeKnown = recipe => !recipe.lockedByDefault || unlockedRecipeIds.has(recipe.id);

  // Fills `recipe` out of a detached storage snapshot, one unit per slot, taking the key `pick(slot, stock)` names.
  // The snapshot is only changed on success.
  function cookStock(recipe, store, pick) {
    const next = { ...store }, batchSlots = {};
    for (const slot of recipe.slots) {
      const key = pick(slot, next);
      if (!key) { if (slot.required) return null; continue; }
      if (!ingredientMatchesSlot(deps.ITEM_DEFS[key], key, slot)) return null;
      const groups = takeStorageQuality(next, key, 1);
      if (!groups) return null;
      batchSlots[slot.id] = { key, stars: groups[0].stars };
    }
    const dish = finishStockDish(recipe, batchSlots);
    if (!dish) return null;
    for (const key of Object.keys(store)) delete store[key];
    Object.assign(store, next);
    return dish;
  }

  // Butter and margarine are one product under many keys (one per source milk or fish), so a favorite takes any of them.
  const productFamily = key => deps.ITEM_DEFS[key]?.processingProductKey || /^(butter|margarine|stinkButter|uumkaoiiCheese)(__p|$)/.exec(key || '')?.[1] || '';

  // `fallback` (Farm Storage, where the family delivers what they make) covers whatever `store` (the pantry) lacks.
  // A saved cooking context selects another member's own recipe unlocks; never restore it into the active player's cooking state.
  const stockRecipeKnown = (recipe, saved) => !saved ? recipeKnown(recipe) : !recipe.lockedByDefault || (Array.isArray(saved.unlockedRecipeIds) && saved.unlockedRecipeIds.includes(recipe.id));
  function cookFromStock(favorite, store, fallback = null, saved = null) {
    const recipe = data().recipes.find(entry => entry.id === favorite?.recipeId);
    if (!recipe || !store || !stockRecipeKnown(recipe, saved)) return null;
    hydrateStorageDefinitions(store);
    const sources = [store, fallback].filter(Boolean).map(source => ({ source, next: { ...source } }));
    if (fallback) hydrateStorageDefinitions(fallback);
    const batchSlots = {};
    for (const slot of recipe.slots) {
      const wanted = favorite.ingredients?.[slot.id];
      if (!wanted) { if (slot.required) return null; continue; }
      const family = productFamily(wanted);
      const held = ({ next }, key) => next[key] > 0 && ingredientMatchesSlot(deps.ITEM_DEFS[key], key, slot);
      let from = sources.find(entry => held(entry, wanted)), key = from && wanted;
      if (!key && family) {
        for (const entry of sources) {
          key = Object.keys(entry.next).sort().find(item => !item.startsWith('__') && productFamily(item) === family && held(entry, item));
          if (key) { from = entry; break; }
        }
      }
      const groups = key && takeStorageQuality(from.next, key, 1);
      if (!groups) return null;
      batchSlots[slot.id] = { key, stars: groups[0].stars };
    }
    const dish = finishStockDish(recipe, batchSlots);
    if (!dish) return null;
    for (const { source, next } of sources) { for (const key of Object.keys(source)) delete source[key]; Object.assign(source, next); }
    return dish;
  }
  function finishStockDish(recipe, batchSlots) {
    const selections = recipe.slots.map(slot => ({ slot, selected: batchSlots[slot.id] })).filter(entry => entry.selected);
    if (!selections.length) return null;
    const stars = Math.max(1, Math.min(5, Math.round(selections.reduce((sum, { selected }) => sum + selected.stars, 0) / selections.length))); // The stored grades, not the player's Cooking skill.
    return buildDish(recipe, batchSlots, selections, stars);
  }

  // What one unit adds to a dish's potluck score (family work points), at the best grade held, which is the one taken.
  function spareIngredientPoints(store, key) {
    const bucket = storageQualityBucket(store, key);
    const stars = [5, 4, 3, 2, 1].find(tier => bucket[tier] > 0) || 1;
    const contest = window.FestivalPotluckContest;
    return stars * (contest?.processingMultiplier?.(key, deps.ITEM_DEFS) ?? 1) * (contest?.ingredientRarity?.(key, deps.ITEM_DEFS) ?? 1);
  }

  // The highest-scoring way to fill `recipe` from `ranked` ([key, points], best first), within the stock held.
  function bestSpareFill(recipe, store, ranked) {
    const options = recipe.slots.map(slot => {
      const fits = ranked.filter(([key]) => ingredientMatchesSlot(deps.ITEM_DEFS[key], key, slot))
        .slice(0, recipe.slots.length); // The other slots can use up at most this many better choices.
      return slot.required ? fits : [...fits, null];
    });
    const used = {}, picks = [];
    let best = null;
    (function fill(index, points) {
      if (index === recipe.slots.length) {
        if (picks.some(Boolean) && (!best || points > best.points)) best = { points, picks: [...picks] };
        return;
      }
      for (const option of options[index]) {
        const key = option?.[0];
        if (key && (used[key] || 0) >= store[key]) continue;
        if (key) used[key] = (used[key] || 0) + 1;
        picks[index] = key || null;
        fill(index + 1, points + (option?.[1] || 0));
        if (key) used[key]--;
      }
    })(0, 0);
    return best;
  }

  // The most work points the pantry can make from ingredients no saved favorite calls for, so the household never eats into them.
  function cookSpare(store, saved = null) {
    if (!store) return null;
    hydrateStorageDefinitions(store);
    const favorites = saved ? (Array.isArray(saved.favoriteRecipes) ? saved.favoriteRecipes : []) : favoriteRecipes; // Only the household's own favorites reserve ingredients.
    const reserved = new Set(favorites.flatMap(entry => Object.values(entry?.ingredients || {})));
    const ranked = Object.keys(store).filter(key => !key.startsWith('__') && store[key] > 0 && !reserved.has(key) && deps.ITEM_DEFS[key])
      .map(key => [key, spareIngredientPoints(store, key)])
      .sort((a, b) => b[1] - a[1] || store[b[0]] - store[a[0]] || a[0].localeCompare(b[0])); // Equal points: use up the largest surplus first.
    let best = null;
    for (const recipe of data().recipes.filter(recipe => stockRecipeKnown(recipe, saved))) {
      const fill = bestSpareFill(recipe, store, ranked);
      if (fill && (!best || fill.points > best.points)) best = { recipe, ...fill };
    }
    if (!best) return null;
    const dish = cookStock(best.recipe, store, slot => best.picks[best.recipe.slots.indexOf(slot)]);
    return dish && { dish };
  }
  const canCookFromStock = (favorite, store, fallback = null, saved = null) => !!cookFromStock(favorite, JSON.parse(JSON.stringify(store || {})), fallback && JSON.parse(JSON.stringify(fallback)), saved); // Dry run on copies, with the owning household's recipes.
  const canCookSpare = (store, saved = null) => !!cookSpare(JSON.parse(JSON.stringify(store || {})), saved);
  function favoriteLabel(favorite) {
    const recipe = data().recipes.find(entry => entry.id === favorite?.recipeId);
    if (!recipe) return '';
    const names = recipe.slots.map(slot => favorite.ingredients?.[slot.id]).filter(Boolean).map(key => deps.ITEM_DEFS[key]?.label || key);
    return `${recipe.name} (${names.join(', ')})`;
  }
  const isPantryIngredient = (key, definition = deps?.ITEM_DEFS?.[key]) =>
    data().recipes.some(recipe => recipe.slots.some(slot => ingredientMatchesSlot(definition, key, slot)));

  function cook() {
    if (cookTimer !== null) return;
    refreshPantry();
    const recipe = selectedRecipe();
    const favorite = favoriteRecipes.find(entry => entry.id === activeFavoriteId && entry.recipeId === recipe?.id);
    if (favorite) selectedSlots = bestAvailableSelection(recipe, favorite.ingredients);
    const batchSlots = { ...selectedSlots }; // Snapshot the assembly used for stock, buffs, quality, naming and festival provenance.
    if (!selectionIsValid(recipe, batchSlots) || (favorite && favoriteId(recipe, batchSlots) !== favorite.id)) {
      deps.showToast('One of those ingredients is no longer available.', false);
      render();
      return;
    }
    const selections = recipe.slots.map(slot => ({ slot, selected: batchSlots[slot.id] })).filter(entry => entry.selected);
    const button = document.querySelector('[data-cook-now]'); // Used to show the prototype's short hearth cooking state.
    if (button) { button.disabled = true; button.textContent = '🔥 Cooking…'; }
    cookTimer = setTimeout(() => {
      refreshPantry();
      if (!selectionIsValid(recipe, batchSlots)) {
        cookTimer = null;
        deps.showToast('One of those ingredients is no longer available.', false);
        render();
        return;
      }
      const { key, label, stars, definition } = buildDish(recipe, batchSlots, selections);
      const effects = definition.foodEffects;
      const cookingYieldRank = window.PerkSystem?.rank?.('cooking', 'increaseCookingYield') || 0; // Used by the Cooking perk tree; one purchased rank grants the authored extra-serving chance.
      const cookingYieldChance = Math.min(0.45, Math.max(0, cookingYieldRank) * 0.25 + (window.FestivalSystem?.fortuneBonus?.('cookingFortune') || 0)); // Central yield tuning: rank 1 = 25%, and bonus ranks cannot push this starter perk above its authored cap.
      const servings = 1 + (((deps.random || Math.random)() < cookingYieldChance) ? 1 : 0); // Extra yield never consumes another ingredient because this roll happens once per completed cooking action.
      const before = Number(deps.inventory[key]) || 0; // Authoritative output count before spending ingredients.
      const admitted = Math.min(servings, Math.max(0, window.InventoryStacks.MAX_TOTAL - before)); // Only servings that fit can be recorded or announced.
      if (!admitted) {
        cookTimer = null;
        deps.showToast('That cooked-food stack is full.', false);
        render();
        return;
      }
      const saved = [], fromPack = [], fromPantry = [];
      selections.forEach(({ selected }) => {
        const saveChance = window.SkillSystem?.craftIngredientSaveChance?.() || 0; // Used for Cooking's independent per-ingredient save roll.
        if ((deps.random || Math.random)() < saveChance) saved.push(deps.ITEM_DEFS[selected.key]?.label || selected.key);
        else (selected.pantry ? fromPantry : fromPack).push(selected);
      });
      // The pantry is committed first: if the farm record cannot be saved, nothing at all is spent.
      if (fromPantry.length && !window.FamilyMeals?.takeFromPantry?.(fromPantry)) {
        cookTimer = null;
        deps.showToast('The pantry could not be updated. Nothing was used.', false);
        render();
        return;
      }
      fromPack.forEach(selected => consumeQuality(selected.key, selected.stars, 1));
      const effectText = Object.entries(effects).map(([effect, amount]) => formatEffectStrength(effect, amount)).join(', ');
      registerCookedDefinition(key, definition);
      addQualityStock(key, stars, admitted); // Both servings share the same completed dish quality/effects; stock and quality now use one mutation authority.
      window.SkillSystem?.award?.('cooking', window.SkillSystem?.XP_GAINS?.cook || 8, recipe.name);
      window.HobunjiActivityEvents?.emit('meal_cooked', { itemKey: key, recipe: recipe.name });
      if (selectedRecipe()?.id === recipe.id && !activeFavoriteId &&
        recipe.slots.every(slot => selectedSlots[slot.id] === batchSlots[slot.id])) selectedSlots = {};
      // render() refills any currently selected favorite from the remaining stock.
      cookTimer = null;
      deps.refreshItemScroll();
      deps.buildInventoryGrid();
      deps.refreshActionBar();
      deps.saveMemberWorldData();
      deps.showToast(`🍲 ${window.SkillSystem?.starRatingText?.(stars) || '★'.repeat(stars)} ${label}${admitted > 1 ? ' · ×2 yield' : ''}${saved.length ? ` · saved ${saved.join(', ')}` : ''}`, true);
      render();
    }, 1800);
  }

  function grantFeySight(stacks = 1) {
    const amount = Number(stacks); // Validate encounter and food grants before modifying the saved balance.
    if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(feySightStacks + amount)) return feySightStacks;
    feySightStacks += amount;
    window.EffectBuffBar?.refresh(true);
    return feySightStacks;
  }

  function consumeFeySight() {
    const consumed = feySightStacks; // Reward owners call after successful delivery and before saving.
    feySightStacks = 0;
    if (consumed) window.EffectBuffBar?.refresh(true);
    return consumed;
  }

  function registerFeyEncounterMultiplier(id, provider) {
    if (!id) return false;
    if (typeof provider === 'function') feyEncounterMultipliers.set(String(id), provider);
    else feyEncounterMultipliers.delete(String(id));
    return true;
  }

  function feyEncounterChance(baseChance) {
    const base = Number(baseChance); // Encounter owners supply a probability in [0,1].
    if (!Number.isFinite(base) || base <= 0) return 0;
    let chance = base * (1 + feySightStacks);
    for (const provider of feyEncounterMultipliers.values()) {
      try { const mul=Number(provider()); if(Number.isFinite(mul)&&mul>=0)chance=mul===0?0:chance*mul; }
      catch(error) { window.__farmLog?.('[fey] chance provider failed: '+error.message,'warn'); }
    }
    return Math.min(1, chance);
  }

  function feySightEntries() {
    return feySightStacks > 0 ? [{
      key: 'feySight', label: 'Fey-sight', icon: '✨', kind: 'boon',
      sourceLabel: 'Fey', description: 'Fey encounter chance +' + feySightStacks * 100 + '%. Lost only when a fey reward is received.',
      stacks: feySightStacks, persistent: true, timeBasis: 'conditional', remainingLabel: 'Until fey reward',
    }] : [];
  }

  // Explicit food semantics are shared by Pack, held-item input and processing eligibility.
  function foodUseKind(definition) {
    if (!definition || definition.requiresPreparation || definition.edible === false) return null;
    if (definition.useMode && !['eat', 'drink'].includes(definition.useMode)) return null;
    if (definition.seedFor || definition.cat === 'seed') return null;
    if (definition.isCookedFood) return definition.useMode === 'drink' || /\btea\b/i.test(definition.label || '') ? 'foodDrink' : 'food';
    const categories = definition.cookingCategories || []; // Authored ingredient categories identify edible processed goods.
    if (definition.edible !== true && categories.includes('seeds') && categories.every(category => category === 'seeds' || category === 'grain')) return null; // Planting stock must not become edible merely because it is registered as an ingredient.
    const tags = (definition.tags || []).map(tag => String(tag).toLowerCase()); // Legacy foods without cooking metadata remain consumable.
    const edible = definition.edible === true || definition.useMode === 'eat' || definition.useMode === 'drink' ||
      categories.some(category => !NON_INGREDIENT_CATEGORIES.has(category)) ||
      ['crop', 'food', 'meal'].includes(String(definition.cat || '').toLowerCase()) ||
      tags.some(tag => ['food', 'meal', 'crop', 'berry', 'fruit', 'vegetable', 'meat', 'poultry', 'fish', 'mollusk', 'noodles', 'bread', 'cheese', 'curd', 'milk', 'juice', 'tea', 'egg'].includes(tag));
    if (!edible) return null;
    const liquid = definition.useMode === 'drink' || categories.some(category => ['juice', 'whiteMilk', 'uumkaoiiMilk', 'uumkaoiiDew'].includes(category)) ||
      /\b(milk|juice|tea|drink)\b/i.test(definition.label || ''); // Liquid food uses a drink verb, not potion tolerance.
    return liquid ? 'foodDrink' : 'food';
  }

  function applyFoodEffects(effects, now = currentGameHour()) {
    if (!Number.isFinite(now)) return false;
    hydratePendingFoodTimers(now);
    for (const [effect, stacks] of Object.entries(normalizeFoodEffects(effects))) {
      if (effect === 'feySight') { grantFeySight(stacks); continue; }
      const existing = activeFoodEffects.find(entry => entry.key === effect && entry.expiresAtGameHour > now);
      if (existing) { existing.stacks += stacks; existing.expiresAtGameHour = now + FOOD_DURATION_HOURS; }
      else activeFoodEffects.push({ key: effect, stacks, durationHours: FOOD_DURATION_HOURS, expiresAtGameHour: now + FOOD_DURATION_HOURS });
    }
    window.EffectBuffBar?.refresh(true);
    window.SkillSystem?.render?.();
    return true;
  }

  // The running timed food buffs (Fey-sight has no timer and is not one), for the meal-bowl choice.
  function currentFoodEffects(now = currentGameHour()) {
    if (!Number.isFinite(now)) return [];
    hydratePendingFoodTimers(now);
    return activeFoodEffects.filter(effect => effect.expiresAtGameHour > now)
      .map(effect => ({ key: effect.key, stacks: effect.stacks, remainingHours: effect.expiresAtGameHour - now }));
  }
  function refreshFoodEffects(now = currentGameHour()) {
    if (!currentFoodEffects(now).length) return false;
    for (const effect of activeFoodEffects) if (effect.expiresAtGameHour > now) effect.expiresAtGameHour = now + FOOD_DURATION_HOURS;
    window.EffectBuffBar?.refresh(true);
    return true;
  }
  function replaceFoodEffects(effects, now = currentGameHour()) {
    if (!Number.isFinite(now)) return false;
    activeFoodEffects = [];
    return applyFoodEffects(effects, now);
  }

  function consumeFood(key, selectedStars = null, options = {}) {
    const definition = deps?.ITEM_DEFS?.[key]; // Canonical registry, not a transient item-wheel entry.
    const kind = foodUseKind(definition); // Reject materials and target-dependent items before changing stock.
    if (!kind || window.AlchemySystem?.REAGENT_DEFS?.[key] || window.AlchemySystem?.POTION_ITEMS?.[key] ||
        window.AlchemySystem?.parseBrewedItemKey?.(key) || window.AlchemySystem?.getPotionEffectsFromKey?.(key) ||
        (!definition.isCookedFood && window.HobunjiDrunkGameplayBridge?.isAlcoholDef?.(definition)) ||
        !(deps.inventory[key] > 0)) return { ok: false, message: 'Nothing edible is selected.' };
    if (selectedStars != null && (!Number.isInteger(selectedStars) || selectedStars < 1 || selectedStars > 5)) return { ok: false, message: 'Invalid food quality.' };
    const quality = selectedStars ?? peekLowestQuality(key); // Explicit Pack/Hold tier wins; automatic use protects the best stock.
    const effects = ingredientEffectTotals(definition, quality); // Exact same contribution displayed in the Pack and hearth.
    const now = currentGameHour(); // Validate expiry clock before spending a food that has effects.
    if (Object.keys(effects).length && !Number.isFinite(now)) return { ok: false, message: 'The game clock is not ready. Try again in a moment.' };
    if (!consumeQuality(key, quality, 1)) return { ok: false, message: 'That quality stack is no longer available.' };
    if (Object.keys(effects).length) applyFoodEffects(effects, now);
    const player = window.Combat?.deps?.player; // Preserve existing immediate restoration for ordinary edible items.
    const healthRestore = Number(definition.healthRestore ?? definition.restoreHealth ?? definition.health) || 0;
    const staminaRestore = Number(definition.staminaRestore ?? definition.restoreStamina ?? definition.stamina) || 0;
    if (player && healthRestore > 0) player.health = Math.min(Number(player.maxHealth) || 100, (Number(player.health) || 0) + healthRestore);
    if (player && staminaRestore > 0) window.ResourceSystem?.restoreStamina?.(player, staminaRestore);
    lastFoodConsumption = { key, quality, effects, kind };
    if (options.refresh !== false) {
      deps.refreshItemScroll?.();
      deps.buildInventoryGrid?.();
      deps.refreshActionBar?.();
      deps.saveMemberWorldData?.();
    }
    const duration = effects.feySight ? ' Fey-sight lasts until a fey reward; other effects last 24 in-game hours.' :
      Object.keys(effects).length ? ' Food effects last 24 in-game hours.' : '';
    return { ok: true, stars: quality, effects, message: (kind === 'foodDrink' ? 'Drank ' : 'Ate ') + (definition.label || key) + '.' + duration };
  }

  function eat(key, selectedStars = null) {
    return consumeFood(key, selectedStars);
  }

  function foodBuffEntries() {
    if (!activeFoodEffects.length) return feySightEntries();
    const now = currentGameHour(); // HUD countdowns use the same in-game clock as effect expiry.
    if (!Number.isFinite(now)) return feySightEntries();
    hydratePendingFoodTimers(now);
    const displayed = new Map(); // One HUD icon per effect while independently expiring legacy meal stacks retain their original deadlines.
    for (const effect of activeFoodEffects) {
      if (effect.expiresAtGameHour <= now) continue;
      const group = displayed.get(effect.key); // Only the display is combined; the underlying food timers stay separate.
      if (group) {
        group.stacks += effect.stacks;
        group.nextExpiry = Math.min(group.nextExpiry, effect.expiresAtGameHour);
        group.lastExpiry = Math.max(group.lastExpiry, effect.expiresAtGameHour);
      } else displayed.set(effect.key, { stacks: effect.stacks, nextExpiry: effect.expiresAtGameHour, lastExpiry: effect.expiresAtGameHour });
    }
    return [...feySightEntries(), ...[...displayed].map(([key, effect]) => ({
      key, label: `${effectStrengthLabel(effect.stacks)} ${effectLabel(key)}`, icon: EFFECT_ICONS[key] || '🍲', kind: 'boon',
      sourceLabel: 'Food',
      description: (FOOD_EFFECT_BENEFITS[key] || 'Adds a temporary food skill or stat bonus.') + ` +${effect.stacks} food stacks.`
        + (effect.nextExpiry < effect.lastExpiry ? ' Some stacks expire earlier than others.' : ''),
      stacks: effect.stacks, durationS: FOOD_DURATION_HOURS * 3600, remainingS: (effect.nextExpiry - now) * 3600,
    }))];
  }

  function getFoodEffectStacks(effectKey) {
    const canonical = canonicalFoodEffectKey(effectKey); // Read legacy requests through the same Perception tally.
    if (canonical === 'feySight') return feySightStacks;
    let total = 0; // Food timers are only consulted while ordinary food buffs are actually active.
    if (activeFoodEffects.length) {
      const now = currentGameHour(); // Expiry and stat reads pause whenever the calendar clock pauses.
      if (Number.isFinite(now)) {
        hydratePendingFoodTimers(now);
        for (const effect of activeFoodEffects) if (effect.key === canonical && effect.expiresAtGameHour > now) total += effect.stacks; // No temporary array in stat queries.
      }
    }
    for (const provider of externalFoodProviders.values()) {
      try { total += Math.max(0, Number(provider(canonical)) || 0); }
      catch (error) { window.__farmLog?.('[cooking] external food effect failed: ' + error.message, 'warn'); }
    }
    return total;
  }
  function registerExternalFoodProvider(id, provider) {
    if (!id) return false;
    if (typeof provider === 'function') externalFoodProviders.set(String(id), provider);
    else externalFoodProviders.delete(String(id));
    return true;
  }

  function getSpeedMultiplier() {
    return 1 + Math.min(0.5, getFoodEffectStacks('speed') * 0.02); // Used to convert Speed food stacks into movement speed.
  }

  function getStaminaRegenMultiplier() {
    return 1 + Math.min(1, getFoodEffectStacks('vigor') * 0.04); // Used to convert Vigor stacks into up to double stamina recovery.
  }

  function serialize() {
    const now = currentGameHour(); // Persist remaining game-hours, never wall-clock seconds.
    hydratePendingFoodTimers(now);
    return {
      feySightStacks,
      qualityBuckets: JSON.parse(JSON.stringify(qualityBuckets)),
      cookedDefinitions: JSON.parse(JSON.stringify(cookedDefinitions)),
      processedDefinitions: window.ItemProcessing?.serializeProcessedDefinitions?.() || [], // Restore the buffs and provenance of completed ingredient batches.
      activeFoodEffects: activeFoodEffects.map(effect => ({ key: effect.key, stacks: effect.stacks, durationHours: FOOD_DURATION_HOURS, remainingHours: Number.isFinite(now) && Number.isFinite(effect.expiresAtGameHour) ? effect.expiresAtGameHour - now : Math.max(0, Number(effect.remainingHours) || FOOD_DURATION_HOURS) })).filter(effect => effect.remainingHours > 0),
      unlockedRecipeIds: [...unlockedRecipeIds],
      favoriteRecipes: favoriteRecipes.map(entry => ({ id: entry.id, recipeId: entry.recipeId, ingredients: { ...entry.ingredients } })),
    };
  }

  function repairPreservedInventory() {
    const repaired = window.ItemProcessing?.repairPreservedDefs?.(deps?.inventory) || 0; // Older world saves can hold fish without serialized processed-item definitions.
    if (repaired) {
      window.__farmLog?.(`[inventory-restore] Recovered ${repaired} preserved-food item definition(s); saved item counts were not changed.`, 'info', 'items'); // Visible in the existing mobile debug log.
      deps.buildInventoryGrid?.(); // Rebuild the open Pack only after new definitions were registered.
      deps.refreshItemScroll?.(); // Make the repaired items available on the held-item wheel immediately.
    }
    return repaired;
  }

  function restore(saved = {}) {
    const savedFeySight = Number(saved.feySightStacks); // Legacy saves default to zero.
    feySightStacks = Number.isFinite(savedFeySight) ? Math.max(0, savedFeySight) : 0;
    if (cookTimer !== null) clearTimeout(cookTimer); // A pending batch belongs to the character who started it.
    cookTimer = null;
    selectedSlots = {};
    heldQuality = null;
    lastFoodConsumption = null;
    lastStorageTransfer = null;
    qualityBuckets = saved.qualityBuckets && typeof saved.qualityBuckets === 'object' ? JSON.parse(JSON.stringify(saved.qualityBuckets)) : {};
    unlockedRecipeIds = new Set(Array.isArray(saved.unlockedRecipeIds) ? saved.unlockedRecipeIds : []); // Used to restore opt-in recipe visibility before the next hearth render.
    favoriteRecipes = (Array.isArray(saved.favoriteRecipes) ? saved.favoriteRecipes : []).filter(entry => {
      const recipe = data().recipes.find(value => value.id === entry?.recipeId);
      return recipe && entry.ingredients && typeof entry.ingredients === 'object'
        && recipe.slots.every(slot => !entry.ingredients[slot.id] || typeof entry.ingredients[slot.id] === 'string');
    }).map(entry => {
      const recipe = data().recipes.find(value => value.id === entry.recipeId);
      const ingredients = Object.fromEntries(recipe.slots.filter(slot => entry.ingredients[slot.id]).map(slot => [slot.id, entry.ingredients[slot.id]]));
      return { recipeId: recipe.id, ingredients, id: favoriteId(recipe, ingredients) };
    }); // Restore only valid template/slot identities; stale inventory inputs remain visible as unavailable.
    activeFavoriteId = null;
    cookedDefinitions = {};
    Object.entries(saved.cookedDefinitions || {}).forEach(([key, definition]) => registerCookedDefinition(key, definition));
    window.ItemProcessing?.restoreProcessedDefinitions?.(saved.processedDefinitions);
    repairPreservedInventory(); // The world-member inventory was loaded before CookingSystem.restore.
    const now = currentGameHour(); // New saves restore exact game-hours; legacy five-minute timers are upgraded to the new 24-hour rule.
    const restoredFoodEffects = (Array.isArray(saved.activeFoodEffects) ? saved.activeFoodEffects : []).filter(effect => Number(effect.remainingHours ?? effect.remainingS) > 0).map(effect => {
      const remainingHours = Number.isFinite(Number(effect.remainingHours))
        ? Math.min(FOOD_DURATION_HOURS, Number(effect.remainingHours))
        : FOOD_DURATION_HOURS; // Old saves used short real-time seconds; migrate active food buffs to one full in-game duration.
      return { key: canonicalFoodEffectKey(effect.key), stacks: Math.max(1, Number(effect.stacks) || 1), durationHours: FOOD_DURATION_HOURS,
        ...(Number.isFinite(now) ? { expiresAtGameHour: now + remainingHours } : { remainingHours }) };
    });
    activeFoodEffects = restoredFoodEffects; // Old Clarity and Perception stacks share one stat, but each keeps its original expiry; foodBuffEntries groups only their icon.
    Object.keys(deps.inventory).forEach(reconcileQuality);
    window.EffectBuffBar?.refresh(true);
    window.SkillSystem?.render?.();
  }

  function update() {
    if (!activeFoodEffects.length) { window.EffectBuffBar?.refresh(false); return; }
    const now = currentGameHour(); // The world clock naturally stops during pause and time-freeze passages.
    if (!Number.isFinite(now)) return;
    hydratePendingFoodTimers(now);
    let anyExpired = false; // Used to avoid allocating a filtered array until an actual game-hour expiry occurs.
    for (let i = 0; i < activeFoodEffects.length; i++) {
      if (activeFoodEffects[i].expiresAtGameHour <= now) { anyExpired = true; break; }
    }
    if (!anyExpired) { window.EffectBuffBar?.refresh(false); return; }
    activeFoodEffects = activeFoodEffects.filter(effect => effect.expiresAtGameHour > now);
    window.SkillSystem?.render?.();
    window.EffectBuffBar?.refresh(true);
  }

  function ensureUi() {
    if (document.getElementById('hobunjiCookingLayer')) return;
    const layer = document.createElement('div'); // Used as a self-owned modal instead of adding cooking state to game.js.
    layer.id = 'hobunjiCookingLayer';
    layer.className = 'hobunji-cooking-layer';
    layer.setAttribute('aria-hidden', 'true');
    layer.setAttribute('data-ctrl-panel', '');
    layer.innerHTML = `<section class="hobunji-cooking-panel" role="dialog" aria-modal="true" aria-labelledby="hobunjiCookingTitle">
      <header><div><span class="cooking-kicker">HEARTH COOKING</span><h2 id="hobunjiCookingTitle">Cook a meal</h2></div><button type="button" data-cooking-close data-ctrl-cancel aria-label="Close cooking">×</button></header>
      <div class="cooking-layout"><aside><input data-recipe-search type="search" placeholder="Search recipes…" aria-label="Search recipes"><div data-recipe-list class="cooking-recipe-list"></div></aside><main data-recipe-detail></main></div>
      <details class="cooking-diagnostics"><summary>Cooking diagnostics</summary><pre data-cooking-debug></pre></details>
    </section>`;
    document.body.appendChild(layer);
    layer.querySelector('[data-cooking-close]').addEventListener('click', close);
    layer.addEventListener('mousedown', event => { if (event.target === layer) close(); });
    layer.querySelector('[data-recipe-search]').addEventListener('input', renderRecipeList);
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || !isOpen()) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
    }, true); // Used to close cooking before the host game's Escape handler can open its ordinary menu.
  }

  function renderRecipeList() {
    const list = document.querySelector('[data-recipe-list]');
    if (!list) return;
    refreshPantry();
    const query = document.querySelector('[data-recipe-search]')?.value.trim().toLowerCase() || ''; // Used to filter the 17 prototype recipes.
    list.innerHTML = data().recipes.filter(recipeAllowed).filter(recipe => !query || `${recipe.name} ${recipe.description}`.toLowerCase().includes(query))
      .sort((a, b) => Number(favoriteRecipes.some(f => f.recipeId === b.id)) - Number(favoriteRecipes.some(f => f.recipeId === a.id)))
      .map(recipe => {
      const ready = recipe.slots.every(slot => !slot.required || ingredientCandidates(slot).length); // Used to show whether any valid ingredient combination exists.
      const favoriteCount = favoriteRecipes.filter(entry => entry.recipeId === recipe.id).length; // Makes bookmarked assemblies discoverable in the normal recipe list.
      return `<button type="button" class="cooking-recipe-card${recipe.id === selectedRecipeId ? ' selected' : ''}" data-recipe="${esc(recipe.id)}"><span>${esc(recipeOutputIcon(recipe))}</span><div><strong>${esc(recipe.name)}${favoriteCount ? ' ★' + favoriteCount : ''}</strong><small>${recipe.slots.length} ingredients · ${ready ? 'available' : 'missing items'}</small></div></button>`;
    }).join('') || `<p class="cooking-empty">${maxIngredientsLimit ? 'No recipes this simple yet — improve Survivalist to cook more at camp.' : 'No recipes match.'}</p>`;
    list.querySelectorAll('[data-recipe]').forEach(button => button.addEventListener('click', () => { selectedRecipeId = button.dataset.recipe; selectedSlots = {}; activeFavoriteId = null; render(); }));
  }

  function selectionIsValidForFavorite(recipe, favorite) {
    const resolved = bestAvailableSelection(recipe, favorite.ingredients); // Read-only availability check for a saved combination.
    return selectionIsValid(recipe, resolved) && favoriteId(recipe, resolved) === favorite.id;
  }

  function renderDetail() {
    const root = document.querySelector('[data-recipe-detail]');
    const recipe = selectedRecipe();
    if (!root || !recipe) return;
    refreshPantry();
    const slots = recipe.slots.map(slot => {
      const selected = selectedSlots[slot.id];
      const candidates = ingredientCandidates(slot);
      return `<section class="cooking-slot"><div class="cooking-slot-heading"><div><strong>${esc(slot.label)}</strong><small>${slot.accepts.map(category => data().categoryLabels[category] || category).join(' · ')}</small></div>${selected ? `<button type="button" data-clear-slot="${esc(slot.id)}">Clear</button>` : ''}</div>
        ${selected ? `<div class="cooking-picked"><span>${esc(deps.ITEM_DEFS[selected.key]?.icon || '🥕')}</span><strong>${esc(deps.ITEM_DEFS[selected.key]?.label || selected.key)}</strong>${ingredientBuffMarkup(deps.ITEM_DEFS[selected.key], selected.stars, slot.contributesEffects !== false)}<em>${'★'.repeat(selected.stars)}${'☆'.repeat(5 - selected.stars)}${selected.pantry ? ' · 🏠 Pantry' : ''}</em></div>` : `<div class="cooking-picker">${candidates.flatMap(([key, definition]) => ingredientEntries(key).map(entry => `<button type="button" data-pick-slot="${esc(slot.id)}" data-pick-key="${esc(key)}" data-pick-stars="${entry.stars}"${entry.pantry ? ' data-pick-pantry' : ''}><span>${esc(definition.icon || '🥕')}</span><strong>${esc(definition.label)}</strong>${ingredientBuffMarkup(definition, entry.stars, slot.contributesEffects !== false)}<em>${'★'.repeat(entry.stars)}${'☆'.repeat(5 - entry.stars)} ×${entry.count}${entry.pantry ? ' · 🏠 Pantry' : ''}</em></button>`)).join('') || `<p class="cooking-empty">No matching ingredient in your bag${pantryStore ? ' or pantry' : ''} yet.</p>`}</div>`}
      </section>`;
    }).join('');
    const effects = effectTotals(recipe);
    const effectMarkup = Object.entries(effects).map(([effect, amount]) => `<span>${EFFECT_ICONS[effect] || '✦'} ${esc(formatEffectStrength(effect, amount))}</span>`).join('') || '<span>No effects until ingredients are selected.</span>';
    const id = favoriteId(recipe, selectedSlots); // Used to label a currently assembled favorite without tying it to its selected quality stars.
    const isFavorite = favoriteRecipes.some(entry => entry.id === id);
    const savedForRecipe = favoriteRecipes.filter(entry => entry.recipeId === recipe.id);
    const loadedFavorite = savedForRecipe.find(entry => entry.id === activeFavoriteId); // Missing optional inputs also make an exact saved assembly incomplete.
    const readyToCook = selectionIsValid(recipe) && (!loadedFavorite || id === loadedFavorite.id);
    const favoriteMarkup = savedForRecipe.length ? `<div class="cooking-saved-favorites"><strong>★ Saved combinations</strong>${savedForRecipe.map(entry => {
      const names = recipe.slots.filter(slot => entry.ingredients[slot.id]).map(slot => deps.ITEM_DEFS[entry.ingredients[slot.id]]?.label || entry.ingredients[slot.id]).join(' · ');
      const available = selectionIsValidForFavorite(recipe, entry); // Preview availability without changing the active assembly.
      return `<div class="cooking-favorite-row"><button type="button" data-load-favorite="${esc(entry.id)}">${activeFavoriteId === entry.id ? '★ ' : '☆ '}${esc(names)} <small>${available ? 'Ready' : 'Missing ingredients'}</small></button><button type="button" data-remove-favorite="${esc(entry.id)}" aria-label="Remove saved combination">×</button></div>`;
    }).join('')}</div>` : '';
    root.innerHTML = `<div class="cooking-recipe-head"><h3>${esc(recipe.name)}</h3><p>${esc(recipe.description)}</p></div>${favoriteMarkup}${slots}<div class="cooking-preview"><strong>Meal effects</strong><div>${effectMarkup}</div><small>Cooking itself: ×${(window.ItemProcessing?.processBuffMultiplier?.('cooking') || 1).toFixed(2)} buff strength (0.75 in-game h).</small></div><div class="cooking-footer"><button type="button" data-auto-fill>Auto-fill best</button><button type="button" data-favorite-assembly ${selectionIsValid(recipe) ? '' : 'disabled'}>${isFavorite ? '★ Unfavorite combination' : '☆ Favorite combination'}</button><button type="button" class="cooking-primary" data-cook-now ${readyToCook && cookTimer === null ? '' : 'disabled'}>🔥 Cook</button></div>`;
    root.querySelectorAll('[data-pick-slot]').forEach(button => button.addEventListener('click', () => { selectedSlots[button.dataset.pickSlot] = { key: button.dataset.pickKey, stars: Number(button.dataset.pickStars), ...(button.dataset.pickPantry !== undefined ? { pantry: true } : {}) }; activeFavoriteId = null; renderDetail(); renderDebug(); }));
    root.querySelectorAll('[data-clear-slot]').forEach(button => button.addEventListener('click', () => { delete selectedSlots[button.dataset.clearSlot]; activeFavoriteId = null; renderDetail(); renderDebug(); }));
    root.querySelector('[data-auto-fill]')?.addEventListener('click', () => { activeFavoriteId = null; selectedSlots = bestAvailableSelection(recipe); renderDetail(); renderDebug(); });
    root.querySelector('[data-favorite-assembly]')?.addEventListener('click', toggleFavorite);
    root.querySelectorAll('[data-load-favorite]').forEach(button => button.addEventListener('click', () => { loadFavorite(button.dataset.loadFavorite); render(); }));
    root.querySelectorAll('[data-remove-favorite]').forEach(button => button.addEventListener('click', () => {
      favoriteRecipes = favoriteRecipes.filter(entry => entry.id !== button.dataset.removeFavorite);
      if (activeFavoriteId === button.dataset.removeFavorite) activeFavoriteId = null;
      deps?.saveMemberWorldData?.();
      render();
    }));
    root.querySelector('[data-cook-now]')?.addEventListener('click', cook);
  }

  function renderDebug() {
    const output = document.querySelector('[data-cooking-debug]');
    if (!output) return;
    const tracked = Object.values(qualityBuckets).reduce((sum, bucket) => sum + Object.values(bucket).reduce((inner, count) => inner + (Number(count) || 0), 0), 0); // Used for mobile-visible state verification.
    const processingDiagnostics = window.HobunjiFoodProcessing?.diagnosticsText?.() || 'Processing module: unavailable'; // Used to expose vat/source wiring on mobile without developer tools.
    const lastProcessing = window.SkillSystem?.processingDiagnosticsText?.(); // Used to make the most recent processing-quality roll auditable on mobile — see SkillSystem.rollProcessingQuality.
    const banubuDiagnostics = window.BanubuQuestline?.diagnosticsText?.(); // Used to expose fish-pie target feasibility/progress on mobile without browser developer tools.
    const cookingYieldRank = window.PerkSystem?.rank?.('cooking', 'increaseCookingYield') || 0; // Used to verify the perk without a desktop console.
    const cookingYieldChance = Math.min(0.25, Math.max(0, cookingYieldRank) * 0.25); // Mirrors the authoritative cook() roll above for mobile-readable diagnostics.
    const now = currentGameHour(); // Makes the active timer values inspectable on mobile without developer tools.
    const activeSummary = activeFoodEffects.map(effect => `${effect.key}+${effect.stacks} (${Number.isFinite(now) && Number.isFinite(effect.expiresAtGameHour) ? Math.max(0, effect.expiresAtGameHour - now).toFixed(1) : Number(effect.remainingHours || 0).toFixed(1)}h)`).join(', ') || 'none';
    output.textContent = `Station: ${isOpen() ? 'hearth open' : 'closed'}\nFood duration: ${FOOD_DURATION_HOURS} in-game hours\nCooking Yield perk: ${cookingYieldRank} (extra serving ${(cookingYieldChance * 100).toFixed(0)}%)\nRecipes: ${data().recipes.length}\nUnlocked special recipes: ${[...unlockedRecipeIds].join(', ') || 'none'}\nSaved assemblies: ${favoriteRecipes.length} (loaded: ${activeFavoriteId || 'none'})\nRegistered ingredients: ${Object.keys(deps.ITEM_DEFS).filter(key => deps.ITEM_DEFS[key].cookingCategories).length}\nTracked quality units: ${tracked}\nCooked definitions: ${Object.keys(cookedDefinitions).length}\nActive food effects: ${activeSummary}\nLast consumed: ${lastFoodConsumption ? JSON.stringify(lastFoodConsumption) : 'none'}\nLast storage transfer: ${lastStorageTransfer ? JSON.stringify(lastStorageTransfer) : 'none'}\n\n${processingDiagnostics}${lastProcessing ? `\n\n${lastProcessing}` : ''}${banubuDiagnostics ? `\n\n${banubuDiagnostics}` : ''}`;
  }

  function render() {
    repairPreservedInventory(); // Retry after late catalog registration, including saves from older builds.
    refreshPantry();
    if (!selectedRecipeId) selectedRecipeId = data().recipes[0]?.id || null;
    const favorite = favoriteRecipes.find(entry => entry.id === activeFavoriteId);
    const recipe = favorite && data().recipes.find(entry => entry.id === favorite.recipeId);
    if (recipe && recipe.id === selectedRecipeId) selectedSlots = bestAvailableSelection(recipe, favorite.ingredients);
    renderRecipeList();
    renderDetail();
    renderDebug();
  }

  function openAtHearth(options = {}) {
    maxIngredientsLimit = Number.isFinite(options.maxIngredients) ? Math.max(1, Math.floor(options.maxIngredients)) : null; // Used by campfire cooking (Survivalist perk); unset for the ordinary indoor hearth.
    if (maxIngredientsLimit && selectedRecipeId && !recipeAllowed(data().recipes.find(recipe => recipe.id === selectedRecipeId) || {})) selectedRecipeId = null;
    pantryEnabled = options.pantry !== false;
    selectedSlots = {}; // A choice from the last visit may point at stock that is not reachable here.
    ensureUi();
    const layer = document.getElementById('hobunjiCookingLayer');
    const kicker = layer.querySelector('.cooking-kicker');
    if (kicker) kicker.textContent = maxIngredientsLimit ? 'CAMPFIRE COOKING' : 'HEARTH COOKING';
    layer.classList.add('open');
    layer.setAttribute('aria-hidden', 'false');
    deps.setInteractionBlocked?.(true);
    render();
    layer.querySelector('[data-recipe-search]')?.focus();
    return { ok: true, message: maxIngredientsLimit ? 'Opened the campfire.' : 'Opened the hearth.' };
  }

  function close() {
    const layer = document.getElementById('hobunjiCookingLayer');
    maxIngredientsLimit = null;
    pantryEnabled = false;
    pantryStore = null;
    if (!layer?.classList.contains('open')) return;
    layer.classList.remove('open');
    layer.setAttribute('aria-hidden', 'true');
    deps.setInteractionBlocked?.(false);
  }

  function isOpen() {
    return document.getElementById('hobunjiCookingLayer')?.classList.contains('open') || false;
  }

  function init(injectedDeps = {}) {
    deps = injectedDeps;
    registerIngredientItems();
    ensureUi();
    window.EffectBuffBar?.registerProvider('food', foodBuffEntries);
  }

  window.CookingSystem = {
    init, restore, serialize, repairPreservedInventory, update, openAtHearth, close, isOpen, eat, recordItemQuality, consumeBestQuality,
    registerCookedDefinition, recordItemQuality, getFoodEffectStacks, getSpeedMultiplier, getStaminaRegenMultiplier, registerIngredientItems, availableQualityEntries,
    setHeldQuality, consumeQuality, consumeLowestQuality, consumeQualityByPolicy, peekLowestQuality, valueMultiplierForStars, cookedSellPrice, admissibleStock, addQualityStock,
    ingredientMatchesSlot, isQualityTrackedItem, isFarmFoodStock, storedFoodLabel, storageQualityEntries, takeStorageQuality, stageStorageOutput, transferFarmFood, hydrateStorageDefinition, hydrateStorageDefinitions,
    cookFromStock, canCookFromStock, cookSpare, canCookSpare, favoriteLabel, currentFoodEffects, refreshFoodEffects, replaceFoodEffects, isPantryIngredient, registerExternalFoodProvider, canonicalFoodEffectKey, normalizeFoodEffects, foodUseKind, consumeFood, applyFoodEffects,
    grantFeySight, consumeFeySight, feyEncounterChance, registerFeyEncounterMultiplier,
    unlockRecipe, isRecipeUnlocked, listIngredientDefinitions, listCookedInventory, consumeCookedInventoryItem, effectLabel,
    FOOD_DURATION_HOURS, FOOD_EFFECT_STRENGTH_TIERS, effectStrengthLabel, formatEffectStrength, ingredientEffectTotals, ingredientBuffText,
    bestAvailableSelection, get favoriteRecipes() { return favoriteRecipes.map(entry => ({ ...entry, ingredients: { ...entry.ingredients } })); }, loadFavorite,
  };
})();
