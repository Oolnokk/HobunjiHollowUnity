// NPC Wardrobe — clothing gifts plus the NPC's manually editable outfit.
// Accepted clothing is tried on immediately. The wardrobe is the player's
// corrective control: worn pieces can be stored immediately, and stored
// pieces can be worn immediately, with the live avatar rebaked in place.
//
// Acceptance still compares a gift against the NPC's OWN default outfit
// traits, snapshotted once at boot before any gifted clothing changes them.
// Current outfit overrides are persisted alongside stored garments so a
// manual correction survives save/load.
//
// Scope note: an NPC's `equippedCosmetics` array has no per-entry slot
// metadata. Gifted/player clothing does carry `.slot`, so equipping a stored
// item uses that real slot; identifying the slot of an already-worn cosmetic
// still falls back to guessSlot(cosmeticId).
(() => {
  'use strict';
  if (window.NpcWardrobe) return;

  let deps = null;
  const stored = {}; // npcId -> [clothing instance] persisted as the NPC's wardrobe contents.
  const outfitOverrides = {}; // npcId -> { equippedCosmetics, appliedDyes, wornClothingBySlot } persisted after gifted/manual outfit changes.
  const pickedStorageLocks = Object.create(null); // Exact NPC/area/furniture lock victories, saved with each player's existing NPC wardrobe data.
  const wornClothingByNpc = {}; // npcId -> { slot: full clothing instance }; preserves weaving/colorC/player-origin metadata while an item is actually worn.
  const devClothingOverrides = new Map(); // NPC id -> slot -> visual-only preview fields, never included in wardrobe serialization.
  const portraitRenderGenerations = new WeakMap(); // Walker -> latest generation; only its completed canvases may reach live textures.
  const defaultTraitSets = {}; // npcId -> Set(trait ids) snapshotted once so later gifted clothes never redefine taste.
  let activeWardrobeContext = null; // Only a physically assigned spouse wardrobe can grant the spouse-only clothing override.
  let activeWardrobeRender = null; // Lets pack-to-wardrobe transfers refresh the currently open panel.
  const clone = value => value == null ? value : JSON.parse(JSON.stringify(value));

  function init(injectedDeps) {
    deps = injectedDeps;
    for (const walker of (deps.npcWalkers || [])) captureDefaultOutfitTraits(walker?.rec);
  }

  function findWalker(npcId) {
    return (deps?.npcWalkers || []).find(w => w.rec?.id === npcId) || null;
  }

  function findRecord(npcId) {
    const rec = deps?.getNpcRecordById?.(npcId) || findWalker(npcId)?.rec || null; // Canonical NPC, including an offscreen generated family child.
    if (rec?.isChild) applyOutfitOverrideToRecord(rec); // Child records reconstructed while offscreen must display the last saved outfit, not their original newborn clothing.
    return rec;
  }

  function clothingPatternPolicy(rec) {
    const authored = window.HobunjiNpcClothingPatterns?.npcs?.[rec?.id] || {}; // Supplies existing guard emblems when the NPC has no database override.
    const edited = rec?.clothingPatterns || {}; // Character Studio stores per-slot overrides in the same NPC database as appearance.
    return {
      defaultClothing: { ...authored.defaultClothing, ...edited.defaultClothing },
      forcedOverpassBySlot: { ...authored.forcedOverpassBySlot, ...edited.forcedOverpassBySlot },
    };
  }

  function wornMapFor(npcId, create = false) {
    if (!npcId) return null;
    if (!wornClothingByNpc[npcId] && create) wornClothingByNpc[npcId] = {};
    return wornClothingByNpc[npcId] || null;
  }

  const TINT_KEYS_BY_SLOT = Object.freeze({
    hat: ['HAT'],
    hood: ['HOOD', 'HOOD_B'],
    mask: ['MASK', 'MASK_B'],
    pauldron: ['PAULDRON'],
    torso: ['TORSO'],
    overwear: ['CLOTH', 'CLOTH_B'],
    pants: ['PANTS', 'PANTS_B'],
  }); // Maps wardrobe clothing slots to the NPC portrait tint channels used by authored appliedDyes.

  function tintKeysForSlot(slot) {
    return TINT_KEYS_BY_SLOT[slot] || [];
  }

  function dyeIdFromColor(colorLike) {
    if (!colorLike) return null;
    return typeof colorLike === 'string' ? colorLike : (colorLike.dyeId || null); // Stored NPC clothes may carry authored dye refs as strings while gifted player clothes carry color objects.
  }

  function clothingColorsFromWorn(rec, slot) {
    const [primaryKey, secondaryKey] = tintKeysForSlot(slot); // Resolves the currently worn article's actual dye channels instead of borrowing an unrelated appliedDyes entry.
    const dyes = rec?.appliedDyes || {}; // Read by default-outfit trait snapshots and when a worn garment is moved into storage.
    return {
      colorA: primaryKey ? (dyes[primaryKey] || rec.appearance?.bodyColors?.[primaryKey] || null) : null,
      colorB: secondaryKey ? (dyes[secondaryKey] || rec.appearance?.bodyColors?.[secondaryKey] || null) : null,
    };
  }

  function rawWornClothingItem(rec, cosmeticId, slot) {
    if (!rec || !cosmeticId || !slot) return null;
    const live = wornMapFor(rec.id)?.[slot];
    if (live?.cosmeticId === cosmeticId) {
      const item = clone(live); // Preserve all gifted/manual garment metadata.
      window.ClothingDyeGroups?.normalizeItem?.(item, (rec.id || rec.appearance?.randomSeed || rec.name || '') + ':' + cosmeticId);
      return item;
    }
    const authored = clothingPatternPolicy(rec)?.defaultClothing?.[slot];
    const crafted = (Array.isArray(rec.metalArmorItems) ? rec.metalArmorItems : []).find(item =>
      [item?.baseCosmeticId, item?.cosmeticId, item?.blueprintId].includes(cosmeticId)); // Keep hostile smith records (Temper + verdigris motifs) when the cloth adapter decorates the same portrait.
    const base = {
      ...(authored && (!authored.cosmeticId || authored.cosmeticId === cosmeticId) ? clone(authored) : {}),
      ...(crafted ? clone(crafted) : {}),
    };
    const colors = clothingColorsFromWorn(rec, slot);
    const item = {
      uid: base.uid || `npc_default_${rec.id}_${slot}`,
      ...base,
      cosmeticId,
      slot,
      ...(window.MetalArmorSystem?.blueprintForId?.(cosmeticId) ? { materialKind: 'metal', metalKey: base.metalKey || 'nativeCopper' } : {}), // Authored metal garments use the same treatment descriptors as crafted armor.
      colorA: base.colorA ?? colors.colorA,
      colorB: base.colorB ?? colors.colorB,
    }; // Default NPC clothing can carry the same full weaving/colorC shape as player clothing.
    window.ClothingDyeGroups?.normalizeItem?.(item, (rec.id || rec.appearance?.randomSeed || rec.name || '') + ':' + cosmeticId);
    return item;
  }

  const HEAD_PATTERN_SLOTS = new Set(['hood', 'mask', 'hat', 'upperFace', 'facialHair']); // Head-weighted portrait pieces stretch by Head scale, everything else by body width/height.
  const PATTERN_OUTLINE_REFERENCE_SHORT_SIDE = 173; // Short side of the standard garment sprite (234x173); larger rasters such as 500px pants keep the same apparent line weight.
  // One owner for how a forced pattern is prepared for rendering, shared by the portrait garments and the separate pants renderer:
  // the piece's own size multiplier, raw-size outline math, and pre-compensation for the body scale the rig applies after the pattern is baked.
  function forcedPatternForRender(rec, slot, forced) {
    if (!forced?.pattern) return null;
    const scale = Number(forced.scale) > 0 ? Number(forced.scale) : null;
    const body = rec?.patternBodyScale;
    const head = Number(body?.head) > 0 ? Number(body.head) : 1;
    const sx = HEAD_PATTERN_SLOTS.has(slot) ? head : (Number(body?.x) > 0 ? Number(body.x) : 1);
    const sy = HEAD_PATTERN_SLOTS.has(slot) ? head : (Number(body?.y) > 0 ? Number(body.y) : 1);
    return {
      ...clone(forced.pattern),
      outlineReferenceShortSide: PATTERN_OUTLINE_REFERENCE_SHORT_SIDE,
      ...(scale ? { usageScaleMultiplier: scale } : {}),
      ...(body ? { usageStretchX: 1 / sx, usageStretchY: 1 / sy } : {}), // The texture is stretched by (sx, sy) afterwards, so the motif is pre-shrunk by the inverse.
    };
  }

  function effectiveWornClothingItem(rec, rawItem) {
    if (!rec || !rawItem) return rawItem;
    const forced = clothingPatternPolicy(rec)?.forcedOverpassBySlot?.[rawItem.slot];
    if (!forced?.pattern) return clone(rawItem);
    const weaving = {
      ...(clone(rawItem.weaving) || {}),
      forcedOverpassPattern: forcedPatternForRender(rec, rawItem.slot, forced), // Per-piece size, raw-size outline and body-scale compensation.
      ...(Array.isArray(forced.roles) && forced.roles.length ? { forcedOverpassRoles: clone(forced.roles) } : {}),
    }; // Render-only override; raw gifted slot 2 remains untouched, and optional roles limit the emblem to exact authored sprite layers.
    return {
      ...clone(rawItem),
      colorC: clone(rawItem.colorC ?? forced.fallbackColorC ?? null),
      weaving,
    };
  }

  function devWornVisual(rec, raw) {
    const override = devClothingOverrides.get(String(rec?.id || ''))?.[raw?.slot];
    return override && raw && override.cosmeticId === raw.cosmeticId
      ? { ...clone(raw), ...clone(override) } : raw; // Old previews cannot leak onto another garment equipped later.
  }
  function setDevClothingVisual(npcId, slot, visual) {
    if (!npcId || !tintKeysForSlot(slot).length || !visual || typeof visual !== 'object') return false;
    const id = String(npcId);
    const prior = devClothingOverrides.get(id) || {};
    devClothingOverrides.set(id, { ...prior, [slot]: {
      cosmeticId: visual.cosmeticId || null, colorA: clone(visual.colorA), colorB: clone(visual.colorB), colorC: clone(visual.colorC),
      weaving: clone(visual.weaving),
    } }); // Renderer-only override, not wardrobe save state.
    return true;
  }
  function getDevClothingVisual(npcId, slot) {
    return clone(devClothingOverrides.get(String(npcId || ''))?.[slot] || null); // Used to roll back a failed inspector repaint without losing earlier changes.
  }
  function clearDevClothingVisual(npcId, slot = null) {
    const id = String(npcId || '');
    if (!slot) return devClothingOverrides.delete(id);
    const current = devClothingOverrides.get(id);
    if (!current || !Object.hasOwn(current, slot)) return false;
    delete current[slot];
    if (!Object.keys(current).length) devClothingOverrides.delete(id);
    return true;
  }
  function wornClothingItemsForRecord(rec, effective = false) {
    if (Array.isArray(rec?.wornClothingItems)) return clone(rec.wornClothingItems); // Player stand-ins wear their real gear articles (weaving, dyes, metal), not NPC defaults.
    return (rec?.equippedCosmetics || []).map(cosmeticId => {
      const slot = rec?.cosmeticSlots?.[cosmeticId] || guessSlot(cosmeticId); // Honor authored hostile slots: Nanahi's facewrap is a hood, not a body overwrap.
      const raw = rawWornClothingItem(rec, cosmeticId, slot);
      return effective ? devWornVisual(rec, effectiveWornClothingItem(rec, raw)) : raw; // Preview wins even when an authored forced overpass exists.
    }).filter(Boolean);
  }

  function clothingVisualSignature(item) {
    return JSON.stringify({
      cosmeticId: item?.cosmeticId || null,
      baseCosmeticId: item?.baseCosmeticId || null,
      colorA: item?.colorA || null,
      colorB: item?.colorB || null,
      colorC: item?.colorC || null,
      weaving: item?.weaving || null,
      metalKey: item?.metalKey || null,
      temperXp: item?.temperXp || 0,
      smithTreatment: item?.smithTreatment || null,
    }); // Same cosmetic + different weave/pattern dye is a real swap rather than a false no-op.
  }

  function applyClothingColorsToWorn(rec, slot, item) {
    const tintKeys = tintKeysForSlot(slot); // Controls which authored NPC dye channels belong to the clothing slot being replaced.
    if (!tintKeys.length) return;
    const nextDyes = { ...(rec?.appliedDyes || {}) }; // Preserves every unrelated body/clothing dye while replacing only this garment's channels.
    for (const tintKey of tintKeys) delete nextDyes[tintKey];
    const itemColors = [item?.colorA, item?.colorB]; // Gift/stored primary and secondary colors map in order to the slot's portrait tint keys.
    tintKeys.forEach((tintKey, index) => {
      const dyeId = dyeIdFromColor(itemColors[index]); // Accepts both player color objects and legacy/authored NPC dye-ref strings.
      if (dyeId) nextDyes[tintKey] = dyeId;
    });
    rec.appliedDyes = nextDyes;
  }

  function computeOutfitTraits(rec) {
    const traits = new Set();
    for (const cosmeticId of (rec?.equippedCosmetics || [])) {
      const slot = guessSlot(cosmeticId); // Associates the authored cosmetic with the same tint channel mapping used by rendering.
      const colors = clothingColorsFromWorn(rec, slot); // Ensures wardrobe acceptance sees only colors actually worn by this garment.
      const instance = { cosmeticId, slot, ...colors }; // Passed to ItemTraits so both primary/secondary worn dyes contribute their real traits.
      (window.ItemTraits?.computeItemTraits(cosmeticId, instance) || []).forEach(t => traits.add(t));
    }
    return traits;
  }

  function captureDefaultOutfitTraits(rec) {
    if (!rec?.id || defaultTraitSets[rec.id]) return false;
    defaultTraitSets[rec.id] = computeOutfitTraits(rec); // Immutable authored-style snapshot used for future clothing-gift acceptance, taken before saved/manual outfit overrides can mutate the record.
    return true;
  }

  function ensureDefaults(npcId, rec) {
    if (!defaultTraitSets[npcId] && rec) captureDefaultOutfitTraits(rec);
    return defaultTraitSets[npcId] || new Set();
  }

  // Clothing the player moved into a spouse wardrobe (storePackItem) carries sourcePackUid; it is the only
  // stored clothing that did not come from the NPC itself, so it is the only kind subject to the style gate
  // after the NPC stops being the spouse.
  function isPlayerPlacedClothing(item) {
    return !!item && Object.prototype.hasOwnProperty.call(item, 'sourcePackUid');
  }

  // Wardrobe contents saved before gifts recorded acceptedByNpcId (or stored from the NPC's own outfit) have
  // no provenance marker, but they can only have come from the NPC: gifts were style-checked when accepted
  // and the rest is the NPC's own clothing. Mark them so manual Wear keeps working for existing saves.
  function adoptLegacyStoredClothing(npcId, list) {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      if (item && typeof item === 'object' && !item.acceptedByNpcId && !isPlayerPlacedClothing(item)) item.acceptedByNpcId = String(npcId);
    }
  }

  function isCurrentSpouse(npcId) {
    return !!npcId && String(window.RomanceSystem?.getSpouse?.()?.npcId || '') === String(npcId);
  }

  function isActiveSpouseWardrobe(npcId) {
    if (activeWardrobeContext?.mounted && typeof document !== 'undefined' && !document.getElementById('npcWardrobeOverlay')) {
      activeWardrobeContext = null; activeWardrobeRender = null; // The panel was removed without closeWardrobePanel(); the spouse-only privileges end with it.
    }
    return !!activeWardrobeContext?.spouseWardrobe
      && activeWardrobeContext.npcId === String(npcId || '')
      && isCurrentSpouse(npcId);
  }

  function clothingWearability(rec, item, options = {}) {
    const traits = window.ItemTraits?.computeItemTraits(item?.cosmeticId, item) || []; // Used to enforce authored style and explicit dislikes for ordinary NPCs.
    const hatedTrait = (rec?.gifts?.hated || []).find(trait => traits.includes(trait)); // Hated traits take precedence in refusal feedback when both bad tiers match.
    const dislikedTrait = (rec?.gifts?.disliked || []).find(trait => traits.includes(trait)); // Disliked traits also hard-veto ordinary NPC wear.
    const defaults = ensureDefaults(rec?.id, rec);
    const acceptedByThisNpc = !!rec?.id && item?.acceptedByNpcId === rec.id; // A garment this NPC already accepted as a gift (or wore as its own) stays theirs even if its style data is absent or has since changed.
    const styleMatch = acceptedByThisNpc
      || (defaults.size > 0 ? traits.some(trait => defaults.has(trait)) : options.allowUnknownStyle === true);
    const spouseOverride = options.spouseOverride === true && isActiveSpouseWardrobe(rec?.id);
    const blockedTrait = hatedTrait || dislikedTrait || null;
    const styleBlocked = !spouseOverride && !styleMatch;
    return {
      allowed: spouseOverride || (!blockedTrait && !styleBlocked),
      blockedTrait: spouseOverride ? null : blockedTrait,
      tier: spouseOverride ? null : (hatedTrait ? 'hated' : (dislikedTrait ? 'disliked' : (styleBlocked ? 'style' : null))),
      styleBlocked,
      spouseOverride,
    };
  }

  // ── Gift acceptance ──────────────────────────────────────────────
  function offerClothing(npcId, instance, options = {}) {
    if (instance?.cursed) return { accepted: false, worn: false, cursed: true }; // Cursed clothing never enters an NPC wardrobe by gift or commission, whatever the caller checked.
    const walker = findWalker(npcId);
    const rec = findRecord(npcId); // Gift targets normally have a walker, but canonical lookup keeps wardrobe mutation tied to persistent NPC data.
    const defaults = ensureDefaults(npcId, rec);
    const offeredTraits = window.ItemTraits?.computeItemTraits(instance.cosmeticId, instance) || [];
    // No default-trait data at all (should not happen once init() has run)
    // fails open rather than silently rejecting every gift forever.
    const accepted = options.commission === true || defaults.size === 0 || offeredTraits.some(t => defaults.has(t)); // A validated crafting commission must be delivered even when the recipient would reject the same garment as an unsolicited gift.
    if (!accepted) return { accepted: false, worn: false };

    const list = stored[npcId] || (stored[npcId] = []);
    const gifted = { ...instance, uid: 'wcloth_' + Math.random().toString(36).slice(2, 10), acceptedByNpcId: npcId }; // Preserves the NPC's explicit gift acceptance for later manual Wear when legacy style traits are unavailable.
    list.push(gifted);
    const wearability = clothingWearability(rec, gifted, { allowUnknownStyle: true }); // Gift preference remains a hard veto; missing legacy style data keeps its original gift-time fail-open behavior.
    const worn = wearability.allowed ? equipStoredItemData(npcId, gifted.uid, { allowUnknownStyle: true }) : false; // Accepted gift identity is retained so later manual Wear can restore this same article.
    if (worn) void refreshWalkerAppearance(walker);
    return { accepted: true, worn, wearBlockedBy: wearability.blockedTrait, wearBlockTier: wearability.tier };
  }
  // ── Contents / taking items back out ────────────────────────────
  function getWardrobeContents(npcId) {
    const rec = findRecord(npcId);
    const worn = wornClothingItemsForRecord(rec, false).map((item, index) => ({
      ...clone(item),
      uid: 'worn_' + index + '_' + item.cosmeticId,
      worn: true,
      label: item.label || prettifyCosmeticId(item.cosmeticId),
    }));
    return { worn, stored: (stored[npcId] || []).map(item => ({ ...clone(item), worn: false })) };
  }

  function prettifyCosmeticId(id) {
    const leaf = id.includes('::') ? id.split('::').pop() : id;
    return leaf.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
  }

  function takeFromWardrobe(npcId, uid) {
    const list = stored[npcId] || [];
    const idx = list.findIndex(item => item.uid === uid);
    if (idx === -1) return false;
    const [item] = list.splice(idx, 1);
    const gearInventory = deps.getGearInventory();
    if (gearInventory) {
      gearInventory.clothingItems = gearInventory.clothingItems || [];
      gearInventory.clothingItems.push({ ...item, uid: 'gcloth_' + Math.random().toString(36).slice(2, 10) });
      deps.saveGearInventory?.();
    }
    deps?.saveMemberWorldData?.();
    return true;
  }

  // ── Immediate outfit editing ─────────────────────────────────────
  function guessSlot(cosmeticId) {
    const id = String(cosmeticId || '').toLowerCase();
    const blueprint = window.MetalArmorSystem?.blueprintForItem?.({ cosmeticId: id }); // Uses the smith's canonical slot, including circlets and crafted instance IDs.
    if (blueprint?.slot) return blueprint.slot;
    if (/hat|kasa|helmet|headband|circlet/.test(id)) return 'hat';
    if (window.isPortraitMaskCosmeticId?.(id)) return 'mask';
    if (/hood/.test(id)) return 'hood';
    if (/pauldron|shoulder.?armor/.test(id)) return 'pauldron';
    if (/poncho|cloak|wrap|overwear/.test(id)) return 'overwear';
    if (/pants|trouser|skirt|legging/.test(id)) return 'pants';
    return 'torso';
  }

  function recordOutfitOverride(npcId, rec) {
    if (!npcId || !rec) return;
    outfitOverrides[npcId] = {
      equippedCosmetics: [...(rec.equippedCosmetics || [])], // Persists the exact corrected worn list across reloads.
      appliedDyes: { ...(rec.appliedDyes || {}) }, // Persists dye changes made when a gifted/stored garment becomes worn.
      wornClothingBySlot: clone(wornMapFor(npcId) || {}), // V3 retains full weaving/colorC and future garment metadata while worn.
    };
  }

  function storedCopyFromWorn(rec, cosmeticId, slot) {
    const current = rawWornClothingItem(rec, cosmeticId, slot) || { cosmeticId, slot, ...clothingColorsFromWorn(rec, slot) };
    return {
      ...clone(current),
      uid: 'wcloth_' + Math.random().toString(36).slice(2, 10),
      cosmeticId,
      slot,
      ...(isPlayerPlacedClothing(current) ? {} : { acceptedByNpcId: rec.id }), // The NPC's own default/gifted garment can always go back on; spouse-placed pieces keep their restriction.
    };
  }

  function equipStoredItemData(npcId, uid, options = {}) {
    const walker = findWalker(npcId);
    const rec = findRecord(npcId); // Manual Wear mutates canonical NPC data first; the live walker is only needed for redraw.
    const list = stored[npcId] || [];
    const storedIdx = list.findIndex(item => item.uid === uid);
    if (!rec || storedIdx === -1) return false;

    const winner = list[storedIdx];
    if (!clothingWearability(rec, winner, options).allowed) return false; // Ordinary NPCs retain style/dislike restrictions; the assigned spouse wardrobe can explicitly override them.
    const slot = winner.slot || guessSlot(winner.cosmeticId); // Gift/player slot wins; guessed slot is only a fallback for older persisted wardrobe items.
    const equipped = rec.equippedCosmetics || (rec.equippedCosmetics = []);
    const currentIdx = equipped.findIndex(id => guessSlot(id) === slot);
    const displacedId = currentIdx !== -1 ? equipped[currentIdx] : null;
    const displacedItem = displacedId ? storedCopyFromWorn(rec, displacedId, slot) : null; // Captures the complete old garment, including default/gifted weaving.
    if (displacedItem && clothingVisualSignature(displacedItem) === clothingVisualSignature({ ...winner, slot })) return false;

    if (currentIdx !== -1) equipped.splice(currentIdx, 1, winner.cosmeticId);
    else equipped.push(winner.cosmeticId);
    list.splice(storedIdx, 1);
    if (displacedItem) list.push(displacedItem);
    wornMapFor(npcId, true)[slot] = { ...clone(winner), cosmeticId: winner.cosmeticId, slot }; // Preserve raw gifted pattern slots; NPC forced overpass stays render-only.
    applyClothingColorsToWorn(rec, slot, winner);
    recordOutfitOverride(npcId, rec);
    return true;
  }

  async function wearStoredItem(npcId, uid, options = {}) {
    const walker = findWalker(npcId);
    const rec = findRecord(npcId); // Used for both the wear veto and player-facing naming if the NPC is temporarily offscreen.
    const item = (stored[npcId] || []).find(entry => entry.uid === uid); // Used to provide refusal feedback before the equip mutation path runs.
    const wearability = item ? clothingWearability(rec, item, options) : { allowed: false, blockedTrait: null, tier: null }; // Same style/dislike rules used by the panel and equip mutation.
    if (!wearability.allowed) {
      const traitLabel = wearability.blockedTrait ? (window.ItemTraits?.getTraitLabel?.(wearability.blockedTrait) || wearability.blockedTrait) : 'that style'; // Player-facing reason distinguishes preference from a style mismatch.
      deps?.showToast?.(wearability.tier === 'style' ? `${rec?.name || 'They'} won't wear it — it isn't their style.` : `${rec?.name || 'They'} won't wear it — they ${wearability.tier === 'hated' ? 'hate' : 'dislike'} ${traitLabel}.`, false);
      return false;
    }
    const changed = equipStoredItemData(npcId, uid, options);
    if (!changed) return false;
    scheduleWalkerRefresh(npcId);
    deps?.saveMemberWorldData?.();
    return true;
  }

  function storeWornItemData(npcId, cosmeticId) {
    const walker = findWalker(npcId);
    const rec = findRecord(npcId); // Store updates the canonical outfit even when the associated NPC is not currently rendered.
    const equipped = rec?.equippedCosmetics || [];
    const currentIdx = equipped.indexOf(cosmeticId);
    if (!rec || currentIdx === -1) return false;

    const slot = guessSlot(cosmeticId);
    const storedItem = storedCopyFromWorn(rec, cosmeticId, slot); // Snapshot full woven item before clearing the worn metadata.
    equipped.splice(currentIdx, 1);
    const wornMap = wornMapFor(npcId);
    if (wornMap) delete wornMap[slot];
    const list = stored[npcId] || (stored[npcId] = []);
    list.push(storedItem);
    recordOutfitOverride(npcId, rec);
    return true;
  }

  async function storeWornItem(npcId, cosmeticId) {
    const walker = findWalker(npcId);
    const changed = storeWornItemData(npcId, cosmeticId);
    if (!changed) return false;
    scheduleWalkerRefresh(npcId);
    deps?.saveMemberWorldData?.();
    return true;
  }

  // Takes a currently worn garment straight into the player's clothing bag.
  async function takeWornItem(npcId, cosmeticId) {
    if (!storeWornItemData(npcId, cosmeticId)) return false;
    const list = stored[npcId] || [];
    const taken = list[list.length - 1]; // storeWornItemData appends the garment it just removed.
    scheduleWalkerRefresh(npcId);
    return !!taken && takeFromWardrobe(npcId, taken.uid);
  }
  const appearanceDecorators = new Map(); // Temporary event/costume layers applied only to a render export.
  function registerAppearanceDecorator(owner, decorator) {
    if (typeof decorator === 'function') appearanceDecorators.set(owner, decorator); else appearanceDecorators.delete(owner);
  }
  function decorateAppearance(data) {
    let effective = data; // Providers must return copies; canonical wardrobe data remains unchanged.
    for (const decorator of appearanceDecorators.values()) effective = decorator(effective) || effective;
    return effective;
  }
  // Wardrobe-panel edits change the NPC's outfit data at once, but the visible
  // outfit only catches up once the NPC is asleep in their own bed room while
  // the player is somewhere else (so nobody watches clothes vanish).
  const pendingVisual = new Set(); // npcIds whose wardrobe edits are not drawn yet.
  let pendingTimer = null;
  function npcIsAsleepOutOfSight(walker) {
    const asleep = deps?.isWalkerAsleep ? !!deps.isWalkerAsleep(walker) : false;
    return asleep && !!walker?.area && walker.area !== deps?.getCurrentArea?.();
  }
  function flushPendingVisuals() {
    for (const npcId of [...pendingVisual]) {
      const walker = findWalker(npcId);
      if (!walker) { pendingVisual.delete(npcId); continue; } // No live avatar: it is rebuilt from the record when it spawns.
      if (npcIsAsleepOutOfSight(walker)) void refreshWalkerAppearance(walker);
    }
    if (!pendingVisual.size && pendingTimer) { clearInterval(pendingTimer); pendingTimer = null; }
  }
  function scheduleWalkerRefresh(npcId) {
    if (!npcId) return;
    pendingVisual.add(npcId);
    flushPendingVisuals();
    if (pendingVisual.size && !pendingTimer && typeof setInterval === 'function') pendingTimer = setInterval(flushPendingVisuals, 1000);
  }
  async function refreshWalkerAppearance(walker, { strict = false } = {}) {
    if (walker?.rec?.id) pendingVisual.delete(walker.rec.id); // Drawing now renders every edit made so far.
    if (!walker?.avatarGroup?.userData?.frontTexture || !window.NpcAvatarPreview || !window.PNGPlaneAvatar) {
      if (strict) throw new Error('NPC avatar or portrait renderer is unavailable.');
      return false;
    }
    const rec = walker.rec;
    const guessedSpecies = String(rec?.species || '').toLowerCase().replace(/[^a-z]+/g, '-').replace(/^-|-$/g, ''); // Used only as the same legacy-record fallback as makeNpcWalker when appearance.speciesId is absent.
    const authoredAppearance = (rec?.appearance && typeof rec.appearance === 'object') ? rec.appearance : {}; // Canonical source for every authored appearance field; rendered walker profiles intentionally do not retain this source object.
    const appearance = {
      ...authoredAppearance,
      speciesId: authoredAppearance.speciesId || guessedSpecies || undefined,
      gender: authoredAppearance.gender || (rec?.gender === 'female' ? 'female' : 'male'),
      cosmetics: authoredAppearance.cosmetics || {},
    }; // Fills only missing legacy identity fields while preserving body colors, deformation, cosmetics, and all other authored appearance data.
    const baseExport = {
      id: rec?.id,
      restingExpression: rec?.restingExpression,
      clothingPatterns: rec?.clothingPatterns,
      wornClothingItems: rec?.wornClothingItems,
      name: rec?.name || rec?.id || 'npc',
      appearance,
      equippedCosmetics: rec?.equippedCosmetics || [],
      appliedDyes: rec?.appliedDyes || {},
    };
    const effectiveClothing = wornClothingItemsForRecord(rec, true); // Applies authored default patterns + forced NPC overpass only to this render copy.
    const overrides = devClothingOverrides.get(String(rec?.id || '')); // Live inspector previews must beat ordinary NPC appliedDyes during profile construction.
    if (overrides) for (const [slot, visual] of Object.entries(overrides)) {
      const tintKeys = tintKeysForSlot(slot);
      for (const [index, field] of ['colorA', 'colorB'].entries()) {
        const key = tintKeys[index];
        if (!key || visual[field] == null) continue;
        const value = visual[field];
        baseExport.appearance.bodyColors = { ...(baseExport.appearance.bodyColors || {}),
          [key]: typeof value === 'string' ? { dyeId: value } : clone(value) };
        baseExport.appliedDyes = { ...baseExport.appliedDyes };
        delete baseExport.appliedDyes[key];
      }
    }
    const renderedExport = window.ClothingWeavingSystem?.decorateAvatarDataWithWovenItems
      ? window.ClothingWeavingSystem.decorateAvatarDataWithWovenItems(baseExport, effectiveClothing)
      : baseExport;
    const profile = window.NpcAvatarPreview.buildProfileFromNpcExport(decorateAppearance(renderedExport));
    window.PortraitHeadResize?.mark(profile, rec); // Adult portraits also record their head/body runs.
    if (!profile) { if (strict) throw new Error('NPC portrait profile could not be built.'); return false; }
    const generation = (portraitRenderGenerations.get(walker) || 0) + 1; // Current request's sole permission to commit portrait pixels.
    portraitRenderGenerations.set(walker, generation);
    const makeStagingCanvas = live => {
      const canvas = document.createElement('canvas'); // Async renderer writes to private canvases so stale jobs cannot repaint live artwork.
      canvas.width = live.width; canvas.height = live.height;
      return canvas;
    };
    try {
      const front = makeStagingCanvas(walker.avatarFrontCanvas);
      const back = walker.avatarBackCanvas ? makeStagingCanvas(walker.avatarBackCanvas) : null;
      if (await window.NpcAvatarPreview.renderProfileToCanvas(front, profile, { forceEyesOpen: true }) === false)
        throw new Error('NPC front portrait renderer declined the draw.');
      if (back && await window.NpcAvatarPreview.renderProfileToCanvas(back, profile, { portraitView: 'behind', forceEyesOpen: true }) === false)
        throw new Error('NPC back portrait renderer declined the draw.');
      if (portraitRenderGenerations.get(walker) !== generation || walker.rec !== rec) return false; // Newer requests or replaced walkers win.
      const commitCanvas = (live, staged) => {
        live.width = staged.width; live.height = staged.height;
        const context = live.getContext('2d');
        if (!context) throw new Error('NPC portrait live canvas is unavailable.');
        context.clearRect(0, 0, live.width, live.height);
        context.drawImage(staged, 0, 0);
        window.PortraitHeadResize?.copy(live, staged); // The head/body recording travels with the pixels.
      };
      commitCanvas(walker.avatarFrontCanvas, front);
      if (back) commitCanvas(walker.avatarBackCanvas, back);
      walker.profile = profile;
      if (!window.PNGPlaneAvatar.refreshSinglePlaneAvatarModel(walker.avatarGroup, walker.avatarFrontCanvas, { backCanvas: walker.avatarBackCanvas }))
        throw new Error('NPC portrait texture upload failed.');
      if (window.ProceduralHandFrameDriver?.refreshOverwearMask) window.ProceduralHandFrameDriver.refreshOverwearMask(walker.avatarGroup, profile);
      else walker.avatarGroup?.userData?.proceduralHandRig?.refreshOverwearMask?.(profile); // Only after the winning wardrobe generation commits.
      const pantsRenderer = window.PantsGarmentRenderer; // Resolve after the same generation guard as the portrait, never from stale wardrobe records.
      if (walker.legs && pantsRenderer?.syncPresentation) {
        const presentation = pantsRenderer.resolvePresentation({ speciesId: appearance.speciesId, gender: appearance.gender,
          cosmetics: rec.equippedCosmetics, bodyColors: profile.bodyColors, noPants: rec.noPants === true });
        const wornPants = effectiveClothing.find(item => item.slot === 'pants'); // Actual gifted pattern metadata belongs to the real article, not the fallback.
        if (presentation && !presentation.fallback && wornPants?.weaving) presentation.appearance.weaving = wornPants.weaving;
        pantsRenderer.syncPresentation(window.THREE, walker.legs, presentation, {
          avatarGroup: walker.avatarGroup, speciesId: appearance.speciesId, gender: appearance.gender, name: rec.id || rec.name || 'npc', meshBudget: 'npc',
          overlayMask: presentation ? pantsRenderer.buildOverlayMask(walker.avatarFrontCanvas, profile, { forceEyesOpen: true }) : null,
        });
      }
      return true;
    } catch (e) {
      if (strict) throw e; // Inspector needs a real error result instead of claiming a redraw succeeded.
      return false; // Best-effort in normal gameplay: wardrobe data already applied.
    }
  }

  // ── Container UI ─────────────────────────────────────────────────
  // Fully self-built overlay (no dependency on any pre-existing panel
  // markup in index.html) so this stays a self-contained addition.
  function closeWardrobePanel() {
    document.getElementById('npcWardrobeOverlay')?.remove();
    activeWardrobeContext = null;
    activeWardrobeRender = null;
  }

  function openWardrobePanel(npcId, context = {}) {
    closeWardrobePanel();
    const id = String(npcId || '');
    activeWardrobeContext = {
      npcId: id,
      spouseWardrobe: context.source === 'family' && isCurrentSpouse(id),
    }; // The exception is granted only by the assigned family furniture interaction, never by an ordinary NPC wardrobe.
    const spouseOverride = isActiveSpouseWardrobe(id);
    const rec = findRecord(npcId); // Canonical record so name and the Wear veto work even when the NPC has no live walker.
    const name = rec?.name || rec?.displayName || 'Their';
    const overlay = document.createElement('div');
    overlay.id = 'npcWardrobeOverlay';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:9000;background:rgba(6,10,16,.72);display:flex;align-items:center;justify-content:center;font-family:system-ui,sans-serif;';
    overlay.addEventListener('click', e => { if (e.target === overlay) closeWardrobePanel(); });

    const panel = document.createElement('div');
    panel.style.cssText = 'width:min(520px,92vw);max-height:80vh;overflow-y:auto;background:#111b28;color:#edf4ff;border:1px solid #26384f;border-radius:14px;padding:16px 18px;';
    overlay.appendChild(panel);

    function render() {
      const { worn, stored: storedItems } = getWardrobeContents(npcId);
      const packItems = spouseOverride ? (window.EquipmentPanel?.getPackClothingForWardrobe?.() || []) : []; // The assigned spouse wardrobe reads the live Pack through the inventory owner.
      const packRows = packItems.length ? packItems.map(item => {
        const label = String(item.label || 'Clothing').replace(/[&<>\"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[character]));
        const uid = String(item.uid || '').replace(/[&<>\"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;' }[character]));
        return `<div style=\"display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #26384f;border-radius:9px;margin-bottom:6px\"><span style=\"flex:1;font-size:12px\">${label}</span>${item.cursed ? '<span style=\"font-size:10px;color:#d99696\">cursed</span>' : `<button class=\"npc-wardrobe-pack\" data-uid=\"${uid}\" style=\"border:1px solid rgba(106,167,255,.4);background:rgba(106,167,255,.16);color:#edf4ff;border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer\">Move here</button>`}</div>`;
      }).join('') : '<p style=\"color:#9fb2cc;font-size:12px\">No clothing in your Pack.</p>';
      const spousePackSection = spouseOverride ? `<p style=\"font-size:11px;color:#9fb2cc;margin:10px 0 0\">Your spouse can wear any non-cursed clothing, regardless of their usual style or preferences.</p><div style=\"font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:#9fb2cc;margin:14px 0 6px\">Clothing in Pack</div><div>${packRows}</div>` : '';
      panel.innerHTML = `
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px">
          <h2 style="margin:0;font-size:15px;color:#6aa7ff">${name}'s Wardrobe</h2>
          <button id="npcWardrobeClose" style="border:none;background:transparent;color:#9fb2cc;font-size:18px;cursor:pointer">×</button>
        </div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:#9fb2cc;margin:10px 0 6px">Currently Worn</div>
        <div>${worn.length ? worn.map(rowHtml).join('') : '<p style="color:#9fb2cc;font-size:12px">Nothing on hand.</p>'}</div>
        <div style="font-size:11px;text-transform:uppercase;letter-spacing:.4px;color:#9fb2cc;margin:14px 0 6px">Stored</div>
        <div>${storedItems.length ? storedItems.map(rowHtml).join('') : '<p style="color:#9fb2cc;font-size:12px">Nothing stored yet — gift them clothing they\'ll wear.</p>'}</div>
        ${spousePackSection}
      `;
      mountChildEyeEditor(panel, id);
      panel.querySelector('#npcWardrobeClose').addEventListener('click', closeWardrobePanel);
      panel.querySelectorAll('.npc-wardrobe-store').forEach(btn => btn.addEventListener('click', async () => {
        if (await storeWornItem(npcId, btn.dataset.cosmeticId)) {
          deps?.showToast?.('Stored ' + (btn.dataset.label || 'the garment') + '. They will change at bedtime.', true);
          render();
        }
      }));
      panel.querySelectorAll('.npc-wardrobe-take-worn').forEach(btn => btn.addEventListener('click', async () => {
        const taken = await takeWornItem(npcId, btn.dataset.cosmeticId);
        if (taken) deps?.showToast?.('Took ' + (btn.dataset.label || 'the garment') + '. They will change at bedtime.', true);
        render(); // The garment has left the worn list even if the bag transfer then failed, so redraw either way.
      }));
      panel.querySelectorAll('.npc-wardrobe-wear').forEach(btn => btn.addEventListener('click', async () => {
        if (await wearStoredItem(npcId, btn.dataset.uid, { spouseOverride: isActiveSpouseWardrobe(npcId) })) {
          deps?.showToast?.('Put on ' + (btn.dataset.label || 'the garment') + '. They will change at bedtime.', true);
          render();
        }
      }));
      panel.querySelectorAll('.npc-wardrobe-take').forEach(btn => btn.addEventListener('click', () => {
        takeFromWardrobe(npcId, btn.dataset.uid);
        deps?.showToast?.('Took ' + (btn.dataset.label || 'the garment') + ' from the wardrobe.', true);
        render();
      }));
      panel.querySelectorAll('.npc-wardrobe-pack').forEach(btn => btn.addEventListener('click', () => {
        if (window.EquipmentPanel?.transferPackClothingToNpcWardrobe?.(npcId, btn.dataset.uid)) render();
      }));
    }
    function rowHtml(item) {
      const label = item.label || prettifyCosmeticId(item.cosmeticId);
      const swatch = item.colorA?.hex ? `<span style="display:inline-block;width:10px;height:10px;border-radius:50%;background:${item.colorA.hex};margin-right:6px"></span>` : '';
      const wearability = item.worn ? { allowed: true } : clothingWearability(rec, item, { spouseOverride }); // Stored rows preview the same spouse-only override enforced by Wear.
      const wearButton = wearability.allowed
        ? `<button class="npc-wardrobe-wear" data-uid="${item.uid}" data-label="${label}" style="border:1px solid rgba(106,167,255,.4);background:rgba(106,167,255,.16);color:#edf4ff;border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer">Wear</button>`
        : `<span style="font-size:10px;color:#d99696">won't wear</span>`;
      const buttons = item.worn
        ? `<button class="npc-wardrobe-store" data-cosmetic-id="${item.cosmeticId}" data-label="${label}" style="border:1px solid rgba(106,167,255,.4);background:rgba(106,167,255,.16);color:#edf4ff;border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer">Store</button>`
          + `<button class="npc-wardrobe-take-worn" data-cosmetic-id="${item.cosmeticId}" data-label="${label}" style="border:1px solid rgba(106,167,255,.4);background:rgba(106,167,255,.16);color:#edf4ff;border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer">Take</button>`
        : `${wearButton}<button class="npc-wardrobe-take" data-uid="${item.uid}" data-label="${label}" style="border:1px solid rgba(106,167,255,.4);background:rgba(106,167,255,.16);color:#edf4ff;border-radius:8px;padding:4px 8px;font-size:11px;cursor:pointer">Take</button>`;
      return `<div style="display:flex;align-items:center;gap:8px;padding:6px 8px;border:1px solid #26384f;border-radius:9px;margin-bottom:6px"><span style="flex:1;font-size:12.5px">${swatch}${label}</span>${buttons}</div>`;
    }
    activeWardrobeRender = render;
    render();
    document.body.appendChild(overlay);
    if (activeWardrobeContext) activeWardrobeContext.mounted = true; // From here the live overlay element is the source of truth for whether the panel is still open.
  }

  // Dev Mode only: change a child's custom eyes from their wardrobe (js/custom-eyes-controls.js).
  function mountChildEyeEditor(panel, id) {
    const child = deps?.isDevMode?.() ? window.RomanceFamily?.childEyes?.(id) : null;
    if (!child || !window.HobunjiCustomEyesControls) return;
    const section = document.createElement('div');
    section.id = 'npcWardrobeEyes';
    section.innerHTML = '<style>#npcWardrobeEyes .ob-active{outline:2px solid #6aa7ff}#npcWardrobeEyes .ob-row{display:flex;gap:8px;font-size:11px}#npcWardrobeEyes input[type=range]{flex:1}</style><p style="font-size:11px;color:#9fb2cc;margin:14px 0 0">Dev Mode: eyes</p><canvas width="280" height="200" style="display:block;position:static;width:280px;height:200px;margin:6px auto;background:#1c2a3c;border-radius:9px"></canvas><div></div>';
    panel.appendChild(section);
    const closeUp = section.querySelector('canvas');
    async function drawFace() { // Head-only close-up, cropped from an ordinary portrait render.
      const preview = window.NpcAvatarPreview, record = findRecord(id);
      const profile = record && preview?.buildProfileFromNpcExport?.(record);
      if (!profile) return;
      const full = document.createElement('canvas');
      full.width = full.height = 400;
      await preview.renderProfileToCanvas(full, profile, { forceEyesOpen: true });
      const context = closeUp.getContext('2d');
      context.clearRect(0, 0, closeUp.width, closeUp.height);
      context.drawImage(full, 150, 100, 140, 100, 0, 0, closeUp.width, closeUp.height);
    }
    void drawFace();
    let look = child.eyeLook, timer = null;
    window.HobunjiCustomEyesControls.mount(section.lastElementChild, {
      speciesId: child.speciesId, gender: child.gender,
      getLook: () => look,
      setLook: next => {
        look = next;
        clearTimeout(timer); // A dragged slider rebuilds the child's avatar once it settles.
        timer = setTimeout(() => { window.RomanceFamily.setChildEyeLook(id, look); void drawFace(); }, 250);
      },
    });
  }

  function getActiveSpouseWardrobeTarget() {
    return isActiveSpouseWardrobe(activeWardrobeContext?.npcId)
      ? { npcId: activeWardrobeContext.npcId, name: findRecord(activeWardrobeContext.npcId)?.name || 'Spouse' }
      : null;
  }

  function storePackItem(npcId, item) {
    if (!isActiveSpouseWardrobe(npcId) || !item?.cosmeticId || item.cursed) return false;
    const list = stored[npcId] || (stored[npcId] = []);
    list.push({ ...clone(item), uid: 'wcloth_' + Math.random().toString(36).slice(2, 10), sourcePackUid: item.uid || null });
    return true; // The caller removes the pack copy and persists both sides as one transaction.
  }

  function refreshOpenPanel() {
    if (!activeWardrobeRender || !activeWardrobeContext || !isActiveSpouseWardrobe(activeWardrobeContext.npcId)) return false;
    activeWardrobeRender();
    return true;
  }

  // ── Save/load ────────────────────────────────────────────────────
  function applyOutfitOverrideToRecord(rec) {
    const outfit = rec?.id ? outfitOverrides[rec.id] : null; // Read by restore and the NPC spawn bridge so deferred/visitor walkers cannot miss a saved manual outfit.
    if (!rec || !outfit) return false;
    rec.equippedCosmetics = [...(outfit.equippedCosmetics || [])];
    rec.appliedDyes = { ...(outfit.appliedDyes || {}) };
    if (outfit.wornClothingBySlot && typeof outfit.wornClothingBySlot === 'object') wornClothingByNpc[rec.id] = clone(outfit.wornClothingBySlot);
    else delete wornClothingByNpc[rec.id]; // V2 save fallback: synthesize from authored/default clothing.
    return true;
  }

  async function syncWalkerOutfit(walker) {
    const rec = walker?.rec;
    const restored = applyOutfitOverrideToRecord(rec);
    const patternedDefault = wornClothingItemsForRecord(rec, true).some(item => window.ClothingWeavingSystem?.hasWovenPattern?.(item));
    if (!restored && !patternedDefault) return false;
    await refreshWalkerAppearance(walker); // Default patterned clothing needs a post-spawn bake even before a wardrobe override exists.
    return true;
  }

  function storageLockKey(npcId, area, furnitureId) {
    const parts = [npcId, area, furnitureId].map(value => String(value ?? '').trim()); // Exact owner and furniture identity prevents accidental access to neighboring chests.
    return parts.every(Boolean) ? JSON.stringify(parts) : null;
  }
  function hasPickedStorageLock(npcId, area, furnitureId) {
    const key = storageLockKey(npcId, area, furnitureId); // The ordinary furniture prompt consults these saved victories.
    return !!key && pickedStorageLocks[key] === true;
  }
  function recordPickedStorageLock(npcId, area, furnitureId) {
    const key = storageLockKey(npcId, area, furnitureId); // Recorded only after a legitimate completed lock and opened NPC wardrobe.
    if (!key) return false;
    if (pickedStorageLocks[key] === true) return true;
    pickedStorageLocks[key] = true;
    deps?.saveMemberWorldData?.(); // Reuse the NPC wardrobe per-character save rather than a global storage key.
    return true;
  }

  function serialize() {
    return { version: 4, stored, outfits: outfitOverrides, storageLocks: pickedStorageLocks };
  }
  function restore(data) {
    Object.keys(stored).forEach(k => delete stored[k]);
    Object.keys(pickedStorageLocks).forEach(k => delete pickedStorageLocks[k]); // A newly loaded character cannot inherit another player's picks.
    Object.keys(outfitOverrides).forEach(k => delete outfitOverrides[k]);
    devClothingOverrides.clear(); // Save reload must not carry temporary dev visual edits into the next session.
    Object.keys(wornClothingByNpc).forEach(k => delete wornClothingByNpc[k]);
    if (!data || typeof data !== 'object') return;
    if (data.storageLocks && typeof data.storageLocks === 'object' && !Array.isArray(data.storageLocks)) {
      for (const [key, picked] of Object.entries(data.storageLocks)) {
        if (picked !== true) continue;
        try {
          const parts = JSON.parse(key); // Ignore malformed save entries rather than broadening an unlock.
          if (Array.isArray(parts) && parts.length === 3 && parts.every(part => typeof part === 'string' && part.trim()))
            pickedStorageLocks[key] = true;
        } catch (_) { /* Old or edited invalid save keys do not break loading. */ }
      }
    }

    const isV2 = Number(data.version) >= 2 && data.stored && typeof data.stored === 'object'; // V4 adds optional locks while reading all legacy saved wardrobe formats.
    Object.assign(stored, isV2 ? data.stored : data);
    for (const npcId of Object.keys(stored)) adoptLegacyStoredClothing(npcId, stored[npcId]);
    if (!isV2 || !data.outfits || typeof data.outfits !== 'object') return;
    Object.assign(outfitOverrides, data.outfits);
    for (const npcId of Object.keys(outfitOverrides)) {
      const rec = findRecord(npcId); // Canonical lookup restores offscreen/deferred NPC data even when no walker exists yet.
      if (rec) applyOutfitOverrideToRecord(rec);
      const walker = findWalker(npcId);
      if (walker) void refreshWalkerAppearance(walker);
    }
  }
  window.NpcWardrobe = {
    registerAppearanceDecorator, decorateAppearance, refreshWalkerAppearance, slotForCosmetic: guessSlot,
    init,
    offerClothing,
    getWardrobeContents,
    takeFromWardrobe,
    clothingWearability,
    wearStoredItem,
    storeWornItem,
    takeWornItem,
    pendingVisualIds: () => [...pendingVisual],
    flushPendingVisuals,
    openWardrobePanel,
    closeWardrobePanel,
    getActiveSpouseWardrobeTarget,
    storePackItem,
    refreshOpenPanel,
    captureDefaultOutfitTraits,
    applyOutfitOverrideToRecord,
    syncWalkerOutfit,
    wornClothingItemsForRecord,
    setDevClothingVisual, getDevClothingVisual, clearDevClothingVisual, // Unpersisted per-NPC garment preview used exclusively by Dev Companion.
    forcedPatternForRender,
    clothingColorsForSlot: clothingColorsFromWorn, // Lets the editor keep pattern-bearing garment colors synchronized with ordinary dye controls.
    serialize,
    restore,
    hasPickedStorageLock,
    recordPickedStorageLock,
  };
})();
