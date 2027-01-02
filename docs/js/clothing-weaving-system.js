(() => {
  'use strict';

  if (Number(window.ClothingWeavingSystem?.version) >= 1) return;

  const VERSION = 4;
  const LIGHT_WOOL_KEY = 'lightWool'; // Used by loom recipes for low-weight cloth variants.
  const HEAVY_WOOL_KEY = 'puktukWool'; // Existing save-compatible Puktuk item key; presented in-game as Heavy Wool.
  const COMBAT_GRACE_MS = 6000; // Matches the game's quiet-period notion closely enough to limit movement burden to active combat.
  const STANDARD_WEIGHT_BY_SLOT = Object.freeze({ hat: 1, hood: 2, pants: 2, torso: 3, overwear: 4 }); // Baseline units for ordinary bought/looted cloth.
  const WOOL_COST_BY_SLOT = Object.freeze({ hat: 1, hood: 2, mask: 2, pants: 2, torso: 3, overwear: 4 }); // Used to price loom copies by garment coverage.
  const FESTIVAL_MASK_MATERIALS = Object.freeze({
    'festivalmask_gar-wolf': { key:'garWolfHide', label:'Gar-wolf Hide' },
    'festivalmask_grehlr': { key:'grehlrHide', label:'Grehlr Hide' },
    "festivalmask_uumkao'ii": { key:'uumkaoiiShell', label:"Uumkao’ii Shell" },
    'festivalmask_voorg-ass': { key:'voorgAssHide', label:'Voorg-Ass Hide' },
  }); // Canonical species material per festival mask; Uumkao’ii produce shells rather than hides.
  function festivalMaskMaterial(item) { return FESTIVAL_MASK_MATERIALS[baseCosmeticId(item)] || null; }
  function festivalMaskAccent(item) { return baseCosmeticId(item) === 'festivalmask_grehlr'; } // Only the Grehlr festival sprite has an authored C layer.
  function festivalMaskRecipe(bp, material, weaving = null) {
    const animal = festivalMaskMaterial(bp); // Both UI and craft transaction read exactly this recipe.
    return animal ? [{...animal, count:1}, {key:'shadewoodLog',label:'Shadewood Log',count:1},
      {key:'shadewoodNutOil',label:'Shadewood Nut Oil',count:1}, {key:material.itemKey,label:material.label,count:weavingHasOverpass(weaving) ? 4 : 2}] : null; // Advanced overpass doubles wool only, as with other clothing.
  }
  function hasCollectedFestivalMask(bp, gear = gearInventory()) {
    const id = baseCosmeticId(bp); // Pack ownership alone must not teach an as-yet-uncollected mask.
    return [...(gear?.clothingItems || []), gear?.clothing?.mask].some(item => baseCosmeticId(item) === id);
  }
  function missingMaskMaterial(recipe, inventory) {
    return recipe?.find(row => !(Number(inventory?.[row.key]) >= row.count)) || null;
  }
  function consumeFestivalMaskMaterials(recipe) {
    const inventory = equipmentDeps?.inventory; // Authoritative world inventory and quality/provenance ledgers.
    if (missingMaskMaterial(recipe, inventory)) return null;
    const animal = recipe[0]; // Hides have a separate physical coat ledger.
    const hides = window.AnimalHides;
    const trackedHide = hides?.isHide?.(animal.key);
    if (trackedHide && !hides.quote(animal.key,1,'pack',1,inventory[animal.key]).ok) return null;
    const consumed = []; // Successfully spent ordinary quality groups, restored if a later material fails.
    function rollback() {
      for (const {row,result} of consumed) {
        inventory[row.key] = (Number(inventory[row.key]) || 0) + row.count;
        if (!result.fallback) for (const group of result.groups) window.CookingSystem?.recordItemQuality?.(row.key,group.stars,group.amount);
      }
    }
    for (const row of [...recipe.slice(1), ...(trackedHide ? [] : [animal])]) {
      const result = consumeWoolWithQuality(row.key,row.count); // Existing shared quality consumer; hide appearance never contributes to the resulting mask.
      if (!result) { rollback(); return null; }
      consumed.push({row,result});
    }
    if (trackedHide) {
      const taken = hides.consume(animal.key,1,'pack',1,inventory[animal.key]); // Consume one physical hide regardless of inherited coat.
      if (!taken.ok) { rollback(); return null; }
      inventory[animal.key] -= 1;
      equipmentDeps?.clampInventoryStack?.(animal.key);
    }
    return consumed.find(entry => entry.row.key === recipe[3].key)?.result || null; // Wool quality keeps ordinary loom valuation behavior.
  }
  const MATERIALS = Object.freeze({
    light: Object.freeze({ id: 'light', label: 'Light Wool', itemKey: LIGHT_WOOL_KEY, weightMul: 0.60 }),
    heavy: Object.freeze({ id: 'heavy', label: 'Heavy Wool', itemKey: HEAVY_WOOL_KEY, weightMul: 1.50 }),
  });
  const TUNING = Object.freeze({
    defensePerUnit: 0.025,
    footingResistancePerUnit: 0.035,
    dodgePenaltyPerUnit: 0.025,
    combatMovePenaltyPerUnit: 0.018,
    knockbackFreeWeightUnits: 4, // Light outfits retain the original displacement.
    knockbackResistancePerUnit: 0.024, // Cap sits near 35 units: today's heaviest gear (~23.4) is two thirds of it, a planned metal chestpiece the last third.
    minKnockbackTakenMul: 0.25, // Outfit weight resists at most 75% of knockback.
    minDamageTakenMul: 0.45,
    minFootingTakenMul: 0.35,
    minDodgeEfficacy: 0.50,
    minCombatMoveMul: 0.65,
  }); // Central outfit-weight tuning; all weight tradeoffs derive from total equipped clothing/armor weight, regardless of material.
  const CLOTHING_MARKER_KEY = '__hobunjiWovenClothing'; // Temporary bodyColors metadata passed only through avatar render data.
  const CRAFT_ID_MARKER = '#loom:'; // Makes each crafted article unique to legacy duplicate-collapsing logic.
  const CLOTHING_SLOTS = Object.freeze(['hat', 'hood', 'mask', 'torso', 'overwear', 'pants']);
  const OUTFIT_WEIGHT_SLOTS = Object.freeze(['hat', 'hood', 'mask', 'pauldron', 'torso', 'overwear', 'pants']); // All clothing slots contribute to outfit burden when an article supplies a weight; material type is not inferred from slot.
  const PATTERN_SCALE_REFERENCE = 0.25; // Converts normalized whole-pattern scale to the pre-normalization renderer scale; 1.00 now means the old 0.25.
  const PATTERN_SCALE_MIN = 0.4; // Normalized lower clamp used by woven pattern rendering; equivalent to the old physical 0.10.
  const PATTERN_SCALE_MAX = 3.2; // Normalized upper clamp used by woven pattern rendering; equivalent to the old physical 0.80.
  const CLOTHING_WEAVING_SCRIPT_URL = (() => {
    try {
      const direct = document?.currentScript?.src;
      if (direct) return direct;
      const scripts = document?.getElementsByTagName?.('script') || [];
      for (let i = scripts.length - 1; i >= 0; i--) {
        const src = scripts[i]?.src || '';
        if (/\/js\/clothing-weaving-system\.js(?:[?#]|$)/.test(src)) return src;
      }
    } catch (_) {}
    return '';
  })(); // Captured at module evaluation so standalone tools can resolve game-root assets after document.currentScript becomes null.
  const CLOTHING_WEAVING_DOCS_BASE_URL = (() => {
    try { return CLOTHING_WEAVING_SCRIPT_URL ? new URL('../', CLOTHING_WEAVING_SCRIPT_URL).href : ''; } catch (_) { return ''; }
  })();

  let equipmentDeps = null; // Captured from EquipmentPanel.init; used for gear, inventory, saves, and player refresh.
  let activeClothingUid = null; // Updated before EquipmentPanel's private detail click handler runs; used to extend redye for woven gear.
  let loomOverlay = null; // Current floating loom UI root; null while closed.
  let lastError = null; // Most recent recoverable integration/rendering error for mobile diagnostics.
  let lastCraftQuality = null; // Mobile-visible record of the cloth quality groups consumed by the most recent loom craft.
  let armorHooksInstalled = false; // Prevents duplicate ResourceSystem/Combat wrapping.
  let portraitHooksInstalled = false; // Prevents duplicate render/tint wrapping.
  let stylesInjected = false; // Prevents duplicate loom modal CSS.
  let wasDodging = false; // Rising-edge tracker used to apply weight to an ordinary dodge exactly once.
  let cosmeticsIndexPromise = null; // Shared fetch for cosmetic id -> JSON path lookup.
  let clothingTrimConfigPromise = null; // Loads the repo-authored garment-trim manifest shared by the loom, runtime portrait renderer, and dev editor.
  const cosmeticConfigPromises = new Map(); // Reuses per-article cosmetic JSON fetches for pattern layer lookup.
  const spritePaletteKeysCache = new WeakMap(); // Reuses each loaded cosmetic's resolved A/B sprite metadata across recurring player/NPC portrait renders.
  const patternedCanvasCache = new Map(); // LRU of baked pattern composites shared by animal frames, garment previews and portraits.
  const PATTERNED_CANVAS_CACHE_LIMIT = 96; // Maximum baked surfaces retained across long sessions.
  const PATTERNED_CANVAS_CACHE_BYTES = 48 * 1024 * 1024; // Approximate RGBA budget for mobile memory.
  const patternedCanvasBytesByKey = new Map(); // Tracks the size of each retained baked canvas.
  let patternedCanvasBytes = 0; // Updated on insert/eviction and shown in the mobile diagnostics.
  let patternedCanvasEvictions = 0; // Counts evictions to reveal cache thrashing.
  let patternedCanvasEpoch = 0; // Cache generation invalidates late async raster results after appearance changes.
  const pendingPatternStackCanvases = new Map(); // Key -> shared bake promise and live priority sources.
  let patternStackJoinCount = 0; // Counts duplicate builds avoided for mobile diagnostics.
  function forgetPatternedCanvas(key) {
    patternedCanvasBytes -= patternedCanvasBytesByKey.get(key) || 0;
    patternedCanvasBytesByKey.delete(key);
    patternedCanvasCache.delete(key);
  }
  function clearPatternedCanvases() {
    patternedCanvasEpoch++; // Ignore any old in-flight paint job which finishes after this appearance reset.
    patternedCanvasCache.clear();
    patternedCanvasBytesByKey.clear();
    patternedCanvasBytes = 0;
    pendingPatternStackCanvases.clear();
    pendingPatternCanvasPromises.clear(); // Do not reuse stale jobs for the next appearance; old callers may still receive their own images.
  }
  function cachedPatternedCanvas(key) {
    const canvas = patternedCanvasCache.get(key);
    if (canvas) { patternedCanvasCache.delete(key); patternedCanvasCache.set(key, canvas); } // LRU keeps recently displayed frames hot.
    return canvas || null;
  }
  function rememberPatternedCanvas(key, canvas, epoch = patternedCanvasEpoch) {
    if (!canvas || epoch !== patternedCanvasEpoch) return canvas; // Never cache a result from a previous appearance generation.
    if (patternedCanvasCache.has(key)) forgetPatternedCanvas(key);
    const bytes = Math.max(0, Number(canvas.width) || 0) * Math.max(0, Number(canvas.height) || 0) * 4;
    if (bytes > PATTERNED_CANVAS_CACHE_BYTES) return canvas; // Large temporary canvases are not retained.
    patternedCanvasCache.set(key, canvas);
    patternedCanvasBytesByKey.set(key, bytes);
    patternedCanvasBytes += bytes;
    while (patternedCanvasCache.size > PATTERNED_CANVAS_CACHE_LIMIT || patternedCanvasBytes > PATTERNED_CANVAS_CACHE_BYTES) {
      forgetPatternedCanvas(patternedCanvasCache.keys().next().value);
      patternedCanvasEvictions++;
    }
    return canvas;
  }
  const wovenIconDataUrlPromises = new Map(); // Caches fully dyed + patterned inventory sprites by their visual state; rebuilt only when dyes/weaving/species/gender change.
  const pendingPatternCanvasPromises = new Map(); // Cache key -> in-flight compositor promise; lets overlapping portrait renders wait on the same build instead of each committing a plain fallback frame.
  const portraitPatternStats = { renderScopes: 0, patternedTintCalls: 0, compatibilityTintCalls: 0, serializedRenders: 0, cacheHits: 0, cacheMisses: 0, foregroundBakes: 0, retryRenders: 0, hookRepairAttempts: 0, hookRepairs: 0, gearPreparePasses: 0, sessionReadyEvents: 0, sessionRefreshAttempts: 0, sessionRefreshes: 0 }; // Exposed by debugSnapshot so woven portrait ownership/cache behavior is diagnosable without a console.
  let activePortraitPatternMap = null; // Compatibility-only URL -> woven descriptor map; non-null only while one exclusive woven portrait owns the legacy global tint path.
  let activePortraitPixelPriority = 0; // Foreground priority belongs only to the exclusive portrait writer.
  let activePortraitPendingBuilds = null; // Compatibility-only pending set paired with activePortraitPatternMap so global tint fallbacks still participate in the owning render's cache-warm redraw.
  let portraitBaseTintResolver = null; // Canonical non-weaving tint resolver captured before installing the compatibility wrapper.
  let portraitGateReaders = 0; // Number of ordinary portrait renders currently sharing the global tint environment.
  let portraitGateWriterActive = false; // True only while one woven portrait exclusively owns the compatibility pattern map.
  let portraitGateWaitingWriters = 0; // Blocks new ordinary readers once a woven portrait is waiting, preventing writer starvation.
  const portraitGateReaderWaiters = []; // Deferred ordinary portrait renders released together when no woven writer is active/waiting.
  const portraitGateWriterWaiters = []; // Deferred woven portrait renders released one at a time after all ordinary readers finish.
  let portraitGatePreferReaders = false; // After each woven writer, gives the already-waiting ordinary batch one turn before another woven writer can start.

  const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, Number(value) || 0));
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));
  const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

  function resolvedPatternMeshScale(patternDef) {
    const normalizedScale = clamp(finite(patternDef?.meshScale, 1), PATTERN_SCALE_MIN, PATTERN_SCALE_MAX); // Reusable pattern's authored normalized scale: 1.00 renders at the former physical 0.25.
    const usageScaleMultiplier = clamp(finite(patternDef?.usageScaleMultiplier, 1), 0.1, 20); // Transient purpose-specific multiplier; animal paint currently uses 7–14× while reusable pattern JSON remains unchanged.
    return normalizedScale * PATTERN_SCALE_REFERENCE * usageScaleMultiplier * clamp(finite(patternDef?.renderRasterScale,1),.001,1); // Transient atlas downsampling preserves world motif density on large mobile surfaces.
  }

  function baseCosmeticId(item) {
    if (!item) return null;
    if (item.baseCosmeticId) return String(item.baseCosmeticId);
    const id = String(item.cosmeticId || '');
    const marker = id.indexOf(CRAFT_ID_MARKER);
    return marker >= 0 ? id.slice(0, marker) : id || null;
  }

  const DEFAULT_LAYER_ROLE = '__default'; // Storage key for a garment layer with no authored layerRole (most single-layer articles).

  function layerLabel(role) {
    const key = role && role !== DEFAULT_LAYER_ROLE ? role : 'Pattern';
    return key.charAt(0).toUpperCase() + key.slice(1);
  }

  function patternRolesForLayers(layers) {
    const seenRoles = new Set(); // Deduplicates multiple render sprites that share one authored weave role, such as a hood's front/back art.
    const roles = []; // Supplies one loom pattern control per logical cloth role rather than one control per raster sprite.
    for (const layer of (layers || [])) {
      const role = layer?.role || null; // Preserves the authored role while allowing legacy single-layer cosmetics to use the default storage key.
      const key = role || DEFAULT_LAYER_ROLE; // Matches weaving.layers storage so every sprite with the same role shares one pattern choice.
      if (seenRoles.has(key)) continue;
      seenRoles.add(key);
      roles.push({ role, key });
    }
    return roles;
  }

  function layersUseSecondaryDye(layers) {
    return (layers || []).some(layer => layer?.paletteKey === 'B'); // A real B-mapped cloth layer, not the broad clothing slot, determines whether Trim exists.
  }

  function iconLayersForView(layers, view = 'front') {
    const list = Array.isArray(layers) ? layers : []; // Keeps the ordinary multi-layer icon path unchanged for garments without explicit hood rear art.
    const hasExplicitHoodBack = list.some(layer => layer?.slot === 'hood' && layer?.layerName === 'back'); // Ragged Hood authors its rear silhouette as a real hood back layer instead of a replacement rule.
    const hasExplicitHoodFront = list.some(layer => layer?.slot === 'hood' && layer?.layerName !== 'back'); // Prevents a back-only hood definition from being hidden in the normal inventory/front preview.
    if (!hasExplicitHoodBack || !hasExplicitHoodFront) return list;
    if (view === 'behind') return list.filter(layer => layer?.slot !== 'hood' || layer?.layerName === 'back');
    return list.filter(layer => !(layer?.slot === 'hood' && layer?.layerName === 'back'));
  }

  function weavingEntryForRole(weaving, role) {
    return weaving?.layers?.[role || DEFAULT_LAYER_ROLE] || null; // Used by per-layer pattern lookup and the independent base/trim color-swap flag.
  }

  function weavingUsesCrossDyePatterns(weaving) {
    return !!weaving?.crossDyePatterns; // Item-only toggle; old garments continue to use their independent Dye C.
  }

  function patternInkHexForLayer(weaving, role, paletteKey, primaryHex, secondaryHex, patternHex) {
    if (!weavingUsesCrossDyePatterns(weaving)) return patternHex;
    const isTrimSprite = paletteKey === 'B' || (paletteKey !== 'A' && role === 'trim'); // Palette metadata wins, with authored trim role as fallback.
    return isTrimSprite ? (primaryHex || patternHex) : (secondaryHex || primaryHex || patternHex); // Trim motif gets A; base motif gets B.
  }

  function weavingSwapsPatternColorsForRole(weaving, role) {
    return !weavingUsesCrossDyePatterns(weaving) && !!weavingEntryForRole(weaving, role)?.swapPatternColors; // Cross-dye mode takes priority without erasing saved per-layer swaps.
  }

  // A garment's weaving data can carry one pattern per layer role (new
  // format: { layers: { <role>: { pattern, patternLibraryId?, patternLabel } } })
  // or — from before per-layer authoring existed — a single pattern applied
  // to every layer of the garment (legacy format: { pattern, ... }). Current
  // crafted/reweaved garments embed their own pattern snapshot; an optional
  // patternLibraryId is provenance only. The resolver still accepts the
  // short-lived reference-only shape so those items can be migrated while
  // their source library pattern still exists. Both formats are read here
  // so every consumer (portrait rendering, loom/redye previews, debug
  // snapshots) agrees on what "this item has a pattern" and "what pattern
  // applies to this specific layer" mean.
  function normalizePatternStack(value, maxEntries = 2) {
    const raw = Array.isArray(value) ? value : (Array.isArray(value?.patterns) ? value.patterns : [value]); // Used by every woven/runtime caller so optional second-pattern data has one save-compatible normalization seam.
    return raw.filter(pattern => !!pattern && typeof pattern === 'object').slice(0, Math.max(2, Math.min(7, Number(maxEntries) || 2))); // Normal weaving remains two-slot; animal fused masks opt into up to six primary shapes plus one overpass.
  }

  function forcedOverpassPatternForWeaving(weaving, role = undefined) {
    const pattern = weaving?.forcedOverpassPattern; // Runtime/NPC policy seam: intentionally outside per-layer authored data so it can replace slot 2 without touching a garment's saved stack.
    if (!pattern || typeof pattern !== 'object') return null;
    const roles = Array.isArray(weaving?.forcedOverpassRoles) ? weaving.forcedOverpassRoles.filter(Boolean).map(String) : [];
    if (role !== undefined && roles.length && !roles.includes(String(role || DEFAULT_LAYER_ROLE))) return null; // Optional role scope lets NPC uniforms stamp the poncho cloth without touching its shoulder-wrap layer.
    return pattern;
  }

  function withForcedOverpass(weaving, patterns, role = undefined) {
    const base = normalizePatternStack(patterns);
    const forced = forcedOverpassPatternForWeaving(weaving, role);
    if (!forced) return base;
    return base[0] ? [base[0], forced] : [forced]; // Preserve garment slot 1; only the scoped role's visual slot 2 is replaced, while the stored garment remains untouched.
  }

  function weavingPatternsForRole(weaving, role) {
    if (!weaving) return [];
    let patterns = [];
    if (weaving.layers) {
      const entry = weavingEntryForRole(weaving, role); // Shared entry also carries the garment-only swapPatternColors flag.
      if (entry) {
        if (Array.isArray(entry.patterns)) patterns = normalizePatternStack(entry.patterns); // Future player unlock writes this; current loom UI still writes only entry.pattern.
        else if (entry.pattern) patterns = [entry.pattern];
        else if (entry.patternLibraryId) {
          const resolved = window.PatternLibrary?.getById?.(entry.patternLibraryId) || null;
          if (resolved) patterns = [resolved];
        }
      }
      return withForcedOverpass(weaving, patterns, role); // Forced NPC overpasses can target one authored clothing layer role without changing the garment's saved patterns.
    }
    if (Array.isArray(weaving.patterns)) patterns = normalizePatternStack(weaving.patterns);
    else if (weaving.pattern) patterns = [weaving.pattern]; // Legacy save: one pattern, applied to every layer.
    return withForcedOverpass(weaving, patterns, role);
  }

  function dyeRoutedPatterns(weaving, patterns) {
    if (!weavingUsesCrossDyePatterns(weaving)) return patterns;
    return patterns.map(pattern => { const routed = { ...pattern }; delete routed.inkColorHex; return routed; }); // In cross mode both primary and overpass motifs inherit their layer's A/B ink; saved custom ink stays intact for unchecked mode.
  }

  function weavingPatternForRole(weaving, role) {
    return weavingPatternsForRole(weaving, role)[0] || null; // Compatibility helper for callers/tests that still ask for only the primary pattern.
  }

  function weavingHasAnyPattern(weaving) {
    if (!weaving) return false;
    if (forcedOverpassPatternForWeaving(weaving)) return true; // Lets an NPC policy put its mark onto default/unpatterned clothing without fabricating a permanent slot-1 pattern.
    if (weaving.layers) return Object.keys(weaving.layers).some(role => weavingPatternsForRole(weaving, role).length > 0);
    return weavingPatternsForRole(weaving, null).length > 0;
  }

  function weavingHasOverpass(weaving) {
    if (!weaving) return false;
    if (weaving.layers) return Object.values(weaving.layers).some(entry => normalizePatternStack(entry?.patterns || []).length > 1);
    return normalizePatternStack(weaving.patterns || []).length > 1; // Used by Advanced Loom cost/gating logic without treating NPC-only forced overpasses as player-authored second patterns.
  }
  function normalizeTrimDyeSlot(value) {
    const slot = String(value || '').trim().toUpperCase(); // Stored on a literal garment so its fixed trim can reuse any one of the existing A/B/C dye channels.
    return slot === 'A' || slot === 'C' ? slot : 'B';
  }

  function weavingHasOptionalTrim(weaving) {
    return !!weaving?.trim?.enabled; // Geometry is repo-authored per garment/variant; save data only records whether this garment uses it and which existing dye channel colors it.
  }

  function weavingHasAnyDecoration(weaving) {
    return weavingHasAnyPattern(weaving) || weavingHasOptionalTrim(weaving); // Rendering/cache/session plumbing must also run for a trim-only garment.
  }

  function materializeWeavingLibrarySnapshots(item) {
    const layers = item?.weaving?.layers; // Mutated in place so an owned reference-only garment becomes self-contained.
    if (!layers || typeof layers !== 'object') return false;
    let changed = false; // Used to persist only when a legacy reference was actually upgraded.
    for (const entry of Object.values(layers)) {
      if (!entry || entry.pattern || !entry.patternLibraryId) continue;
      const resolved = window.PatternLibrary?.getById?.(entry.patternLibraryId); // Source motif for the short-lived reference-only save shape.
      if (!resolved) continue;
      entry.pattern = clone(resolved);
      changed = true;
    }
    return changed;
  }

  function weavingCarriesSavedPattern(weaving) {
    if (!weaving) return false;
    if (weavingHasAnyDecoration(weaving)) return true;
    if (weaving.pattern || (Array.isArray(weaving.patterns) && weaving.patterns.length) || weaving.patternLibraryId || weaving.forcedOverpassPattern) return true;
    if (!weaving.layers || typeof weaving.layers !== 'object') return false;
    return Object.values(weaving.layers).some(entry => !!(
      entry?.pattern
      || entry?.patternLibraryId
      || (Array.isArray(entry?.patterns) && entry.patterns.length)
    )); // Raw references count even before PatternLibrary.ensureCollection(), which runs later in the same player-ready handoff.
  }

  function gearHasEquippedWovenClothing(gear) {
    if (!gear?.clothing || typeof gear.clothing !== 'object') return false;
    const owned = Array.isArray(gear.clothingItems) ? gear.clothingItems : [];
    return CLOTHING_SLOTS.some(slot => {
      const worn = gear.clothing[slot];
      if (!worn) return false;
      if (worn.furHood || weavingCarriesSavedPattern(worn.weaving)) return true;
      const canonical = owned.find(item =>
        item && (
          (worn.uid && item.uid === worn.uid)
          || (!worn.uid && worn.cosmeticId && item.cosmeticId === worn.cosmeticId)
        )
      );
      return !!canonical?.furHood || weavingCarriesSavedPattern(canonical?.weaving); // Covers old saves where worn/owned JSON records drifted before EquipmentPanel canonicalizes them.
    });
  }

  const SESSION_REFRESH_RETRY_MS = 200;
  const SESSION_REFRESH_RETRY_LIMIT = 100; // Twenty-second cap: only returning saves with woven clothing poll, and slow startup must finish before the repair refresh.
  let sessionRefreshToken = 0;

  function requestSessionReadyPlayerAvatarRefresh(expectedGear = null) {
    const token = ++sessionRefreshToken; // A newer player-ready event supersedes an older pending save selection.
    const preparePassAtRequest = portraitPatternStats.gearPreparePasses; // The corrective bake must happen after, not alongside, the initial player portrait's gear->profile pass.
    const expectedWoven = gearHasEquippedWovenClothing(expectedGear); // Keeps the retry alive while game.js is still swapping its placeholder Gear object for the selected save.
    let attempts = 0;
    const attempt = () => {
      if (token !== sessionRefreshToken) return;
      attempts++;
      portraitPatternStats.sessionRefreshAttempts++;
      const liveGear = gearInventory();
      const liveWoven = gearHasEquippedWovenClothing(liveGear);
      const initialPortraitPrepared = portraitPatternStats.gearPreparePasses > preparePassAtRequest;
      const startupFinished = window.__hobunjiGameStarted === true; // Manual re-equip happens after spawnPlayerAvatar finishes; do not race/supersede that original async build.
      const refreshReady = !!equipmentDeps?.refreshPlayerAvatar && liveWoven && initialPortraitPrepared && startupFinished;
      if (refreshReady) {
        portraitPatternStats.sessionRefreshes++;
        try {
          const refresh = equipmentDeps.refreshPlayerAvatar(); // One authoritative post-load bake, equivalent to the gear-change refresh that users were having to force manually.
          Promise.resolve(refresh).catch(error => { lastError = String(error?.message || error); });
        } catch (error) {
          lastError = String(error?.message || error);
        }
        return;
      }
      if (!expectedWoven && !liveWoven) return; // Nothing woven was loaded and nothing woven is live, so there is no session correction to wait for.
      if (attempts >= SESSION_REFRESH_RETRY_LIMIT) return;
      window.setTimeout(attempt, SESSION_REFRESH_RETRY_MS);
    };
    // A zero-delay task is only the first probe. The selected Gear object is
    // installed synchronously by spawnPlayerAvatar, but the original avatar
    // build and the rest of startup are async. Wait for __hobunjiGameStarted,
    // then rebuild once. This deliberately matches the user's successful
    // manual re-equip timing instead of superseding the startup avatar build.
    window.setTimeout(attempt, 0);
  }

  function installSessionReadyRefreshHook() {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (root?.dataset?.clothingWeavingSessionReadyHook === '1') return;
    if (root?.dataset) root.dataset.clothingWeavingSessionReadyHook = '1';
    document.addEventListener('hobunjiPlayerReady', event => {
      const hintedGear = event?.detail?.gearInventory || null;
      if (!gearHasEquippedWovenClothing(hintedGear)) return; // Plain-clothing sessions keep the existing single startup bake.
      portraitPatternStats.sessionReadyEvents++;
      requestSessionReadyPlayerAvatarRefresh(hintedGear);
    });
  }

  // Human-readable summary of a weaving's pattern(s) — "Custom" for a plain
  // single-layer garment (or a legacy pre-per-layer save), "Base: Custom,
  // Trim: Spiral Motif" once more than one layer actually carries a pattern.
  // Used both in the loom's own preview stats and baked into a crafted
  // item's label/description so it's identifiable after crafting instead of
  // looking indistinguishable from a plain-dyed copy of the same garment.
  function summarizeWeavingLabel(weaving) {
    if (!weavingHasAnyPattern(weaving)) return null;
    if (!weaving.layers) return 'Custom';
    const entries = Object.entries(weaving.layers).filter(([role]) => !!weavingPatternForRole(weaving, role));
    if (entries.length === 1) return entries[0][1].patternLabel || 'Custom';
    return entries.map(([role, entry]) => `${layerLabel(role)}: ${entry.patternLabel || 'Custom'}`).join(', ');
  }

  function articleLabel(item) {
    const baseId = baseCosmeticId(item);
    const configured = (window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || [])
      .find(entry => entry?.id === baseId)?.label;
    return String(item?.baseLabel || configured || item?.label || baseId || 'Clothing').replace(/^Light Wool\s+|^Heavy Wool\s+/i, '');
  }

  function isReweavableClothComponent(item) {
    return !!item?.uid && !!window.MetalArmorSystem?.blueprintForItem?.(item)?.clothLayerRoles?.length; // A smith-only hybrid article may reweave its cap without becoming a loom-craftable helmet.
  }

  function isCraftableCloth(itemOrBlueprint) {
    const slot = String(itemOrBlueprint?.slot || '');
    const id = String(baseCosmeticId(itemOrBlueprint) || itemOrBlueprint?.baseCosmeticId || itemOrBlueprint?.cosmeticId || '');
    if (!CLOTHING_SLOTS.includes(slot) || !id) return false;
    if (window.MetalArmorSystem?.isMetalArmor?.(itemOrBlueprint)) return false; // A forged torso/hat/overwear piece must never become a loom blueprint merely because its slot is usually cloth.
    const catalogItem = (window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || []).find(entry => entry?.id === id); // Used to reject smith-only base blueprints before a literal crafted instance exists.
    if (catalogItem?.smithOnly || catalogItem?.material === 'metal') return false;
    if (id === 'fur_hood' || id === 'fur_lined_hood') return false; // Leatherworking alone creates the coat; learned wool templates may never duplicate a rare hide.
    if (id === 'bandolier1') return false;
    if (slot === 'hat') return /(?:^|::)basic_headband$/.test(id); // Every current hat is excluded except the non-leather basic headband.
    return true;
  }

  function standardWeightFor(itemOrBlueprint) {
    return isCraftableCloth(itemOrBlueprint) ? (STANDARD_WEIGHT_BY_SLOT[itemOrBlueprint.slot] || 0) : 0;
  }

  function itemWeightUnits(item) {
    const explicit = Number(item?.weightUnits); // Smith-forged armor supplies a physical-mass-derived weight even though it is not loom-craftable cloth.
    if (Number.isFinite(explicit) && explicit >= 0) return explicit;
    if (!isCraftableCloth(item)) return 0;
    return standardWeightFor(item);
  }

  function gearInventory() { return equipmentDeps?.getGearInventory?.() || null; }
  function packClothing() { return equipmentDeps?.getPackClothing?.() || []; }

  function equippedOutfitItems() {
    const gear = gearInventory();
    return OUTFIT_WEIGHT_SLOTS.map(slot => gear?.clothing?.[slot]).filter(item => itemWeightUnits(item) > 0);
  }

  function totalEquippedWeight() {
    return equippedOutfitItems().reduce((sum, item) => sum + itemWeightUnits(item), 0);
  }

  function rosterWoolProperties(roster,item) {
    const material=MATERIALS[roster?.classWoolMaterial]; // Same material multipliers as real player-crafted wool.
    if (!material || !isCraftableCloth(item)) return {};
    return {weaveMaterial:material.id,weightUnits:Math.round(standardWeightFor(item)*material.weightMul*100)/100};
  }

  function outfitItemsFromRoster(roster) {
    const slots = roster?.cosmeticSlots || {}; // Maps each NPC cosmetic id back to the same clothing slot used by player gear.
    return (roster?.equippedCosmetics || []).map(cosmeticId => {
      const metal = roster?.metalArmorItems?.find(item => item.baseCosmeticId === cosmeticId || item.cosmeticId === cosmeticId); // Use the actual worn forged item's mass, not its cosmetic placeholder.
      if (metal) return metal;
      const item={cosmeticId,slot:slots[cosmeticId]||''};
      return {...item,...rosterWoolProperties(roster,item)};
    });
  }

  function totalOutfitWeight(items) {
    return (items || []).reduce((sum, item) => sum + itemWeightUnits(item), 0);
  }

  function armorStats(weight = totalEquippedWeight()) {
    const units = Math.max(0, Number(weight) || 0);
    const knockbackResistance = clamp((units - TUNING.knockbackFreeWeightUnits) * TUNING.knockbackResistancePerUnit, 0, 1 - TUNING.minKnockbackTakenMul); // Incoming physical displacement only.
    return {
      weightUnits: Math.round(units * 100) / 100,
      knockbackResistance,
      knockbackTakenMul: 1 - knockbackResistance,
      defense: clamp(units * TUNING.defensePerUnit, 0, 1 - TUNING.minDamageTakenMul),
      footingResistance: clamp(units * TUNING.footingResistancePerUnit, 0, 1 - TUNING.minFootingTakenMul),
      dodgePenalty: clamp(units * TUNING.dodgePenaltyPerUnit, 0, 1 - TUNING.minDodgeEfficacy),
      combatMovePenalty: clamp(units * TUNING.combatMovePenaltyPerUnit, 0, 1 - TUNING.minCombatMoveMul),
      damageTakenMul: Math.max(TUNING.minDamageTakenMul, 1 - units * TUNING.defensePerUnit),
      footingTakenMul: Math.max(TUNING.minFootingTakenMul, 1 - units * TUNING.footingResistancePerUnit),
      dodgeEfficacy: Math.max(TUNING.minDodgeEfficacy, 1 - units * TUNING.dodgePenaltyPerUnit),
      combatMoveMul: Math.max(TUNING.minCombatMoveMul, 1 - units * TUNING.combatMovePenaltyPerUnit),
    };
  }

  function armorStatsForEntity(entity) {
    if (entity && entity === currentPlayer()) return armorStats();
    const explicitWeight = Number(entity?.outfitWeightUnits); // Spawn-time NPC total avoids rebuilding its immutable roster every damage frame.
    if (Number.isFinite(explicitWeight) && explicitWeight >= 0) return armorStats(explicitWeight);
    return armorStats(totalOutfitWeight(outfitItemsFromRoster(entity?.rosterRecord)));
  }

  function currentPlayer() { return window.Combat?.deps?.player || window.__hobunjiFurnitureDebug?.playerState || null; }
  function combatActive(player = currentPlayer()) {
    if (!player) return false;
    const last = Math.max(finite(player.lastAttackAttemptAt, -1e12), finite(player.lastAttackReceivedAt, -1e12));
    return (window.SimClock?.now?.() ?? performance.now()) - last < COMBAT_GRACE_MS; // Attack timestamps use ResourceSystem’s shared co-op clock.
  }

  function mounted() {
    const state = String(window.Mounts?.rideState || '');
    return state === 'mounted' || state === 'mountingUp' || state === 'mountingDown' || state === 'climbLeap';
  }

  function installArmorHooks() {
    if (armorHooksInstalled) return true;
    const RS = window.ResourceSystem;
    const Combat = window.Combat;
    if (!RS?.applyDamage || !RS?.spendFooting || !Combat?.getMovementSpeedMul || !Combat?.update) return false;

    const originalDamage = RS.applyDamage.bind(RS); // Preserves every pre-existing combat/affliction wrapper beneath armor defense.
    RS.applyDamage = function clothingWeightDamage(entity, amount, opts = {}) {
      const usesOutfitWeight = entity === window.Combat?.deps?.player || entity?._usesOutfitWeight; // Player and clothed combat NPCs share one armor calculation.
      if (usesOutfitWeight && !opts?.ignoreArmorWeight) {
        amount *= armorStatsForEntity(entity).damageTakenMul;
      }
      return originalDamage(entity, amount, opts);
    };
    RS.applyDamage.__clothingWeightArmor = true;

    const sharedFootingScale = typeof RS.registerStatModifierProvider === 'function'; // Share armor mitigation with continuous Footing costs before resource rounding.
    if (sharedFootingScale) RS.registerStatModifierProvider((entity, key) => key === 'incomingFootingDamage' && (entity === window.Combat?.deps?.player || entity?._usesOutfitWeight) ? armorStatsForEntity(entity).footingTakenMul : 1);
    const originalFooting = RS.spendFooting.bind(RS); // Preserves perk resistance and prone handling beneath cloth resistance.
    RS.spendFooting = function clothingWeightFooting(entity, amount, reason = 'hit', options = {}) {
      if (!sharedFootingScale && !options.effectiveCost && (entity === window.Combat?.deps?.player || entity?._usesOutfitWeight)) amount *= armorStatsForEntity(entity).footingTakenMul;
      return originalFooting(entity, amount, reason, options);
    };
    RS.spendFooting.__clothingWeightArmor = true;

    const originalMoveMul = Combat.getMovementSpeedMul.bind(Combat); // Composes with Blink Dodge, Harlyao Terror, alchemy, and other existing speed sources.
    Combat.getMovementSpeedMul = function clothingWeightMovementMul() {
      const base = originalMoveMul();
      if (!combatActive() || mounted()) return base;
      return base * armorStats().combatMoveMul;
    };
    Combat.getMovementSpeedMul.__clothingWeightArmor = true;

    const originalUpdate = Combat.update.bind(Combat); // Existing combat frame update remains authoritative; this only adjusts a newly-started ordinary dodge.
    Combat.update = function clothingWeightCombatUpdate(dt) {
      const result = originalUpdate(dt);
      const player = window.Combat?.deps?.player;
      const dodging = !!player?.dodging;
      if (player && dodging && !wasDodging && combatActive(player)) {
        const efficacy = armorStats().dodgeEfficacy;
        if (Number.isFinite(Number(player.dodgeT))) player.dodgeT = Math.max(0, Number(player.dodgeT) * efficacy);
        const now = performance.now();
        const iframeRemaining = Math.max(0, finite(player.invulnUntil, 0) - now);
        if (iframeRemaining > 0) player.invulnUntil = now + iframeRemaining * efficacy;
        player._armorWeightDodgeEfficacy = efficacy; // Used by in-file/mobile diagnostics; cleared naturally by the next dodge overwrite.
      }
      wasDodging = dodging;
      return result;
    };
    Combat.update.__clothingWeightArmor = true;
    armorHooksInstalled = true;
    return true;
  }

  function thirdTintKey(slot) {
    return ({ hat: 'HAT_C', hood: 'HOOD_C', mask: 'MASK_C', torso: 'TORSO_C', overwear: 'CLOTH_C', pants: 'PANTS_C' })[slot] || null;
  }

  function portraitClothingColor(color) {
    if (typeof color === 'string') return { dyeId: color }; // NPC default wardrobe colors are stored as dye-id strings; player garments already carry full color objects.
    return clone(color);
  }

  function decorateAvatarDataWithWovenItems(avatarData, items = []) {
    const out = avatarData && typeof avatarData === 'object' ? avatarData : {};
    const ids = new Set(Array.isArray(out.equippedCosmetics) ? out.equippedCosmetics : []);
    const colors = { ...(out?.appearance?.bodyColors || {}) };
    const wovenDescriptors = [];
    const homeWorn = new Set((items || []).filter(item => item && !item.wornAlternate).map(item => baseCosmeticId(item)));
    for (const item of (items || []).filter(Boolean)) {
      const baseId = baseCosmeticId(item);
      if (item?.cosmeticId && baseId && item.cosmeticId !== baseId) {
        ids.delete(item.cosmeticId);
        if (!item.wornAlternate) ids.add(baseId); // A helm worn as a mask must not also become the hat.
      }
      const colorC = portraitClothingColor(item?.colorC);
      const cKey = thirdTintKey(item?.slot);
      if (cKey && colorC) colors[cKey] = colorC;
      // With the same article also worn at home (two helms), that one's cloth is the visible cloth.
      if (baseId && !(item.wornAlternate && homeWorn.has(baseId)) && (weavingHasAnyDecoration(item?.weaving) || item?.furHood || item?.furTrimColorName || item?.exorcised === true || item?.carving)) {
        wovenDescriptors.push({
          uid: item.uid,
          slot: item.slot,
          baseCosmeticId: baseId,
          ...(item?.exorcised === true ? { exorcised: true } : {}), // A freed mask no longer glows (see NpcAvatarPreview's stripExorcisedMaskGlow).
          weaving: clone(item.weaving),
          ...(item.carving ? { carving: clone(item.carving) } : {}),
          furTrimColorName: item.furTrimColorName || null, // Only the canonical genotype base-color name belongs to the new fur-lined article.
          furHood: clone(item.furHood), // Animal markings and trophy layers use a separate genetic payload, not user weaving slots.
          colorA: portraitClothingColor(item.colorA), // NPC authored dye-id strings and player color objects converge before runtime swap/color resolution.
          colorB: portraitClothingColor(item.colorB),
          colorC,
        });
      }
    }
    if (wovenDescriptors.length) colors[CLOTHING_MARKER_KEY] = wovenDescriptors;
    else delete colors[CLOTHING_MARKER_KEY];
    const decorated = {
      ...out,
      equippedCosmetics: [...ids],
      appearance: { ...(out?.appearance || {}), bodyColors: colors },
    };
    return window.MetalArmorSystem?.decorateAvatarDataWithMetalArmor
      ? window.MetalArmorSystem.decorateAvatarDataWithMetalArmor(decorated, items)
      : decorated; // NPC/default wardrobes and player gear share the same item-specific metal marker path.
  }

  function uniqueCraftCosmeticId(baseId, uid) { return `${baseId}${CRAFT_ID_MARKER}${uid}`; }

  function patchEquipmentPanel(api) {
    if (!api || api.__clothingWeavingPatched) return;
    if (typeof api.init === 'function') {
      const originalInit = api.init.bind(api); // Keeps EquipmentPanel ownership of gear behavior while exposing its existing dependency bag here.
      api.init = function clothingWeavingEquipmentInit(injected, ...rest) {
        equipmentDeps = injected;
        const result = originalInit(injected, ...rest);
        learnOwnedBlueprints();
        installArmorHooks();
        return result;
      };
    }

    if (typeof api.applyGearClothingToPlayerData === 'function') {
      const originalApply = api.applyGearClothingToPlayerData.bind(api); // Existing cosmetic + A/B dye mapping remains the base behavior.
      api.applyGearClothingToPlayerData = function clothingWeavingApplyGear(playerData) {
        // Rendering must not depend on the Gear tab having been opened/built first.
        // Returning saves replace the placeholder gear object after EquipmentPanel.init,
        // so hydrate any legacy library-backed weave snapshots at the exact portrait-data
        // boundary that consumes them, and repair portrait hooks if a later wrapper replaced
        // one since this module first loaded.
        api.ensureGearClothingCollection?.(); // Cold-loaded saves deserialize worn slots and owned clothing as separate objects; reconnect them exactly as the Gear UI does before the portrait consumes them.
        learnOwnedBlueprints();
        portraitPatternStats.gearPreparePasses++;
        installPortraitHooks();
        const out = originalApply(playerData);
        const gear = gearInventory();
        const equipped = window.MetalArmorSystem?.wornArticles?.(gear?.clothing) || Object.values(gear?.clothing || {}).filter(Boolean); // Every worn slot, not just loom-capable CLOTHING_SLOTS: the metal-armor marker is rebuilt from this list, so omitting pauldrons stripped their alloy/Temper and the world avatar fell back to clean default copper.
        const decorated = decorateAvatarDataWithWovenItems(out, equipped); // Shared with NPC wardrobe rendering so default/gifted NPC clothes use the exact same portrait marker and third-dye path as player gear.
        // Stand-in bodies (cutscene player, remote players) are rebuilt as NPC records, which would otherwise re-derive
        // bare articles from cosmetic ids and lose patterns/metal treatments; they carry these exact items instead.
        return { ...decorated, wornClothingItems: clone(equipped.filter(item => item.archived !== true)) };
      };
    }

    if (typeof api.buildEquipmentSlots === 'function') {
      const originalBuild = api.buildEquipmentSlots.bind(api); // Existing equipment UI builds first; annotations below only expose uid to this bridge.
      api.buildEquipmentSlots = function clothingWeavingBuildEquipment(...args) {
        const result = originalBuild(...args);
        learnOwnedBlueprints();
        annotateClothingCells();
        installArmorHooks();
        return result;
      };
    }
    api.__clothingWeavingPatched = true;
  }

  function futureGlobal(name, patch) {
    if (window[name]) patch(window[name]);
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && descriptor.configurable === false) return;
    const previousGet = descriptor?.get;
    const previousSet = descriptor?.set;
    let value = descriptor?.value;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get() { return previousGet ? previousGet.call(window) : value; },
      set(next) {
        if (previousSet) previousSet.call(window, next); else value = next;
        patch(previousGet ? previousGet.call(window) : (previousSet ? next : value));
      },
    });
  }

  function baseClothingSellPrice(baseId, source = null) {
    const directSell = Number(source?.sellPrice); // Used first so found/bought clothing teaches the loom its existing star-neutral resale value.
    if (Number.isFinite(directSell) && directSell > 0) return Math.floor(directSell);
    const catalogEntry = (window.SCRATCHBONES_CONFIG?.game?.account?.shopCatalog || []).find(entry => entry?.id === baseId); // Used as the migration/fallback authority for already-known loom blueprints.
    const authoredSell = Number(catalogEntry?.sellPrice); // Used when a clothing catalog explicitly authors resale value.
    if (Number.isFinite(authoredSell) && authoredSell > 0) return Math.floor(authoredSell);
    const retail = Number(catalogEntry?.price); // Existing bought/found clothing uses 40% of retail as its star-neutral Pack resale base.
    return Number.isFinite(retail) && retail > 0 ? Math.floor(retail * 0.4) : 0;
  }

  function learnOwnedBlueprints() {
    const gear = gearInventory();
    if (!gear) return [];
    const known = Array.isArray(gear.knownClothingBlueprints) ? gear.knownClothingBlueprints : (gear.knownClothingBlueprints = []); // Permanent article unlocks learned by ever obtaining eligible cloth.
    const knownIds = new Set(known.map(entry => entry?.baseCosmeticId).filter(Boolean));
    const gearCandidates = [ // Gear-owned/currently worn records persist through saveGearInventory.
      ...(gear.clothingItems || []),
      ...CLOTHING_SLOTS.map(slot => gear.clothing?.[slot]).filter(Boolean),
    ];
    const packCandidates = packClothing(); // Pack records are world-scoped and need saveMemberWorldData after migration.
    const candidates = [...gearCandidates, ...packCandidates]; // Combined only for permanent blueprint discovery.
    let gearChanged = false; // Tracks blueprint additions, value migration, and pattern snapshot migrations in Gear.
    let packChanged = false; // Tracks pattern snapshot migrations in Pack clothing.
    for (const entry of known) {
      const candidate = candidates.find(item => baseCosmeticId(item) === entry?.baseCosmeticId) || null; // Used to migrate old blueprint saves from an owned garment before falling back to the shop catalog.
      const sellPrice = baseClothingSellPrice(entry?.baseCosmeticId, candidate || entry); // Used as the star-neutral sale base for future woven copies.
      if (sellPrice > 0 && Number(entry?.sellPrice) !== sellPrice) {
        entry.sellPrice = sellPrice;
        gearChanged = true;
      }
    }
    for (const item of gearCandidates) if (materializeWeavingLibrarySnapshots(item)) gearChanged = true;
    for (const item of packCandidates) if (materializeWeavingLibrarySnapshots(item)) packChanged = true;
    for (const item of candidates) {
      const id = baseCosmeticId(item);
      if (!isCraftableCloth(item) || !id || knownIds.has(id) || (festivalMaskMaterial(item) && !hasCollectedFestivalMask(item,gear))) continue; // Festival masks unlock on permanent collection, not merely trading.
      knownIds.add(id);
      known.push({
        baseCosmeticId: id,
        slot: item.slot,
        label: articleLabel(item),
        baseLabel: articleLabel(item),
        sprite: item.sprite || window.EquipmentPanel?.clothingSpriteForCosmetic?.(id) || null,
        sellPrice: baseClothingSellPrice(id, item), // Star-neutral resale base; the visible Pack item's quality multiplier is applied only at sale time.
      });
      gearChanged = true;
    }
    if (gearChanged) equipmentDeps?.saveGearInventory?.();
    if (packChanged) equipmentDeps?.saveMemberWorldData?.();
    return known.filter(item => isCraftableCloth(item) && (!festivalMaskMaterial(item) || hasCollectedFestivalMask(item,gear))); // Do not expose legacy Pack-only mask blueprints.
  }

  function annotateClothingCells() {
    if (typeof document === 'undefined') return;
    const gear = gearInventory();
    if (!gear) return;
    const ownedCells = [...document.querySelectorAll('.clothing-owned-slot')];
    const items = (gear.clothingItems || []).filter(Boolean);
    ownedCells.forEach((cell, index) => {
      const item = items[index];
      if (item?.uid) cell.dataset.clothingUid = item.uid;
    });
    for (const cell of document.querySelectorAll('.clothing-slot[data-clothing-slot]')) {
      const item = gear.clothing?.[cell.dataset.clothingSlot]; // Keyed by the cell's own slot: EquipmentPanel also renders a pauldron cell, so index-matching against CLOTHING_SLOTS mislabeled the torso/overwear cells.
      if (item?.uid) cell.dataset.clothingUid = item.uid;
      else delete cell.dataset.clothingUid;
    }
  }

  function itemByUid(uid) {
    const gear = gearInventory();
    return gear?.clothingItems?.find(item => item?.uid === uid)
      || CLOTHING_SLOTS.map(slot => gear?.clothing?.[slot]).find(item => item?.uid === uid)
      || null;
  }

  function installClothingDetailTracking() {
    if (typeof document === 'undefined' || document.documentElement.dataset.clothingWeavingDetailHook === '1') return;
    document.documentElement.dataset.clothingWeavingDetailHook = '1';
    document.addEventListener('click', event => {
      const cell = event.target?.closest?.('[data-clothing-uid]');
      if (cell?.dataset.clothingUid) activeClothingUid = cell.dataset.clothingUid;
      const redye = event.target?.closest?.('.ii-btn.redye');
      if (!redye) return;
      const item = itemByUid(activeClothingUid);
      if (!weavingHasAnyPattern(item?.weaving) && !item?.furHood && !item?.furTrimColorName) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      openExtendedRedyePanel(item);
    }, true);
  }

  async function openExtendedRedyePanel(item) {
    window.DyeSystem?.ensureCollection?.();
    const panel = document.getElementById('dyePanel');
    const titleEl = document.getElementById('dyePanelTitle');
    const subslotsEl = document.getElementById('dyePanelSubslots');
    const groupsEl = document.getElementById('dyePanelGroups');
    const previewEl = document.getElementById('dyePanelPreview');
    if (!panel || !titleEl || !subslotsEl || !groupsEl || !previewEl) return;

    const gear = gearInventory();
    const crossPatternDyes = weavingHasAnyPattern(item?.weaving) && weavingUsesCrossDyePatterns(item?.weaving); // Redye must honor this garment's saved cross-dye routing.
    const hasSecondary = !item?.furHood && !item?.furTrimColorName && (crossPatternDyes || await hasSecondaryDyeForItem(item)); // B is editable even on a base-only sprite when it inks that base's pattern.
    const dyeCColorsAddedTrim = weavingHasOptionalTrim(item?.weaving) && normalizeTrimDyeSlot(item.weaving?.trim?.dyeSlot) === 'C'; // Fixed trim may still explicitly use C.
    const hasPixelDye = await hasPixelDyeForItem(item); // A glow/mask pixel channel remains editable even when woven pattern ink uses A/B.
    const thirdLabel = festivalMaskAccent(item) ? (crossPatternDyes ? 'Dye color 3 · Accent' : 'Dye color 3 · Accent / pattern') : hasPixelDye ? 'Dye color 3 · Glow' : crossPatternDyes ? 'Added trim' : 'Pattern';
    const showPatternDye = festivalMaskMaterial(item) ? (festivalMaskAccent(item) || (weavingHasAnyPattern(item.weaving) && !crossPatternDyes) || dyeCColorsAddedTrim) : (!item?.furTrimColorName || weavingHasAnyPattern(item.weaving)) && (!crossPatternDyes || dyeCColorsAddedTrim || hasPixelDye); // Mask C is its real accent or a visible pattern/trim ink. // Cross dye hides only motif ink, never an independently authored glow or fixed trim.
    const original = { colorA: clone(item.colorA), colorB: clone(item.colorB), colorC: clone(item.colorC), label: item.label };
    let active = item?.furHood ? 'C' : 'A'; // Natural hides expose only dyed custom-pattern ink, never their inherited base coat.
    let pendingA = item.colorA?.dyeId || null;
    let pendingB = item.colorB?.dyeId || null;
    let pendingC = item.colorC?.dyeId || ((item?.furHood || (window.ClothingDyeGroups?.groupFor(item) || 'cloth') !== 'cloth') ? ownedGlobalDyes().find(dye => (dye.group || 'cloth') === 'cloth')?.id : pendingA); // Material A is never reused as a default ordinary accent.
    const getPending = () => active === 'A' ? pendingA : active === 'B' ? pendingB : pendingC;
    const setPending = id => { if (active === 'A') pendingA = id; else if (active === 'B') pendingB = id; else pendingC = id; };
    const worn = () => Object.values(gear?.clothing || {}).some(piece => piece?.uid === item.uid);

    function applyPreview() {
      const dyeA = pendingA ? window.DyeSystem?.getById?.(pendingA) : null;
      const dyeB = hasSecondary && pendingB ? window.DyeSystem?.getById?.(pendingB) : null;
      const dyeC = showPatternDye && pendingC ? window.DyeSystem?.getById?.(pendingC) : null; // Hidden pattern ink must not alter fur-lined hoods.
      if (dyeA && !item?.furHood) item.colorA = window.DyeSystem.toClothingColor(dyeA);
      if (hasSecondary && dyeB) item.colorB = window.DyeSystem.toClothingColor(dyeB);
      if (dyeC) item.colorC = window.DyeSystem.toClothingColor(dyeC);
      previewEl.innerHTML = '';
      for (const [label, dye] of [['Primary', dyeA], ['Trim', dyeB], ...(showPatternDye ? [[thirdLabel, dyeC]] : [])]) { // Show only editable dye channels.
        if (!dye || (label === 'Trim' && !hasSecondary)) continue;
        const chip = document.createElement('span');
        chip.className = 'dye-preview-chip';
        chip.style.background = dye.hex;
        chip.title = `${label}: ${dye.label}`;
        previewEl.appendChild(chip);
      }
      const label = document.createElement('span');
      label.className = 'dye-preview-label';
      label.textContent = `${articleLabel(item)} · ${itemWeightUnits(item).toFixed(1)} weight`;
      previewEl.appendChild(label);
      patternedCanvasForItem(item).then(canvas => {
        if (!canvas || !previewEl.isConnected) return;
        const img = document.createElement('img');
        img.src = canvas.toDataURL('image/png');
        img.alt = 'Pattern preview';
        img.style.maxWidth = '96px';
        img.style.maxHeight = '96px';
        img.style.imageRendering = 'pixelated';
        previewEl.prepend(img);
      }).catch(() => {});
      if (worn()) equipmentDeps?.refreshPlayerAvatar?.();
    }

    function renderSubslots() {
      subslotsEl.innerHTML = '';
      const slots = item?.furHood ? [['C', 'Custom pattern ink']] : [['A', 'Primary fabric'], ...(hasSecondary ? [['B', 'Trim']] : []), ...(showPatternDye ? [['C', thirdLabel]] : [])];
      for (const [which, label] of slots) {
        const button = document.createElement('button');
        button.className = 'dye-subslot-btn' + (active === which ? ' active' : '');
        button.textContent = label;
        button.onclick = () => { active = which; renderSubslots(); renderGroups(); };
        subslotsEl.appendChild(button);
      }
    }

    function renderGroups() {
      groupsEl.innerHTML = '';
      const groups = window.DyeSystem?.ownedByHue?.(item?.furHood ? ownedGlobalDyes().map(dye => dye.id) : (item.articleDyeIds || []), window.ClothingDyeGroups?.groupFor(item, active) || 'cloth') || [];
      for (const group of groups) {
        const section = document.createElement('div');
        section.className = 'dye-hue-group';
        const heading = document.createElement('div');
        heading.className = 'dye-hue-heading';
        heading.textContent = group.label;
        section.appendChild(heading);
        const row = document.createElement('div');
        row.className = 'dye-swatch-row';
        for (const dye of group.dyes) {
          const swatch = document.createElement('button');
          swatch.className = 'dye-swatch' + (getPending() === dye.id ? ' selected' : '');
          swatch.style.background = dye.hex;
          swatch.title = dye.label;
          swatch.onclick = () => { setPending(dye.id); renderGroups(); applyPreview(); };
          row.appendChild(swatch);
        }
        section.appendChild(row);
        groupsEl.appendChild(section);
      }
    }

    function revert() {
      item.colorA = original.colorA;
      item.colorB = original.colorB;
      item.colorC = original.colorC;
      item.label = original.label;
      clearPatternedCanvases();
      if (worn()) equipmentDeps?.refreshPlayerAvatar?.();
    }

    titleEl.textContent = 'Redye — ' + articleLabel(item);
    renderSubslots();
    renderGroups();
    applyPreview();
    panel.classList.add('open');
    panel.setAttribute('aria-hidden', 'false');
    const close = () => { panel.classList.remove('open'); panel.setAttribute('aria-hidden', 'true'); };
    document.getElementById('dyePanelCancel').onclick = () => { revert(); close(); };
    document.getElementById('dyePanelClose').onclick = () => { revert(); close(); };
    document.getElementById('dyePanelApply').onclick = () => {
      const dyeA = window.DyeSystem?.getById?.(pendingA);
      const dyeB = hasSecondary ? window.DyeSystem?.getById?.(pendingB) : null;
      const dyeC = showPatternDye ? window.DyeSystem?.getById?.(pendingC) : null;
      const policy = window.ClothingDyeGroups; // The UI filter is not a substitute for validating the saved channels.
      if ((!item?.furHood && (!dyeA || (policy && !policy.accepts(item, 'A', dyeA)))) || (showPatternDye && (!dyeC || (policy && !policy.accepts(item, 'C', dyeC)))) || (hasSecondary && (!dyeB || (policy && !policy.accepts(item, 'B', dyeB))))) { equipmentDeps?.showToast?.('Pick every visible dye slot first.', false); return; }
      if (!item?.furHood) item.colorA = window.DyeSystem.toClothingColor(dyeA);
      if (dyeB) item.colorB = window.DyeSystem.toClothingColor(dyeB);
      if (showPatternDye) item.colorC = window.DyeSystem.toClothingColor(dyeC);
      item.label = item?.furTrimColorName ? `${item.furTrimColorName} Fur-lined Hood${weavingHasAnyPattern(item.weaving) ? ' (Woven)' : ''}` : item?.furHood ? `${item.furHood.kind.replace(/-/g, ' ')} Fur Hood` : `${dyeA.label}${dyeB ? ' & ' + dyeB.label : ''} ${articleLabel(item)}`;
      item.articleDyeIds = [...new Set([...(item.articleDyeIds || []), item?.furHood ? null : pendingA, hasSecondary ? pendingB : null, showPatternDye ? pendingC : null].filter(Boolean))]; // Avoid adding dyes from hidden slots.
      invalidateClothingVisualCaches();
      equipmentDeps?.saveGearInventory?.();
      if (worn()) equipmentDeps?.refreshPlayerAvatar?.();
      equipmentDeps?.showToast?.('Redyed ' + articleLabel(item) + (showPatternDye ? ' (including pattern).' : ' fabric.'), true);
      close();
      window.EquipmentPanel?.buildEquipmentSlots?.();
    };
  }

  function ownedGlobalDyes() {
    window.DyeSystem?.ensureCollection?.();
    return (window.DyeSystem?.getCatalog?.() || []).filter(dye => window.DyeSystem?.owns?.(dye.id));
  }

  function currentBlueprints() {
    return learnOwnedBlueprints().filter(isCraftableCloth);
  }

  function materialForReweaveItem(item) {
    return MATERIALS[item?.weaveMaterial] || MATERIALS.light; // Legacy/store clothing has no authored wool weight, so Light Wool is its neutral repair-yarn fallback.
  }

  function reweaveMaterialCost(item) {
    const fullCost = WOOL_COST_BY_SLOT[item?.slot] || 1;
    return Math.max(1, Math.ceil(fullCost / 2)); // Wool is an indivisible stack item, so odd half-costs round up instead of introducing fractional inventory counts.
  }

  function consumeWoolWithQuality(itemKey, amount) {
    const units = Math.max(1, Math.floor(Number(amount) || 1)); // Used as the exact wool count consumed by this garment.
    const consumeTrackedQuality = window.CookingSystem?.consumeQualityByPolicy; // Reuses the shared 1–5★ inventory buckets instead of creating a second cloth-quality store.
    if (typeof consumeTrackedQuality === 'function') {
      const result = consumeTrackedQuality.call(window.CookingSystem, itemKey, units, 'lowest'); // Ordinary automatic consumption protects the player's best-quality stock, matching the rest of inventory crafting.
      if (!result || !Number.isFinite(Number(result.stars))) return null;
      return {
        stars: clamp(Math.round(Number(result.stars)), 1, 5),
        groups: Array.isArray(result.groups) ? result.groups.map(group => ({ stars: clamp(Math.round(Number(group?.stars)), 1, 5), amount: Math.max(0, Math.floor(Number(group?.amount) || 0)) })).filter(group => group.amount > 0) : [],
        fallback: false,
      };
    }

    const inventory = equipmentDeps?.inventory; // Legacy/bootstrap fallback keeps loom crafting usable if CookingSystem is genuinely unavailable.
    if (!inventory || Number(inventory[itemKey]) < units) return null;
    inventory[itemKey] -= units;
    equipmentDeps?.clampInventoryStack?.(itemKey);
    return { stars: 3, groups: [{ stars: 3, amount: units }], fallback: true };
  }

  function clothingColorHex(color, fallback = '#ffffff') {
    const direct = String(color?.hex || '').trim();
    if (/^#[0-9a-f]{6}$/i.test(direct)) return direct;
    const dyeId = typeof color === 'string' ? color : color?.dyeId; // Legacy NPC colors and current wardrobe records share the same catalog identifier.
    const dye = window.DyeSystem?.getById?.(dyeId)
      || window.ScratchbonesAccount?.getDyeCatalog?.()?.find(entry => entry.id === dyeId)
      || window.SCRATCHBONES_CONFIG?.game?.dyes?.catalog?.find(entry => entry.id === dyeId); // Standalone editors have the shared dye catalog without the gameplay DyeSystem.
    const dyeHex = String(dye?.hex || '').trim();
    return /^#[0-9a-f]{6}$/i.test(dyeHex) ? dyeHex : fallback;
  }

  function clothingColorLabel(color) {
    return String(color?.label || window.DyeSystem?.getById?.(color?.dyeId)?.label || '').trim();
  }

  function stripWovenPatternDescription(description) {
    const text = String(description || '').trim();
    const marker = text.lastIndexOf(' Woven pattern:');
    return marker >= 0 ? text.slice(0, marker).trim() : text;
  }

  function invalidateClothingVisualCaches() {
    clearPatternedCanvases();
    wovenIconDataUrlPromises.clear();
  }

  function injectStyles() {
    if (stylesInjected || typeof document === 'undefined') return;
    stylesInjected = true;
    const style = document.createElement('style');
    style.textContent = `
      .loomcraft-overlay{position:fixed;inset:0;z-index:9450;background:rgba(5,9,11,.72);display:flex;align-items:center;justify-content:center;padding:12px;font-family:system-ui,-apple-system,Segoe UI,Roboto,Arial,sans-serif}
      .loomcraft-panel{width:min(860px,100%);max-height:94vh;overflow:auto;background:#11191e;border:1px solid #355046;border-radius:16px;color:#eef8f5;box-shadow:0 20px 60px rgba(0,0,0,.55)}
      .loomcraft-head{display:flex;align-items:center;justify-content:space-between;padding:13px 15px;border-bottom:1px solid rgba(255,255,255,.1)}
      .loomcraft-head h2{font-size:17px;margin:0}.loomcraft-close{border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:inherit;border-radius:9px;width:32px;height:32px}
      .loomcraft-body{display:grid;grid-template-columns:minmax(240px,1fr) minmax(220px,.8fr);gap:14px;padding:14px}.loomcraft-preview-column{position:sticky;top:12px;align-self:start;z-index:2}@media(max-width:680px){.loomcraft-body{display:flex;flex-direction:column}.loomcraft-preview-column{order:-1;top:0;width:100%;background:#11191e;border:1px solid #355046;border-radius:12px;padding:6px;box-shadow:0 7px 18px rgba(0,0,0,.45)}.loomcraft-preview{min-height:105px;max-height:25dvh}.loomcraft-preview img{max-height:23dvh}.loomcraft-stats{max-height:8dvh;overflow:auto}}
      .loomcraft-card{border:1px solid #2c443c;background:rgba(255,255,255,.035);border-radius:12px;padding:11px;margin-bottom:10px}.loomcraft-card h3{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;text-transform:uppercase;letter-spacing:.4px;margin:0 0 8px;color:#b9d5cc}
      .loomcraft-behindToggle{min-height:24px;padding:3px 9px;font-size:10px;text-transform:none;letter-spacing:0;font-weight:700;border-radius:8px;border:1px solid #3a564d;background:#17232a;color:#eef8f5;cursor:pointer}.loomcraft-behindToggle.active{outline:2px solid #7fc7bc;background:#1a3432}
      .loomcraft-field{display:grid;gap:5px;margin-bottom:9px}.loomcraft-field label{font-size:11px;font-weight:800;color:#a9c0b9}.loomcraft-field select,.loomcraft-field button{min-height:38px;border-radius:9px;border:1px solid #3a564d;background:#17232a;color:#eef8f5;padding:7px 9px}
      .loomcraft-row{display:flex;gap:7px;flex-wrap:wrap}.loomcraft-row>*{flex:1 1 130px}.loomcraft-material{cursor:pointer}.loomcraft-material.active{outline:2px solid #7fc7bc;background:#1a3432}.loomcraft-note{font-size:11px;line-height:1.4;color:#9eb6ae}.loomcraft-operation{border-color:#476d61;background:#14231f}.loomcraft-preview{display:grid;place-items:center;min-height:190px;background:#0a0f12;border:1px solid #294139;border-radius:12px}.loomcraft-preview img{max-width:190px;max-height:190px;image-rendering:pixelated}.loomcraft-stats{font:12px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;color:#cde2dc;white-space:pre-line}.loomcraft-craft{width:100%;min-height:44px;border:1px solid #70bcae;background:#173b36;color:#f2fffc;border-radius:11px;font-weight:900}.loomcraft-craft:disabled{opacity:.45}.loomcraft-pattern-actions{display:flex;gap:7px}.loomcraft-pattern-actions button{flex:1}.loomcraft-empty{padding:20px;text-align:center;color:#adc2bc}
      .loomcraft-pattern-layer{margin-bottom:10px;padding-bottom:10px;border-bottom:1px solid rgba(255,255,255,.06)}.loomcraft-pattern-layer:last-child{margin-bottom:0;padding-bottom:0;border-bottom:none}.loomcraft-pattern-layer>label{display:block;font-size:11px;font-weight:800;color:#a9c0b9;margin-bottom:5px}.loomcraft-pattern-layer select{width:100%;margin-bottom:7px}.loomcraft-pattern-swap{display:flex;align-items:center;gap:7px;margin:7px 0;font-size:11px;font-weight:700;color:#b8cec7}.loomcraft-pattern-swap input{accent-color:#7fc7bc}
    `;
    document.head.appendChild(style);
  }

  function closeLoom() {
    loomOverlay?.remove();
    loomOverlay = null;
  }

  function dyeOptionHtml(dyes, selectedId) {
    return dyes.map(dye => `<option value="${String(dye.id).replace(/"/g, '&quot;')}" ${dye.id === selectedId ? 'selected' : ''}>${String(dye.label)}</option>`).join('');
  }

  function patternLibraryEntries() { return window.PatternLibrary?.listAvailable?.() || []; }

  function openLoom(reweaveUid = null, options = {}) {
    const advanced = !!options?.advanced; // Used to expose the second pattern slot only when the interaction came from an Advanced Loom.
    injectStyles();
    closeLoom();
    const blueprints = currentBlueprints();
    const allReweaveItems = (gearInventory()?.clothingItems || []).filter(item => item && (isCraftableCloth(item) || isReweavableClothComponent(item) || item.furHood || item.furTrimColorName)); // Permanent Gear garments are the only reweave targets; Pack clothing remains world-scoped and untouched.
    const requestedReweaveItem = reweaveUid ? allReweaveItems.find(item => item.uid === reweaveUid) || null : null; // Used to reject a direct attempt to edit an overpass garment on the Simple Loom without silently deleting slot 2.
    if (requestedReweaveItem && weavingHasOverpass(requestedReweaveItem.weaving) && !advanced) {
      equipmentDeps?.showToast?.('An Advanced Loom is required to reweave a garment with an overpass pattern.', false);
      return false;
    }
    const reweaveItems = allReweaveItems.filter(item => advanced || !weavingHasOverpass(item.weaving)); // Simple Loom never offers a garment whose second saved pattern it cannot edit.
    const reweaveItem = reweaveUid ? reweaveItems.find(item => item.uid === reweaveUid) || null : (!blueprints.length ? reweaveItems[0] || null : null); // A player with only the prize can still edit its cloth cap by opening the loom.
    const isReweave = !!reweaveItem;
    if (!isReweave && !blueprints.length && !reweaveItems.length) {
      if (window.FurHoodLeatherworking?.openLoom) return window.FurHoodLeatherworking.openLoom(equipmentDeps, { advanced }); // Hide crafting is still available before finding any wool template.
      equipmentDeps?.showToast?.('Obtain a cloth garment before using it as a loom template.', false);
      return false;
    }
    const allDyes = ownedGlobalDyes(); // Global collection now includes material finishes.
    const dyes = allDyes.filter(dye => (dye.group || 'cloth') === 'cloth'); // Trim and pattern ink remain ordinary dye.
    if (!dyes.length) {
      if (!reweaveUid && window.FurHoodLeatherworking?.openLoom) return window.FurHoodLeatherworking.openLoom(equipmentDeps, { advanced }); // Natural hides need no dyes or prior dye unlocks.
      equipmentDeps?.showToast?.('No unlocked dyes are available.', false);
      return false;
    }
    const initialBlueprint = isReweave
      ? { baseCosmeticId: baseCosmeticId(reweaveItem), slot: reweaveItem.slot, label: articleLabel(reweaveItem), baseLabel: articleLabel(reweaveItem), sprite: reweaveItem.sprite || null }
      : blueprints[0]; // Reweaving edits one literal Gear instance rather than creating a new garment.
    const reweaveMaterial = isReweave ? materialForReweaveItem(reweaveItem) : null;
    const hybridCap = isReweave && isReweavableClothComponent(reweaveItem); // The loom's primary dye/pattern editor is limited to this article's textile role.
    const state = {
      blueprintId: initialBlueprint.baseCosmeticId, // Used by all loom controls to resolve the currently selected obtained article.
      materialId: reweaveMaterial?.id || 'light', // Crafting chooses weight; reweaving keeps the garment's existing material class.
      dyeA: reweaveItem?.colorA?.dyeId || dyes[0].id, // Reweaving preserves this channel; crafting authors it.
      dyeB: reweaveItem?.colorB?.dyeId || dyes[Math.min(1, dyes.length - 1)].id, // Reweaving preserves this channel; crafting authors it.
      dyeC: reweaveItem?.colorC?.dyeId || dyes[Math.min(2, dyes.length - 1)].id, // Pattern dye remains editable when reweaving.
      crossDyePatterns: !reweaveItem?.furHood && !reweaveItem?.furTrimColorName && weavingUsesCrossDyePatterns(reweaveItem?.weaving), // Rehydrate the saved cross-dye choice; new garments start off.
      layersReady: false, // Blocks submission until the garment layers and saved weave have been initialized.
      layerRequest: 0, // Rejects stale layer loads after changing templates or reopening the loom.
      previewRevision: 0, // Rejects stale asynchronous preview renders after garment/dye/view changes.
      layers: [], // Resolved [{url, role}] for the currently selected blueprint; refreshed whenever the blueprint changes.
      layerPatterns: {}, // role -> {pattern, patternId, patternLabel, swapPatternColors}. Sticky across blueprint switches; the swap flag belongs to this garment layer, not the reusable pattern.
      overpassPatterns: {}, // role -> {pattern, patternId, patternLabel}. Used only by Advanced Looms as visual pattern stack slot 2.
      trimAvailable: false, // Set after resolving whether this clothing piece has an authored trim mask for the current species/gender variant.
      trimEnabled: weavingHasOptionalTrim(reweaveItem?.weaving), // Reweaving preserves the literal garment's optional authored trim toggle.
      trimDyeSlot: normalizeTrimDyeSlot(reweaveItem?.weaving?.trim?.dyeSlot || 'B'), // Selects which existing garment dye channel colors the fixed trim overlay.
      reweaveSeededUid: null, // Used to hydrate existing saved patterns exactly once before the player starts editing them.
      previewView: 'front', // 'front' | 'behind' — reset to 'front' on every blueprint switch (see blueprintSelect.onchange) so a garment without behind art never gets stuck showing it.
    };

    // Every layer resolveIconLayers finds for the selected blueprint gets its
    // own pattern control — most garments have exactly one layer, in which
    // case this renders identically to the old single "Weaving pattern"
    // block. Multi-layer garments (a poncho's body + its wrap, a hood's base
    // + its trim) get one row per layer instead of one pattern stamped over
    // the whole merged silhouette.
    function weavingFromState() {
      const layers = {};
      for (const { role, key } of patternRoles()) {
        const entry = state.layerPatterns[key];
        if (!entry) continue;
        // Keep the library id as provenance, but snapshot the full pattern
        // into the literal garment so deleting/renaming the library source
        // cannot mutate an already-crafted or reweaved item.
        const pattern = entry.pattern || (entry.patternId ? window.PatternLibrary?.getById?.(entry.patternId) : null);
        if (!pattern) continue;
        const overpassEntry = advanced ? state.overpassPatterns[key] : null; // Advanced Loom's second visual pattern for this exact garment role.
        const overpassPattern = overpassEntry?.pattern || (overpassEntry?.patternId ? window.PatternLibrary?.getById?.(overpassEntry.patternId) : null);
        const secondPattern = overpassPattern ? clone(overpassPattern) : null; // Source catalog stays unchanged; item owns its second visual layer.
        if (secondPattern) {
          if (overpassEntry?.inkColorHex) secondPattern.inkColorHex = overpassEntry.inkColorHex;
          else delete secondPattern.inkColorHex; // Empty selection inherits the garment's primary Dye C.
        }
        const patterns = secondPattern ? [clone(pattern), secondPattern] : [clone(pattern)];
        const swapPatternColors = !!entry.swapPatternColors; // Stored beside this garment layer so base/trim can swap independently without changing the source pattern.
        layers[key] = {
          pattern: clone(pattern),
          patterns,
          ...(entry.patternId ? { patternLibraryId: entry.patternId } : {}),
          patternLabel: entry.patternLabel || 'Custom',
          ...(overpassEntry?.patternId ? { overpassPatternLibraryId: overpassEntry.patternId } : {}),
          ...(overpassPattern ? { overpassPatternLabel: overpassEntry?.patternLabel || 'Custom' } : {}),
          ...(secondPattern && overpassEntry?.inkDyeId ? { overpassPatternDyeId: overpassEntry.inkDyeId } : {}), // Reweaving retains named color choice.
          ...(swapPatternColors ? { swapPatternColors: true } : {}),
        };
      }
      const weaving = Object.keys(layers).length ? { layers } : {}; // Fixed trim can exist without any reusable weaving pattern.
      if (Object.keys(layers).length && state.crossDyePatterns) weaving.crossDyePatterns = true; // Saved on the garment rather than changing reusable pattern assets.
      if (state.trimAvailable && state.trimEnabled) weaving.trim = { enabled: true, dyeSlot: normalizeTrimDyeSlot(state.trimDyeSlot) };
      return Object.keys(weaving).length ? weaving : null;
    }
    const hasAnyLayerPattern = () => !!weavingFromState();
    const summarizePatterns = weaving => summarizeWeavingLabel(weaving) || 'None';

    function seedReweavePatternsFromItem() {
      if (!isReweave || state.reweaveSeededUid === reweaveItem.uid) return;
      state.layerPatterns = {};
      state.overpassPatterns = {};
      const savedWeaving = reweaveItem.weaving;
      if (savedWeaving) {
        for (const { role, key } of patternRoles()) {
          const stored = savedWeaving.layers
            ? weavingEntryForRole(savedWeaving, role)
            : (savedWeaving.pattern || savedWeaving.patterns ? { pattern: savedWeaving.pattern, patterns: savedWeaving.patterns, patternLabel: 'Custom' } : null);
          if (!stored) continue;
          const patternId = stored.patternLibraryId || '';
          const stack = normalizePatternStack(stored.patterns?.length ? stored.patterns : (stored.pattern || (patternId ? window.PatternLibrary?.getById?.(patternId) : null)));
          const primaryPattern = stack[0] || null; // Saved pattern stack slot 1 remains the ordinary pattern.
          if (primaryPattern) {
            state.layerPatterns[key] = {
              pattern: clone(primaryPattern),
              patternId,
              patternLabel: stored.patternLabel || (patternId ? window.PatternLibrary?.listAvailable?.().find(entry => entry.id === patternId)?.label : null) || 'Custom',
              swapPatternColors: !!stored.swapPatternColors,
            };
          }
          if (advanced && stack[1]) {
            const overpassPatternId = stored.overpassPatternLibraryId || ''; // Used to preserve library provenance for the optional second pattern.
            state.overpassPatterns[key] = {
              pattern: clone(stack[1]),
              patternId: overpassPatternId,
              patternLabel: stored.overpassPatternLabel || (overpassPatternId ? window.PatternLibrary?.listAvailable?.().find(entry => entry.id === overpassPatternId)?.label : null) || 'Custom',
              inkColorHex: stack[1].inkColorHex || null, // Persistent garment-specific color, not a reusable library style.
              inkDyeId: stored.overpassPatternDyeId || dyes.find(dye => dye.hex?.toLowerCase() === stack[1].inkColorHex?.toLowerCase())?.id || (stack[1].inkColorHex ? '__saved' : ''),
            };
          }
        }
      }
      state.reweaveSeededUid = reweaveItem.uid;
    }

    const overlay = document.createElement('div');
    overlay.className = 'loomcraft-overlay';
    overlay.setAttribute?.('data-ctrl-panel', ''); // Native browser dialog registration; optional on minimal test DOM stubs.
    overlay.innerHTML = `
      <div class="loomcraft-panel" role="dialog" aria-modal="true">
        <div class="loomcraft-head"><h2>🧶 ${advanced ? 'Advanced Loom' : 'Simple Loom'}</h2><button class="loomcraft-close" type="button" aria-label="Close">✕</button></div>
        <div class="loomcraft-body">
          <div>
            <div class="loomcraft-card loomcraft-operation"><h3>Operation</h3><button data-act="leatherworking" type="button">Leatherworking · Fur Hoods</button><div class="loomcraft-field"><label>Craft new or reweave Gear clothing</label><select data-field="reweaveItem"><option value="">Craft new garment</option></select></div><div class="loomcraft-note">Reweaving edits the selected permanent Gear item in place. You can remove, swap, or custom-edit its woven pattern without replacing the garment.</div></div>
            <div class="loomcraft-card" data-craft-only><h3>Garment template</h3><div class="loomcraft-field"><label>Obtained cloth article</label><select data-field="blueprint"></select></div><div class="loomcraft-note">Obtaining an eligible article teaches its loom template. Festival masks must first be transferred to Gear. The original article is never consumed.</div></div>
            <div class="loomcraft-card" data-craft-only><h3>Wool weight</h3><div class="loomcraft-row"><button type="button" class="loomcraft-material active" data-material="light">Light Wool</button><button type="button" class="loomcraft-material" data-material="heavy">Heavy Wool</button></div><div class="loomcraft-note" data-material-note></div></div>
            <div class="loomcraft-card"><h3>${isReweave ? 'Decoration dyes' : 'Default dyes'}</h3><div class="loomcraft-field" data-primary-field><label>Dye A — primary</label><select data-field="dyeA">${dyeOptionHtml(dyes, state.dyeA)}</select></div><div class="loomcraft-field" data-trim-field><label>Dye B — secondary</label><select data-field="dyeB">${dyeOptionHtml(dyes, state.dyeB)}</select></div><div class="loomcraft-field" data-pattern-dye-field><label>Dye C — pattern / third color</label><select data-field="dyeC">${dyeOptionHtml(dyes, state.dyeC)}</select></div><label class="loomcraft-pattern-swap"><input type="checkbox" data-field="crossDyePatterns" ${state.crossDyePatterns ? 'checked' : ''}><span>Use opposite dyes for patterns — base uses Dye B, trim uses Dye A</span></label></div>
            <div class="loomcraft-card" data-optional-trim-card style="display:none"><h3>Added trim</h3><label class="loomcraft-pattern-swap"><input type="checkbox" data-field="trimEnabled"><span>Add this garment's authored trim</span></label><div class="loomcraft-field" data-trim-dye-slot-field><label>Color trim with</label><select data-field="trimDyeSlot"><option value="A">Dye A</option><option value="B">Dye B</option><option value="C">Dye C</option></select></div><div class="loomcraft-note">This is a fixed, clothing-specific, non-tiling overlay authored separately for each supported species/gender. It renders above woven patterns and receives its own black separation outline.</div></div>
            <div class="loomcraft-card"><h3>Weaving pattern</h3><div data-pattern-layers><span class="loomcraft-note">Loading…</span></div><div class="loomcraft-note">Uses the same saved/unlocked pattern library and authoring workflow as mastered-tool verdigris removal. Each layer's motif is baked into this crafted item. By default it uses Dye C; enable opposite dyes to reuse the two fabric dyes instead.${advanced ? ' Advanced Loom: add an optional overpass pattern above the base motif; any overpass doubles the wool cost.' : ''}</div></div>
          </div>
          <div class="loomcraft-preview-column"><div class="loomcraft-card"><h3>Preview <button class="loomcraft-behindToggle" type="button" data-act="toggleBehindView" style="display:none">Behind view</button></h3><div class="loomcraft-preview" data-preview><span class="loomcraft-note">Loading preview…</span></div><div class="loomcraft-stats" data-stats></div></div><button class="loomcraft-craft" type="button" data-act="craft">Craft</button></div>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    loomOverlay = overlay;

    const blueprintSelect = overlay.querySelector('[data-field="blueprint"]');
    const reweaveSelect = overlay.querySelector('[data-field="reweaveItem"]'); // Used to choose the literal Gear instance that will be edited in place.
    const patternLayersEl = overlay.querySelector('[data-pattern-layers]');
    const optionalTrimCard = overlay.querySelector('[data-optional-trim-card]'); // Shown only when the selected garment has a repo-authored trim mask for this player variant.
    const trimEnabledInput = overlay.querySelector('[data-field="trimEnabled"]'); // Writes the per-garment optional trim toggle into weaving.trim.
    const trimDyeSlotSelect = overlay.querySelector('[data-field="trimDyeSlot"]'); // Chooses whether fixed trim reuses dye A, B, or C.
    const crossDyeInput = overlay.querySelector('[data-field="crossDyePatterns"]'); // Single garment-level mode switch for both sprite roles.
    crossDyeInput.disabled = !!reweaveItem?.furHood || !!reweaveItem?.furTrimColorName; // Natural hide/trim colors cannot be independently dyed A and B.
    overlay.querySelector('[data-act="leatherworking"]').onclick = () => { closeLoom(); window.FurHoodLeatherworking?.openLoom?.(equipmentDeps, { advanced }); }; // One tab on both ordinary and Advanced Looms.
    for (const item of reweaveItems) {
      const option = document.createElement('option');
      option.value = item.uid;
      option.textContent = `Reweave — ${articleLabel(item)}${weavingHasAnyPattern(item.weaving) ? ' (Woven)' : ''}`;
      reweaveSelect.appendChild(option);
    }
    reweaveSelect.value = isReweave ? reweaveItem.uid : '';
    overlay.querySelectorAll('[data-craft-only]').forEach(element => { element.style.display = isReweave ? 'none' : ''; });
    if (reweaveItem?.furHood || reweaveItem?.furTrimColorName) { // Reweave can add dyed custom markings, but not recolor the natural coat or genetically colored trim.
      if (reweaveItem?.furHood) overlay.querySelector('[data-primary-field]').style.display = 'none';
      overlay.querySelector('[data-trim-field]').style.display = 'none';
      overlay.querySelector('[data-optional-trim-card]').style.display = 'none';
    }
    for (const bp of blueprints) {
      const option = document.createElement('option');
      option.value = bp.baseCosmeticId;
      option.textContent = bp.label || bp.baseLabel || bp.baseCosmeticId;
      blueprintSelect.appendChild(option);
    }

    function populatePatternSelect(select, selectedId, customLabel = '') {
      select.innerHTML = '<option value="">None</option>';
      if (customLabel) { const choice = document.createElement('option'); choice.value = '__custom'; choice.textContent = customLabel; select.appendChild(choice); } // Native option node works in both browsers and lightweight DOM fixtures.
      for (const entry of patternLibraryEntries()) {
        const option = document.createElement('option');
        option.value = entry.id;
        option.textContent = entry.label;
        select.appendChild(option);
      }
      if (selectedId && !Array.from(select.options || []).some(option => option.value === selectedId)) { const choice = document.createElement('option'); choice.value = selectedId; choice.textContent = 'Saved pattern (' + selectedId + ')'; select.appendChild(choice); } // Keep orphaned library ids visible without relying on the Option constructor.
      select.value = selectedId || (customLabel ? '__custom' : '');
    }

    const selectedBlueprint = () => isReweave
      ? initialBlueprint
      : (blueprints.find(bp => bp.baseCosmeticId === state.blueprintId) || blueprints[0]);
    const selectedMaterial = () => isReweave ? reweaveMaterial : (MATERIALS[state.materialId] || MATERIALS.light);
    const patternRoles = () => patternRolesForLayers(state.layers); // Gives front/back sprites sharing one cloth role a single loom pattern control.
    const hasSecondary = () => !!festivalMaskMaterial(selectedBlueprint()) || (!reweaveItem?.furTrimColorName && layersUseSecondaryDye(state.layers)); // Shows Trim only when this garment actually has a palette-B cloth layer.
    const dyeById = id => id ? (window.DyeSystem?.getById?.(id) || allDyes.find(dye => dye.id === id) || null) : null;
    const selectedPrimaryHex = () => isReweave && !hybridCap && !reweaveItem?.furTrimColorName ? clothingColorHex(reweaveItem.colorA) : dyeById(state.dyeA)?.hex;
    const selectedSecondaryHex = () => {
      const trimUsesB = state.trimEnabled && normalizeTrimDyeSlot(state.trimDyeSlot) === 'B'; // Lets a normally single-color garment preview a newly-added B-colored trim during reweave.
      return isReweave && !trimUsesB && !state.crossDyePatterns ? clothingColorHex(reweaveItem.colorB, selectedPrimaryHex()) : ((hasSecondary() || trimUsesB || state.crossDyePatterns) ? dyeById(state.dyeB)?.hex : null);
    };
    const selectedPatternHex = () => dyeById(state.dyeC)?.hex || clothingColorHex(reweaveItem?.colorC);

    async function openLayerPatternAuthor(role, roleKey, slotIndex = 0) {
      const bp = selectedBlueprint();
      const isOverpass = slotIndex === 1; // Advanced Loom overpass has a separate motif and save target.
      if (isOverpass && (!advanced || !state.layerPatterns[roleKey])) return;
      const existing = (isOverpass ? state.overpassPatterns : state.layerPatterns)[roleKey];
      const swapPatternColors = !!state.layerPatterns[roleKey]?.swapPatternColors; // Garment dye-swap is owned by the primary layer, not by a pattern asset.
      const initialPattern = await resolvedForEditing(existing?.pattern || (existing?.patternId ? window.PatternLibrary?.getById?.(existing.patternId) : null) || null);
      const supportsBehindView = await hasBehindView(bp.baseCosmeticId);
      const previewFor = view => patternData => {
        const base = weavingFromState() || { layers: {} };
        const currentLayer = base.layers?.[roleKey] || {}; // Preview replaces only its selected slot.
        const currentStack = normalizePatternStack(currentLayer.patterns?.length ? currentLayer.patterns : currentLayer.pattern);
        const primary = currentStack[0] || state.layerPatterns[roleKey]?.pattern;
        const second = isOverpass
          ? { ...patternData, ...(existing?.inkColorHex ? { inkColorHex: existing.inkColorHex } : {}) }
          : currentStack[1]; // Retain the separately dyed overpass when primary authoring is open.
        const patterns = isOverpass ? [primary, second].filter(Boolean) : (second ? [patternData, second] : [patternData]);
        const weaving = { ...base, layers: { ...base.layers, [roleKey]: { ...currentLayer, pattern: patterns[0], patterns, swapPatternColors } } }; // Preserve cross-dye and optional-trim choices during live motif authoring.
        return renderClothingLayers(bp.baseCosmeticId, {
          primaryHex: selectedPrimaryHex(), secondaryHex: selectedSecondaryHex(), patternHex: selectedPatternHex(),
          weaving, view, furTrimColorName: reweaveItem?.furTrimColorName || null, furHood: reweaveItem?.furHood || null,
          metalItem: hybridCap ? reweaveItem : null,
        }).then(r => r.canvas);
      };
      const roleSuffix = patternRoles().length > 1 ? ' — ' + layerLabel(role) : '';
      window.PatternAuthoring?.openEditor?.({
        title: (isOverpass ? 'Overpass' : 'Weave') + ' pattern — ' + (bp.label || bp.baseCosmeticId) + roleSuffix,
        motifHint: isOverpass
          ? 'Author the overpass independently. Its own ink selection and pattern placement are preserved.'
          : 'Draw a motif for this garment layer. It uses the garment third dye slot.',
        initialPattern,
        initialPatternLibraryId: existing?.patternId || null,
        offloadCustomMotif: false, // Crafted clothing must retain a portable motif snapshot.
        library: window.PatternLibrary ? {
          list: () => window.PatternLibrary.listAvailable(),
          get: id => window.PatternLibrary.getById(id),
          save: (label, patternData) => window.PatternLibrary.saveToLibrary(label, patternData),
          remove: id => window.PatternLibrary.removeSaved(id),
        } : null,
        renderPreview: previewFor('front'),
        renderPreviewBehind: supportsBehindView ? previewFor('behind') : undefined,
        onSave: async (patternData, sourceLibraryId) => {
          const patternLabel = sourceLibraryId
            ? (window.PatternLibrary?.listAvailable?.().find(entry => entry.id === sourceLibraryId)?.label || 'Custom')
            : 'Custom';
          if (isOverpass) {
            state.overpassPatterns[roleKey] = { ...existing, pattern: clone(patternData), patternId: sourceLibraryId || '', patternLabel }; // Preserve this overpass's independent dye.
          } else {
            state.layerPatterns[roleKey] = { pattern: clone(patternData), patternId: sourceLibraryId || '', patternLabel, swapPatternColors };
          }
          await refreshPatternLayerControls();
          return true;
        },
      });
    }

    async function refreshPatternLayerControls() {
      const request = ++state.layerRequest; // Identifies this asynchronous layer initialization.
      state.layersReady = false;
      overlay.querySelector('[data-act="craft"]').disabled = true;
      const bp = selectedBlueprint();
      let layers, authoredTrim;
      try {
        const playerVariant = playerSpeciesGender(); // One current variant drives both layer resolution and trim support in the loom.
        const resolved = await Promise.all([
          resolveIconLayers(bp.baseCosmeticId),
          authoredTrimPatternForCosmetic(bp.baseCosmeticId, playerVariant.speciesId, playerVariant.gender, 'front'),
        ]);
        layers = resolved[0];
        authoredTrim = resolved[1];
      } catch (error) {
        lastError = String(error?.message || error);
        layers = [];
        authoredTrim = null;
      }
      if (loomOverlay !== overlay || !patternLayersEl.isConnected || request !== state.layerRequest) return;
      if (isReweave && !layers.length) {
        patternLayersEl.textContent = 'Garment layers are unavailable. Reweaving is disabled to preserve your saved pattern.';
        return;
      }
      const clothRoles = hybridCap ? window.MetalArmorSystem.blueprintForItem(reweaveItem).clothLayerRoles : null; // Only cap roles are offered in the loom; faceguard remains exclusively smith-treatable.
      state.layers = layers.length ? (reweaveItem?.furTrimColorName ? layers.filter(layer => layer.role !== 'trim') : (clothRoles ? layers.filter(layer => clothRoles.includes(layer.role)) : layers)) : [{ url: bp.sprite || null, role: null }]; // Genotype fur trim remains a natural pigment, never a cloth dye or woven motif target.
      if (!state.layers.length) { patternLayersEl.textContent = 'No cloth-cap art is mapped for this appearance.'; return; } // Falls back to a single unlabeled slot so pattern authoring still works even if layer resolution comes up empty.
      state.trimAvailable = !reweaveItem?.furHood && !reweaveItem?.furTrimColorName && (!!authoredTrim || (isReweave && weavingHasOptionalTrim(reweaveItem?.weaving))); // Natural fur trim cannot be overlaid with the separate dyed-trim editor. // Never silently drop a saved trim if its authored asset is temporarily unavailable.
      optionalTrimCard.style.display = state.trimAvailable ? '' : 'none';
      trimEnabledInput.checked = state.trimAvailable && !!state.trimEnabled;
      trimDyeSlotSelect.value = normalizeTrimDyeSlot(state.trimDyeSlot);
      seedReweavePatternsFromItem();
      patternLayersEl.innerHTML = '';
      crossDyeInput.disabled = !!reweaveItem?.furHood || !!reweaveItem?.furTrimColorName; // Festival masks use ordinary per-layer pattern controls.
      for (const { role, key } of patternRoles()) {
        const row = document.createElement('div');
        row.className = 'loomcraft-pattern-layer';
        const label = document.createElement('label');
        label.textContent = patternRoles().length > 1 ? layerLabel(role) : 'Pattern library';
        row.appendChild(label);
        const select = document.createElement('select');
        populatePatternSelect(select, state.layerPatterns[key]?.patternId, state.layerPatterns[key]?.pattern && !state.layerPatterns[key]?.patternId ? 'Custom pattern' : '');
        row.appendChild(select);
        window.GameChoicePalette?.bindPattern(select,{title:label.textContent,getPattern:id=>id===state.layerPatterns[key]?.patternId || id==='__custom' ? state.layerPatterns[key]?.pattern || window.PatternLibrary?.getById?.(id) : window.PatternLibrary?.getById?.(id)});
        let overpassSelect = null; // Advanced Loom-only second pattern selector for this garment role.
        let overpassDyeSelect = null; // This garment role's optional independent overpass dye.
        if (advanced) {
          const overpassLabel = document.createElement('label');
          overpassLabel.textContent = 'Overpass pattern';
          row.appendChild(overpassLabel);
          overpassSelect = document.createElement('select');
          populatePatternSelect(overpassSelect, state.overpassPatterns[key]?.patternId, state.overpassPatterns[key]?.pattern && !state.overpassPatterns[key]?.patternId ? 'Custom overpass' : '');
          overpassSelect.disabled = !state.layerPatterns[key];
          overpassSelect.onchange = () => {
            const patternId = overpassSelect.value, previous = state.overpassPatterns[key]; // Keep separate color while changing motifs.
            if (patternId === '__custom') return; // The custom overpass is already stored as a snapshot.
            if (!patternId) delete state.overpassPatterns[key];
            else state.overpassPatterns[key] = { ...previous, pattern: clone(window.PatternLibrary?.getById?.(patternId)), patternId, patternLabel: overpassSelect.selectedOptions[0]?.textContent || 'None' };
            if (overpassDyeSelect) overpassDyeSelect.disabled = state.crossDyePatterns || !patternId;
            overpassQuick?.refresh();
            refreshPreview();
          };
          row.appendChild(overpassSelect);
          window.GameChoicePalette?.bindPattern(overpassSelect,{title:'Overpass pattern',getPattern:id=>id===state.overpassPatterns[key]?.patternId || id==='__custom' ? state.overpassPatterns[key]?.pattern || window.PatternLibrary?.getById?.(id) : window.PatternLibrary?.getById?.(id)});
          const overpassInkLabel = document.createElement('label');
          overpassInkLabel.textContent = state.crossDyePatterns ? 'Overpass ink (uses opposite dye)' : 'Overpass ink';
          overpassInkLabel.setAttribute('data-overpass-ink-label', ''); // Checkbox updates this explanation without remounting the authoring rows.
          row.appendChild(overpassInkLabel);
          overpassDyeSelect = document.createElement('select');
          overpassDyeSelect.innerHTML = '<option value="">' + (state.crossDyePatterns ? 'Same as opposite dye' : 'Same as Dye C') + '</option>' + dyeOptionHtml(dyes, state.overpassPatterns[key]?.inkDyeId || '');
          overpassDyeSelect.dataset.patternRole = key; // Global cross-dye checkbox uses this to disable overpass-specific ink choices.
          overpassDyeSelect.setAttribute('data-overpass-ink', '');
          const savedInk = state.overpassPatterns[key]?.inkColorHex;
          if (savedInk && state.overpassPatterns[key]?.inkDyeId === '__saved') overpassDyeSelect.add(new Option('Saved dye (' + savedInk + ')','__saved'));
          overpassDyeSelect.value = state.overpassPatterns[key]?.inkDyeId || '';
          overpassDyeSelect.disabled = state.crossDyePatterns || !state.overpassPatterns[key];
          overpassDyeSelect.onchange = () => {
            const entry = state.overpassPatterns[key];
            if (!entry) return;
            entry.inkDyeId = overpassDyeSelect.value;
            if (entry.inkDyeId !== '__saved') entry.inkColorHex = dyes.find(dye => dye.id === entry.inkDyeId)?.hex || null; // Blank is legacy shared ink.
            refreshPreview();
          };
          row.appendChild(overpassDyeSelect);
          window.GameChoicePalette?.bindDye(overpassDyeSelect,{title:'Overpass ink',currentHex:()=>state.overpassPatterns[key]?.inkColorHex});
        }
        const swapWrap = document.createElement('label'); // Holds the per-layer cloth/pattern color-swap control outside PatternAuthoring.
        swapWrap.className = 'loomcraft-pattern-swap';
        const swapCheck = document.createElement('input'); // Writes only state.layerPatterns[key].swapPatternColors; base and trim therefore remain independent.
        swapCheck.type = 'checkbox';
        swapCheck.dataset.patternRole = key; // Lets the new global checkbox disable this row's swap without destroying its saved preference.
        swapCheck.setAttribute('data-pattern-swap-role', '');
        swapCheck.checked = !!state.layerPatterns[key]?.swapPatternColors;
        swapCheck.disabled = !!state.crossDyePatterns || !state.layerPatterns[key];
        const swapText = document.createElement('span'); // Labels which resolved garment layer this independent swap applies to.
        swapText.textContent = `Swap ${role ? layerLabel(role).toLowerCase() : 'cloth'} ↔ pattern colors`;
        swapWrap.appendChild(swapCheck);
        swapWrap.appendChild(swapText);
        row.appendChild(swapWrap);
        select.onchange = () => {
          const patternId = select.value;
          if (patternId === '__custom') return; // Do not accidentally discard a saved custom motif.
          const keepSwap = !!swapCheck.checked; // Carries this garment-layer choice across library-pattern changes without touching the pattern data.
          if (!patternId) {
            delete state.layerPatterns[key];
            delete state.overpassPatterns[key]; // An overpass is always pattern stack slot 2 and therefore cannot exist without slot 1.
            if (overpassSelect) { overpassSelect.value = ''; overpassSelect.disabled = true; }
            if (overpassDyeSelect) { overpassDyeSelect.value = ''; overpassDyeSelect.disabled = true; }
            swapCheck.checked = false;
            swapCheck.disabled = true;
          } else {
            state.layerPatterns[key] = { pattern: clone(window.PatternLibrary?.getById?.(patternId)), patternId, patternLabel: select.selectedOptions[0]?.textContent || 'None', swapPatternColors: keepSwap };
            if (overpassSelect) overpassSelect.disabled = false;
            if (overpassDyeSelect) overpassDyeSelect.disabled = state.crossDyePatterns || !state.overpassPatterns[key];
            swapCheck.disabled = !!state.crossDyePatterns;
          }
          primaryQuick?.refresh(); overpassQuick?.refresh();
          if (overpassAuthorBtn) overpassAuthorBtn.disabled = !state.layerPatterns[key];
          refreshPreview();
        };
        swapCheck.onchange = () => {
          const entry = state.layerPatterns[key]; // Existing selected/custom pattern entry receives only the garment-specific swap flag.
          if (!entry) { swapCheck.checked = false; return; }
          entry.swapPatternColors = !!swapCheck.checked;
          refreshPreview();
        };
        const primaryQuick = window.PatternQuickControls?.mount(row, {
          title: 'Primary pattern placement',
          getPattern: () => state.layerPatterns[key]?.pattern || null,
          onChange: pattern => { state.layerPatterns[key].pattern = clone(pattern); refreshPreview(); },
        }); // Placement belongs to this garment role, not to the reusable library.
        const overpassQuick = advanced ? window.PatternQuickControls?.mount(row, {
          title: 'Overpass pattern placement',
          getPattern: () => state.overpassPatterns[key]?.pattern || null,
          onChange: pattern => { state.overpassPatterns[key].pattern = clone(pattern); refreshPreview(); },
        }) : null; // Pattern stack slot 2 has its own five independent transforms.
        const actions = document.createElement('div');
        actions.className = 'loomcraft-pattern-actions';
        const authorBtn = document.createElement('button');
        authorBtn.type = 'button';
        authorBtn.textContent = 'Author custom pattern…';
        authorBtn.onclick = () => openLayerPatternAuthor(role, key);
        actions.appendChild(authorBtn);
        const overpassAuthorBtn = advanced ? document.createElement('button') : null; // Dedicated slot-2 authoring instead of overwriting slot 1.
        if (overpassAuthorBtn) {
          overpassAuthorBtn.type = 'button';
          overpassAuthorBtn.textContent = 'Author overpass pattern…';
          overpassAuthorBtn.disabled = !state.layerPatterns[key];
          overpassAuthorBtn.onclick = () => openLayerPatternAuthor(role, key, 1);
          actions.appendChild(overpassAuthorBtn);
        }
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.textContent = 'Plain cloth';
        clearBtn.onclick = () => {
          delete state.layerPatterns[key];
          delete state.overpassPatterns[key];
          select.value = '';
          if (overpassSelect) { overpassSelect.value = ''; overpassSelect.disabled = true; }
            if (overpassDyeSelect) { overpassDyeSelect.value = ''; overpassDyeSelect.disabled = true; }
          swapCheck.checked = false;
          swapCheck.disabled = true;
          primaryQuick?.refresh(); overpassQuick?.refresh();
          if (overpassAuthorBtn) overpassAuthorBtn.disabled = true;
          refreshPreview();
        };
        actions.appendChild(clearBtn);
        row.appendChild(actions);
        patternLayersEl.appendChild(row);
      }
      state.layersReady = true;
      refreshPreview(); // Refresh the pattern dye controls and button only after saved patterns are seeded.
    }

    async function refreshPreview() {
      const revision = ++state.previewRevision; // Every awaited stage below validates this before committing UI.
      const bp = selectedBlueprint();
      const primaryGroup = window.ClothingDyeGroups?.groupFor(bp, 'A') || 'cloth'; // Per-article primary palette.
      const primaryDyes = allDyes.filter(dye => (dye.group || 'cloth') === primaryGroup);
      const primarySelect = overlay.querySelector('[data-field="dyeA"]');
      if (!primaryDyes.some(dye => dye.id === state.dyeA)) state.dyeA = primaryDyes[0]?.id || '';
      if (primarySelect.dataset.materialDyeGroup !== primaryGroup) {
        primarySelect.innerHTML = dyeOptionHtml(primaryDyes, state.dyeA);
        primarySelect.dataset.materialDyeGroup = primaryGroup;
        overlay.querySelector('[data-primary-field] label').textContent = primaryGroup === 'cloth' ? 'Dye A — primary' : window.ClothingDyeGroups.labelFor(primaryGroup) + ' — primary';
      }
      primarySelect.value = state.dyeA; window.GameChoicePalette?.refresh(primarySelect);
      const blueprintId = bp.baseCosmeticId; // Used to reject a render for a template that is no longer selected.
      const material = selectedMaterial();
      const weaving = weavingFromState(); // One immutable snapshot drives stats, controls, and pixels for this refresh.
      const primaryHex = selectedPrimaryHex(); // Captured before awaits so this render cannot mix dye states.
      const secondaryHex = selectedSecondaryHex(); // Captured with primaryHex for a coherent preview frame.
      const patternHex = selectedPatternHex(); // Captured with the weaving snapshot for a coherent preview frame.
      const maskRecipe = !isReweave ? festivalMaskRecipe(bp,material,weaving) : null; // Exact mask recipe displayed and enforced by the same helper.
      const baseCost = maskRecipe ? 2 : isReweave ? reweaveMaterialCost(reweaveItem) : (WOOL_COST_BY_SLOT[bp.slot] || 1); // Ordinary Simple Loom price before the Advanced Loom overpass multiplier.
      const cost = baseCost * (weavingHasOverpass(weaving) ? 2 : 1); // Any player-authored overpass doubles craft/reweave wool exactly once, regardless of garment layer count.
      const owned = Number(equipmentDeps?.inventory?.[material.itemKey]) || 0;
      const weight = isReweave ? itemWeightUnits(reweaveItem) : standardWeightFor(bp) * material.weightMul;
      const hasPattern = weavingHasAnyPattern(weaving); // Reusable motifs still own normal pattern-dye semantics.
      const hasTrim = !reweaveItem?.furHood && !reweaveItem?.furTrimColorName && weavingHasOptionalTrim(weaving); // Natural hood trim is genetic and cannot receive the optional dyed trim pass.
      const trimDyeSlot = normalizeTrimDyeSlot(weaving?.trim?.dyeSlot);
      overlay.querySelector('[data-primary-field]').style.display = (reweaveItem?.furHood || (isReweave && !hybridCap && !reweaveItem?.furTrimColorName)) ? 'none' : '';
      overlay.querySelector('[data-trim-field]').style.display = !reweaveItem?.furHood && !reweaveItem?.furTrimColorName && ((!isReweave && hasSecondary()) || (hasTrim && trimDyeSlot === 'B' && !hybridCap) || (hasPattern && state.crossDyePatterns)) ? '' : 'none';
      overlay.querySelector('[data-pattern-dye-field]').style.display = (festivalMaskAccent(bp) || (!state.crossDyePatterns && hasPattern) || (hasTrim && trimDyeSlot === 'C')) ? '' : 'none';
      overlay.querySelector('[data-pattern-dye-field] label').textContent = festivalMaskAccent(bp) ? (hasPattern && !state.crossDyePatterns ? 'Dye C — accent / pattern' : 'Dye C — accent') : state.crossDyePatterns ? 'Dye C — added trim' : 'Dye C — pattern / third color'; // Only fixed trim can request a separate third dye in cross mode.
      overlay.querySelector('[data-material-note]').textContent = maskRecipe ? maskRecipe.map(row => `${row.label}: ${Number(equipmentDeps?.inventory?.[row.key]) || 0}/${row.count}`).join(' · ') : `${material.label}: ${owned} owned · ${cost} required${isReweave ? ' to reweave' : ''}${weavingHasOverpass(weaving) ? ' (2× for overpass)' : (isReweave ? ' (half craft cost, rounded up)' : '')}.`;
      overlay.querySelector('[data-stats]').textContent = `Weight: ${weight.toFixed(1)} units\nDefense: +${Math.round(weight * TUNING.defensePerUnit * 100)}%\nFooting resistance: +${Math.round(weight * TUNING.footingResistancePerUnit * 100)}%\nDodge efficacy: −${Math.round(weight * TUNING.dodgePenaltyPerUnit * 100)}%\nCombat movement: −${Math.round(weight * TUNING.combatMovePenaltyPerUnit * 100)}%\nPattern: ${summarizePatterns(weaving)}\nAdded trim: ${hasTrim ? 'Dye ' + trimDyeSlot : 'None'}`;
      const craft = overlay.querySelector('[data-act="craft"]');
      craft.textContent = maskRecipe ? 'Craft festival mask' : isReweave ? `Reweave · ${cost} ${material.label}` : `Craft · ${cost} ${material.label}`;
      craft.disabled = !state.layersReady || (maskRecipe ? !!missingMaskMaterial(maskRecipe,equipmentDeps?.inventory) : owned < cost);
      const behindToggleBtn = overlay.querySelector('[data-act="toggleBehindView"]');
      const showBehindToggle = await hasBehindView(blueprintId) || !!window.FurHoodLeatherworking?.specialPartsFor?.(reweaveItem?.furHood, playerSpeciesGender().speciesId, playerSpeciesGender().gender)?.some(part => part.pos === 'back');
      if (!loomOverlay || revision !== state.previewRevision || state.blueprintId !== blueprintId) return; // Closed or superseded while awaiting behind-view metadata.
      if (!showBehindToggle) state.previewView = 'front'; // No behind art for this garment — never leave the toggle stuck on.
      behindToggleBtn.style.display = showBehindToggle ? '' : 'none';
      behindToggleBtn.textContent = state.previewView === 'behind' ? 'Front view' : 'Behind view';
      behindToggleBtn.classList.toggle('active', state.previewView === 'behind');
      const preview = overlay.querySelector('[data-preview]');
      preview.innerHTML = '<span class="loomcraft-note">Rendering…</span>';
      try {
        const { canvas } = await renderClothingLayers(blueprintId, {
          primaryHex,
          secondaryHex,
          patternHex,
          weaving,
          furTrimColorName: reweaveItem?.furTrimColorName || null, // Persisted genotype base-name drives only the trim in the preview.
          furHood: reweaveItem?.furHood || null, // Preview matches the permanent hide even when editing only regular custom weaving.
          view: state.previewView,
          metalItem: hybridCap ? reweaveItem : null, // Smith-facing preview retains real alloy/plating/verdigris on the nonwoven faceguard.
        });
        if (!loomOverlay || revision !== state.previewRevision || state.blueprintId !== blueprintId || !preview.isConnected) return;
        if (!canvas) { preview.innerHTML = '<span class="loomcraft-note">No sprite preview is mapped for this article.</span>'; return; }
        const img = document.createElement('img');
        img.src = canvas.toDataURL('image/png');
        img.alt = `${bp.label || bp.baseCosmeticId} loom preview${state.previewView === 'behind' ? ' (behind view)' : ''}`;
        preview.innerHTML = '';
        preview.appendChild(img);
      } catch (error) {
        if (!loomOverlay || revision !== state.previewRevision || state.blueprintId !== blueprintId || !preview.isConnected) return;
        lastError = String(error?.message || error);
        preview.innerHTML = '<span class="loomcraft-note">Preview unavailable; crafting still uses the selected settings.</span>';
      }
    }

    blueprintSelect.onchange = async () => {
      const blueprintId = blueprintSelect.value; // Used after layer resolution to ignore a superseded template selection.
      state.blueprintId = blueprintId;
      state.previewView = 'front';
      state.trimEnabled = false; // A fixed trim belongs to one clothing template; never carry its toggle across blueprint switches.
      state.trimDyeSlot = 'B'; // New templates start on the conventional secondary-dye channel until the player chooses otherwise.
      await refreshPatternLayerControls(); // Layer initialization owns the follow-up preview refresh.
      if (!loomOverlay || state.blueprintId !== blueprintId) return;
    };
    reweaveSelect.onchange = () => openLoom(reweaveSelect.value || null, { advanced });
    overlay.querySelector('[data-act="toggleBehindView"]').onclick = () => {
      state.previewView = state.previewView === 'behind' ? 'front' : 'behind';
      refreshPreview();
    };
    overlay.querySelectorAll('[data-material]').forEach(button => {
      button.onclick = () => {
        state.materialId = button.dataset.material;
        overlay.querySelectorAll('[data-material]').forEach(b => b.classList.toggle('active', b === button));
        refreshPreview();
      };
    });
    for (const key of ['dyeA', 'dyeB', 'dyeC']) overlay.querySelector(`[data-field="${key}"]`).onchange = event => { state[key] = event.target.value; refreshPreview(); };
    for (const key of ['dyeA','dyeB','dyeC']) {
      const control=overlay.querySelector('[data-field="' + key + '"]');
      window.GameChoicePalette?.bindDye(control,{title:()=>overlay.querySelector(key==='dyeA'?'[data-primary-field] label':key==='dyeB'?'[data-trim-field] label':'[data-pattern-dye-field] label').textContent});
    }
    crossDyeInput.onchange = () => {
      state.crossDyePatterns = !crossDyeInput.disabled && !!crossDyeInput.checked; // Route both motif inks from the existing garment dyes.
      for (const swap of patternLayersEl.querySelectorAll('[data-pattern-swap-role]')) swap.disabled = state.crossDyePatterns || !state.layerPatterns[swap.dataset.patternRole]; // Keep previous per-layer swaps for when mode is unchecked.
      for (const ink of patternLayersEl.querySelectorAll('[data-overpass-ink]')) {
        ink.disabled = state.crossDyePatterns || !state.overpassPatterns[ink.dataset.patternRole]; // Named overpass inks are retained but ignored while opposite dyes are active.
        if (ink.options[0]) ink.options[0].textContent = state.crossDyePatterns ? 'Same as opposite dye' : 'Same as Dye C'; // The displayed default follows the active ink-routing policy.
      }
      for (const label of patternLayersEl.querySelectorAll('[data-overpass-ink-label]')) label.textContent = state.crossDyePatterns ? 'Overpass ink (uses opposite dye)' : 'Overpass ink';
      refreshPreview();
    };
    trimEnabledInput.onchange = () => { state.trimEnabled = state.trimAvailable && !!trimEnabledInput.checked; refreshPreview(); }; // Optional trim never appears on unsupported variants.
    trimDyeSlotSelect.onchange = () => { state.trimDyeSlot = normalizeTrimDyeSlot(trimDyeSlotSelect.value); refreshPreview(); }; // Reuses A/B/C rather than inventing a fourth dye channel.
    overlay.querySelector('[data-act="craft"]').onclick = () => {
      if (loomOverlay !== overlay || !state.layersReady) return false;
      if (isReweave) reweaveFromLoom(reweaveItem, selectedMaterial(), dyeById(state.dyeC), weavingFromState(), dyeById(state.dyeB), advanced, (hybridCap || reweaveItem?.furTrimColorName) ? dyeById(state.dyeA) : null);
      else craftFromLoom(state, selectedBlueprint(), selectedMaterial(), dyeById, hasSecondary(), weavingFromState(), advanced);
    };
    overlay.querySelector('.loomcraft-close').onclick = closeLoom;
    overlay.addEventListener('pointerdown', event => { if (event.target === overlay) closeLoom(); });
    refreshPatternLayerControls(); // Layer initialization triggers the first guarded preview once state.layers is ready.
    return true;
  }

  function craftFromLoom(state, bp, material, dyeById, hasSecondary, weaving, advanced = false) {
    const gear = gearInventory();
    if (!gear || !bp || !material) return false;
    const maskRecipe = festivalMaskRecipe(bp,material,weaving); // Fixed animal material, wood and oil; ordinary overpass wool surcharge.
    if (maskRecipe && (!hasCollectedFestivalMask(bp,gear) || ![LIGHT_WOOL_KEY,HEAVY_WOOL_KEY].includes(material.itemKey))) return false;
    const baseCost = maskRecipe ? 2 : (WOOL_COST_BY_SLOT[bp.slot] || 1); // Used by Simple Loom crafting and as the Advanced Loom overpass base price.
    if (weavingHasOverpass(weaving) && !advanced) { equipmentDeps?.showToast?.('An Advanced Loom is required to weave an overpass pattern.', false); return false; }
    const cost = baseCost * (weavingHasOverpass(weaving) ? 2 : 1);
    const inventory = equipmentDeps?.inventory;
    const missing = maskRecipe && missingMaskMaterial(maskRecipe,inventory); // Validate every material before any inventory mutation.
    if (!inventory || (Number(inventory[material.itemKey]) || 0) < cost || missing) {
      equipmentDeps?.showToast?.(missing ? `Need ${missing.count} ${missing.label}.` : `Need ${cost} ${material.label}.`, false);
      return false;
    }
    const hasPattern = weavingHasAnyPattern(weaving);
    const hasTrim = weavingHasOptionalTrim(weaving);
    const trimDyeSlot = normalizeTrimDyeSlot(weaving?.trim?.dyeSlot);
    const crossPatternDyes = hasPattern && weavingUsesCrossDyePatterns(weaving); // Dye B is also required when it inks base patterns.
    const needsDyeB = !!maskRecipe || hasSecondary || crossPatternDyes || (hasTrim && trimDyeSlot === 'B'); // Single-color garments can still carry a B-only motif or trim.
    const needsDyeC = festivalMaskAccent(bp) || (hasPattern && !crossPatternDyes) || (hasTrim && trimDyeSlot === 'C'); // Authored Grehlr accent also requires C.
    const dyeA = dyeById(state.dyeA);
    const dyeB = needsDyeB ? dyeById(state.dyeB) : null;
    const dyeC = needsDyeC ? dyeById(state.dyeC) : null;
    const policy = window.ClothingDyeGroups; // Validate all channels before consuming ingredients.
    if (!dyeA || (needsDyeB && !dyeB) || (needsDyeC && !dyeC) || (policy && (!policy.accepts(bp, 'A', dyeA) || (needsDyeB && !policy.accepts(bp, 'B', dyeB)) || (needsDyeC && !policy.accepts(bp, 'C', dyeC))))) {
      equipmentDeps?.showToast?.('Choose all required dyes.', false);
      return false;
    }
    if (maskRecipe && (![dyeA,dyeB,...(needsDyeC?[dyeC]:[])].every(dye=>window.DyeSystem?.owns?.(dye.id)) || !Array.isArray(equipmentDeps?.getPackClothing?.()))) return false; // Only globally learned dyes, and a real Pack destination.
    const materialQuality = maskRecipe ? consumeFestivalMaskMaterials(maskRecipe) : consumeWoolWithQuality(material.itemKey, cost); // Consumes the same wool units from the shared quality buckets and returns their weighted-average star result.
    if (!materialQuality) {
      lastError = `Could not resolve ${cost} ${material.label} quality unit${cost === 1 ? '' : 's'}.`;
      equipmentDeps?.showToast?.('Could not resolve cloth quality for this craft.', false);
      return false;
    }
    lastCraftQuality = { itemKey: material.itemKey, cost, stars: materialQuality.stars, groups: clone(materialQuality.groups), fallback: materialQuality.fallback, ...(maskRecipe ? {recipe:clone(maskRecipe)} : {}) }; // Used by Pixel Probe/mobile diagnostics to verify exactly which quality units fed the garment.
    const uid = 'gcloth_loom_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7); // Unique instance id keeps weight/pattern/dyes bound to this literal garment.
    const baseLabel = bp.label || bp.baseLabel || bp.baseCosmeticId;
    const patternSummary = summarizeWeavingLabel(weaving); // null for plain cloth.
    const weightUnits = Math.round(standardWeightFor(bp) * material.weightMul * 100) / 100;
    const entry = {
      uid,
      cosmeticId: maskRecipe ? bp.baseCosmeticId : uniqueCraftCosmeticId(bp.baseCosmeticId, uid), // Festival trade uses the canonical animal ID; patterned articles remain individually collected by UID.
      baseCosmeticId: bp.baseCosmeticId,
      slot: bp.slot,
      label: `${dyeA.label}${dyeB ? ' & ' + dyeB.label : ''} ${baseLabel}${patternSummary ? ' (Woven)' : ''}`,
      baseLabel,
      description: `Hand-loomed ${material.label.toLowerCase()} ${baseLabel.toLowerCase()}, dyed with ${dyeA.label}${dyeB ? ' and ' + dyeB.label : ''}.`
        + (patternSummary ? ` Woven pattern: ${patternSummary}.` : ''), // Otherwise a crafted copy is indistinguishable from a plain-dyed one once picked up.
      colorA: window.DyeSystem.toClothingColor(dyeA),
      colorB: dyeB ? window.DyeSystem.toClothingColor(dyeB) : null,
      colorC: dyeC ? window.DyeSystem.toClothingColor(dyeC) : null,
      articleDyeIds: [...new Set([state.dyeA, needsDyeB ? state.dyeB : null, needsDyeC ? state.dyeC : null].filter(Boolean))],
      sprite: bp.sprite || window.EquipmentPanel?.clothingSpriteForCosmetic?.(bp.baseCosmeticId) || null,
      sellPrice: baseClothingSellPrice(bp.baseCosmeticId, bp), // Star-neutral resale base; Pack UI applies the shared quality multiplier when selling.
      qualityStars: materialQuality.stars, // Visible only while this literal woven garment remains a Pack/inventory item.
      weaveMaterial: material.id,
      weightUnits,
      weaving: weavingHasAnyDecoration(weaving) ? clone(weaving) : null, // May contain reusable per-role patterns, fixed authored trim metadata, or both.
      craftedAt: Date.now(),
    };
    // Lands in the pack, not straight into permanent gear — the same place
    // shop-bought clothing starts (see general-store.js's buyGeneralStoreItem)
    // so a crafted garment can be held/gifted to an NPC or sold, not just worn.
    // makeClothingGearEntry (equipment-panel.js) carries baseCosmeticId/colorC/
    // weaving/weaveMaterial/weightUnits/description through once the player
    // transfers it to gear to actually wear it.
    equipmentDeps?.getPackClothing?.()?.push?.(entry);
    equipmentDeps?.saveMemberWorldData?.();
    equipmentDeps?.buildInventoryGrid?.();
    window.EquipmentPanel?.buildPackClothingSection?.();
    invalidateClothingVisualCaches();
    equipmentDeps?.showToast?.(`Wove ${material.label} ${baseLabel} (${weightUnits.toFixed(1)} weight) — added to your pack.`, true);
    if (loomOverlay) openLoom(null, { advanced }); // Refresh an active loom only; the shared craft transaction also works without a UI.
    return true;
  }

  function reweaveFromLoom(item, material, patternDye, weaving, secondaryDye = null, advanced = false, primaryDye = null) {
    const gear = gearInventory();
    if (!gear || !item || !material) return false;
    const baseCost = reweaveMaterialCost(item); // Regular reweaving price before Advanced Loom's requested overpass multiplier.
    if (weavingHasOverpass(weaving) && !advanced) { equipmentDeps?.showToast?.('An Advanced Loom is required to reweave an overpass pattern.', false); return false; }
    const cost = baseCost * (weavingHasOverpass(weaving) ? 2 : 1);
    const inventory = equipmentDeps?.inventory;
    if (!inventory || Number(inventory[material.itemKey]) < cost) {
      equipmentDeps?.showToast?.(`Need ${cost} ${material.label} to reweave this garment.`, false);
      return false;
    }
    const hasPattern = weavingHasAnyPattern(weaving);
    const hasTrim = !item?.furHood && weavingHasOptionalTrim(weaving); // Fur hoods never acquire a second dyeable trim channel.
    const trimDyeSlot = normalizeTrimDyeSlot(weaving?.trim?.dyeSlot);
    const crossPatternDyes = hasPattern && weavingUsesCrossDyePatterns(weaving); // Saved mode removes the need for a separate pattern ink.
    const needsDyeC = festivalMaskAccent(item) || (hasPattern && !crossPatternDyes) || (hasTrim && trimDyeSlot === 'C'); // Preserve the independently authored Grehlr accent.
    const needsDyeB = crossPatternDyes || (hasTrim && trimDyeSlot === 'B'); // Reweaving can introduce B for base motifs even on a base-only article.
    if (needsDyeC && (!patternDye || (window.ClothingDyeGroups && !window.ClothingDyeGroups.accepts(item, 'C', patternDye)))) {
      equipmentDeps?.showToast?.('Choose dye C first.', false);
      return false;
    }
    if (needsDyeB && (!secondaryDye || (window.ClothingDyeGroups && !window.ClothingDyeGroups.accepts(item, 'B', secondaryDye)))) {
      equipmentDeps?.showToast?.('Choose dye B first.', false);
      return false;
    }

    if ((isReweavableClothComponent(item) || item?.furTrimColorName) && (!primaryDye || (window.ClothingDyeGroups && !window.ClothingDyeGroups.accepts(item, 'A', primaryDye)))) { equipmentDeps?.showToast?.('Choose a cap dye first.', false); return false; }
    inventory[material.itemKey] -= cost;
    equipmentDeps?.clampInventoryStack?.(material.itemKey);
    if (isReweavableClothComponent(item) || item?.furTrimColorName) {
      item.colorA = window.DyeSystem.toClothingColor(primaryDye); // Faceguard has no dye channel; this changes only the cap's palette A.
    }
    const safeWeaving = (item?.furHood || item?.furTrimColorName) && weaving?.trim ? { ...weaving, trim: null } : weaving; // Preserve natural fur trim from accidental optional cloth-trim toggles.
    item.weaving = weavingHasAnyDecoration(safeWeaving) ? clone(safeWeaving) : null;
    if (needsDyeB) item.colorB = window.DyeSystem.toClothingColor(secondaryDye);
    item.colorC = needsDyeC ? window.DyeSystem.toClothingColor(patternDye) : (crossPatternDyes ? item.colorC : null); // Keep previously chosen Dye C dormant so unchecking cross dyes on a later reweave can restore it.
    item.articleDyeIds = [...new Set([...(item.articleDyeIds || []), primaryDye?.id, needsDyeB ? secondaryDye?.id : null, needsDyeC ? patternDye?.id : null].filter(Boolean))];

    const baseLabel = articleLabel(item);
    const primaryLabel = clothingColorLabel(item.colorA);
    const secondaryLabel = clothingColorLabel(item.colorB);
    const dyePrefix = [primaryLabel, secondaryLabel].filter(Boolean).join(' & ');
    const patternSummary = summarizeWeavingLabel(item.weaving);
    item.label = item?.furTrimColorName
      ? `${item.furTrimColorName} Fur-lined Hood${patternSummary ? ' (Woven)' : ''}`
      : item?.furHood ? `${item.furHood.kind.replace(/-/g, ' ')} Fur Hood${patternSummary ? ' (Woven)' : ''}`
      : `${dyePrefix ? dyePrefix + ' ' : ''}${baseLabel}${patternSummary ? ' (Woven)' : ''}`;
    const baseDescription = stripWovenPatternDescription(item.description);
    item.description = (baseDescription || baseLabel) + (patternSummary ? ` Woven pattern: ${patternSummary}.` : '');

    invalidateClothingVisualCaches();
    equipmentDeps?.saveGearInventory?.();
    equipmentDeps?.saveMemberWorldData?.(); // Reweaving spends world-scoped wool while mutating character-scoped Gear, so both save domains must persist.
    window.EquipmentPanel?.buildEquipmentSlots?.();
    const worn = CLOTHING_SLOTS.some(slot => gear.clothing?.[slot]?.uid === item.uid);
    if (worn) equipmentDeps?.refreshPlayerAvatar?.();
    equipmentDeps?.showToast?.(`Rewove ${baseLabel} for ${cost} ${material.label}.`, true);
    openLoom(item.uid, { advanced });
    return true;
  }

  function normalizeAssetPath(url) {
    let value = String(url || '').replace(/\\/g, '/').split('?')[0].split('#')[0];
    try { if (/^[a-z]+:\/\//i.test(value)) value = new URL(value).pathname; } catch (_) {}
    value = value.replace(/^\.?\//, '').replace(/^docs\//, '').replace(/^assets\//, '');
    return value;
  }

  function docsRelativeUrl(path) {
    const value = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^docs\//, '');
    if (!CLOTHING_WEAVING_DOCS_BASE_URL) return value; // Game/test fallback preserves the historical relative URL contract.
    try { return new URL(value, CLOTHING_WEAVING_DOCS_BASE_URL).href; } catch (_) { return value; }
  }

  function standaloneAssetUrl(url) {
    const value = String(url || '');
    if (/^(?:https?:|blob:|data:|\/\/)/i.test(value)) return value;
    const normalizedSlashes = value.replace(/\\/g, '/');
    const assetsAt = normalizedSlashes.indexOf('assets/');
    const docsAssetPath = assetsAt >= 0
      ? normalizedSlashes.slice(assetsAt)
      : 'assets/' + normalizeAssetPath(normalizedSlashes);
    return docsRelativeUrl(docsAssetPath); // Reconstructs docs/assets/... after normalizeAssetPath has intentionally stripped the game loadImg prefix.
  }

  async function cosmeticsIndex() {
    if (!cosmeticsIndexPromise) {
      cosmeticsIndexPromise = fetch(docsRelativeUrl('config/cosmetics/index.json')).then(response => {
        if (!response.ok) throw new Error(`Cosmetics index HTTP ${response.status}`);
        return response.json();
      });
    }
    return cosmeticsIndexPromise;
  }

  // Walks a cosmetic's whole JSON tree (every species/gender variant) looking
  // for layer image URLs, tagging each one with its nearest ancestor layer's
  // layerRole — a layer's own image/spriteStyle sub-objects don't carry
  // layerRole themselves, so it has to be inherited down through the
  // recursion rather than re-read fresh at the node that actually has
  // `.url` (that mismatch previously made the BODY/NONE skip below a no-op
  // for every layer, since the check ran one level too deep to ever see the
  // role that would have triggered it).
  function collectPatternImageUrls(value, into = new Map(), paletteLayerMap = null, inheritedRole = null) {
    if (!value || typeof value !== 'object' || value.materialKind === 'metal') return into; // A forged faceguard must never enter cloth-pattern lookup, even via old global weaving data.
    const localPaletteMap = value.paletteLayerMap && typeof value.paletteLayerMap === 'object' ? value.paletteLayerMap : paletteLayerMap; // Used to avoid weaving over authored skin/tusk bypass layers.
    const role = value.layerRole || inheritedRole;
    const mappedRole = role && localPaletteMap ? localPaletteMap[role] : null; // BODY/NONE are the portrait pipeline's explicit non-cloth tint routes.
    const skipImage = mappedRole === 'BODY' || mappedRole === 'NONE' || value.paletteColorKey === 'BODY' || value.paletteColorKey === 'NONE';
    if (!skipImage && value.materialKind !== 'metal' && typeof value.url === 'string' && /\.(png|webp|jpe?g)(?:$|[?#])/i.test(value.url)) into.set(normalizeAssetPath(value.url), role);
    if (Array.isArray(value)) value.forEach(child => collectPatternImageUrls(child, into, localPaletteMap, role));
    else for (const child of Object.values(value)) collectPatternImageUrls(child, into, localPaletteMap, role);
    return into;
  }

  async function cosmeticConfig(cosmeticId) {
    const id = String(cosmeticId || '');
    if (!id) return null;
    if (!cosmeticConfigPromises.has(id)) {
      cosmeticConfigPromises.set(id, (async () => {
        const index = await cosmeticsIndex();
        const entry = (index?.entries || []).find(record => record?.id === id);
        if (!entry?.path) return null;
        const path = docsRelativeUrl('config/cosmetics/' + String(entry.path).replace(/^\.\//, ''));
        const response = await fetch(path);
        if (!response.ok) throw new Error(`${id} cosmetic config HTTP ${response.status}`);
        return response.json();
      })());
    }
    return cosmeticConfigPromises.get(id);
  }

  // The 3D avatar's rear-facing texture (docs/js/portrait-utils.js's
  // renderProfile with portraitView:'behind') doesn't reuse a layer's front
  // image at all for some cosmetics — e.g. a hood's face-opening trim is
  // hidden entirely, and its main shape is swapped for a dedicated
  // "-back" sprite that isn't referenced anywhere in the cosmetic's own
  // config/cosmetics/*.json (see window._pngPlaneBehindViewConfig's
  // layerReplacements). Without this, a pattern only ever showed up on the
  // front view: the behind-view sprite's URL was never in the map
  // collectPatternImageUrls built, so _imageForTint's lookup silently found
  // nothing and skipped it. window._getBehindLayerUrl is the same
  // (window-scoped, non-strict top-level script) function the real renderer
  // itself calls to pick that substitute — reused here rather than
  // duplicating its rule table, which would drift out of sync with it.
  async function clothingTrimConfig() {
    if (!clothingTrimConfigPromise) {
      clothingTrimConfigPromise = fetch(docsRelativeUrl('config/patterns/clothing-trims.json')).then(response => {
        if (!response.ok) throw new Error('clothing trim config HTTP ' + response.status);
        return response.json();
      }).catch(error => {
        lastError = String(error?.message || error);
        return { schema: 'hobunji_clothing_trim.v1', garments: {} }; // Missing/invalid authoring data disables optional trim without breaking ordinary clothing.
      });
    }
    return clothingTrimConfigPromise;
  }

  function authoredTrimPatternFromManifest(manifest, baseCosmeticIdValue, variantKey, view = 'front') {
    const variants = manifest?.garments?.[String(baseCosmeticIdValue || '')]?.variants;
    if (!variants || typeof variants !== 'object') return null;
    const recordSet = variants[variantKey] || null; // Callers search concrete species/gender aliases first, then explicitly request `default`; an early default here would hide a later exact alias.
    if (!recordSet || typeof recordSet !== 'object') return null;
    const desiredView = view === 'behind' ? 'behind' : 'front';
    const record = recordSet[desiredView] || (desiredView === 'behind' ? recordSet.front : null); // A garment that truly reuses one raster on both sides may author only the front trim.
    if (!record?.motifPng) return null;
    return {
      ...(record.settings && typeof record.settings === 'object' ? clone(record.settings) : {}),
      tiling: false, // Repo trim masks are always one fixed garment-space overlay even if a hand-edited manifest says otherwise.
      motifUrl: standaloneAssetUrl(record.motifPng),
      __garmentTrimVariant: variantKey || 'default',
      __garmentTrimView: recordSet[desiredView] ? desiredView : 'front',
    };
  }

  async function authoredTrimPatternForCosmetic(baseCosmeticIdValue, speciesId, gender, view = 'front') {
    const manifest = await clothingTrimConfig();
    for (const key of speciesVariantKeyCandidates(speciesId, gender)) {
      const pattern = authoredTrimPatternFromManifest(manifest, baseCosmeticIdValue, key, view);
      if (pattern) return pattern;
    }
    return authoredTrimPatternFromManifest(manifest, baseCosmeticIdValue, 'default', view);
  }

  function variantKeyForSourceUrl(cfg, sourceUrl) {
    const normalized = normalizeAssetPath(sourceUrl);
    const paletteLayerMap = cfg?.palette?.layers && typeof cfg.palette.layers === 'object' ? cfg.palette.layers : null;
    for (const [variantKey, variant] of Object.entries(cfg?.speciesVariants || {})) {
      if (collectPatternImageUrls(variant, new Map(), paletteLayerMap).has(normalized)) return variantKey; // Source raster identifies the exact species/gender trim record during live portrait tinting.
    }
    if (collectPatternImageUrls(cfg?.parts, new Map(), paletteLayerMap).has(normalized)) return 'default';
    return null;
  }

  function trimColorHexForDescriptor(descriptor) {
    const slot = normalizeTrimDyeSlot(descriptor?.weaving?.trim?.dyeSlot); // The player chooses which already-saved dye channel drives the fixed overlay.
    if (slot === 'A') return resolvePatternHex(descriptor?.colorA);
    if (slot === 'C') return resolvePatternHex(descriptor?.colorC || descriptor?.colorA);
    return resolvePatternHex(descriptor?.colorB || descriptor?.colorA);
  }

  function behindViewUrlsFor(url, baseCosmeticId) {
    const getBehindUrl = window._getBehindLayerUrl;
    if (typeof getBehindUrl !== 'function') return [];
    const group = { id: baseCosmeticId, originalId: null, hairSlot: null };
    const found = new Set();
    for (const gender of ['male', 'female']) {
      try {
        const behindUrl = getBehindUrl({ url }, group, gender);
        if (behindUrl && behindUrl !== url) found.add(normalizeAssetPath(behindUrl));
      } catch (_) { /* Best-effort — a mismatched layer/group shape just means no substitute found. */ }
    }
    return [...found];
  }

  // Precise single-gender version of the above, used to actually drive the
  // loom's "Behind view" render rather than just build the pattern-url
  // lookup map: distinguishes "no rule matched, reuse the front image" from
  // "a rule explicitly hides this layer from the back" (changed:true,
  // url:null — e.g. a hood's front-only face trim), which behindViewUrlsFor
  // can't express since it only ever collects real substitute URLs.
  function behindViewResultFor(url, baseCosmeticId, gender, explicitBehindUrl = null) {
    const getBehindUrl = window._getBehindLayerUrl;
    if (typeof getBehindUrl !== 'function') return { url, changed: false };
    const group = { id: baseCosmeticId, originalId: null, hairSlot: null };
    let behindUrl;
    try { behindUrl = getBehindUrl({ url, ...(typeof explicitBehindUrl === 'string' ? { behindUrl: explicitBehindUrl } : {}) }, group, gender); } catch (_) { return { url, changed: false }; }
    if (!behindUrl) return { url: null, changed: true };
    const normalized = normalizeAssetPath(behindUrl);
    return { url: normalized, changed: normalized !== url };
  }

  function naturalHoodWeavingRole(role, furHood) {
    return furHood && (role === 'animalFront' || role === 'animalBack') ? 'base' : role; // Player-authored overweaves on fur substrate also cover the matching trophy hide sprites.
  }

  async function buildPortraitPatternMap(descriptors, view = 'front', wearer = null) {
    const map = new Map();
    const needsAuthoredTrim = (descriptors || []).some(descriptor => weavingHasOptionalTrim(descriptor?.weaving)); // Avoids the manifest fetch entirely for ordinary woven-only portraits.
    const trimManifest = needsAuthoredTrim ? await clothingTrimConfig() : null;
    for (const descriptor of descriptors || []) {
      if (!descriptor?.baseCosmeticId || (!weavingHasAnyDecoration(descriptor.weaving) && !descriptor.furHood && !descriptor.furTrimColorName && !descriptor.carving)) continue;
      try {
        const cfg = await cosmeticConfig(descriptor.baseCosmeticId);
        const paletteLayerMap = cfg?.palette?.layers && typeof cfg.palette.layers === 'object' ? cfg.palette.layers : null; // Used by runtime color swapping to choose the exact base-vs-trim dye for each sprite layer.
        const woodenUrls = descriptor.carving ? woodLayerUrlsForCosmetic(descriptor.baseCosmeticId, cfg) : null; // Only carved garments need a material-layer lookup.
        const spritePaletteKeys = paletteKeysForCosmeticSprites(cfg); // Some older authored roles lack map entries but declare A/B on the image itself.
        for (const [url, role] of collectPatternImageUrls(cfg)) {
          const paletteKey = spritePaletteKeys.get(url) || (role && paletteLayerMap ? paletteLayerMap[role] : null); // Matches loom/icon layer classification for portrait textures.
          const variantKey = weavingHasOptionalTrim(descriptor.weaving) ? variantKeyForSourceUrl(cfg, url) : null; // Connects this raster to its exact species/gender trim authoring record.
          const trimPattern = variantKey ? authoredTrimPatternFromManifest(trimManifest, descriptor.baseCosmeticId, variantKey, view) : null;
          const layerCarving = woodenUrls?.has(url) ? descriptor.carving : null; // Never engrave cloth, accents, metal or fixed art.
          if (!descriptor.furHood && !(descriptor.furTrimColorName && role === 'trim') && !weavingPatternsForRole(descriptor.weaving, naturalHoodWeavingRole(role, descriptor.furHood)).length && !trimPattern && !window.FurHoodLeatherworking?.markingsFor?.(descriptor.furHood, role)?.length && !layerCarving) continue; // Every natural fur layer enters the runtime tint map, even when no drawn motif exists.
          const entry = { ...descriptor, ...(descriptor.carving ? { carving: layerCarving } : {}), role, paletteKey, trimPattern };
          map.set(url, entry);
          for (const behindUrl of behindViewUrlsFor(url, descriptor.baseCosmeticId)) map.set(behindUrl, entry);
        }
        if (descriptor.furHood) {
          const animalParts = window.FurHoodLeatherworking?.specialPartsFor?.(descriptor.furHood, wearer?.speciesId, wearer?.gender) || []; // The cosmetic JSON has no animal-specific sprites; resolve exactly the ones this wearer will draw.
          for (const part of animalParts) {
            const role = part.role; // Natural ink uses the animal-front/back role while player overweaves reuse the hood-base role.
            // Even an unpatterned animal part may need genotype base/stripe/trim tint; don't gate this on a PNG motif.
            map.set(normalizeAssetPath(part.url), { ...descriptor, ...(descriptor.carving ? { carving: null } : {}), role, paletteKey: 'A', trimPattern: null }); // This per-portrait entry keeps other animals and other players' hoods isolated.
          }
        }
      } catch (error) {
        lastError = String(error?.message || error);
      }
    }
    return map;
  }

  function speciesVariantKeyCandidates(speciesId, gender) {
    const species = String(speciesId || '').trim().toLowerCase();
    const genderKey = String(gender || '').trim().toLowerCase() || 'male';
    if (!species) return [];
    const hyphen = species.replace(/_/g, '-'), under = hyphen.replace(/-/g, '_');
    return [...new Set([hyphen, under, species])].map(form => `${form}_${genderKey}`);
  }

  function spriteLayerPaletteKey(layer, paletteLayerMap) {
    const mappedRole = layer?.layerRole && paletteLayerMap ? paletteLayerMap[layer.layerRole] : null; // The author's palette map wins when present.
    const declaredColors = layer?.image?.colors; // Legacy cosmetic sprites sometimes name their single A/B dye here instead of on the layer role.
    const soleImageColor = Array.isArray(declaredColors) && declaredColors.length === 1 ? declaredColors[0] : null;
    return mappedRole || layer?.paletteColorKey || (['A','B','C'].includes(soleImageColor) ? soleImageColor : null);
  }

  function paletteKeysForCosmeticSprites(cfg) {
    if (!cfg || typeof cfg !== 'object') return new Map();
    const cached = spritePaletteKeysCache.get(cfg); // Config objects are stable because cosmeticConfigPromises caches their fetch.
    if (cached) return cached;
    const paletteLayerMap = cfg?.palette?.layers && typeof cfg.palette.layers === 'object' ? cfg.palette.layers : null; // Mirrors the preview's authored palette map.
    const paletteByUrl = new Map(); // Indexed by raster URL for the portrait compatibility path, which only knows a sprite URL and role.
    const allParts = [cfg?.parts, ...Object.values(cfg?.speciesVariants || {}).map(variant => variant?.parts)]; // Both default and species-specific art can supply different A/B metadata.
    for (const parts of allParts) {
      for (const layer of collectLayerImageUrls(parts, paletteLayerMap, [])) {
        if (['A','B','C'].includes(layer.paletteKey)) paletteByUrl.set(layer.url, layer.paletteKey);
      }
    }
    spritePaletteKeysCache.set(cfg, paletteByUrl); // One config scan, not a repeat per portrait upload.
    return paletteByUrl;
  }

  const woodenLayerUrlCache = new WeakMap(); // Authored config objects are stable; don't rescan species variants for every carved portrait.
  function woodLayerUrlsForCosmetic(cosmeticId, cfg) {
    if (!cfg || !window.WoodEngraving) return new Set();
    const cached = woodenLayerUrlCache.get(cfg);
    if (cached) return cached;
    const urls = new Set(); // Exact source and explicitly authored rear-view images belonging to wooden layers.
    const parts = [cfg.parts, ...Object.values(cfg.speciesVariants || {}).map(variant => variant?.parts)];
    for (const part of parts) for (const layer of collectLayerImageUrls(part, cfg.palette?.layers, [])) {
      if (!window.WoodEngraving.clothingLayerHasWood(cosmeticId, cfg, layer)) continue;
      urls.add(layer.url);
      if (layer.behindUrl) urls.add(layer.behindUrl);
    }
    woodenLayerUrlCache.set(cfg, urls);
    return urls;
  }

  function collectLayerImageUrls(partsNode, paletteLayerMap, into) {
    if (!partsNode || typeof partsNode !== 'object') return into;
    for (const [partName, part] of Object.entries(partsNode)) {
      const layers = part?.layers;
      if (!layers || typeof layers !== 'object') continue;
      for (const [layerName, layer] of Object.entries(layers)) {
        const role = layer?.layerRole || null; // Used with the cosmetic's palette map to identify BODY/NONE overlays, and (below) to key this layer's own pattern separately from its siblings.
        const mappedRole = role && paletteLayerMap ? paletteLayerMap[role] : null;
        const paletteKey = spriteLayerPaletteKey(layer, paletteLayerMap); // Single source of truth for A/B in loom icons and runtime portrait pattern descriptors.
        const skip = mappedRole === 'BODY' || mappedRole === 'NONE' || layer?.paletteColorKey === 'BODY' || layer?.paletteColorKey === 'NONE'; // Same bypass routes collectPatternImageUrls already skips.
        const url = layer?.image?.url;
        if (!skip && typeof url === 'string' && /\.(png|webp|jpe?g)(?:$|[?#])/i.test(url)) into.push({ url: normalizeAssetPath(url), behindUrl: layer?.behindImage?.url ? normalizeAssetPath(layer.behindImage.url) : layer?.behindImage?.hidden ? '' : null, // The game's rear-view renderer can swap a layer by its own config rather than the global URL rules.
          role, paletteKey, materialKind: layer.materialKind || null, partName, layerName, imageLayout: layer?.image?.layout || null });
      }
    }
    return into;
  }

  // Resolves every non-skin layer (base + trim/wrap/etc., each tagged with
  // its own layerRole) for one species+gender variant of a cosmetic, in
  // authored order — unlike clothingSprites (config/scratchbones-config.js),
  // which only ever names one flat file per cosmetic and silently drops
  // every other layer. The per-layer role is what lets each layer carry its
  // own weaving pattern instead of one pattern stamped over the whole merged
  // silhouette.
  function resolveIconLayerUrls(cfg, speciesId, gender) {
    const paletteLayerMap = cfg?.palette?.layers && typeof cfg.palette.layers === 'object' ? cfg.palette.layers : null;
    const slot = cfg?.slot || null; // Carries garment semantics into flat inventory/loom rendering without hard-coding a specific cosmetic id.
    const variantKeys = cfg?.onlyExactSpeciesVariant ? speciesVariantKeyCandidates(speciesId, gender)
      : typeof window.portraitVariantKeysForFighter === 'function'
        ? window.portraitVariantKeysForFighter({ speciesId, gender }, { slot, fallbackVariantByGender: cfg?.fallbackVariantByGender })
        : speciesVariantKeyCandidates(speciesId, gender); // Partially illustrated prize helmets must not borrow a nearest species' headgear in icons, looms or editor previews. // Matches the portrait's inherited and nearest supported garment variant.
    const genderFallback = cfg?.fallbackVariantByGender?.[String(gender || '').trim().toLowerCase()]; // Standalone clothing editors may load before portrait-utils; preserve the same Kenkari fallback.
    if (!cfg?.onlyExactSpeciesVariant && genderFallback && !variantKeys.includes(genderFallback)) variantKeys.push(genderFallback);
    for (const key of variantKeys) {
      const layers = collectLayerImageUrls(cfg?.speciesVariants?.[key]?.parts, paletteLayerMap, []);
      if (layers.length) return layers.map(layer => ({ ...layer, slot }));
    }
    return collectLayerImageUrls(cfg?.parts, paletteLayerMap, []).map(layer => ({ ...layer, slot }));
  }

  function playerSpeciesGender() {
    const appearance = equipmentDeps?.getPlayerData?.()?.appearance;
    return { speciesId: appearance?.speciesId || 'mao-ao', gender: appearance?.gender || 'male' };
  }

  const iconLayerPromises = new Map(); // Reuses each cosmetic's resolved [{url,role}] layer list — cheap (config only, no pixels) but still worth not re-fetching/re-walking every render.

  // Resolves the current player's own species/gender variant of a cosmetic's
  // layers: [{url, role}]. Shared by the plain (unpatterned) icon compositor
  // below and by renderClothingLayers' patterned per-layer renderer, so the
  // "what layers does this garment have" question is answered exactly once.
  async function resolveIconLayers(baseCosmeticIdValue, speciesIdOverride = null, genderOverride = null) {
    const id = String(baseCosmeticIdValue || '');
    if (!id) return [];
    const playerVariant = playerSpeciesGender();
    const speciesId = speciesIdOverride || playerVariant.speciesId; // Dev trim authoring can preview every existing variant without changing the active character.
    const gender = genderOverride || playerVariant.gender; // Paired with speciesIdOverride for exact cosmetic-variant resolution.
    const cacheKey = `${id}|${speciesId}|${gender}`;
    if (!iconLayerPromises.has(cacheKey)) {
      iconLayerPromises.set(cacheKey, (async () => {
        try {
          const cfg = await cosmeticConfig(id);
          return resolveIconLayerUrls(cfg, speciesId, gender);
        } catch (error) {
          lastError = String(error?.message || error);
          return [];
        }
      })());
    }
    return iconLayerPromises.get(cacheKey);
  }

  async function hasSecondaryDyeForCosmetic(baseCosmeticIdValue) {
    const layers = await resolveIconLayers(baseCosmeticIdValue); // Uses the same species-aware palette mapping as the actual inventory and loom renderer.
    return layersUseSecondaryDye(layers);
  }

  async function hasPixelDyeForItem(item) {
    const config = await cosmeticConfig(baseCosmeticId(item)).catch(() => null);
    const partsHavePixelDye = parts => Object.values(parts || {}).some(part =>
      Object.values(part?.layers || {}).some(layer => layer?.pixelDye?.paletteColorKey === 'C'));
    return partsHavePixelDye(config?.parts) || Object.values(config?.speciesVariants || {})
      .some(variant => partsHavePixelDye(variant?.parts));
  }

  async function hasSecondaryDyeForItem(item) {
    return hasSecondaryDyeForCosmetic(baseCosmeticId(item)); // Lets EquipmentPanel ask about a literal garment without duplicating cosmetic-config loading.
  }

  // Align differently sized source sprites on a garment's shared rig canvas, once per composition.
  function alignLayerImage(image, layout) {
    if (!image || !layout) return image;
    const { width, height, x = 0, y = 0, drawWidth, drawHeight } = layout; // Authored canvas and source rectangle used by icons, weaving and rig textures.
    if (![width, height, drawWidth, drawHeight].every(value => Number.isFinite(value) && value > 0 && value <= 4096)
        || ![x, y].every(Number.isFinite)) return image;
    const canvas = Object.assign(document.createElement('canvas'), { width, height }); // Shared-size layer returned to the ordinary dye/pattern pipeline.
    const context = canvas.getContext('2d'); // Draws only at composition time, never during animation.
    context.drawImage(image, x, y, drawWidth, drawHeight);
    return canvas;
  }

  const plainIconCanvasPromises = new Map(); // Reuses composited (unpatterned) icon canvases across the inventory grid and equipment slots.

  // Builds a flat icon by stacking every layer resolveIconLayers finds for
  // the player's own species/gender, instead of the single hand-picked file
  // clothingSprites names. Sibling layers of one cosmetic part share the same
  // xform in every authored cosmetic (see rugged_poncho/fine_hood in
  // config/cosmetics/), so drawing their raw, untransformed images on top of
  // each other already lines them up correctly — no xform math needed for a
  // flat icon.
  async function compositeClothingIcon(baseCosmeticIdValue) {
    const id = String(baseCosmeticIdValue || '');
    if (!id) return null;
    const { speciesId, gender } = playerSpeciesGender();
    const cacheKey = `${id}|${speciesId}|${gender}`;
    if (!plainIconCanvasPromises.has(cacheKey)) {
      plainIconCanvasPromises.set(cacheKey, (async () => {
        const layers = iconLayersForView(await resolveIconLayers(id), 'front'); // Inventory icons show the garment's normal-facing art, not a hood's dedicated rear sprite stacked on top.
        if (!layers.length) return null;
        const images = (await Promise.all(layers.map(async layer => alignLayerImage(await loadImageUrl(layer.url).catch(() => null), layer.imageLayout)))).filter(Boolean);
        if (!images.length) return null;
        const width = Math.max(...images.map(img => img.naturalWidth || img.width || 0));
        const height = Math.max(...images.map(img => img.naturalHeight || img.height || 0));
        if (!width || !height) return null;
        const canvas = Object.assign(document.createElement('canvas'), { width, height });
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingEnabled = false;
        for (const img of images) ctx.drawImage(img, 0, 0);
        return canvas;
      })());
    }
    return plainIconCanvasPromises.get(cacheKey);
  }

  function wovenIconVisualKey(item) {
    const { speciesId, gender } = playerSpeciesGender();
    const weaving = item?.weaving;
    const resolvedLayers = {};
    if (weaving?.layers) {
      for (const role of Object.keys(weaving.layers).sort()) {
        const entry = weaving.layers[role] || {};
        resolvedLayers[role] = {
          patterns: weavingPatternsForRole(weaving, role), // Cache key includes both future second-slot data and legacy primary-only data.
          swapPatternColors: !!entry.swapPatternColors,
        };
      }
    }
    const visual = {
      id: baseCosmeticId(item),
      speciesId,
      gender,
      colorA: clothingColorHex(item?.colorA),
      colorB: clothingColorHex(item?.colorB, clothingColorHex(item?.colorA)),
      colorC: clothingColorHex(item?.colorC),
      furTrimColorName: item?.furTrimColorName || null, // Natural trim name is part of the icon's color-cache identity.
      furHood: item?.furHood || null, // Genotype and skin provenance are part of icon cache identity even without player patterns.
      carving: window.WoodEngraving?.cacheKey(item?.carving) || null,
      weaving: {
        ...(weaving?.layers ? { layers: resolvedLayers } : { pattern: weaving?.pattern || null, patterns: weaving?.patterns || null }),
        crossDyePatterns: weavingUsesCrossDyePatterns(weaving), // Cross-dyed icons must not share caches with separate-Dye-C garments.
        forcedOverpassPattern: weaving?.forcedOverpassPattern || null, // Bandit loot uses this separate slot; missing it made distinct motifs reuse the same cached Gear/Pack icon.
        forcedOverpassRoles: weaving?.forcedOverpassRoles || null, // A hood base and poncho wrap may show different areas of the same forced motif.
        trim: weaving?.trim || null,
      },
      metalState: isReweavableClothComponent(item) ? window.MetalArmorSystem?.portraitStateForItem?.(item) : null, // Composite-icon cache differentiates alloy, Temper and plating.
    }; // Resolves library-backed motifs into the key so editing a saved pattern invalidates its icon without touching every garment instance.
    return JSON.stringify(visual);
  }

  // Public sprite resolver for inventory/gear rendering. Plain garments keep
  // the inexpensive multi-layer composite path. Woven garments instead cache
  // the fully dyed + patterned result from renderClothingLayers, so inventory
  // rebuilds only reuse a data URL and never composite patterns every frame.
  async function iconSpriteForCosmetic(item, fallbackSprite = null) {
    const id = baseCosmeticId(item);
    const hybrid = isReweavableClothComponent(item); // Mixed material requires full final icon composition even without a woven pattern.
    if (id && (festivalMaskMaterial(item) || weavingHasAnyDecoration(item?.weaving) || hybrid || item?.furHood || item?.furTrimColorName || item?.carving)) { // Multi-channel mask icons use the complete dyed composite.
      const cacheKey = wovenIconVisualKey(item);
      if (!wovenIconDataUrlPromises.has(cacheKey)) {
        wovenIconDataUrlPromises.set(cacheKey, renderClothingLayers(id, {
          primaryHex: clothingColorHex(item?.colorA),
          secondaryHex: clothingColorHex(item?.colorB, clothingColorHex(item?.colorA)),
          patternHex: clothingColorHex(item?.colorC),
          weaving: item.weaving,
          furTrimColorName: item.furTrimColorName || null,
          furHood: item.furHood || null,
          carving: item.carving || null,
          view: 'front',
          metalItem: hybrid ? item : null, // Metal finish is sourced from the actual helmet, never a generic alloy default.
        }).then(({ canvas }) => {
          if (!canvas) return null;
          return window.SpriteRecolor?.iconUrlForCanvas?.(canvas) ?? canvas.toDataURL('image/png');
        }).catch(error => {
          lastError = String(error?.message || error);
          return null;
        }));
      }
      const wovenUrl = await wovenIconDataUrlPromises.get(cacheKey);
      if (wovenUrl) return wovenUrl;
    }
    if (id) {
      const canvas = await compositeClothingIcon(id);
      if (canvas) { try { return await (window.SpriteRecolor?.iconUrlForCanvas?.(canvas) ?? canvas.toDataURL('image/png')); } catch (_) {} }
    }
    return fallbackSprite || null;
  }

  // Patterned/tinted per-layer renderer used by the loom preview, the
  // pattern-authoring live preview, and the redye panel's woven preview.
  // Each layer gets its own primary/trim-dye recolor (by paletteKey — see
  // collectLayerImageUrls) and — via weavingPatternForRole — its own weave
  // pattern, before the (now individually patterned) layers are merged into
  // one flat canvas. This is what actually lets a garment's base and trim
  // carry two different colors/motifs instead of one dye and one pattern
  // stamped uniformly across the whole merged silhouette.
  async function renderClothingLayers(baseCosmeticIdValue, { primaryHex = null, secondaryHex = null, patternHex = '#ffffff', weaving = null, view = 'front', speciesId = null, gender = null, trimPatternOverride = undefined, trimDyeSlotOverride = undefined, metalItem = null, furHood = null, furTrimColorName = null, furHoodMarkingsOverride = null, furPaintMaskOnly = false, uncachedPatternPreview = false, carving = null } = {}) {
    if (furHood) await window.FurHoodLeatherworking?.ensureManifest?.(); // An uncached species palette is not safe to bake into a permanent Pack/Gear icon; await the source registry first.
    const playerVariant = playerSpeciesGender();
    const resolvedSpeciesId = speciesId || playerVariant.speciesId; // Pattern Editor passes an explicit species so authored trim can be positioned against every variant.
    const resolvedGender = gender || playerVariant.gender; // Pattern Editor passes an explicit gender alongside the species override.
    const resolvedLayers = await resolveIconLayers(baseCosmeticIdValue, resolvedSpeciesId, resolvedGender); // Keeps all authored sprites available so view selection can distinguish an explicit hood rear layer from an ordinary layered garment.
    const engravingConfig = carving && window.WoodEngraving ? await cosmeticConfig(baseCosmeticIdValue).catch(() => null) : null; // Configuration only matters for an actual engraving.
    const iconBaseLayers = iconLayersForView(resolvedLayers, view); // Base garment artwork remains authored by wearer species and view.
    const furParts = furHood ? (window.FurHoodLeatherworking?.specialPartsFor?.(furHood, resolvedSpeciesId, resolvedGender) || []) : []; // Extra animal trophy sprites are optional, independently authored.
    const extraLayers = furParts.map(part => ({ ...part, url: normalizeAssetPath(part.url), paletteKey: 'A', slot: 'hood', layerName: part.pos })); // Species front and back both exist on both planes.
    const layers = furHood
      ? (window.FurHoodLeatherworking?.orderLayersForView?.([...iconBaseLayers,...extraLayers],view) || [...iconBaseLayers,...extraLayers])
      : iconBaseLayers; // Ordinary garment compositor ordering is unaffected by the fur-only stack contract.
    // Ragged Hood becomes front-only in the normal preview and rear-only after flipping, while non-hood back/front layering remains unchanged.
    if (!layers.length) return { canvas: null, layers };
    const primaryColorHex = primaryHex || '#ffffff'; // Used as the ordinary base-layer color or, when swapped, as that layer's pattern color.
    const secondaryColorHex = secondaryHex || primaryColorHex; // Used as the ordinary trim-layer color or, when swapped, as that layer's pattern color.
    const behindGender = view === 'behind' ? resolvedGender : null;
    const runtimeTrimPattern = weavingHasOptionalTrim(weaving)
      ? await authoredTrimPatternForCosmetic(baseCosmeticIdValue, resolvedSpeciesId, resolvedGender, view)
      : null; // Repo-owned geometry stays outside garment saves and is selected by the active species/gender/view.
    const trimPattern = trimPatternOverride !== undefined ? trimPatternOverride : runtimeTrimPattern; // Dev authoring injects its unsaved draft here for exact live preview.
    const trimDyeSlot = normalizeTrimDyeSlot(trimDyeSlotOverride !== undefined ? trimDyeSlotOverride : weaving?.trim?.dyeSlot); // Draft preview and saved garments share A/B/C coloring semantics.
    const trimColorHex = trimDyeSlot === 'A' ? primaryColorHex : (trimDyeSlot === 'C' ? patternHex : secondaryColorHex); // Fixed trim reuses an existing garment dye; no fourth color channel is introduced.
    const rendered = [];
    for (const { url: frontUrl, behindUrl, role, paletteKey, materialKind, imageLayout } of layers) {
      const furApi=window.FurHoodLeatherworking; // Role-specific exclusions follow each visible source sprite through preview and icon passes.
      const excludedSet=furHood?new Set((furApi?.protectedColorsFor?.(furHood,role)||[]).map(x=>parseInt(x.slice(1),16))):null;
      if (furPaintMaskOnly && !['base', 'animalFront', 'animalBack'].includes(role)) continue; // Dev paint eligibility excludes the non-patterned trim and any other garment parts.
      // Some layers swap to a dedicated "-back" sprite for the rear view,
      // some are hidden entirely from the back (a hood's front-only face
      // trim), and others just reuse their front sprite — same three
      // outcomes the real 3D avatar's rear render picks between.
      let url = frontUrl;
      if (behindGender && role !== 'animalBack' && role !== 'animalFront') { // Both species sprites are explicitly shared across planes; only base and trim resolve their dedicated rear image.
        const behind = behindViewResultFor(frontUrl, baseCosmeticIdValue, behindGender, behindUrl);
        if (behind.changed && behind.url === null) continue; // Hidden from the back entirely.
        url = behind.url || frontUrl;
      }
      let loadedImage=null; // One unuploaded artist asset should not prevent previewing other valid hood layers.
      try{loadedImage=await loadImageUrl(url);}
      catch(error){
        if(furHood && furApi?.isPendingAsset?.(url))continue; // The planned Nelk Tletingan back appears automatically as soon as its PNG is uploaded.
        throw error; // Do not silently hide misspelled or unexpectedly missing committed sprites.
      }
      let img = alignLayerImage(loadedImage, imageLayout);
      if (!img) continue;
      if (furPaintMaskOnly) {
        const mask = Object.assign(document.createElement('canvas'), { width: img.naturalWidth || img.width, height: img.naturalHeight || img.height }); // Dev-only eligible-pixel surface is taken from untreated sprite pixels, not the potentially dark natural coat tint.
        const maskCtx = mask.getContext('2d', { willReadFrequently: true });
        maskCtx.drawImage(img, 0, 0);
        const pixels = maskCtx.getImageData(0, 0, mask.width, mask.height);
        for (let i = 0; i < pixels.data.length; i += 4) {
          const eligible = patternGarmentPixelEligible(pixels.data[i + 3], Math.max(pixels.data[i], pixels.data[i + 1], pixels.data[i + 2]), false)
            && !(furHood && furApi?.isProtectedSourcePixel?.(pixels.data,i,excludedSet)); // Excluded art details are not paintable fur.
          pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = pixels.data[i + 3] = eligible ? 255 : 0;
        }
        maskCtx.putImageData(pixels, 0, 0);
        rendered.push(mask); // Same resolved sprite positioning as the runtime preview; no second head-fit resolver or handmade mask geometry.
        continue;
      }
      if (materialKind === 'metal') {
        const metal = window.MetalArmorSystem; // The normal clothing compositor defers only explicitly forged pixels to the metal renderer.
        const state = metalItem ? metal?.portraitStateForItem?.(metalItem) : metal?.defaultPortraitState?.(baseCosmeticIdValue);
        if (metal?.visualOptions && window.ToolMetalRecolor?.getRecoloredCanvas && state) {
          try { img = await window.ToolMetalRecolor.getRecoloredCanvas(standaloneAssetUrl(url), metal.visualOptions(state)); }
          catch (error) { lastError = String(error?.message || error); }
        }
        rendered.push(img); // Never tint the faceguard with Dye A/B/C or stamp a woven textile motif over it.
        continue;
      }
      let shadingSource = img; // Undyed authored raster; when engraved, replaced with the equally carved shade reference.
      const patterns = dyeRoutedPatterns(weaving, weavingPatternsForRole(weaving, naturalHoodWeavingRole(role, furHood))); // Cross mode also suppresses explicit per-motif overpass ink without changing saved patterns.
      const pattern = patterns[0] || null; // Retained as the primary-pattern compatibility name used by color/swap code below.
      const swapPatternColors = !furHood && patterns.length > 0 && weavingSwapsPatternColorsForRole(weaving, role); // Swaps only this garment layer's cloth and shared pattern dye.
      const clothColorHex = (furTrimColorName && role === 'trim' ? furApi?.trimHexForName?.(furTrimColorName) : null) || furApi?.colorForRole?.(furHood, role) || (paletteKey === 'C' ? patternHex : paletteKey === 'B' ? secondaryColorHex : primaryColorHex); // A natural trim follows an expressed gene even without a motif; special parts may choose base or pattern.
      const layerInkHex = furHood ? patternHex : patternInkHexForLayer(weaving, role, paletteKey, primaryColorHex, secondaryColorHex, patternHex); // A/B cross-routing is strictly for dyed cloth, not natural hides.
      const layerBaseHex = swapPatternColors ? layerInkHex : clothColorHex; // Old per-role cloth/pattern swap remains available when cross mode is off.
      const layerPatternHex = swapPatternColors ? clothColorHex : layerInkHex; // Same ink rule drives preview, icons, and saved garment sprites.
      const tintValue = parseInt(String(layerBaseHex || '').replace('#', ''), 16);
      // Recolor the image already loaded above rather than asking
      // SpriteRecolor.getRecoloredCanvas to reload it by this same url —
      // that reload uses a plain `new Image().src = url` with no asset-path
      // resolution, so it 404s on exactly the normalizeAssetPath'd paths
      // this module hands it (silently, since the caller here only ever
      // saw the caught/swallowed rejection as "no recolor," i.e. every
      // layer rendering in its original authored placeholder color).
      const keyedAnimal = furApi?.recolorAnimalPart?.(img, furHood, role); // Grehlr's gray/white stripe and mint back each have their own HSV-preserving source key.
      if (keyedAnimal) img = keyedAnimal; // Never wash out the untouched white stripe with the whole-sprite coat fill.
      else if (Number.isFinite(tintValue) && window.SpriteRecolor?.recolorImageData) {
        try {
          const tintCanvas = Object.assign(document.createElement('canvas'), { width: img.naturalWidth || img.width || 1, height: img.naturalHeight || img.height || 1 });
          const tintCtx = tintCanvas.getContext('2d');
          tintCtx.drawImage(img, 0, 0);
          const imageData = tintCtx.getImageData(0, 0, tintCanvas.width, tintCanvas.height);
          const untouched=furHood ? new Uint8ClampedArray(imageData.data) : null; // Snapshot exact original source swatches before whole-layer dye.
          window.SpriteRecolor.recolorImageData(imageData.data, tintValue, 'direct');
          if (untouched) furApi?.restoreProtectedPixels?.(imageData.data,untouched,furHood,role);
          tintCtx.putImageData(imageData, 0, 0);
          img = tintCanvas;
        } catch (_) {}
      }
      // tintValue folds into the cache prefix for the same reason the runtime
      // hook's tintKey does (see installPortraitHooks) — this layer's `img`
      // pixels, which the pattern's shade-fill reads its light/dark variation
      // from, depend on which dye tinted it, not just its own url.
      const naturalMarkings = ['base', 'animalFront', 'animalBack'].includes(role) && Array.isArray(furHoodMarkingsOverride)
        ? furHoodMarkingsOverride : (window.FurHoodLeatherworking?.markingsFor?.(furHood, role) || []); // Tool preview may show an unsaved animal-pattern draft without changing the runtime manifest.
      const naturalPartKey = keyedAnimal ? ':' + furApi.patternColorFor?.(furHood,'coloredstripe') : ''; // Otherwise identical Grehlr coats with different stripe genes must not share patterned preview caches.
      let engraving = null, carveKey = ''; // Only wooden layers receive grooves or a carve-dependent pattern cache key.
      if (engravingConfig && window.WoodEngraving.clothingLayerHasWood(baseCosmeticIdValue, engravingConfig, { role, paletteKey, materialKind })) {
        const cut = await window.WoodEngraving.carveLayers(img, shadingSource, carving, { kind: 'clothing', includeShading: !!(patterns.length || naturalMarkings.length || trimPattern) });
        img = cut.canvas;
        shadingSource = cut.shadingSource;
        engraving = cut.engraving;
        carveKey = '|carve:' + compactPatternCacheKey(window.WoodEngraving.cacheKey(carving));
      }
      const rasterOptions = { cache: !uncachedPatternPreview, engraving }; // Engraved mass masks apply only to the subsequent pattern passes.
      for (const mark of naturalMarkings) {
        img = await applyPatternStackToTintedImage(img, [mark.pattern], mark.colorHex, `fur:${url}:${tintValue}${naturalPartKey}${carveKey}:${mark.geneId}`, shadingSource, 'fur-hood-marking', rasterOptions); // Dev brush previews avoid retaining a new full-size canvas for every transient data-URL motif.
      }
      if (patterns.length) img = await applyPatternStackToTintedImage(img, patterns, layerPatternHex, `layer:${url}:${tintValue}${naturalPartKey}${carveKey}:swap${swapPatternColors ? 1 : 0}`, shadingSource, 'woven-motif', rasterOptions);
      if (trimPattern) {
        img = await applyPatternStackToTintedImage(
          img,
          [{ ...trimPattern, tiling: false }],
          trimColorHex,
          `layer:${url}:${tintValue}${carveKey}:trim:${trimDyeSlot}:${JSON.stringify(normalizePatternStack(patterns))}`,
          shadingSource,
          'clothing-trim', rasterOptions
        ); // Second pass deliberately sits above ordinary patterns and builds its own black outline/unmerge boundary.
      }
      const protectedArt=furHood ? (furApi?.preserveProtectedColors?.(shadingSource,img,furHood,role) || img) : img; // Natural hide markings are already baked.
      const finished = !furPaintMaskOnly&&furHood?.veteran ? (window.VeteranWildlife?.scarredCanvas(protectedArt,furHood.veteran,role)||protectedArt) : protectedArt; // Exact source detail survives drawn motifs and regular reweaving.
      rendered.push(finished);
    }
    if (!rendered.length) return { canvas: null, layers };
    const width = Math.max(...rendered.map(img => img.naturalWidth || img.width || 0));
    const height = Math.max(...rendered.map(img => img.naturalHeight || img.height || 0));
    if (!width || !height) return { canvas: null, layers };
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    for (const img of rendered) ctx.drawImage(img, 0, 0);
    return { canvas, layers };
  }

  // Whether this cosmetic has at least one layer whose behind view actually
  // differs from its front — a real substitute sprite, or a layer hidden
  // entirely from the back — used to decide whether the loom's "Behind
  // view" toggle is worth showing at all (most garments have no rear-
  // specific art and would just re-render the same front image, which
  // isn't worth a whole extra button for).
  async function hasBehindView(baseCosmeticIdValue, speciesId = null, gender = null) {
    const layers = await resolveIconLayers(baseCosmeticIdValue, speciesId, gender); // Full authored layer set is needed to detect a real hood back sprite before normal view filtering.
    const frontSignature = iconLayersForView(layers, 'front').map(layer => layer.url).join('|'); // Detects explicit Ragged-Hood-style front/rear art even when no replacement rule exists.
    const behindLayers = iconLayersForView(layers, 'behind'); // Supplies the rear-side candidates used both for the explicit-back check and replacement-rule fallback.
    const behindSignature = behindLayers.map(layer => layer.url).join('|'); // Compared to frontSignature so a dedicated rear sprite enables the loom flip control.
    if (frontSignature !== behindSignature) return true;
    const resolvedGender = gender || playerSpeciesGender().gender;
    return behindLayers.some(({ url, behindUrl }) => behindViewResultFor(url, baseCosmeticIdValue, resolvedGender, behindUrl).changed);
  }


  // Garment-space editing compiles into ordinary non-tiling weaving motifs. The
  // renderer above still owns motif fill, outline, masks, and saved genotype ink.
  // The fixed source frame/disabled per-cell phase prevents the ink's changing
  // bounding box from unexpectedly moving a brush stroke after export.
  function garmentPaintSettings(raw = {}) {
    const scale = clamp(finite(raw.meshScale, 1), PATTERN_SCALE_MIN, PATTERN_SCALE_MAX); // Controls the standard normalized weaving mesh scale for hood-space authored motifs.
    return {
      tiling: false, garmentFixed: true, frameShape: 'square', frameScale: 1, frameX: 0, frameY: 0,
      motifScale: 1, motifRotationDeg: 0, frameRotationDeg: 0, motifThinPx: 0, invert: false,
      meshScale: scale, usageScaleMultiplier: 4, renderRasterScale: 1,
      meshRotationDeg: clamp(finite(raw.meshRotationDeg), -180, 180),
      usageOffsetX: clamp(finite(raw.usageOffsetX), -4096, 4096),
      usageOffsetY: clamp(finite(raw.usageOffsetY), -4096, 4096),
      usageStretchX: clamp(finite(raw.usageStretchX, 1), 0.1, 10),
      usageStretchY: clamp(finite(raw.usageStretchY, 1), 0.1, 10),
      usageFlipX: raw.usageFlipX === true,
      usageFlipY: raw.usageFlipY === true,
    }; // These are the SAME settings buildPatternMask uses; full source bounds remain stable as paint is added.
  }

  function garmentPaintProjectionAxes(settings) {
    const p = garmentPaintSettings(settings); // Shared scale/rotation/stretch/flip values that the real non-tiling motif renderer reads.
    const rotation = p.meshRotationDeg * Math.PI / 180;
    return {
      p, rotation,
      sx: resolvedPatternMeshScale(p) * p.usageStretchX * (p.usageFlipX ? -1 : 1),
      sy: resolvedPatternMeshScale(p) * p.usageStretchY * (p.usageFlipY ? -1 : 1),
    };
  }

  function garmentPaintMotifDimensions(width, height, settings) {
    const { p, rotation, sx, sy } = garmentPaintProjectionAxes(settings); // Calculates required motif bounds before any paint can be silently cropped at extreme scales or rotations.
    const cosine = Math.cos(rotation), sine = Math.sin(rotation);
    let extentX = 0, extentY = 0; // Maximum inverse-projected garment-corner distances from the center of the exported motif.
    for (const x of [0, width]) for (const y of [0, height]) {
      const dx = x - width / 2 - p.usageOffsetX, dy = y - height / 2 - p.usageOffsetY;
      extentX = Math.max(extentX, Math.abs((cosine * dx + sine * dy) / sx));
      extentY = Math.max(extentY, Math.abs((-sine * dx + cosine * dy) / sy));
    }
    const motifWidth = Math.max(width, Math.ceil(extentX * 2) + 2); // A fixed canvas frame avoids clipping any fur-paint brush stroke after inverse scaling.
    const motifHeight = Math.max(height, Math.ceil(extentY * 2) + 2);
    if (Math.hypot(motifWidth, motifHeight) > 4094) throw new RangeError('This scale/offset needs a motif PNG larger than 4094 diagonal pixels. Reduce the offset or raise the scale.');
    return { width: motifWidth, height: motifHeight };
  }

  function garmentPaintProjectionTransform(ctx, settings, sourceWidth, sourceHeight, targetWidth, targetHeight, invert) {
    const { p, rotation, sx, sy } = garmentPaintProjectionAxes(settings); // The drawing matrix is exactly the one used by buildPatternMask's single-cell non-tiling path.
    if (invert) {
      ctx.translate(targetWidth / 2, targetHeight / 2);
      ctx.scale(1 / sx, 1 / sy);
      ctx.rotate(-rotation);
      ctx.translate(-sourceWidth / 2 - p.usageOffsetX, -sourceHeight / 2 - p.usageOffsetY);
    } else {
      ctx.translate(targetWidth / 2 + p.usageOffsetX, targetHeight / 2 + p.usageOffsetY);
      ctx.rotate(rotation);
      ctx.scale(sx, sy);
      ctx.translate(-sourceWidth / 2, -sourceHeight / 2);
    }
  }

  function garmentPaintTransformCanvas(sourceCanvas, settings, invert, targetWidth = null, targetHeight = null) {
    if (!sourceCanvas?.width || !sourceCanvas?.height || sourceCanvas.width > 4096 || sourceCanvas.height > 4096) return null;
    const dimensions = invert ? garmentPaintMotifDimensions(sourceCanvas.width, sourceCanvas.height, settings)
      : { width: targetWidth || sourceCanvas.width, height: targetHeight || sourceCanvas.height }; // Forward restoration knows the real wearer hood's current dimensions, which may differ from the motif PNG.
    if (dimensions.width > 4096 || dimensions.height > 4096) return null;
    const canvas = Object.assign(document.createElement('canvas'), dimensions); // Inverse output grows for rotated/small-scale masks rather than discarding edge brushwork.
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    ctx.save();
    garmentPaintProjectionTransform(ctx, settings, sourceCanvas.width, sourceCanvas.height, canvas.width, canvas.height, invert);
    ctx.drawImage(sourceCanvas, 0, 0);
    ctx.restore();
    return canvas;
  }
  function garmentPaintToMotif(canvas, settings) { return garmentPaintTransformCanvas(canvas, settings, true); }
  function garmentMotifToPaint(canvas, settings, width = null, height = null) { return garmentPaintTransformCanvas(canvas, settings, false, width, height); }

  function hexRgb(hex) {
    const match = String(hex || '').trim().match(/^#?([0-9a-f]{6})$/i);
    if (!match) return [255, 255, 255];
    const value = parseInt(match[1], 16);
    return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  }

  function resolvePatternHex(colorC) {
    return clothingColorHex(colorC);
  }

  function portraitTintForHex(tint, hex) {
    const rgb = hexRgb(hex); // Used by runtime swapped layers so the whole sprite can take the pattern dye before its motif receives the cloth dye.
    return { mode: 'shadeFill', rgb, options: tint?.options || window.getPortraitTintingConfig?.() };
  }

  function portraitClothHex(descriptor) {
    const clothColor = descriptor?.paletteKey === 'C' ? descriptor?.colorC : descriptor?.paletteKey === 'B' ? (descriptor?.colorB || descriptor?.colorA) : descriptor?.colorA; // Used by runtime swapping to recover the exact original base/trim dye.
    return resolvePatternHex(clothColor);
  }

  function findOpaqueBounds(mask, w, h) {
    let x0 = w, y0 = h, x1 = -1, y1 = -1, count = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) { count++; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    return count ? { x0, y0, x1, y1, w: x1 - x0 + 1, h: y1 - y0 + 1 } : null;
  }
  // The repeat lattice's shape palette — see pattern-authoring.js's frame
  // tool. Each shape resolves the ink's own tight bbox (w,h) into a pair of
  // basis vectors (the translation between adjacent copies) and an optional
  // `polygon` clip (in the SAME w,h rect, origin at the bbox's own top-left)
  // — a shape with no polygon just draws the whole prepared ink unclipped
  // (square/brick ARE their own full rect, so clipping would be a no-op).
  // `paired: true` stamps the ink a second time, 180°-rotated about the
  // cell's own center — for triangle/trapezoid, clipping BOTH stamps to the
  // *same* polygon still produces two complementary regions, because the
  // second stamp's own rotate transform (translate to the cell midpoint,
  // rotate 180°, translate back) carries the clip path along with it, so it
  // lands as that polygon's own 180° rotation — which for a polygon built
  // symmetrically around the cell's center (as all of these are) is exactly
  // the complementary region, not the same one twice. Two shapes sharing an
  // edge like that always tile a parallelogram seamlessly, whatever their
  // shape — the same reason any triangle or any trapezoid tiles the plane.
  // diamond doesn't need pairing at all: a rhombus with corners at the mid-
  // points of a rectangle's own sides already tiles that rectangle's own
  // grid with no gaps on its own.
  const FRAME_SHAPES = Object.freeze({
    // Every shape (including these two) clips to its own rectangle — the
    // frame is a hard crop boundary, not just a tiling-pitch guide — see
    // buildPatternMask's drawCell polygon clip below.
    square: { label: 'Square', paired: false, basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }), polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] },
    brick: { label: 'Brick', paired: false, basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: w / 2, y: h } }), polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }, { x: 0, y: h }] },
    diamond: {
      label: 'Diamond', paired: false,
      basis: (w, h) => ({ u: { x: w / 2, y: h / 2 }, v: { x: w / 2, y: -h / 2 } }),
      polygon: (w, h) => [{ x: w / 2, y: 0 }, { x: w, y: h / 2 }, { x: w / 2, y: h }, { x: 0, y: h / 2 }],
    },
    triangle: {
      label: 'Triangle', paired: true,
      basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }),
      polygon: (w, h) => [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h }],
    },
    trapezoid: {
      label: 'Trapezoid', paired: true,
      basis: (w, h) => ({ u: { x: w, y: 0 }, v: { x: 0, y: h } }),
      // Same construction as triangle (a straight cut corner-to-corner) but
      // the cut's two ends sit partway along the left/right edges instead
      // of exactly at the corners — symmetric about the cell's own center
      // (cutTop = h - cutBottom) so the 180°-rotated partner is still the
      // exact complementary piece. At cutFrac=0 this degenerates to the
      // same cut a triangle uses; trapezoid just keeps a flat top and
      // bottom instead of coming to a point.
      polygon: (w, h) => { const cutFrac = 0.25, cut = h * cutFrac; return [{ x: 0, y: 0 }, { x: w, y: 0 }, { x: w, y: h - cut }, { x: 0, y: cut }]; },
    },
  });
  function frameShapeFor(id) {
    return FRAME_SHAPES[id] || FRAME_SHAPES.square;
  }

  // Patterns saved before the frame tool existed have no frameShape at all —
  // just the old repeatMode/patternScale/patternRotationDeg/translateX/Y
  // fields. Rather than keep the old tight-fit-hull auto-placement algorithm
  // (and its ~50 lines of computational geometry) alive forever just for
  // these, they're remapped onto the equivalent new frame fields: repeatMode
  // 'grid' -> 'square' (unpaired), anything else -> 'triangle' (paired,
  // same 180°-partner look the old triangle mode had) — same overall scale/
  // rotation/position, just using the new bbox-rectangle basis instead of
  // the old custom-fit hull, so an already-authored pattern keeps rendering
  // reasonably instead of vanishing, even if its exact silhouette shifts a
  // little. trianglePadding/gridSpacing (the old numeric gap settings) have
  // no equivalent slot in the new model and are dropped; frameScale is the
  // new one-setting substitute for "how far apart are the copies."
  function legacyFrameFields(patternDef) {
    if (patternDef?.frameShape) return patternDef;
    return {
      ...patternDef,
      frameShape: patternDef?.repeatMode === 'grid' ? 'square' : 'triangle',
      frameScale: patternDef?.patternScale,
      frameRotationDeg: patternDef?.patternRotationDeg,
      frameX: patternDef?.translateX,
      frameY: patternDef?.translateY,
    };
  }

  // Finds a one-pixel watershed between disconnected opaque islands in ONE
  // source motif. The separator is transformed/stamped with each motif instance
  // below, so later thickness/outline growth cannot join two islands that were
  // authored separately inside that instance. Finished motif instances are
  // still unioned normally with one another.
  function buildMotifClusterSeparatorMask(mask, width, height) {
    const labels = new Int32Array(mask.length).fill(-1);
    const stack = [];
    let clusterCount = 0;
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || labels[start] !== -1) continue;
      const label = clusterCount++;
      labels[start] = label;
      stack.push(start);
      while (stack.length) {
        const p = stack.pop();
        const x = p % width, y = (p / width) | 0;
        for (let oy = -1; oy <= 1; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue;
            const nx = x + ox, ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const np = ny * width + nx;
            if (mask[np] && labels[np] === -1) { labels[np] = label; stack.push(np); }
          }
        }
      }
    }
    if (clusterCount < 2) return null;

    // Multi-source flood assigns every transparent pixel to its nearest ink
    // island. Wherever two ownership regions meet becomes the permanent moat
    // for this motif instance. Four-way propagation keeps the watershed stable
    // and deterministic while the source islands themselves use 8-connectivity.
    const owners = new Int32Array(mask.length).fill(-1);
    const queue = new Int32Array(mask.length);
    let head = 0, tail = 0;
    for (let p = 0; p < mask.length; p++) {
      if (!mask[p]) continue;
      owners[p] = labels[p];
      queue[tail++] = p;
    }
    while (head < tail) {
      const p = queue[head++];
      const x = p % width, y = (p / width) | 0, owner = owners[p];
      const neighbors = [p - 1, p + 1, p - width, p + width];
      const valid = [x > 0, x < width - 1, y > 0, y < height - 1];
      for (let n = 0; n < 4; n++) {
        if (!valid[n]) continue;
        const np = neighbors[n];
        if (owners[np] !== -1) continue;
        owners[np] = owner;
        queue[tail++] = np;
      }
    }

    const separator = new Uint8Array(mask.length);
    for (let p = 0; p < mask.length; p++) {
      if (mask[p]) continue;
      const x = p % width, y = (p / width) | 0, owner = owners[p];
      for (let oy = -1; oy <= 1 && !separator[p]; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          if (!ox && !oy) continue;
          const nx = x + ox, ny = y + oy;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
          const other = owners[ny * width + nx];
          if (other !== -1 && other !== owner) { separator[p] = 1; break; }
        }
      }
    }
    return separator;
  }

  function maskCanvas(mask, width, height) {
    if (!mask) return null;
    const canvas = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = canvas.getContext('2d');
    const image = ctx.createImageData(width, height);
    for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
      if (!mask[p]) continue;
      image.data[i] = 255; image.data[i + 1] = 255; image.data[i + 2] = 255; image.data[i + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas;
  }

  // Shared pure motif preparation (direct trim or ordinary source-space morphology).
  function prepareWeavingMotif(mask,{width,height,direct=false,invert=false,fixed=false,thickness=0}) {
    const separator=invert?null:buildMotifClusterSeparatorMask(mask,width,height);
    if(direct)return {bbox:null,adjusted:mask,separator};
    const bbox=fixed?{x0:0,y0:0,w:width,h:height}:findOpaqueBounds(mask,width,height);
    const allowed=new Uint8Array(mask.length).fill(1);
    return {bbox,adjusted:adjustMaskThickness(mask,allowed,width,height,thickness,separator),separator};
  }

  const MOTIF_HEADER_BYTES=24; // Six signed 32-bit fields: bbox presence/x/y/w/h and separator presence.
  function prepareWeavingMotifBuffer(data,args) {
    const n=args.width*args.height;
    if(data.length!==MOTIF_HEADER_BYTES+2*n)throw new Error('Invalid weaving motif buffer length');
    const header=new DataView(data.buffer,data.byteOffset,MOTIF_HEADER_BYTES);
    const input=data.subarray(MOTIF_HEADER_BYTES,MOTIF_HEADER_BYTES+n);
    const {bbox,adjusted,separator}=prepareWeavingMotif(input,args);
    header.setInt32(0,bbox?1:0,true);
    for(const [i,value] of [bbox?.x0,bbox?.y0,bbox?.w,bbox?.h].entries())header.setInt32(4+i*4,value||0,true);
    header.setInt32(20,separator?1:0,true);
    input.set(adjusted);
    if(separator)data.set(separator,MOTIF_HEADER_BYTES+n);
  }

  async function prepareWeavingMotifAsync(mask,args,pixelWork) {
    if(mask.length<WEAVING_WORKER_MIN_BYTES/4 || !pixelWork?.canUseWorker?.())return prepareWeavingMotif(mask,args);
    const n=mask.length;
    const data=new Uint8ClampedArray(MOTIF_HEADER_BYTES+2*n); // Fixed result layout: adjusted flags, separator flags, bbox.
    const slice=1<<20; // Yield while copying large source masks.
    for(let from=0;from<n;from+=slice){
      data.set(mask.subarray(from,Math.min(n,from+slice)),MOTIF_HEADER_BYTES+from);
      await pixelWork.maybeYield();
    }
    await pixelWork.processPixels('weaving-motif',data,args,()=>prepareWeavingMotifBuffer(data,args),{waitForWorker:true});
    const header=new DataView(data.buffer,data.byteOffset,MOTIF_HEADER_BYTES);
    const bbox=header.getInt32(0,true)?{x0:header.getInt32(4,true),y0:header.getInt32(8,true),w:header.getInt32(12,true),h:header.getInt32(16,true)}:null;
    return {bbox,adjusted:data.subarray(MOTIF_HEADER_BYTES,MOTIF_HEADER_BYTES+n),
      separator:header.getInt32(20,true)?data.subarray(MOTIF_HEADER_BYTES+n):null};
  }

  // The synchronous editor API and async runtime execute the same canvas operations.
  function buildPatternMask(width,height,rawPatternDef,motifImg) {
    const steps=buildPatternMaskSteps(width,height,rawPatternDef,motifImg);
    let step=steps.next();
    while(!step.done){
      const request=step.value;
      step=steps.next(request?prepareWeavingMotif(request.mask,request.args):undefined);
    }
    return step.value;
  }
  async function buildPatternMaskAsync(width,height,rawPatternDef,motifImg,pixelWork,frameThumbnail=false) {
    const steps=buildPatternMaskSteps(width,height,rawPatternDef,motifImg,frameThumbnail);
    await pixelWork?.maybeYield?.();
    const advance=value=>pixelWork?.measureMainStep
      ?pixelWork.measureMainStep('weaving mask raster step',()=>steps.next(value)):steps.next(value);
    let step=advance();
    while(!step.done){
      const request=step.value;
      const prepared=request?await prepareWeavingMotifAsync(request.mask,request.args,pixelWork):undefined;
      await pixelWork?.maybeYield?.();
      step=advance(prepared);
    }
    return step.value;
  }
  function* buildPatternMaskSteps(width, height, rawPatternDef, motifImg, frameThumbnail = false) {
    const patternDef = legacyFrameFields(rawPatternDef);
    if (patternDef?.directMask === true) {
      const canvas = Object.assign(document.createElement('canvas'), { width, height }); // Garment trim authoring uses an exact sprite-space alpha mask: no frame, centering, rotation, or mesh transform is allowed to move painted pixels afterward.
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(motifImg, 0, 0, width, height); // Authoring normally produces a same-size PNG; nearest-neighbor scaling is only a resilience fallback if an asset is later resized.
      const pixels = ctx.getImageData(0, 0, width, height).data;
      const directMask = new Uint8Array(width * height); // Used only to derive the same disconnected-island separator ordinary motifs receive before outline growth.
      yield null; // Separate potentially blocking readback from the alpha scan.
      for (let p = 0, i = 3; p < directMask.length; p++, i += 4) { if (pixels[i] > 16) directMask[p] = 1; if((p&65535)===65535)yield null; }
      const {separator}=yield {mask:directMask,args:{width,height,direct:true}};
      canvas.__motifClusterSeparatorCanvas = separator ? maskCanvas(separator, width, height) : null;
      return canvas;
    }
    const canvas = Object.assign(document.createElement('canvas'), { width, height }), ctx = canvas.getContext('2d');
    const clusterSeparatorCanvas = Object.assign(document.createElement('canvas'), { width, height }); // Per-instance intra-motif watershed sampled alongside the ordinary alpha mask.
    const clusterSeparatorCtx = clusterSeparatorCanvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    clusterSeparatorCtx.imageSmoothingEnabled = false;
    const motifScale = Math.max(.05, Number(patternDef?.motifScale ?? patternDef?.scale) || 1);
    const frameScale = Math.max(.05, Number(patternDef?.frameScale) || 1);
    const meshScale = resolvedPatternMeshScale(patternDef);
    const stretchX = clamp(finite(patternDef?.usageStretchX, 1), .1, 10), stretchY = clamp(finite(patternDef?.usageStretchY, 1), .1, 10); // Body-scale pre-compensation: applied before the rig stretches the texture, so the motif ends at its authored proportions.
    const motifRad = (Number(patternDef?.motifRotationDeg) || 0) * Math.PI / 180;
    const frameRad = (Number(patternDef?.frameRotationDeg) || 0) * Math.PI / 180;
    const meshRad = ((Number(patternDef?.meshRotationDeg) || 0) + finite(patternDef?.usageRotationDeg)) * Math.PI / 180; // Per-piece rotation preserves the repository pattern's authored rotation.
    const offsetX = clamp(finite(patternDef?.usageOffsetX), -4096, 4096); // Moves the completed pattern across this sprite, instead of moving its crop window.
    const offsetY = clamp(finite(patternDef?.usageOffsetY), -4096, 4096); // Saved in raw sprite pixels, matching the X offset.
    const shape = frameShapeFor(patternDef?.frameShape), naturalW = motifImg.naturalWidth || motifImg.width || 1, naturalH = motifImg.naturalHeight || motifImg.height || 1;
    // The sole source everything crops from: the authored ink, rotated by
    // motifRotationDeg, at its natural 1x size — motifScale is applied
    // later, per cell, as part of the frame's own crop sampling below, so
    // the frame's own fixed size never has to know about it.
    const srcSize = Math.max(2, Math.ceil(Math.hypot(naturalW, naturalH)) + 2);
    const src = Object.assign(document.createElement('canvas'), { width: srcSize, height: srcSize });
    const srcCtx = src.getContext('2d');
    srcCtx.imageSmoothingEnabled = false;
    srcCtx.translate(srcSize / 2, srcSize / 2);
    srcCtx.rotate(motifRad);
    srcCtx.drawImage(motifImg, -naturalW / 2, -naturalH / 2, naturalW, naturalH);
    const srcData = srcCtx.getImageData(0, 0, srcSize, srcSize).data, srcMask = new Uint8Array(srcSize * srcSize);
    yield null;
    for (let p = 0, i = 0; i < srcData.length; i += 4, p++) { if (srcData[i + 3] > 16) srcMask[p] = 1; if((p&65535)===65535)yield null; }
    const sourceSignedThickness = (patternDef?.invert ? -1 : 1) * (Number(patternDef?.motifThinPx) || 0); // Inversion reverses the source-space contour operation.
    const {bbox,adjusted:adjustedSrcMask,separator:sourceClusterSeparatorMask}=yield {mask:srcMask,args:{
      width:srcSize,height:srcSize,invert:!!patternDef?.invert,
      fixed:patternDef?.garmentFixed===true&&patternDef?.tiling===false,thickness:sourceSignedThickness}};
    const adjustedSrc = maskCanvas(adjustedSrcMask, srcSize, srcSize);
    yield null;
    const clusterSeparatorSrc = maskCanvas(sourceClusterSeparatorMask, srcSize, srcSize);
    yield null;

    ctx.save();
    ctx.translate(width / 2 + offsetX, height / 2 + offsetY);
    ctx.rotate(meshRad);
    ctx.scale(meshScale * stretchX * (patternDef?.usageFlipX ? -1 : 1), meshScale * stretchY * (patternDef?.usageFlipY ? -1 : 1));
    if (clusterSeparatorSrc) {
      clusterSeparatorCtx.save();
      clusterSeparatorCtx.translate(width / 2 + offsetX, height / 2 + offsetY);
      clusterSeparatorCtx.rotate(meshRad);
      clusterSeparatorCtx.scale(meshScale * stretchX * (patternDef?.usageFlipX ? -1 : 1), meshScale * stretchY * (patternDef?.usageFlipY ? -1 : 1));
    }

    if (bbox) {
      // The frame is a crop window laid over the source ink: frameX/frameY
      // offset it from the ink's own natural center, frameRotationDeg
      // tilts it, frameScale grows/shrinks it relative to the ink's own
      // tight bounds (frameScale<1 crops in, >1 adds space around the
      // ink) — "make it smaller than the drawn motif to crop, make it
      // larger to create space." Whatever falls inside becomes the single
      // repeating unit; the chosen shape then tessellates copies of
      // exactly that crop. meshScale/meshRotationDeg (applied above, via
      // ctx.scale/ctx.rotate wrapping this whole function body) are a
      // completely separate control — they zoom/rotate the WHOLE resulting
      // mesh of tiles after cropping, never what any one cell contains.
      const cellW = bbox.w * frameScale, cellH = bbox.h * frameScale;
      const winCenterX = bbox.x0 + bbox.w / 2 + (Number(patternDef?.frameX) || 0);
      const winCenterY = bbox.y0 + bbox.h / 2 + (Number(patternDef?.frameY) || 0);
      const polygon = shape.polygon(cellW, cellH);
      const midpoint = { x: cellW / 2, y: cellH / 2 };
      // Draws one cell at the CURRENT origin (the caller has already
      // translated to that cell's own top-left corner). The frame polygon
      // is clipped FIRST and remains active while motifScale zooms the
      // source ink inside it. Pixels transformed outside that polygon are
      // discarded, so motifScale changes what fits inside a fixed cell but
      // never enlarges the crop boundary or the lattice spacing.
      function drawCell(targetCtx, sourceImage) {
        targetCtx.save();
        targetCtx.beginPath();
        polygon.forEach((p, i) => { if (i === 0) targetCtx.moveTo(p.x, p.y); else targetCtx.lineTo(p.x, p.y); });
        targetCtx.closePath();
        targetCtx.clip();
        targetCtx.translate(cellW / 2, cellH / 2);
        targetCtx.rotate(frameRad);
        targetCtx.scale(motifScale, motifScale);
        targetCtx.translate(-winCenterX, -winCenterY);
        targetCtx.drawImage(sourceImage, 0, 0);
        targetCtx.restore();
      }

      if (frameThumbnail) {
        // One real authored crop, scaled to fit the card without changing the motif or tile.
        const thumb = Object.assign(document.createElement('canvas'), {width,height});
        const context = thumb.getContext('2d');
        const fit = Math.min((width - 12) / cellW, (height - 12) / cellH);
        context.translate((width - cellW * fit) / 2, (height - cellH * fit) / 2);
        context.scale(fit,fit);
        const trace = () => { context.beginPath(); polygon.forEach((p,i)=>i ? context.lineTo(p.x,p.y) : context.moveTo(p.x,p.y)); context.closePath(); };
        trace(); context.fillStyle = patternDef.invert ? '#eee0be' : '#354847'; context.fill();
        if (patternDef.invert) context.globalCompositeOperation = 'destination-out';
        drawCell(context, adjustedSrc);
        context.globalCompositeOperation = 'source-over';
        trace(); context.strokeStyle = '#b8c9bc'; context.lineWidth = 1.5 / fit; context.stroke();
        return thumb;
      }
      function stampCell(targetCtx, sourceImage, ox, oy) {
        targetCtx.save(); targetCtx.translate(ox, oy); drawCell(targetCtx, sourceImage); targetCtx.restore();
        if (!shape.paired) return;
        targetCtx.save();
        targetCtx.translate(ox + midpoint.x, oy + midpoint.y);
        targetCtx.rotate(Math.PI);
        targetCtx.translate(-midpoint.x, -midpoint.y);
        drawCell(targetCtx, sourceImage);
        targetCtx.restore();
      }
      if (patternDef?.tiling !== false) {
        const { u: basisU, v: basisV } = shape.basis(cellW, cellH);
        const stamp = (ox, oy) => {
          stampCell(ctx, adjustedSrc, ox, oy);
          if (clusterSeparatorSrc) stampCell(clusterSeparatorCtx, clusterSeparatorSrc, ox, oy);
        };
        // How far the lattice needs to extend (in basisU/basisV step
        // counts) to cover the whole canvas — inverting the (generally
        // skewed, non-axis-aligned) basis matrix rather than assuming a
        // square grid, since the frame's own rotation can point either
        // basis vector in any direction. Measured in the mesh's own
        // (pre-meshScale) units, since meshScale is applied once via
        // ctx.scale above instead of being multiplied into every offset by
        // hand — dividing the device-pixel canvas half-diagonal by
        // meshScale converts it into those same local units. Lattice
        // placement no longer depends on frameX/frameY at all — those only
        // steer what a cell's own crop samples now, never where cells sit.
        const reach = (Math.hypot(width, height) / 2 + Math.hypot(offsetX, offsetY)) / (meshScale * Math.min(stretchX, stretchY)) + Math.hypot(cellW, cellH); // Offset tiled meshes must still cover the entire garment.
        const det = basisU.x*basisV.y-basisU.y*basisV.x; let maxI=8, maxJ=8;
        if (Math.abs(det) > 1e-6) {
          const ia=basisV.y/det, ib=-basisV.x/det, ic=-basisU.y/det, id=basisU.x/det;
          maxI=0; maxJ=0;
          for (const [x,y] of [[reach,reach],[reach,-reach],[-reach,reach],[-reach,-reach]]) {
            maxI=Math.max(maxI,Math.abs(ia*x+ib*y));
            maxJ=Math.max(maxJ,Math.abs(ic*x+id*y));
          }
          maxI=Math.min(300,Math.ceil(maxI)+2); maxJ=Math.min(300,Math.ceil(maxJ)+2);
        }
        let stamps=0; // Async callers yield without changing authored stamp order.
        for (let j=-maxJ;j<=maxJ;j++) for (let i=-maxI;i<=maxI;i++) {
          const ox = i*basisU.x+j*basisV.x, oy = i*basisU.y+j*basisV.y;
          if (Math.hypot(ox,oy) <= reach) stamp(ox,oy);
          if(++stamps%32===0)yield null;
        }
      } else {
        stampCell(ctx, adjustedSrc, -cellW / 2, -cellH / 2);
        if (clusterSeparatorSrc) stampCell(clusterSeparatorCtx, clusterSeparatorSrc, -cellW / 2, -cellH / 2);
      }
    }
    ctx.restore();
    if (clusterSeparatorSrc) clusterSeparatorCtx.restore();
    if(patternDef?.invert){const image=ctx.getImageData(0,0,width,height),data=image.data;yield null;for(let i=0;i<data.length;i+=4){data[i+3]=255-data[i+3];if((i&262143)===262140)yield null;}ctx.putImageData(image,0,0);}
    canvas.__motifClusterSeparatorCanvas = clusterSeparatorSrc ? clusterSeparatorCanvas : null; // Consumed only by the later thickness/outline passes; ordinary callers still receive a Canvas.
    return canvas;
  }

  async function renderSinglePatternFrameThumbnail(pattern) {
    if (!pattern) return null;
    const repo = pattern.repoPatternId && !pattern.motifDataUrl && !pattern.motifUrl
      ? await window.RepoPatternLibrary?.getById?.(pattern.repoPatternId) : null;
    pattern = repo ? {...repo,...pattern,motifUrl:pattern.motifUrl || repo.motifUrl} : pattern; // Keep instance crop overrides on a reference-only library entry.
    const source = pattern.motifDataUrl || pattern.motifUrl || await window.MotifStore?.loadMotif?.(pattern.customMotifId); // Same sources as the real pattern compositor.
    const motif = source ? await loadImageUrl(source) : null;
    if (!motif) return null;
    return buildPatternMaskAsync(96,96,pattern,motif,null,true);
  }
  async function renderPatternFrameThumbnail(pattern) {
    if (!pattern) return null;
    const merged = Array.isArray(pattern.mergedPatterns) ? pattern.mergedPatterns.slice(0,5) : [];
    if (!merged.length) return renderSinglePatternFrameThumbnail(pattern);
    // A fused group may have distinct crop shapes; show each actual constituent frame, not just its first ink.
    const items = [pattern,...merged], columns = items.length > 4 ? 3 : 2, rows = Math.ceil(items.length / columns);
    const canvas = Object.assign(document.createElement('canvas'),{width:96,height:96});
    const context = canvas.getContext('2d');
    for (const [index,item] of items.entries()) {
      const frame = await renderSinglePatternFrameThumbnail(item);
      if (frame) context.drawImage(frame,index%columns*96/columns,Math.floor(index/columns)*96/rows,96/columns,96/rows);
    }
    return canvas;
  }

  function loadImageUrl(url, priority = 0) {
    if (!url) return Promise.resolve(null);
    const value = String(url);
    const isAbsoluteOrBlob = /^(?:https?:|blob:|data:|\/\/)/i.test(value); // RepoPatternLibrary emits absolute motifUrl values on raw.githack/CDN builds; never feed those through game-relative loadImg path normalization.
    if (typeof window.loadImg === 'function' && !isAbsoluteOrBlob) return window.loadImg(normalizeAssetPath(value));
    const resolvedValue = isAbsoluteOrBlob ? value : standaloneAssetUrl(value); // Standalone dev tools do not install game.loadImg, so resolve authored ./assets/... and normalized cosmetics/... against docs/.
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      const promote = () => {
        if ((typeof priority === 'function' ? priority() : priority) === 3 && 'fetchPriority' in image) image.fetchPriority = 'high';
      };
      const unsubscribe = priority?.onPromote?.(promote); // Absolute motif requests can be promoted while already downloading.
      promote();
      image.onload = () => { unsubscribe?.(); resolve(image); };
      image.onerror = () => { unsubscribe?.(); reject(new Error(`Failed to load pattern/clothing image ${resolvedValue}`)); };
      image.src = resolvedValue;
    });
  }

  function compactPatternCacheKey(value) {
    const source = String(value); // Never hold full user-authored PNG data URLs as map keys.
    let a = 2166136261, b = 0x9e3779b9; // Two independent hashes plus source length identify the raster recipe.
    for (let i = 0; i < source.length; i++) {
      const code = source.charCodeAt(i);
      a = Math.imul(a ^ code, 16777619);
      b = Math.imul(b ^ code, 2246822519);
    }
    return source.length.toString(36) + ':' + (a >>> 0).toString(36) + ':' + (b >>> 0).toString(36);
  }
  function patternStackCanvasKey(imageOrCanvas, patterns, colorHex, cachePrefix = '') {
    const width = imageOrCanvas?.naturalWidth || imageOrCanvas?.width || 1; // Species/frame raster dimensions distinguish bake entries.
    const height = imageOrCanvas?.naturalHeight || imageOrCanvas?.height || 1;
    return `${cachePrefix}|${width}x${height}|${colorHex}|${compactPatternCacheKey(JSON.stringify(normalizePatternStack(patterns)))}`;
  }

  function patternCanvasKey(imageOrCanvas, pattern, colorHex, cachePrefix = '') {
    return patternStackCanvasKey(imageOrCanvas, [pattern], colorHex, cachePrefix); // Legacy single-pattern callers share the exact same cache-key path as the stack compositor.
  }

  const PATTERN_OUTLINE_WIDTH = 1; // Half of ToolMetalRecolor's DEFAULT_OUTLINE_WIDTH (2) — a woven motif's outline reads thinner than verdigris removal's by design.
  const OVERPASS_CLEARANCE_MIN = 3; // Legacy/current knot-gap multiplier, and the authored minimum.
  const OVERPASS_CLEARANCE_MAX = 12; // Player/dev-authored maximum: four times the previous fixed 3× gap.
  function overpassClearanceMultiplier(pattern) {
    return Math.max(OVERPASS_CLEARANCE_MIN, Math.min(OVERPASS_CLEARANCE_MAX, Number(pattern?.overpassClearanceMultiplier) || OVERPASS_CLEARANCE_MIN)); // Slot-2 pattern owns its gap so every caller shares one save-compatible value.
  }

  // Mirrors ToolMetalRecolor's buildOxidationOutlineMask (docs/js/tool-metal-recolor.js):
  // centers a boundary ring across the motif edge: half covers the already-
  // filled motif edge and half extends into the surrounding garment. The
  // outline is still painted after the color fill, so black wins on overlap.
  const outlineDiskOffsetCache = new Map(); // radius -> [{x,y,d2}]; shared by every patterned sprite so large animal outlines never rebuild/hypot-test the same disks.
  function outlineDiskOffsets(radius) {
    const r = Math.max(0, radius | 0);
    if (outlineDiskOffsetCache.has(r)) return outlineDiskOffsetCache.get(r);
    const offsets = [];
    const r2 = r * r;
    for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
      const d2 = x * x + y * y;
      if (d2 <= r2) offsets.push({ x, y, d2 });
    }
    outlineDiskOffsetCache.set(r, offsets);
    return offsets;
  }

  function buildPatternOutlineMask(patternMask, garmentMask, width, height, outlineWidth, clusterSeparatorMask = null) {
    const outline = new Uint8Array(patternMask.length);
    if (!outlineWidth) return outline;
    const boundaryPixels = []; // Expanding from actual motif boundaries is far cheaper than searching a radius around every garment pixel, especially at 7–14× animal scale.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (!patternMask[p]) continue;
        let isEdge = false;
        for (let oy = -1; oy <= 1 && !isEdge; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue;
            const nx = x + ox, ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) { isEdge = true; break; }
            const np = ny * width + nx;
            if (!patternMask[np] && garmentMask[np]) { isEdge = true; break; }
          }
        }
        if (isEdge) boundaryPixels.push(p);
      }
    }
    const totalRadius = Math.max(1, Math.round(Number(outlineWidth || 0) * 5));
    const inwardRadius = Math.floor(totalRadius / 2); // Used to move half of the old outward width onto the motif itself.
    const outwardRadius = totalRadius - inwardRadius; // Keeps the remaining half outside the motif.
    const maxRadius = Math.max(inwardRadius, outwardRadius);
    const offsets = outlineDiskOffsets(maxRadius);
    const inward2 = inwardRadius * inwardRadius, outward2 = outwardRadius * outwardRadius;
    for (const boundaryPixel of boundaryPixels) {
      const bx = boundaryPixel % width, by = (boundaryPixel / width) | 0;
      for (const offset of offsets) {
        const x = bx + offset.x, y = by + offset.y;
        if (x < 0 || y < 0 || x >= width || y >= height) continue;
        const p = y * width + x;
        if (!garmentMask[p]) continue;
        if (patternMask[p]) {
          if (offset.d2 <= inward2) outline[p] = 1;
        } else if (!clusterSeparatorMask?.[p] && offset.d2 <= outward2) {
          outline[p] = 1;
        }
      }
    }
    return outline;
  }

  const CELL_OFFSET_STEP = 5; // Tiny diagonal px shift between separate cells (regions enclosed by transparency or the near-black outline) within one sprite/layer image, so the same pattern doesn't look like one continuous print spanning a seam.
  const CELL_OFFSET_CYCLE = 4; // Keeps the offset bounded/subtle no matter how many disconnected cells a sprite has — cycles back to 0 rather than drifting further with every extra cell.
  const CELL_OFFSET_PAD = CELL_OFFSET_STEP * (CELL_OFFSET_CYCLE - 1);

  function exactDirectMaskPass(active) {
    return Array.isArray(active) && active.length === 1 && active[0]?.pattern?.directMask === true; // Exact trim pass is intentionally separate from generic motif transforms.
  }

  function patternWorkPad(directMaskPass) {
    return directMaskPass ? 0 : CELL_OFFSET_PAD; // Direct sprite-space masks must never be resized by generic motif padding.
  }

  function patternGarmentPixelEligible(alpha, maxChannel, directMaskPass) {
    return Number(alpha) > 8 && (directMaskPass || Number(maxChannel) > 28); // Manual direct masks honor every opaque source pixel; woven motifs still preserve near-black authored outlines.
  }

  function directTrimOutlineSurfacePixelEligible(alpha, maxChannel) {
    return Number(alpha) >= 128 && Number(maxChannel) > 28; // Trim's generated black border only lives on solid non-near-black cloth.
  }

  function directTrimAuthoredOutlinePixel(alpha, maxChannel) {
    return Number(alpha) > 8 && (Number(alpha) < 128 || Number(maxChannel) <= 28); // Existing dark line art and anti-aliased fringe count as the authored garment outline that trim must not duplicate.
  }

  function suppressGeneratedOutlineAgainstAuthoredOutline(outlineMask, authoredOutlineMask, width, height) {
    if (!outlineMask || !authoredOutlineMask) return outlineMask;
    const filtered = new Uint8Array(outlineMask);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const p = y * width + x;
      if (!filtered[p]) continue;
      let touchesAuthoredOutline = !!authoredOutlineMask[p];
      for (let oy = -1; oy <= 1 && !touchesAuthoredOutline; oy++) for (let ox = -1; ox <= 1; ox++) {
        if (!ox && !oy) continue;
        const nx = x + ox, ny = y + oy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        if (authoredOutlineMask[ny * width + nx]) { touchesAuthoredOutline = true; break; }
      }
      if (touchesAuthoredOutline) filtered[p] = 0; // Never place a generated trim border directly against the sprite's own border; one black line is enough.
    }
    return filtered;
  }

  function patternCellOffset(cellLabel, directMaskPass) {
    return directMaskPass ? 0 : (Math.max(0, Number(cellLabel) || 0) % CELL_OFFSET_CYCLE) * CELL_OFFSET_STEP; // Exact masks never receive decorative per-cell phase shifts.
  }

  // Finds each disconnected "cell" of a garment mask — a region enclosed by
  // transparency or by the near-black authored outline, both of which are
  // already excluded from garmentMask and so act as a flood-fill barrier for
  // free. Used to give the same pattern a slightly different print offset
  // per cell instead of tiling as one continuous surface across what's
  // visually two separate cloth pieces baked into a single sprite.
  function labelPatternCells(mask, width, height) {
    const labels = new Int32Array(mask.length).fill(-1);
    let cellCount = 0;
    const stack = [];
    for (let start = 0; start < mask.length; start++) {
      if (!mask[start] || labels[start] !== -1) continue;
      const label = cellCount++;
      labels[start] = label;
      stack.push(start);
      while (stack.length) {
        const p = stack.pop();
        const x = p % width, y = (p / width) | 0;
        if (x > 0 && mask[p - 1] && labels[p - 1] === -1) { labels[p - 1] = label; stack.push(p - 1); }
        if (x < width - 1 && mask[p + 1] && labels[p + 1] === -1) { labels[p + 1] = label; stack.push(p + 1); }
        if (y > 0 && mask[p - width] && labels[p - width] === -1) { labels[p - width] = label; stack.push(p - width); }
        if (y < height - 1 && mask[p + width] && labels[p + width] === -1) { labels[p + width] = label; stack.push(p + width); }
      }
    }
    return { labels, cellCount };
  }

  // Applies the signed "Motif thinning / thickening" contour offset before
  // color fill and outline generation. Positive values erode inward; negative
  // values dilate outward but stay clipped to the valid garment surface.
  function adjustMaskThickness(mask, allowedMask, width, height, signedPx, clusterSeparatorMask = null) {
    const amount = Math.round(Number(signedPx) || 0);
    if (!amount) return mask;

    const boundary = new Uint8Array(mask.length);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (!mask[p]) continue;
        let isEdge = false;
        for (let oy = -1; oy <= 1 && !isEdge; oy++) {
          for (let ox = -1; ox <= 1; ox++) {
            if (!ox && !oy) continue;
            const nx = x + ox, ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height || !mask[ny * width + nx]) { isEdge = true; break; }
          }
        }
        if (isEdge) boundary[p] = 1;
      }
    }

    if (amount > 0) {
      const thinned = new Uint8Array(mask.length); // Used when the signed authoring slider is positive: removes exactly the requested nearest edge layers.
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const p = y * width + x;
          if (!mask[p]) continue;
          let nearBoundary = false;
          for (let oy = -amount; oy <= amount && !nearBoundary; oy++) {
            for (let ox = -amount; ox <= amount; ox++) {
              if (Math.hypot(ox, oy) >= amount - 0.01) continue;
              const nx = x + ox, ny = y + oy;
              if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
              if (boundary[ny * width + nx]) { nearBoundary = true; break; }
            }
          }
          if (!nearBoundary) thinned[p] = 1;
        }
      }
      return thinned;
    }

    const radius = Math.abs(amount);
    const thickened = new Uint8Array(mask); // Used when the signed authoring slider is negative: grows into nearby valid surface pixels without crossing the garment/metal silhouette.
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const p = y * width + x;
        if (mask[p] || !allowedMask[p] || clusterSeparatorMask?.[p]) continue; // Never let outward thickening fill the per-instance moat between separate source ink islands.
        let nearBoundary = false;
        for (let oy = -radius; oy <= radius && !nearBoundary; oy++) {
          for (let ox = -radius; ox <= radius; ox++) {
            if (Math.hypot(ox, oy) > radius + 0.01) continue;
            const nx = x + ox, ny = y + oy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            if (boundary[ny * width + nx]) { nearBoundary = true; break; }
          }
        }
        if (nearBoundary) thickened[p] = 1;
      }
    }
    return thickened;
  }

  const ANIMAL_PATTERN_OUTLINE_REFERENCE_WIDTH = 6; // Grehlr's current authored line weight; used below as the visual baseline for animal surface paint.
  const ANIMAL_PATTERN_OUTLINE_REFERENCE_SHORT_SIDE = 2250; // Grehlr's 3000x2250 source-art short side; used to convert the baseline into a resolution-relative width.
  const ANIMAL_PATTERN_OUTLINE_PER_SHORT_SIDE_PX = ANIMAL_PATTERN_OUTLINE_REFERENCE_WIDTH / ANIMAL_PATTERN_OUTLINE_REFERENCE_SHORT_SIDE; // Shared ratio used by every animal sprite resolution.

  // Pattern transforms alter motif geometry only. Clothing keeps its caller-
  // supplied raster-space width, while animal surface paint scales its black
  // outline from the source image's short side so differently sized species
  // retain the same apparent line weight. Motif scaling does not affect it.
  function scaledOutlineWidth(defaultWidth, _rawPattern, debugLabel = 'woven-motif', sourceWidth = 0, sourceHeight = 0) {
    const baseWidth = Math.max(1, finite(defaultWidth, 1)); // Used unchanged by clothing and as the non-animal fallback.
    if (debugLabel !== 'animal-surface-pattern') {
      let width = baseWidth * clamp(finite(_rawPattern?.renderRasterScale,1),.001,1); // Downsample the atlas border along with its motif geometry.
      // Opt-in raw-size math (the same idea animals use): a piece whose sprite is larger than the standard garment sprite keeps the same apparent line
      // weight, e.g. 500px pants beside 173px-short-side body clothing. Callers set outlineReferenceShortSide to that standard short side.
      const referenceShortSide = finite(_rawPattern?.outlineReferenceShortSide, 0);
      const shortSide = Math.min(Math.max(0, finite(sourceWidth, 0)), Math.max(0, finite(sourceHeight, 0)));
      if (referenceShortSide > 0 && shortSide > 0) width *= shortSide / referenceShortSide;
      // Body-scale pre-compensation (usageStretchX/Y) shrinks the motif before the rig stretches it back; the outline follows by the same mean.
      width *= Math.sqrt(clamp(finite(_rawPattern?.usageStretchX, 1), .1, 10) * clamp(finite(_rawPattern?.usageStretchY, 1), .1, 10));
      return width;
    }
    const widthPx = Math.max(0, finite(sourceWidth, 0)); // Used with sourceHeight to resolve the source raster's short side.
    const heightPx = Math.max(0, finite(sourceHeight, 0)); // Used with sourceWidth to resolve the source raster's short side.
    const shortSidePx = widthPx > 0 && heightPx > 0 ? Math.min(widthPx, heightPx) : 0; // Drives animal line weight independently of motif scale.
    return shortSidePx > 0
      ? shortSidePx * ANIMAL_PATTERN_OUTLINE_PER_SHORT_SIDE_PX
      : ANIMAL_PATTERN_OUTLINE_REFERENCE_WIDTH;
  }

  // A per-item "Custom" pattern's motif may live in MotifStore instead of
  // being embedded directly (see pattern-authoring.js's offloadMotif) —
  // resolve it back to a full motifDataUrl before handing the pattern to
  // the editor to redraw, since pattern-authoring.js itself stays agnostic
  // of any storage scheme beyond motifDataUrl. A no-op for a pattern that
  // already has one (or is null).
  async function resolvedForEditing(pattern) {
    if (!pattern || pattern.motifDataUrl || !pattern.customMotifId) return pattern;
    const motifDataUrl = await window.MotifStore?.loadMotif?.(pattern.customMotifId);
    return motifDataUrl ? { ...pattern, motifDataUrl } : pattern;
  }

  function fuseSampledPatternMasks(masks, separators, primaryCount) {
    const combinedMask = new Uint8Array(masks[0] || []); // Primary color-fill mask; same-layer additions fuse by union before any outlines are grown.
    let combinedSeparator = separators[0] ? new Uint8Array(separators[0]) : null; // Internal motif separation is suppressed where another fused motif overlaps it.
    for (let index = 1; index < primaryCount; index++) {
      const next = masks[index], separator = separators[index];
      if (!next) continue;
      const previous = new Uint8Array(combinedMask); // Only used to remove separators crossing an already-painted motif.
      for (let p = 0; p < combinedMask.length; p++) if (next[p]) combinedMask[p] = 1;
      if (combinedSeparator || separator) {
        const nextSeparator = new Uint8Array(combinedMask.length); // Internal marks never create seams between two intersecting primary motifs.
        for (let p = 0; p < combinedMask.length; p++) {
          if ((combinedSeparator?.[p] && !next[p]) || (separator?.[p] && !previous[p])) nextSeparator[p] = 1;
        }
        combinedSeparator = nextSeparator;
      }
    }
    return { combinedMask, combinedSeparator };
  }

  function patternStackRenderKey(imageOrCanvas, renderable, colorHex, cachePrefix, options, requestedFusedCount, debugLabel = 'woven-motif') {
    const width = imageOrCanvas?.naturalWidth || imageOrCanvas?.width || 1; // Separate frame sizes in the baked raster identity.
    const height = imageOrCanvas?.naturalHeight || imageOrCanvas?.height || 1;
    return `${cachePrefix}|${width}x${height}|${colorHex}|${debugLabel}|${compactPatternCacheKey(JSON.stringify(renderable))}`
      + (options.inkOnly ? ':ink' : '')
      + (options.continuousSurface === true ? ':continuous' : '')
      + (options.cellShiftX ? `:cellx${options.cellShiftX}` : '')
      + (options.engraving ? ':engraved' : '')
      + `:fused:${requestedFusedCount}`; // One hash covers every motif; outline mode also prevents cross-workflow cache poisoning.
  }

  async function applyPatternStackToTintedImage(imageOrCanvas, rawPatterns, colorHex, cachePrefix = '', shadingSource = null, debugLabel = 'woven-motif', options = {}) {
    if (!imageOrCanvas || options.cache === false) return composePatternStackToTintedImage(imageOrCanvas, rawPatterns, colorHex, cachePrefix, shadingSource, debugLabel, options);
    const fusedCount = Math.max(1, Math.min(6, Math.floor(Number(options.fusedPrimaryCount) || 1))); // Preserves the actual raster compositor's primary/overpass boundary.
    const patterns = normalizePatternStack(rawPatterns, fusedCount > 1 ? fusedCount + 1 : 2);
    const renderableSlots = patterns.flatMap((pattern, sourceIndex) =>
      pattern?.motifDataUrl || pattern?.motifUrl || pattern?.customMotifId ? [{ pattern, sourceIndex }] : []
    ); // Preserve original slot indices so a missing fused motif cannot silently become the overpass, or vice versa.
    const renderable = renderableSlots.map(entry => entry.pattern); // Source image resolution still uses ordinary pattern objects.
    if (!renderable.length) return imageOrCanvas;
    if (fusedCount > 1 && renderableSlots.filter(entry => entry.sourceIndex < fusedCount).length !== fusedCount) {
      throw new Error('Missing motif image in fused animal pattern group'); // Better than showing an incomplete coat as a successful bake.
    }
    const key = patternStackRenderKey(imageOrCanvas, renderableSlots, colorHex, cachePrefix, options, fusedCount, debugLabel); // Same key for cache, concurrent bake, and final canvas.
    const cached = cachedPatternedCanvas(key);
    if (cached) return cached;
    const pending = pendingPatternStackCanvases.get(key);
    if (pending) {
      patternStackJoinCount++;
      pending.addPriority(options.pixelPriority ?? 0); // Joining urgent consumer inherits existing work and pending motif requests.
      return pending.task;
    }
    const priorities = new Set(); // Live sources stay out of the cache key and expire with the bake.
    const listeners = new Set(); // Pending motif loads subscribe to the bake's priority changes.
    const subscriptions = []; // Release upstream priority listeners as soon as the bake settles.
    const pixelPriority = () => {
      let rank = 0;
      for (const source of priorities) {
        const value = typeof source === 'function' ? source() : source;
        if (value === 3) return 3;
        if (value === 2) rank = 2;
      }
      return rank;
    };
    const notify = () => {
      if (pixelPriority() === 0) return;
      for (const listener of listeners) { try { listener(); } catch (_) { /* Fetch hints are advisory. */ } }
    };
    pixelPriority.onPromote = listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    };
    const addPriority = source => {
      if (priorities.has(source)) return;
      priorities.add(source);
      if (typeof source?.onPromote === 'function') subscriptions.push(source.onPromote(notify));
      notify();
    };
    addPriority(options.pixelPriority ?? 0);
    const task = composePatternStackToTintedImage(imageOrCanvas, rawPatterns, colorHex, cachePrefix, shadingSource, debugLabel, { ...options, pixelPriority });
    const entry = { task, addPriority };
    pendingPatternStackCanvases.set(key, entry);
    try { return await task; }
    finally {
      if (pendingPatternStackCanvases.get(key) === entry) pendingPatternStackCanvases.delete(key);
      for (const unsubscribe of subscriptions) unsubscribe?.();
      listeners.clear();
    }
  }

  async function composePatternStackToTintedImage(imageOrCanvas, rawPatterns, colorHex, cachePrefix = '', shadingSource = null, debugLabel = 'woven-motif', options = {}) {
    const bakeEpoch = patternedCanvasEpoch; // Captured before async image decoding to protect cache invalidation.
    const requestedFusedCount = Math.max(1, Math.min(6, Math.floor(Number(options.fusedPrimaryCount) || 1))); // Only animal painting opts into six fused primary masks; clothes retain the existing two-slot behavior.
    const maxEntries = requestedFusedCount > 1 ? requestedFusedCount + 1 : 2;
    const patterns = normalizePatternStack(rawPatterns, maxEntries);
    if (!imageOrCanvas || !patterns.length) return imageOrCanvas;
    const renderableSlots = patterns.flatMap((pattern, sourceIndex) =>
      pattern?.motifDataUrl || pattern?.motifUrl || pattern?.customMotifId ? [{ pattern, sourceIndex }] : []
    ); // Preserve original slot indices so a missing fused motif cannot silently become the overpass, or vice versa.
    const renderable = renderableSlots.map(entry => entry.pattern); // Source image resolution still uses ordinary pattern objects.
    if (!renderable.length) return imageOrCanvas;
    if (requestedFusedCount > 1 && renderableSlots.filter(entry => entry.sourceIndex < requestedFusedCount).length !== requestedFusedCount) {
      throw new Error('Missing motif image in fused animal pattern group'); // Better than showing an incomplete coat as a successful bake.
    }
    const width = imageOrCanvas.naturalWidth || imageOrCanvas.width || 1, height = imageOrCanvas.naturalHeight || imageOrCanvas.height || 1;
    const key = patternStackRenderKey(imageOrCanvas, renderableSlots, colorHex, cachePrefix, options, requestedFusedCount, debugLabel); // A short stable signature avoids retaining large motif PNG strings.
    if (options.cache !== false) {
      const cached = cachedPatternedCanvas(key);
      if (cached) return cached;
    }

    const motifUrls = await Promise.all(renderable.map(async pattern =>
      pattern.motifDataUrl || pattern.motifUrl || await window.MotifStore?.loadMotif?.(pattern.customMotifId)
    )); // Used by primary + optional overpass without changing either reusable pattern definition.
    const loaded = await Promise.all(motifUrls.map(url => url ? loadImageUrl(url, options.pixelPriority) : Promise.resolve(null)));
    const active = renderableSlots.map((entry, index) => ({ ...entry, motif: loaded[index] })).filter(entry => !!entry.motif).slice(0, maxEntries); // Original sourceIndex is retained through loading and filtering.
    if (!active.length) return imageOrCanvas;
    const overpassIndex = active.findIndex((entry, index) => index > 0 && entry.sourceIndex >= requestedFusedCount); // Normal slot 2 still creates a clearance; same-ink additions never do.
    const fusedCount = overpassIndex >= 0 ? overpassIndex : active.length; // Number of masks unioned under one perimeter.

    const directMaskPass = exactDirectMaskPass(active); // Exact garment trim masks must bypass every generic repeating-pattern translation/scaling seam.
    const cellShiftX = directMaskPass ? 0 : Math.max(0, Math.round(Number(options.cellShiftX) || 0)); // Opt-in: cells shift sideways by this step instead of the small diagonal one.
    const engraving = options.engraving?.cellMask?.length === width * height && options.engraving?.massMask?.length === width * height && options.engraving?.outline?.length === width * height ? options.engraving : null; // Private masks from the preceding carving bake.
    const pad = patternWorkPad(directMaskPass) + cellShiftX * (CELL_OFFSET_CYCLE - 1) + (engraving && !directMaskPass ? CELL_OFFSET_STEP : 0); // Room for the widest sideways cell shift.
    const maskWidth = width + pad * 2, maskHeight = height + pad * 2;
    // Capture both source canvases synchronously, before any queue wait: callers
    // can edit their source while a bake is waiting. Defer the expensive RGBA
    // readbacks until this bake owns the raster slot, including worker failure.
    const out = Object.assign(document.createElement('canvas'), { width, height });
    const ctx = out.getContext('2d', { willReadFrequently: true });
    const measurePixelStep=(label,fn)=>window.PixelWorkYield?.measureMainStep?window.PixelWorkYield.measureMainStep(label,fn):fn();
    measurePixelStep('weaving base snapshot',()=>ctx.drawImage(imageOrCanvas, 0, 0, width, height));
    let shadeCanvas=null;
    if(shadingSource){
      try{
        shadeCanvas=Object.assign(document.createElement('canvas'),{width,height});
        const shadeCtx=shadeCanvas.getContext('2d');
        measurePixelStep('weaving shade snapshot',()=>shadeCtx.drawImage(shadingSource,0,0,width,height));
      }catch(_){shadeCanvas=null;}
    }
    const sharedPixelWork=window.PixelWorkYield;
    const pixelPriority=options.pixelPriority??0; // Dynamic scheduling only; never part of the generated texture identity.
    const shadeConfig=window.ColorFill?.shadeFillConfig?.(); // Snapshot dye settings before waiting for the raster slot.
    const compose=async(grantedPriority=pixelPriority)=>{
      const pixelWork=sharedPixelWork&&grantedPriority?{
        ...sharedPixelWork,
        maybeYield:()=>sharedPixelWork.maybeYield?.(grantedPriority),
        processPixels:(kind,data,args,fallback,workerOptions)=>sharedPixelWork.processPixels(kind,data,args,fallback,{...workerOptions,priority:grantedPriority}),
      }:sharedPixelWork;
      const yieldPixelWork=pixelWork?.maybeYield;
      await yieldPixelWork?.();
      const readSnapshot=async(canvas,context,label)=>{ // The private snapshot remains available for an exact local fallback.
        const fallback=()=>measurePixelStep(label,()=>context.getImageData(0,0,width,height));
        return sharedPixelWork?.readCanvasPixels?sharedPixelWork.readCanvasPixels(canvas,fallback,{priority:grantedPriority}):fallback();
      };
      const base=await readSnapshot(out,ctx,'weaving base readback');
      let shadeSourceData=base.data;
      if(shadeCanvas){
        await yieldPixelWork?.();
        try{shadeSourceData=(await readSnapshot(shadeCanvas,shadeCanvas.getContext('2d'),'weaving shade readback')).data;}
        catch(_){shadeSourceData=base.data;}
        shadeCanvas=null; // Release the private snapshot once its pixels have been extracted.
      }
      // The steps below are pure pixel math on private buffers; between them,
      // give the browser a frame if this job has hogged the main thread (see
      // pixel-work-yield.js). Output pixels are unchanged.
      // Build each temporary motif only when sampling it below. Keeping six 4-channel
      // canvases alive at once would waste tens of MiB on large animal sprites.
      // The primary pattern may carry its own ink colour too (procedural mask glyphs paint every pattern in its own hue); otherwise it
      // uses the item's pattern dye as before. The overpass is compared against the primary's actual ink.
      const primaryInkHex = /^#[0-9a-f]{6}$/i.test(String(active[0].pattern.inkColorHex || '')) ? active[0].pattern.inkColorHex : colorHex;
      const overpassInkHex = overpassIndex >= 0 && /^#[0-9a-f]{6}$/i.test(String(active[overpassIndex].pattern.inkColorHex || ''))
        && String(active[overpassIndex].pattern.inkColorHex).toLowerCase() !== String(primaryInkHex).toLowerCase()
        ? active[overpassIndex].pattern.inkColorHex : null; // Same-color overpasses take the old single-pass fast path. // Optional per-instance slot-2 dye, shared across weaving, animal paint and furniture; older stacks retain one ink.
      const recipe = {width,height,pad,maskWidth,directMaskPass,fusedCount,overpassIndex,
        anchored:active.map(({pattern})=>pattern.garmentFixed===true && pattern.tiling===false),
        continuousSurface:options.continuousSurface===true,inkOnly:!!options.inkOnly,cellShiftX,
        primaryRgb:hexRgb(primaryInkHex),overpassRgb:overpassInkHex?hexRgb(overpassInkHex):null,
        outlineWidth:scaledOutlineWidth(PATTERN_OUTLINE_WIDTH,active[0]?.pattern,debugLabel,width,height),
        clearanceWidth:overpassIndex>=0?scaledOutlineWidth(PATTERN_OUTLINE_WIDTH,active[overpassIndex]?.pattern,debugLabel,width,height)*overpassClearanceMultiplier(active[overpassIndex]?.pattern):0,
        debugLabel,config:shadeConfig,
        engraving,
        shadeSourceData:shadeSourceData===base.data?null:shadeSourceData}; // Only cloneable raster data and scalar settings cross the worker boundary.
      const readMask=async index=>{
        const {pattern,motif}=active[index];
        const canvas=await buildPatternMaskAsync(maskWidth,maskHeight,pattern,motif,pixelWork);
        const alpha=await readWeavingAlpha(canvas,maskWidth,maskHeight,yieldPixelWork);
        const separator=canvas.__motifClusterSeparatorCanvas;
        return {alpha,separator:separator?await readWeavingAlpha(separator,maskWidth,maskHeight,yieldPixelWork):null};
      };
      // Only amortize worker handoff for substantial sprites. Standalone tools and small
      // icons retain streaming main-thread composition, including custom ColorFill fixtures.
      if (base.data.length>=WEAVING_WORKER_MIN_BYTES && pixelWork?.canUseWorker?.() &&
          (recipe.inkOnly || typeof window.ColorFill?.shadeFillPixels==='function')) {
        {
          const masks=[]; // One raster job at a time bounds pending mask memory.
          for(let index=0;index<active.length;index++){
            await yieldPixelWork?.();
            masks.push(await readMask(index));
          }
          const args={...recipe,masks};
          await pixelWork.processPixels('weaving-compose',base.data,args,
            ()=>composeWeavingPixels(base.data,args,null,yieldPixelWork),{
              waitForWorker:true,
              // Transfer private mask/source copies in slices, not one large structured clone.
              prepareArgs:async copy=>{
                const masks=[];
                for(const m of args.masks)masks.push({alpha:await copy(m.alpha),separator:m.separator?await copy(m.separator):null});
                const carved = args.engraving; // Transfer worker-owned copies; later trim passes still use the same masks.
                return {...args,masks,engraving:carved?{...carved,cellMask:await copy(carved.cellMask),massMask:await copy(carved.massMask),outline:await copy(carved.outline)}:null,shadeSourceData:args.shadeSourceData?await copy(args.shadeSourceData):null};
              }
            });
        }
      } else {
        await composeWeavingPixels(base.data,recipe,readMask,yieldPixelWork);
      }
      await yieldPixelWork?.();
      measurePixelStep('weaving composite upload',()=>ctx.putImageData(base, 0, 0));
      if (options.cache !== false) rememberPatternedCanvas(key, out, bakeEpoch);
      return out;
    };
    // Serialize the complete expensive path, not merely the final worker call.
    // Standalone and tiny icons remain immediate to avoid needless queue latency.
    if(!sharedPixelWork||width*height*4<WEAVING_WORKER_MIN_BYTES)return compose();
    return queueWeavingRaster(compose,pixelPriority);
  }

  const WEAVING_WORKER_MIN_BYTES = 128*1024; // Transfer overhead dominates tiny icon jobs.
  const weavingRasterQueue=[]; // Still one raster at a time; pending initial-pet paint can overtake ordinary clothes.
  let weavingRasterActive=false, weavingRasterStreak=0;
  let runningRaster=null, rasterPromotions=0; // Only the current serial owner inherits waiting pet priority.
  const weavingPriority=job=>typeof job.priority==='function'?job.priority():job.priority;
  function notifyRasterPriority(){
    if(!runningRaster)return;
    let rank=weavingPriority(runningRaster.job)||0;
    for(const job of weavingRasterQueue){rank=Math.max(rank,weavingPriority(job)||0);if(rank===3)break;}
    if(rank<=runningRaster.rank)return;
    runningRaster.rank=rank;rasterPromotions++;
    for(const listener of runningRaster.listeners){try{listener();}catch(_){}}
  }
  function queueWeavingRaster(compose,priority){
    return new Promise((resolve,reject)=>{
      const job={compose,priority,resolve,reject,unsubscribe:null};
      weavingRasterQueue.push(job);
      job.unsubscribe=priority?.onPromote?.(notifyRasterPriority);
      notifyRasterPriority();
      if(!weavingRasterActive){weavingRasterActive=true;Promise.resolve().then(drainWeavingRaster);}
    });
  }
  async function drainWeavingRaster(){
    try{
      while(weavingRasterQueue.length){
        let pick=0;
        for(let i=1;i<weavingRasterQueue.length;i++)if(weavingPriority(weavingRasterQueue[i])>weavingPriority(weavingRasterQueue[pick]))pick=i;
        const fairness=weavingRasterStreak>=4;
        if(fairness){const lower=weavingRasterQueue.findIndex(job=>weavingPriority(job)<weavingPriority(weavingRasterQueue[pick]));if(lower>=0)pick=lower;}
        const job=weavingRasterQueue.splice(pick,1)[0];
        weavingRasterStreak=weavingPriority(job)>0&&!fairness?weavingRasterStreak+1:0;
        const owner={job,rank:weavingPriority(job)||0,listeners:new Set()};
        runningRaster=owner;
        const grantedPriority=()=>Math.max(owner.rank,weavingPriority(job)||0);
        grantedPriority.onPromote=listener=>{owner.listeners.add(listener);return()=>owner.listeners.delete(listener);};
        notifyRasterPriority();
        try{job.resolve(await job.compose(grantedPriority));}catch(error){job.reject(error);}
        finally{job.unsubscribe?.();owner.listeners.clear();runningRaster=null;}
      }
    }finally{weavingRasterActive=false;}
  }
  async function readWeavingAlpha(canvas,width,height,yieldPixelWork) {
    await yieldPixelWork?.();
    const read=()=>canvas.getContext('2d').getImageData(0,0,width,height).data;
    const rgba=window.PixelWorkYield?.measureMainStep?window.PixelWorkYield.measureMainStep('weaving mask readback',read):read();
    const flags=new Uint8Array(width*height); // Only alpha eligibility is needed; omit RGB from handoff.
    const chunk=65536; // Limit the main-thread alpha extraction loop per budget check.
    for(let from=0;from<flags.length;from+=chunk){
      const end=Math.min(flags.length,from+chunk);
      for(let p=from;p<end;p++)flags[p]=rgba[p*4+3]>16?1:0;
      await yieldPixelWork?.();
    }
    return flags;
  }

  // Shared by the existing pixel worker and standalone/local fallback. No DOM or canvas.
  async function composeWeavingPixels(data,recipe,readMask=null,yieldPixelWork=null) {
    const {width,height,pad,maskWidth,directMaskPass,fusedCount,overpassIndex,anchored,continuousSurface,
      inkOnly,primaryRgb,overpassRgb,outlineWidth,clearanceWidth,debugLabel,config,masks,cellShiftX,engraving}=recipe;
    const [r,g,b]=primaryRgb; // Both paths use the same authored ink values.
    // With no separate source, the overpass pass would otherwise read the primary ink as its "authored" shading.
    const shadeSourceData=recipe.shadeSourceData || (overpassRgb && overpassIndex >= 0 ? new Uint8ClampedArray(data) : data);
    const directShadeFill = window.ColorFill?.shadeFillPixels;
    const pixelCount = width * height;
    const garmentMask = new Uint8Array(pixelCount); // Reusable patterns avoid authored dark outlines; exact direct masks instead honor every opaque garment pixel selected by manual authoring.
    const directOutlineSurfaceMask = directMaskPass ? new Uint8Array(pixelCount) : null; // Direct trim color may cover any opaque pixel, but its generated black separator must not duplicate existing dark sprite outlines.
    const directAuthoredOutlineMask = directMaskPass ? new Uint8Array(pixelCount) : null; // Existing near-black/anti-aliased sprite border suppresses any adjacent generated trim border.
    for (let p = 0, i = 0; i < data.length; i += 4, p++) {
      const maxChannel = Math.max(shadeSourceData[i], shadeSourceData[i + 1], shadeSourceData[i + 2]);
      const carvedOutline = engraving?.outline[p]; // A weave can shade the dark cut but never paints over its black border.
      if (!carvedOutline && (engraving && !directMaskPass ? engraving.cellMask[p] : patternGarmentPixelEligible(shadeSourceData[i + 3], maxChannel, directMaskPass))) garmentMask[p] = 1;
      const originalMax = engraving ? (engraving.cellMask[p] ? 255 : 0) : maxChannel; // Darkened cut interiors are not authored ink.
      if (!carvedOutline && directOutlineSurfaceMask && directTrimOutlineSurfacePixelEligible(shadeSourceData[i + 3], originalMax)) directOutlineSurfaceMask[p] = 1;
      if (directAuthoredOutlineMask && (carvedOutline || directTrimAuthoredOutlinePixel(shadeSourceData[i + 3], originalMax))) directAuthoredOutlineMask[p] = 1;
    }

    const { labels: cellLabels } = labelPatternCells(engraving && !directMaskPass ? engraving.cellMask : garmentMask, width, height); // Carved borders don't reassign unrelated original cells.
    await yieldPixelWork?.();
    const sampledMasks = []; // Used below to apply the Celtic-knot-style overpass before any visible black outline is generated.
    const sampledSeparators = [];
    for (let patternIndex = 0; patternIndex < anchored.length; patternIndex++) {
      await yieldPixelWork?.();
      const { alpha:paddedMaskData, separator:paddedSeparatorData } = masks ? masks[patternIndex] : await readMask(patternIndex);
      const mask = new Uint8Array(pixelCount);
      const separator = paddedSeparatorData ? new Uint8Array(pixelCount) : null;
      for (let p = 0; p < pixelCount; p++) {
        if (!garmentMask[p]) continue;
        const x = p % width, y = (p / width) | 0;
        const off = patternCellOffset(cellLabels[p], directMaskPass || anchored[patternIndex] || continuousSurface); // Animal body and beard share the same atlas origin rather than independent fur-island shifts.
        const cutOffset = !directMaskPass && engraving?.massMask[p] ? CELL_OFFSET_STEP : 0; // Displace the motif inside the cut by the existing cell-offset step on both axes.
        const mx = x + pad - (cellShiftX ? off / CELL_OFFSET_STEP * cellShiftX : off) - cutOffset, my = y + pad - (cellShiftX ? 0 : off) - cutOffset; // Direct masks sample the exact authored (x,y); only reusable motifs receive per-cell visual variation.
        const mi = my * maskWidth + mx;
        if (paddedMaskData[mi]) mask[p] = 1;
        if (separator && paddedSeparatorData[mi]) separator[p] = 1;
      }
      sampledMasks.push(mask);
      sampledSeparators.push(separator);
      await yieldPixelWork?.();
    }

    const fused = fuseSampledPatternMasks(sampledMasks, sampledSeparators, fusedCount); // Union happens BEFORE outlining; overlaps cannot leave outlines inside the common shape.
    const combinedMask = fused.combinedMask;
    let combinedSeparator = fused.combinedSeparator;
    if (overpassIndex >= 0) {
      const overpassMask = sampledMasks[overpassIndex]; // Only the distinct overpass punches clearance through the fused primary shape.
      const clearanceMask = buildPatternOutlineMask(
        overpassMask,
        garmentMask,
        width,
        height,
        clearanceWidth, // Invisible clearance uses the authored 3×..12× multiple through the exact same raster-outline function as the visible border.
        sampledSeparators[overpassIndex],
      );
      await yieldPixelWork?.();
      for (let p = 0; p < pixelCount; p++) {
        if (clearanceMask[p] || overpassMask[p]) combinedMask[p] = 0; // Punch the under-strand before any black outline exists.
      }
      for (let p = 0; p < pixelCount; p++) if (overpassMask[p]) combinedMask[p] = 1; // Then place the over-strand itself back on top.
      const overSeparator = sampledSeparators[overpassIndex];
      if (combinedSeparator || overSeparator) {
        const nextSeparator = new Uint8Array(pixelCount);
        for (let p = 0; p < pixelCount; p++) {
          const underSeparator = combinedSeparator?.[p] && !clearanceMask[p];
          nextSeparator[p] = underSeparator || overSeparator?.[p] ? 1 : 0;
        }
        combinedSeparator = nextSeparator;
      }
    }

    if (inkOnly) {
      for (let p = 0; p < pixelCount; p++) {
        const i = p * 4; // Preserve canonical inversion, frame, thickness, island separation and overpass masks without a colored backing or exterior border.
        data[i] = data[i + 1] = data[i + 2] = 0;
        data[i + 3] = combinedMask[p] && !combinedSeparator?.[p] ? 255 : 0;
      }
      return;
    }

    if (typeof directShadeFill !== 'function') throw new Error('ColorFill unavailable during woven pattern composition');
    await yieldPixelWork?.();
    // Per-pixel flag arrays rather than predicates: ColorFill's mask fast path picks the same
    // pixels without a closure call per pixel, which kept this one step a long task on big sprites.
    const shadeReference = directMaskPass ? engraving?.shadeReferences?.direct : engraving?.shadeReferences?.woven; // Retain the undamaged garment's original dye normalization.
    const overpassStrand = overpassRgb && overpassIndex >= 0 ? sampledMasks[overpassIndex] : null;
    const primaryApply = new Uint8Array(pixelCount);
    for (let p = 0; p < pixelCount; p++) primaryApply[p] = garmentMask[p] && combinedMask[p] && !(overpassStrand && overpassStrand[p]) ? 1 : 0;
    directShadeFill(data, [r, g, b], {
      sourceData: shadeSourceData,
      shadeReference,
      debugLabel, config,
      samplePredicate: i => !!garmentMask[i >> 2],
      sampleMask: garmentMask,
      applyMask: primaryApply,
    });
    if (overpassStrand) {
      // A second shade-fill pass uses the uncolored authored source, not the primary ink, so the
      // overpass retains its own dye/shading without bleeding into the under-strand or its clearance.
      await yieldPixelWork?.();
      const overpassApply = new Uint8Array(pixelCount);
      for (let p = 0; p < pixelCount; p++) overpassApply[p] = garmentMask[p] && overpassStrand[p] ? 1 : 0;
      directShadeFill(data, overpassRgb, {
        sourceData: shadeSourceData,
        shadeReference,
        debugLabel, config,
        samplePredicate: i => !!garmentMask[i >> 2],
        sampleMask: garmentMask,
        applyMask: overpassApply,
      });
    }

    await yieldPixelWork?.();
    const outlineGarmentMask = directOutlineSurfaceMask || garmentMask;
    let outlinePatternMask = combinedMask;
    if (directOutlineSurfaceMask) {
      outlinePatternMask = new Uint8Array(combinedMask.length);
      for (let p = 0; p < combinedMask.length; p++) if (combinedMask[p] && directOutlineSurfaceMask[p]) outlinePatternMask[p] = 1; // A manually painted dark source pixel may still receive trim color, but never becomes a seed for an extra generated black border.
    }
    let outlineMask = buildPatternOutlineMask(outlinePatternMask, outlineGarmentMask, width, height, outlineWidth, combinedSeparator);
    if (directAuthoredOutlineMask) outlineMask = suppressGeneratedOutlineAgainstAuthoredOutline(outlineMask, directAuthoredOutlineMask, width, height);
    for (let p = 0, i = 0; i < data.length; i += 4, p++) {
      if (!outlineMask[p]) continue;
      data[i] = 0; data[i + 1] = 0; data[i + 2] = 0;
    }

  }

  async function applyPatternToTintedImage(imageOrCanvas, pattern, colorHex, cachePrefix = '', shadingSource = null, debugLabel = 'woven-motif') {
    return applyPatternStackToTintedImage(imageOrCanvas, [pattern], colorHex, cachePrefix, shadingSource, debugLabel); // Existing single-pattern API remains binary/save compatible.
  }

  async function patternedCanvasForItem(item) {
    const id = baseCosmeticId(item);
    if (!id) return null;
    const { canvas } = await renderClothingLayers(id, {
      primaryHex: item?.colorA?.hex,
      secondaryHex: item?.colorB?.hex,
      patternHex: resolvePatternHex(item?.colorC),
      weaving: item?.weaving,
      furTrimColorName: item?.furTrimColorName || null,
      furHood: item?.furHood || null,
      carving: item?.carving || null,
      metalItem: window.MetalArmorSystem?.isMetalArmor?.(item) ? item : null,
    });
    return canvas;
  }

  function patternImageForTint(patternMap, baseTintResolver, onPatternPending, img, sourceKey, tint, pixelPriority = 0) {
    // Pixel-dye layers (the mask) extend their tint key with '|pixelDye|<glowOnly>|<rgb>'. The cloth/wood partition (glowOnly=false) is
    // patterned like any layer; the luminous partition (the eyes) is never patterned.
    const descriptor = patternMap?.get(normalizeAssetPath(String(sourceKey).replace(/\|pixelDye\|false\|[^|]*$/, '')));
    const patterns = descriptor ? dyeRoutedPatterns(descriptor.weaving, weavingPatternsForRole(descriptor.weaving, naturalHoodWeavingRole(descriptor.role, descriptor.furHood))) : []; // Runtime portrait uses the same cross-dye ink precedence as icons and loom.
    const furApi = window.FurHoodLeatherworking;
    const naturalMarkings = furApi?.markingsFor?.(descriptor?.furHood, descriptor?.role) || []; // Independent animal genes retain independent inks under player weaving.
    const trimPattern = descriptor?.trimPattern && weavingHasOptionalTrim(descriptor.weaving) ? { ...descriptor.trimPattern, tiling: false } : null; // Repo trim geometry is fixed and is intentionally not a third reusable pattern slot.
    const naturalHex = (descriptor?.furTrimColorName && descriptor?.role === 'trim' ? furApi?.trimHexForName?.(descriptor.furTrimColorName) : null) || furApi?.colorForRole?.(descriptor?.furHood, descriptor?.role) || null; // Base/trim/part colors are resolved directly from the saved hide, including motif-free genes.
    const keyedAnimal = furApi?.recolorAnimalPart?.(img, descriptor?.furHood, descriptor?.role) || null; // Grehlr keeps white unless coloredstripe and tints mint back from base.
    const carving = window.WoodEngraving && descriptor?.carving || null; // Wooden layer only; carve after dye but before weaving.
    if (!patterns.length && !trimPattern && !naturalMarkings.length && !naturalHex && !carving) return baseTintResolver(img, sourceKey, tint);
    portraitPatternStats.patternedTintCalls++;
    const swapPatternColors = !descriptor?.furHood && patterns.length > 0 && weavingSwapsPatternColorsForRole(descriptor.weaving, descriptor.role); // Trim alone never swaps the underlying cloth/pattern colors.
    const patternColorHex = descriptor?.furHood ? resolvePatternHex(descriptor.colorC)
      : patternInkHexForLayer(descriptor.weaving, descriptor.role, descriptor.paletteKey, resolvePatternHex(descriptor.colorA), resolvePatternHex(descriptor.colorB || descriptor.colorA), resolvePatternHex(descriptor.colorC)); // Match the loom renderer's A/B routing for every live portrait layer.
    const clothColorHex = portraitClothHex(descriptor); // Exact saved A/B dye becomes the motif color when this layer is swapped.
    const trimColorHex = trimColorHexForDescriptor(descriptor); // Fixed trim independently reuses A, B, or C after the ordinary weave pass.
    const appliedTint = swapPatternColors ? portraitTintForHex(tint, patternColorHex) : naturalHex ? portraitTintForHex(tint, naturalHex) : tint;
    const tinted = keyedAnimal || baseTintResolver(img, sourceKey, appliedTint); // Only the selective Grehlr part bypasses normal whole-layer portrait tint.
    const finishFur=art=>{const protectedArt=descriptor?.furHood?(furApi?.preserveProtectedColors?.(img,art,descriptor.furHood,descriptor.role)||art):art;return descriptor?.furHood?.veteran?(window.VeteranWildlife?.scarredCanvas(protectedArt,descriptor.furHood.veteran,descriptor.role)||protectedArt):protectedArt;}; // Same scar compositor for worn sprites and icons.
    if (!patterns.length && !trimPattern && !naturalMarkings.length && !carving) return finishFur(tinted);
    const tintKey = keyedAnimal ? `grehlr:${naturalHex || ''}:${furApi.patternColorFor?.(descriptor.furHood,'coloredstripe') || ''}`
      : appliedTint?.mode === 'shadeFill' ? `shade:${(appliedTint.rgb || []).join(',')}` : appliedTint?.mode === 'hueSatFill' ? `huesat:${appliedTint.hue}:${appliedTint.sat}` : 'none';
    const prefix = `runtime:${normalizeAssetPath(sourceKey)}:${tintKey}:swap${swapPatternColors ? 1 : 0}`;
    const colorHex = swapPatternColors ? clothColorHex : patternColorHex;
    const basePatternKey = patternStackCanvasKey(tinted, patterns, colorHex, prefix);
    const trimSlot = normalizeTrimDyeSlot(descriptor?.weaving?.trim?.dyeSlot);
    const scarKey = descriptor?.furHood?.veteran ? '|scar:' + descriptor.furHood.veteran.rank + ':' + descriptor.furHood.veteran.seed : ''; // Prevent differently scarred trophies from sharing a patterned canvas.
    const carveKey = carving ? '|carve:' + compactPatternCacheKey(window.WoodEngraving.cacheKey(carving)) : '';
    const fullKey = `${basePatternKey}|natural-markings:${compactPatternCacheKey(JSON.stringify(naturalMarkings))}${scarKey}${carveKey}` + (trimPattern
      ? `|garment-trim:${trimSlot}:${trimColorHex}:${compactPatternCacheKey(JSON.stringify(trimPattern))}`
      : ''); // Final-cache key includes both passes so trim-only and woven+trim sprites never alias plain woven output.
    const cached = cachedPatternedCanvas(fullKey);
    if (cached) {
      portraitPatternStats.cacheHits++;
      return cached;
    }
    portraitPatternStats.cacheMisses++;
    let pending = pendingPatternCanvasPromises.get(fullKey);
    if (!pending) {
      const rasterOptions = { pixelPriority, engraving: null }; // Shared pattern pass options; filled by the preceding carving bake if present.
      if (pixelPriority > 0) portraitPatternStats.foregroundBakes++;
      const pendingEpoch = patternedCanvasEpoch; // Woven garments obey the same appearance-reset epoch as animal surface paint.
      pending = (async () => {
        let decorated = tinted, shadingSource = img; // Carving first updates both color art and the separate undyed shade reference.
        if (carving) {
          const cut = await window.WoodEngraving.carveLayers(decorated, img, carving, { kind: 'clothing', includeShading: !!(patterns.length || naturalMarkings.length || trimPattern) });
          decorated = cut.canvas;
          shadingSource = cut.shadingSource;
          rasterOptions.engraving = cut.engraving;
        }
        const rasterPrefix = prefix + carveKey; // Intermediate weaves must not share caches across carvings.
        for (const mark of naturalMarkings) {
          decorated = await applyPatternStackToTintedImage(decorated, [mark.pattern], mark.colorHex, `${rasterPrefix}:fur:${mark.geneId}`, shadingSource, 'fur-hood-marking', rasterOptions); // Never writes the gene to weaving.layers.
        }
        if (patterns.length) decorated = await applyPatternStackToTintedImage(decorated, patterns, colorHex, rasterPrefix, shadingSource, 'woven-motif', rasterOptions);
        if (trimPattern) {
          decorated = await applyPatternStackToTintedImage(
            decorated,
            [trimPattern],
            trimColorHex,
            `${rasterPrefix}:garment-trim:${trimSlot}:${compactPatternCacheKey(JSON.stringify(normalizePatternStack(patterns)))}`,
            shadingSource,
            'clothing-trim',
            rasterOptions
          ); // Trim goes last so it overlaps reusable motifs and receives its own independent black outline.
        }
        if (descriptor?.furHood) decorated = finishFur(decorated); // Last pass protects the immutable source swatches even from optional motifs.
        rememberPatternedCanvas(fullKey, decorated, pendingEpoch); // Old in-flight garment work cannot repopulate a reset cache.
        return decorated;
      })()
        .catch(error => { lastError = String(error?.message || error); throw error; })
        .finally(() => { if (pendingPatternCanvasPromises.get(fullKey) === pending) pendingPatternCanvasPromises.delete(fullKey); }); // An old job cannot delete a newer generation's pending entry.
      pendingPatternCanvasPromises.set(fullKey, pending);
    }
    onPatternPending?.(pending);
    return finishFur(tinted);
  }

  function flushPortraitRenderGate() {
    if (portraitGateWriterActive || portraitGateReaders > 0) return;
    if (portraitGatePreferReaders && portraitGateReaderWaiters.length) {
      portraitGatePreferReaders = false;
      const readers = portraitGateReaderWaiters.splice(0); // Batch only readers that were already waiting after the previous woven writer.
      portraitGateReaders += readers.length;
      readers.forEach(resolve => resolve()); // Ordinary portrait work resumes concurrently before the next queued woven writer.
      return;
    }
    portraitGatePreferReaders = false;
    if (portraitGateWaitingWriters > 0 && portraitGateWriterWaiters.length) {
      const resolveWriter = portraitGateWriterWaiters.shift(); // Oldest woven render gets exclusive ownership next.
      portraitGateWaitingWriters--;
      portraitGateWriterActive = true;
      resolveWriter();
      return;
    }
    if (portraitGateReaderWaiters.length) {
      const readers = portraitGateReaderWaiters.splice(0);
      portraitGateReaders += readers.length;
      readers.forEach(resolve => resolve());
    }
  }

  async function acquirePortraitReadGate() {
    if (!portraitGateWriterActive && portraitGateWaitingWriters === 0) {
      portraitGateReaders++;
    } else {
      await new Promise(resolve => portraitGateReaderWaiters.push(resolve)); // Wait only while a woven portrait owns or is queued for the global compatibility map.
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      portraitGateReaders = Math.max(0, portraitGateReaders - 1);
      flushPortraitRenderGate();
    };
  }

  async function acquirePortraitWriteGate() {
    portraitGateWaitingWriters++;
    await new Promise(resolve => {
      portraitGateWriterWaiters.push(resolve);
      flushPortraitRenderGate();
    });
    let released = false;
    return () => {
      if (released) return;
      released = true;
      portraitGateWriterActive = false;
      portraitGatePreferReaders = portraitGateReaderWaiters.length > 0; // Prevent a convoy of woven NPC refreshes from starving ordinary/player portrait updates.
      flushPortraitRenderGate();
    };
  }

  async function renderProfileWithWovenPatterns(renderer, canvas, profile, options = {}) {
    if (typeof renderer !== 'function') return false;
    // Cold-start/self-healing seam: this helper is also the stable NpcAvatarPreview
    // adapter, so it may be the first woven call after returning-save gear is hydrated
    // or after another runtime module replaced one of the globals we originally wrapped.
    // Re-checking here is cheap and avoids relying on an equip/de-equip UI action to
    // accidentally repair the portrait pipeline later in the session.
    installPortraitHooks();
    if (options?.imageForTint?.__clothingWeavingPattern) return renderer(canvas, profile, options); // Nested work inside an already-exclusive woven render inherits the owning resolver and must not reacquire the gate.
    if (renderer.__clothingWeavingPattern) return renderer(canvas, profile, options); // The installed renderer wrapper will re-enter this helper with its unwrapped downstream renderer.

    const descriptors = profile?.bodyColors?.[CLOTHING_MARKER_KEY]; // Woven garment descriptors embedded into this portrait's transient bodyColors payload.
    if (Array.isArray(descriptors) && descriptors.some(item => item?.furHood)) await window.FurHoodLeatherworking?.ensureManifest?.(); // Load animal motifs before taking a render gate, including cold save selection.
    const patternMap = Array.isArray(descriptors) && descriptors.length
      ? await buildPortraitPatternMap(descriptors, options?.portraitView === 'behind' ? 'behind' : 'front', profile?.fighter)
      : null; // Config/image lookup can overlap freely before any global compatibility ownership is needed; trim picks the matching authored front/rear mask.
    if (!patternMap?.size) {
      const releaseRead = await acquirePortraitReadGate(); // Ordinary portraits remain concurrent with each other, but never overlap a woven global-compatibility writer.
      try { return await renderer(canvas, profile, options); }
      finally { releaseRead(); }
    }

    const liveTint = window._imageForTint; // Used only as a cold-start fallback if the one-time hook capture was not ready yet.
    const liveBaseTint = liveTint?.__clothingWeavingPattern ? liveTint.__clothingWeavingOriginal : liveTint; // Never recurse through our compatibility wrapper.
    const baseTintResolver = typeof options?.imageForTint === 'function'
      ? options.imageForTint
      : (typeof portraitBaseTintResolver === 'function' ? portraitBaseTintResolver : liveBaseTint); // Stable first render even if hook installation had to be repaired lazily.
    if (typeof baseTintResolver !== 'function') {
      const releaseRead = await acquirePortraitReadGate();
      try { return await renderer(canvas, profile, options); }
      finally { releaseRead(); }
    }

    const releaseWrite = await acquirePortraitWriteGate(); // Exclusive only across the actual renderer/cache-warm phase; pattern-map preparation above stays parallel.
    const previousMap = activePortraitPatternMap; // Normally null; saved defensively for nested render integrations.
    const previousPriority = activePortraitPixelPriority; // Restore compatibility priority before releasing the writer.
    const pixelPriority = options?.weavingPixelPriority === 3 ? 3 : options?.weavingPixelPriority === 2 ? 2 : 0; // Gameplay stays background unless explicitly opted in.
    const previousPending = activePortraitPendingBuilds; // Paired with previousMap for the same ownership restore.
    const pendingBuilds = new Set(); // Tracks this portrait's async pattern composites for both render-local and compatibility-global tint paths.
    const imageForTint = (img, sourceKey, tint) => patternImageForTint(patternMap, baseTintResolver, pending => pendingBuilds.add(pending), img, sourceKey, tint, pixelPriority); // Preferred #817 render-local path.
    imageForTint.__clothingWeavingPattern = true; // Later/nested portrait wrappers can see that this invocation already owns weaving.
    const renderOptions = { ...(options || {}), imageForTint }; // Caller options stay immutable.
    activePortraitPatternMap = patternMap; // Legacy compatibility path for portrait code that still reaches global _imageForTint.
    activePortraitPixelPriority = pixelPriority;
    activePortraitPendingBuilds = pendingBuilds; // Compatibility-path cache misses delay this same canvas before upload.
    portraitPatternStats.renderScopes++;
    portraitPatternStats.serializedRenders++;
    try {
      const firstResult = await renderer(canvas, profile, renderOptions); // Local and legacy-global tint paths now refer to this one exclusively-owned map.
      if (!pendingBuilds.size) return firstResult;
      const settled = await Promise.allSettled([...pendingBuilds]); // Wait until every cache miss observed by either tint path finishes.
      if (!settled.some(result => result.status === 'fulfilled')) return firstResult;
      portraitPatternStats.retryRenders++;
      return await renderer(canvas, profile, renderOptions); // Cache is warm; redraw before WorldPortraitLife/NpcAvatarPreview uploads the canvas.
    } finally {
      activePortraitPatternMap = previousMap;
      activePortraitPixelPriority = previousPriority;
      activePortraitPendingBuilds = previousPending;
      releaseWrite();
    }
  }

  function installPortraitHooks() {
    const currentTint = window._imageForTint;
    const currentProfile = window.renderProfile;
    const currentPortrait = window.renderPortraitProfile;
    const hooksStillLive = !!(
      currentTint?.__clothingWeavingPattern
      && currentProfile?.__clothingWeavingPattern
      && (typeof currentPortrait !== 'function' || currentPortrait?.__clothingWeavingPattern)
    );
    if (portraitHooksInstalled && hooksStillLive) return true;
    portraitPatternStats.hookRepairAttempts++;
    if (typeof currentTint !== 'function' || typeof currentProfile !== 'function') return false;
    const wasInstalled = portraitHooksInstalled;

    if (!currentTint.__clothingWeavingPattern) {
      portraitBaseTintResolver = currentTint; // Capture the canonical tint function before installing the compatibility interception.
      const compatibilityTint = function clothingPatternImageForTint(img, sourceKey, tint) {
        const map = activePortraitPatternMap; // Non-null only while the exclusive woven writer owns this global compatibility path.
        if (!map) return portraitBaseTintResolver(img, sourceKey, tint);
        portraitPatternStats.compatibilityTintCalls++;
        return patternImageForTint(
          map,
          portraitBaseTintResolver,
          pending => activePortraitPendingBuilds?.add(pending),
          img,
          sourceKey,
          tint,
          activePortraitPixelPriority
        );
      };
      compatibilityTint.__clothingWeavingPattern = true;
      compatibilityTint.__clothingWeavingOriginal = currentTint;
      window._imageForTint = compatibilityTint;
    } else {
      portraitBaseTintResolver = currentTint.__clothingWeavingOriginal || currentTint; // Supports hot reload/re-entry without stacking compatibility wrappers.
    }

    const wrapRenderer = name => {
      const current = window[name]; // Live renderer at install time; retained as the downstream renderer inside this wrapper.
      if (typeof current !== 'function') return false;
      if (current.__clothingWeavingPattern) return true;
      const wrapped = async function clothingWeavingPortraitRenderer(canvas, profile, options) {
        return renderProfileWithWovenPatterns(current, canvas, profile, options);
      };
      wrapped.__clothingWeavingPattern = true;
      wrapped.__clothingWeavingOriginal = current;
      window[name] = wrapped;
      return true;
    };
    const profileInstalled = wrapRenderer('renderProfile'); // Direct portrait entry point used by legacy/editor callers.
    const portraitInstalled = wrapRenderer('renderPortraitProfile'); // Alias used by NpcAvatarPreview and live world-avatar refreshes.
    portraitHooksInstalled = profileInstalled && portraitInstalled;
    if (portraitHooksInstalled && wasInstalled) portraitPatternStats.hookRepairs++;
    return portraitHooksInstalled;
  }

  function debugSnapshot() {
    const stats = armorStats();
    return {
      version: VERSION,
      equipmentReady: !!equipmentDeps,
      armorHooksInstalled,
      portraitHooksInstalled,
      loomOpen: !!loomOverlay?.isConnected,
      combatActive: combatActive(),
      mounted: mounted(),
      equippedWeight: stats.weightUnits,
      stats,
      equipped: equippedOutfitItems().map(item => ({ uid: item.uid, article: articleLabel(item), slot: item.slot, material: item.weaveMaterial || 'standard', weightUnits: itemWeightUnits(item), woven: weavingHasAnyPattern(item.weaving), addedTrim: weavingHasOptionalTrim(item.weaving) ? normalizeTrimDyeSlot(item.weaving.trim.dyeSlot) : null, crossDyePatterns: weavingUsesCrossDyePatterns(item.weaving) })),
      blueprints: currentBlueprints().map(bp => ({ id: bp.baseCosmeticId, slot: bp.slot, label: bp.label })),
      wool: { light: Number(equipmentDeps?.inventory?.[LIGHT_WOOL_KEY]) || 0, heavy: Number(equipmentDeps?.inventory?.[HEAVY_WOOL_KEY]) || 0 },
      portraitPatterns: { ...portraitPatternStats, cacheSize: patternedCanvasCache.size, cacheEstimatedBytes: patternedCanvasBytes, cacheBudgetBytes: PATTERNED_CANVAS_CACHE_BYTES, cacheEvictions: patternedCanvasEvictions, cacheEpoch: patternedCanvasEpoch, pendingStackBakes: pendingPatternStackCanvases.size, joinedStackBakes: patternStackJoinCount, pending: pendingPatternCanvasPromises.size, gateReaders: portraitGateReaders, gateWriterActive: portraitGateWriterActive, gateWaitingWriters: portraitGateWaitingWriters, gatePreferReaders: portraitGatePreferReaders }, // Mobile-visible counters expose cache behavior plus ordinary-vs-woven gate ownership without a console.
      festivalMaskRecipes: currentBlueprints().filter(festivalMaskMaterial).map(bp=>({id:bp.baseCosmeticId,materials:festivalMaskRecipe(bp,MATERIALS.light).map(row=>({...row,owned:Number(equipmentDeps?.inventory?.[row.key])||0})),heavyWoolOwned:Number(equipmentDeps?.inventory?.[HEAVY_WOOL_KEY])||0})), // Mobile loom diagnostics list exact requirements.
      lastCraftQuality: clone(lastCraftQuality),
      furHoods: window.FurHoodLeatherworking?.debugSnapshot?.() || null, // Read through the same mobile debug panel as cloth and loom failures. // Mobile-visible proof of the input quality groups and averaged star result used by the latest loom craft.
      lastError,
    };
  }

  // Lazy import by sprite-pixel-worker: do not install DOM, equipment or portrait hooks.
  if (window.__hobunjiPixelWorker === true) {
    window.WeavingPixelMath = Object.freeze({composeWeavingPixels,prepareWeavingMotifBuffer});
    return;
  }

  window.ClothingWeavingSystem = Object.freeze({
    version: VERSION,
    openLoom,
    closeLoom,
    hasSecondaryDyeForItem,
    hasPixelDyeForItem,
    openExtendedRedyePanel,
    hasAuthoredTrimForCosmetic: async (baseCosmeticIdValue, speciesId = null, gender = null, view = 'front') => {
      const playerVariant = playerSpeciesGender();
      return !!await authoredTrimPatternForCosmetic(baseCosmeticIdValue, speciesId || playerVariant.speciesId, gender || playerVariant.gender, view);
    },
    isCraftableCloth,
    isReweavableClothComponent,
    standardWeightFor,
    itemWeightUnits,
    totalEquippedWeight,
    outfitItemsFromRoster,
    rosterWoolProperties,
    totalOutfitWeight,
    armorStats,
    armorStatsForEntity,
    combatActive,
    learnOwnedBlueprints,
    renderClothingLayers,
    cosmeticConfig, // Engraving Station resolves authored garment/layer material metadata.
    baseCosmeticId,
    renderItemPreview: async (item, carving) => (await renderClothingLayers(baseCosmeticId(item), { // One owned article, dyed and woven as worn, with a proposed cut.
      primaryHex: clothingColorHex(item?.colorA), secondaryHex: clothingColorHex(item?.colorB, clothingColorHex(item?.colorA)),
      patternHex: clothingColorHex(item?.colorC), weaving: item?.weaving, carving, metalItem: item, furHood: item?.furHood, furTrimColorName: item?.furTrimColorName, uncachedPatternPreview: true,
    })).canvas,
    garmentPaintSettings, // Shared canonical non-tiling weaving settings for direct hood paint and future garment-space author tools.
    garmentPaintToMotif, // Inverts the exact mesh scale/rotation/offsets before a normal motif PNG is exported.
    garmentMotifToPaint, // Restores a saved full-canvas motif to the direct-paint surface using the same transform.
    buildPatternOutlineMask, // The canonical thick black pattern border; wood carving reuses it.
    scaledOutlineWidth,
    patternGarmentPixelEligible, // Shared original surface mask for combined engraving + weaving sampling.
    injectStationStyles: injectStyles, // Loom panel styling shared with the Engraving Station.
    renderPatternFrameThumbnail, // Single-crop gallery preview without modifying the authoring UI.
    applyPatternToTintedImage, // Save-compatible single-pattern wrapper.
    applyPatternStackToTintedImage, // Shared primary+overpass and opt-in fused-primary compositor; slot 2 punches an authored 3×..12×-outline-width invisible clearance through slot 1 before black outlining.
    renderProfileWithWovenPatterns, // Stable adapter used by NpcAvatarPreview when later runtime wrappers replace the initially wrapped global renderer.
    decorateAvatarDataWithWovenItems, // Reuses the player's woven portrait marker contract for NPC/default clothing without duplicating renderer internals.
    patternStackForLayer: weavingPatternsForRole, // Character Studio edits the same per-layer primary/overpass data as the loom.
    resolveLayersForCosmetic: resolveIconLayers, // Editor layer choices follow species/gender sprite roles from the production garment resolver.
    hasBehindView,
    iconSpriteForCosmetic,
    requiresExtendedMaskRedye: festivalMaskAccent, // Grehlr's authored third dye exists even without a woven pattern.
    hasWovenPattern: item => !!festivalMaskMaterial(item) || !!item?.furHood || !!item?.carving || weavingHasAnyDecoration(item?.weaving), // Compatibility API means "needs the fully-composited clothing path"; trim-only garments qualify too.
    hasAddedTrim: item => weavingHasOptionalTrim(item?.weaving),
    reweaveMaterialCost,
    woolCostForSlot: slot => WOOL_COST_BY_SLOT[slot] || 1, // Commission quotes reuse the loom's actual wool cost per garment slot.
    debugSnapshot,
    rasterQueueSnapshot:()=>({pending:weavingRasterQueue.length,active:!!runningRaster,activePriority:runningRaster?.rank??null,promotions:rasterPromotions}), // Cheap primitive snapshot for the existing hitch recorder.
    __test: Object.freeze({ composeWeavingPixels, readWeavingAlpha, prepareWeavingMotif, prepareWeavingMotifBuffer, buildPatternMaskAsync, festivalMaskRecipe, hasCollectedFestivalMask, missingMaskMaterial, consumeFestivalMaskMaterials, weavingUsesCrossDyePatterns, patternInkHexForLayer, dyeRoutedPatterns, spriteLayerPaletteKey, paletteKeysForCosmeticSprites, isReweavableClothComponent, clothingColorHex, resolvePatternHex, baseCosmeticId, uniqueCraftCosmeticId, thirdTintKey, buildPatternMask, applyPatternToTintedImage, applyPatternStackToTintedImage, labelPatternCells, behindViewUrlsFor, behindViewResultFor, buildPortraitPatternMap, collectPatternImageUrls, woodLayerUrlsForCosmetic, resolveIconLayerUrls, patternRolesForLayers, layersUseSecondaryDye, iconLayersForView, cosmeticConfig, summarizeWeavingLabel, weavingPatternForRole, weavingPatternsForRole, normalizePatternStack, fuseSampledPatternMasks, compactPatternCacheKey, cachedPatternedCanvas, rememberPatternedCanvas, clearPatternedCanvases, forcedOverpassPatternForWeaving, withForcedOverpass, weavingSwapsPatternColorsForRole, weavingHasAnyPattern, weavingHasOptionalTrim, weavingHasAnyDecoration, normalizeTrimDyeSlot, clothingTrimConfig, authoredTrimPatternFromManifest, authoredTrimPatternForCosmetic, variantKeyForSourceUrl, trimColorHexForDescriptor, weavingCarriesSavedPattern, gearHasEquippedWovenClothing, requestSessionReadyPlayerAvatarRefresh, decorateAvatarDataWithWovenItems, materializeWeavingLibrarySnapshots, docsRelativeUrl, standaloneAssetUrl, frameShapeFor, wovenIconVisualKey, reweaveMaterialCost, consumeWoolWithQuality, craftFromLoom, resolvedPatternMeshScale, buildMotifClusterSeparatorMask, adjustMaskThickness, buildPatternOutlineMask, scaledOutlineWidth, overpassClearanceMultiplier, exactDirectMaskPass, patternWorkPad, patternGarmentPixelEligible, directTrimOutlineSurfacePixelEligible, directTrimAuthoredOutlinePixel, suppressGeneratedOutlineAgainstAuthoredOutline, patternCellOffset }),
  });
  window.__clothingWeavingDebug = debugSnapshot;

  futureGlobal('EquipmentPanel', patchEquipmentPanel);
  installClothingDetailTracking();
  installSessionReadyRefreshHook();
  installArmorHooks();
  installPortraitHooks();
})();

