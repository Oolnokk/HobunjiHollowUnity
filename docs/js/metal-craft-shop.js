(() => {
  'use strict';

  // Sloomi/Kzubug's smithing counter: craft a new verdigris tool from
  // dug-up metal bars, then plate, clear plating, or reinforce any owned
  // crafted tool. Both smiths offer this identical service — see the
  // 'openCraftMenu' dialogue action and each NPC's dialogueTrees entry
  // (game.js). Extracted out of game.js following the same
  // window.<Namespace> + init(deps) pattern as its sibling shop modules.
  // The tool-mastery/metal system itself (METAL_DEFS, TOOL_ITEM_DEFS,
  // toolPlating/toolReinforcementProgress/etc.) stays in game.js — it's
  // foundational, read by combat/crafting too, not owned by this shop —
  // and comes in through deps. gearInventory is threaded as a getter
  // since character load/logout reassigns it wholesale.
  let deps = null;
  let hourlyRefreshTimer = 0;
  let lastObservedClockKey = null;

  function init(injectedDeps) {
    deps = injectedDeps;
    // Character/world reloads can reinitialize this module without replacing
    // the page. Reset the observed key so the new runtime gets one immediate
    // texture refresh even if it happens to load at the same clock hour.
    lastObservedClockKey = null;
    window.SmithyItemPreview?.reset();
    window.MetalArmorSystem?.init?.({ ...injectedDeps, rerenderSmith: renderMetalCraftShopPage }); // Reuses the smith's inventory/save/avatar adapters without growing another game.js dependency bundle.
    window.FoundryShop?.init?.({ ...injectedDeps, rerender: renderMetalCraftShopPage });
    installHourlyMetalRefresh();
  }

  let metalCraftActiveShape = null; // set from deps.UNLOCKED_TOOL_SHAPES[0] on first render
  const CRAFT_BAR_COST    = 3;  // bars of the chosen metal, for a new tool and again for each reforge
  const CRAFT_LABOR_GOLD  = 500; // Labor for new standard smith-crafted weapons/tools; reforging uses its own rank curve.
  const PLATE_BAR_COST    = 1;  // bars of the plating metal (cosmetic or resistant)
  const PLATE_LABOR_GOLD  = 8;
  // Permanent cosmetic finish unlock price, in Motes of Prowess (1 per ordinary kill).
  // Fixed at the expected ordinary bandit camp roster from bandit-gang-config.json:
  // 4.5 grunts + 1.5 lieutenants + 1 captain + 0.75 flaskers ≈ 7.75 → 8. Bounties and
  // reinforcement waves are deliberately excluded. scripts/test-metal-rarity-cosmetics.js recomputes it.
  const COSMETIC_FINISH_MOTE_COST = 8;
  const HOURLY_REFRESH_POLL_MS = 250; // Cheap clock-edge watcher; actual texture work happens only when the represented hour changes.

  function verdigrisDebugEnabled() {
    if (window.ToolMetalRecolorDebug === true) return true;
    try { return window.localStorage?.getItem('toolMetalRecolorDebug') === '1'; }
    catch { return false; }
  }

  function bridgeDebug(label, data) {
    if (!verdigrisDebugEnabled()) return;
    const suffix = data === undefined ? '' : ` ${JSON.stringify(data)}`;
    window.__farmLog?.(`[MetalToolBridge] ${label}${suffix}`, 'info');
  }

  // game.js owns the actual world THREE.Texture objects, but injects its
  // refreshMetalToolWorldTexture adapter into this extracted module. Keeping
  // this fan-out here gives the Debug UI a narrow public hook that can force
  // every currently-owned crafted metal tool back through the real runtime
  // recolor path without reaching into game.js's private maps/sets.
  function refreshAllMetalToolWorldTextures(reason = 'manual') {
    if (!deps?.refreshMetalToolWorldTexture || !deps?.TOOL_ITEM_DEFS || !deps?.getGearInventory) {
      bridgeDebug('refresh pass unavailable', { reason, initialized: !!deps });
      return 0;
    }
    const gearInventory = deps.getGearInventory();
    const itemKeys = Object.keys(gearInventory?.tools || {})
      .filter(itemKey => gearInventory.tools[itemKey] && deps.TOOL_ITEM_DEFS[itemKey]?.metalKey);
    bridgeDebug('refresh pass', { reason, itemCount: itemKeys.length, itemKeys });
    itemKeys.forEach(itemKey => {
      bridgeDebug('world texture refresh requested', {
        reason,
        itemKey,
        label: deps.TOOL_ITEM_DEFS[itemKey]?.label || itemKey,
      });
      // Hourly passes recolour only tools whose metal/verdigris inputs changed.
      deps.refreshMetalToolWorldTexture(itemKey, { ifChanged: reason === 'game-hour' });
    });
    return itemKeys.length;
  }

  function currentGameHourKey() {
    // The global started flag prevents onboarding/title-screen polling from
    // manufacturing a fake refresh. CalendarSystem is the authoritative clock
    // formatter already used by the HUD/debug report.
    if (window.__hobunjiGameStarted !== true || !window.CalendarSystem?.getHour) return null;
    try {
      const hour = Math.floor(Number(window.CalendarSystem.getHour()));
      if (!Number.isFinite(hour)) return null;
      const rawDay = Number(window.CalendarSystem.timeDebugSnapshot?.().rawDay);
      return Number.isFinite(rawDay) ? `${rawDay}:${hour}` : `hour:${hour}`;
    } catch {
      return null;
    }
  }

  function pollHourlyMetalRefresh() {
    const clockKey = currentGameHourKey();
    if (!clockKey) return;

    if (lastObservedClockKey === null) {
      lastObservedClockKey = clockKey;
      // This is also the ordinary-load fix: once gameplay is actually live,
      // owned crafted tools are guaranteed one generated texture refresh even
      // if no equip/cycling action happens afterward.
      const refreshed = refreshAllMetalToolWorldTextures('runtime-start');
      bridgeDebug('runtime-start refresh', { clockKey, refreshed });
      return;
    }

    if (clockKey === lastObservedClockKey) return;
    const previousClockKey = lastObservedClockKey;
    lastObservedClockKey = clockKey;
    const refreshed = refreshAllMetalToolWorldTextures('game-hour');
    bridgeDebug('hourly refresh', { from: previousClockKey, to: clockKey, refreshed });
  }

  function installHourlyMetalRefresh() {
    if (hourlyRefreshTimer) return;
    hourlyRefreshTimer = window.setInterval(pollHourlyMetalRefresh, HOURLY_REFRESH_POLL_MS);
    // Usually game.js has not set __hobunjiGameStarted yet when init() runs,
    // but this makes reinitialization of an already-running world immediate.
    pollHourlyMetalRefresh();
  }

  function craftMetalTool(shapeKey, metalKey) {
    window.WeaponTrustVisits?.syncSmithingShapeUnlocks?.();
    if (!deps.UNLOCKED_TOOL_SHAPES.includes(shapeKey) || !deps.VERDIGRIS_METAL_KEYS.includes(metalKey)) { deps.showToast('Discover this weapon shape and choose a smithing metal first.', false); return; }
    const itemKey = deps.craftedToolItemKey(shapeKey, metalKey); // Reject repeated purchases before charging materials or changing an item's grade.
    if (deps.getGearInventory()?.tools?.[itemKey]) { deps.showToast('You already own this tool in that metal.', false); return; }
    const forgeBars = window.MetalReinforcement.forgeBarCost(CRAFT_BAR_COST, metalKey, deps.METAL_DEFS); // Same bar cost for every structural metal; metals are sidegrades.
    const barKey = deps.metalBarItemKey(metalKey);
    if ((deps.inventory[barKey] || 0) < forgeBars) { deps.showToast(`Not enough ${deps.METAL_DEFS[metalKey].label} bars.`, false); return; }
    if ((deps.inventory.gold || 0) < CRAFT_LABOR_GOLD) { deps.showToast("Not enough gold for the smith's labor.", false); return; }
    deps.inventory[barKey] -= forgeBars;
    deps.clampInventoryStack(barKey);
    deps.inventory.gold -= CRAFT_LABOR_GOLD;
    const gearInventory = deps.getGearInventory();
    if (!gearInventory.tools) gearInventory.tools = {};
    gearInventory.tools[itemKey] = true;
    deps.setToolReinforcement(itemKey, 0); // New forging starts unreforged (rank 1); old saves keep their converted rank.
    deps.saveGearInventory();
    // A newly-created crafted tool must immediately replace its base sprite
    // world texture with the metal/mastery-generated canvas. Previously only
    // plating changes called this adapter, so a fresh tool could remain on
    // the untouched source PNG indefinitely.
    deps.refreshMetalToolWorldTexture(itemKey);
    deps.showToast(`Smithed a ${deps.TOOL_ITEM_DEFS[itemKey].label}!`, true);
    renderMetalCraftShopPage();
    deps.buildInventoryGrid();
    deps.buildEquipmentSlots();
    deps.saveMemberWorldData();
  }

  // choice: 'clear' | 'resistant' | 'cosmetic:<metalKey>' — see the
  // <select> built in renderMetalCraftShopPage.
  // ── Permanent cosmetic finishes ─────────────────────────────────────────
  // Any metal's clean color (verdigris alloys included) can be unlocked once for
  // Motes of Prowess, then applied to any owned weapon for labor only. Finishes
  // already applied before unlocks existed count as unlocked (grandfathered).
  function cosmeticFinishUnlocks() {
    const gear = deps.getGearInventory();
    const set = new Set(Array.isArray(gear?.cosmeticFinishUnlocks) ? gear.cosmeticFinishUnlocks : []);
    for (const plating of Object.values(gear?.toolPlating || {})) {
      if (plating?.mode === 'cosmetic' && deps.METAL_DEFS[plating.metalKey]) set.add(plating.metalKey);
    }
    return set;
  }
  function cosmeticFinishUnlocked(metalKey) { return cosmeticFinishUnlocks().has(metalKey); }
  function unlockCosmeticFinish(metalKey) {
    const metal = deps.METAL_DEFS[metalKey];
    if (!metal) return { ok: false };
    if (cosmeticFinishUnlocked(metalKey)) { deps.showToast(`${metal.label} finish is already unlocked.`, false); return { ok: false, reason: 'owned' }; }
    const motes = Math.max(0, Number(deps.getGearInventory()?.motesOfProwess) || 0);
    if (motes < COSMETIC_FINISH_MOTE_COST) { deps.showToast(`Need ${COSMETIC_FINISH_MOTE_COST} Motes of Prowess to unlock the ${metal.label} finish.`, false); return { ok: false, reason: 'motes' }; }
    const mutate = () => {
      const gear = deps.getGearInventory();
      gear.motesOfProwess = Math.max(0, Number(gear.motesOfProwess) || 0) - COSMETIC_FINISH_MOTE_COST;
      gear.cosmeticFinishUnlocks = [...new Set([...(Array.isArray(gear.cosmeticFinishUnlocks) ? gear.cosmeticFinishUnlocks : []), metalKey])];
      return { ok: true };
    };
    const result = window.GearMemberTransaction?.run ? window.GearMemberTransaction.run({ mutate }) : (mutate(), deps.saveGearInventory(), { ok: true });
    if (!result?.ok) { deps.showToast('The unlock could not be saved; no motes were spent.', false); return result || { ok: false }; }
    deps.showToast(`Unlocked the ${metal.label} finish for every weapon!`, true);
    renderMetalCraftShopPage();
    return result;
  }

  function applyMetalToolPlating(itemKey, choice) {
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    const gearInventory = deps.getGearInventory();
    if (!gearInventory?.tools?.[itemKey] || !def?.metalKey) return;
    if (choice === 'clear') {
      const plating = deps.toolPlating(itemKey);
      if (!plating) { deps.showToast('No plating to clear.', false); return; }
      const refundMetal = plating.mode === 'cosmetic' ? plating.metalKey : def.metalKey;
      const paidBars = !(plating.mode === 'cosmetic' && plating.unlocked); // Unlocked finishes never consumed bars; legacy bar-paid plating still refunds.
      if (paidBars) deps.inventory[deps.metalBarItemKey(refundMetal)] = Math.min(window.InventoryStacks.MAX_TOTAL, (deps.inventory[deps.metalBarItemKey(refundMetal)] || 0) + PLATE_BAR_COST);
      deps.clearToolPlating(itemKey);
      deps.showToast(paidBars ? 'Cleared plating/pattern — back to live verdigris, materials returned.' : 'Cleared the finish — back to live verdigris. The finish stays unlocked.', true);
    } else if (choice.startsWith('unlock:')) {
      unlockCosmeticFinish(choice.slice('unlock:'.length));
      return; // Unlocking renders the shop itself; applying is a separate, cheap step.
    } else if (choice.startsWith('cosmetic:')) {
      const metalKey = choice.slice('cosmetic:'.length);
      const metal = deps.METAL_DEFS[metalKey];
      if (!metal) return;
      if (!cosmeticFinishUnlocked(metalKey)) { deps.showToast(`Unlock the ${metal.label} finish first.`, false); return; }
      if ((deps.inventory.gold || 0) < PLATE_LABOR_GOLD) { deps.showToast('Not enough gold.', false); return; }
      deps.inventory.gold -= PLATE_LABOR_GOLD;
      deps.setToolPlating(itemKey, 'cosmetic', metalKey, { unlocked: true });
      deps.showToast(`Finished in ${metal.label}.`, true);
    } else if (choice === 'resistant') {
      const metalKey = def.metalKey;
      const metal = deps.METAL_DEFS[metalKey];
      if (!metal) return;
      const barKey = deps.metalBarItemKey(metalKey);
      if ((deps.inventory[barKey] || 0) < PLATE_BAR_COST) { deps.showToast(`Not enough ${metal.label} bars.`, false); return; }
      if ((deps.inventory.gold || 0) < PLATE_LABOR_GOLD) { deps.showToast('Not enough gold.', false); return; }
      deps.inventory[barKey] -= PLATE_BAR_COST;
      deps.clampInventoryStack(barKey);
      deps.inventory.gold -= PLATE_LABOR_GOLD;
      deps.setToolPlating(itemKey, 'resistant', metalKey);
      deps.showToast('Applied a verdigris-resistant coat.', true);
    } else {
      return;
    }
    deps.refreshMetalToolWorldTexture(itemKey);
    renderMetalCraftShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  // Opens the (agnostic, reusable) pattern authoring modal against this
  // literal tool's own sprite, so the player can hand-draw which parts of a
  // fully-grown (mastery 5) weapon get stripped back to bare metal — see
  // toolVerdigrisPatternEligible/setToolVerdigrisPattern (game.js) and
  // pattern-authoring.js. Costs the same as any other plating service; a
  // player can reopen this at any time to redraw an already-authored
  // pattern (paying again, same as re-plating).
  // A per-tool "Custom" pattern's motif may live in MotifStore instead of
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

  // The library shortcut and full editor share the same purchase and ownership checks.
  function applyVerdigrisPattern(itemKey, patternData, sourceLibraryId) {
    const def = deps.TOOL_ITEM_DEFS[itemKey]; // Resolve the live item again at commit time.
    if (!patternData || !def?.metalKey || !deps.getGearInventory()?.tools?.[itemKey] || !deps.toolVerdigrisPatternEligible(itemKey)) return false;
    const baseMetal = deps.METAL_DEFS[def.metalKey]; // Determines the existing plating material cost.
    const barKey = deps.metalBarItemKey(def.metalKey);
    if ((deps.inventory[barKey] || 0) < PLATE_BAR_COST) { deps.showToast(`Not enough ${baseMetal.label} bars.`, false); return false; }
    if ((deps.inventory.gold || 0) < PLATE_LABOR_GOLD) { deps.showToast('Not enough gold.', false); return false; }
    deps.inventory[barKey] -= PLATE_BAR_COST;
    deps.clampInventoryStack(barKey);
    deps.inventory.gold -= PLATE_LABOR_GOLD;
    deps.setToolVerdigrisPattern(itemKey, patternData, sourceLibraryId);
    deps.refreshMetalToolWorldTexture(itemKey);
    deps.showToast('Verdigris carefully stripped into a pattern.', true);
    renderMetalCraftShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
    return true;
  }

  function updateToolPatternPlacement(itemKey, pattern) {
    const active = deps.toolPlating(itemKey); // Read the latest authoritative plating, not a stale shop-row capture.
    if (!pattern || active?.mode !== 'pattern' || !deps.getGearInventory()?.tools?.[itemKey]) return false;
    const sourceId = active.patternLibraryId || active.pattern?.sourcePatternLibraryId || pattern.sourcePatternLibraryId; // Retain provenance separately from an unmodified-library reference.
    const snapshot = sourceId ? { ...pattern, sourcePatternLibraryId: sourceId } : { ...pattern };
    // game.js stores a reference INSTEAD of a snapshot when the third argument is non-null.
    // An edited frame must use a snapshot; this also makes the tool's existing icon cache key include the new placement.
    deps.setToolVerdigrisPattern(itemKey, snapshot, null);
    deps.refreshMetalToolWorldTexture(itemKey);
    deps.saveMemberWorldData();
    return true;
  }

  async function openVerdigrisPatternEditor(itemKey) {
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    const baseMetal = deps.METAL_DEFS[def.metalKey];
    const existing = deps.toolPlating(itemKey);
    const initialPattern = await resolvedForEditing(existing?.mode === 'pattern' ? (existing.pattern || (existing.patternLibraryId ? window.PatternLibrary?.getById?.(existing.patternLibraryId) : null)) : null);

    window.PatternAuthoring?.openEditor({
      title: `Author verdigris removal — ${def.label}`,
      motifHint: 'Draw the motif to strip back to bare metal — everything else stays fully oxidized.',
      initialPattern,
      initialPatternLibraryId: existing?.mode === 'pattern' ? (existing.patternLibraryId || null) : null,
      library: window.PatternLibrary ? {
        list: () => window.PatternLibrary.listAvailable(),
        get: (id) => window.PatternLibrary.getById(id),
        save: (label, patternData) => window.PatternLibrary.saveToLibrary(label, patternData),
        remove: (id) => window.PatternLibrary.removeSaved(id),
      } : null,
      renderPreview: (patternData) => window.ToolMetalRecolor?.getRecoloredCanvas(def.sprite, {
        targetHex: baseMetal.hex,
        verdigrisHex: baseMetal.verdigrisHex,
        oxidationAmount: 1,
        authoredPattern: patternData,
      }),
      onSave: (patternData, sourceLibraryId) => applyVerdigrisPattern(itemKey, patternData, sourceLibraryId),
    });
  }

  // One-line combat specialization for a structural metal (combat only; work efficacy is rank-based).
  function materialSummary(metalKey) {
    const d = window.MetalReinforcement?.describeMaterial?.(metalKey);
    if (!d) return '';
    if (d.neutral) return 'Balanced: no combat bonus or penalty';
    return [...d.bonuses, ...d.penalties].join(' · ');
  }

  // Bars the item originally cost to forge; every reforge consumes the same
  // number of the item's own structural bars (larger modular weapons cost more).
  function forgeBaseBars(itemKey) {
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    if (def?.modular) return Math.max(0, Number(window.ModularWeapons?.getConfig?.()?.craftCost?.bars) || CRAFT_BAR_COST);
    return CRAFT_BAR_COST;
  }
  const oreItemKey = oreKey => (deps.metalOreItemKey ? deps.metalOreItemKey(oreKey) : 'ore_' + oreKey);
  const stock = key => Math.max(0, Number(deps.inventory[key]) || 0); // Missing/NaN stacks count as zero, never as "enough".

  function nextReforge(itemKey) {
    const current = deps.toolReinforcementProgress(itemKey);
    return current ? window.MetalReinforcement?.next(current, { baseBars: forgeBaseBars(itemKey) }) : null;
  }

  // Each purchase advances exactly one reforge rank. The tool keeps its literal
  // item key, structural metal, sprite/verdigris, plating and independent mastery.
  // Everything is validated before anything is removed, and the whole change
  // commits through GearMemberTransaction (rolled back if the save fails).
  function reinforceMetalTool(itemKey) {
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    if (!def?.metalKey || !deps.getGearInventory()?.tools?.[itemKey]) return;
    const next = nextReforge(itemKey); // Only the immediate next rank may be purchased.
    if (!next) { deps.showToast('This weapon cannot be reforged any further yet.', false); return; }
    const oreKey = oreItemKey(next.oreKey);
    const barKey = deps.metalBarItemKey(def.metalKey);
    const oreLabel = window.MetalReinforcement.MATERIAL_BY_KEY[next.oreKey]?.label || next.oreKey;
    if (stock(oreKey) < next.oreCount) { deps.showToast(`Need ${next.oreCount} ${oreLabel} Ore for ${next.label}.`, false); return; }
    if (stock(barKey) < next.bars) { deps.showToast(`Need ${next.bars} ${deps.METAL_DEFS[def.metalKey].label} bars to reforge.`, false); return; }
    if (stock('gold') < next.gold) { deps.showToast("Not enough gold for the smith's labor.", false); return; }
    const api = window.MetalReinforcement;
    const apply = () => {
      deps.inventory[oreKey] = stock(oreKey) - next.oreCount;
      deps.inventory[barKey] = stock(barKey) - next.bars;
      deps.inventory.gold = stock('gold') - next.gold;
      deps.clampInventoryStack(oreKey);
      deps.clampInventoryStack(barKey);
      const gear = deps.getGearInventory();
      gear.toolReinforcement ||= {};
      gear.toolReinforcement[itemKey] = { version: api.RECORD_VERSION, rank: next.rank };
      return { ok: true };
    };
    // One gear + world-member write; ore, bars, gold and the rank all roll back together on failure.
    const result = window.GearMemberTransaction?.run
      ? window.GearMemberTransaction.run({ inventoryKeys: [oreKey, barKey], mutate: apply })
      : (apply(), deps.saveGearInventory(), { ok: true });
    if (!result?.ok) { deps.showToast('The reforge could not be saved; nothing was spent.', false); return; }
    deps.showToast(`${def.label} reforged to ${next.label}!`, true);
    renderMetalCraftShopPage();
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
  }

  // Uses the same recolorer, source sprite and oxidation cadence as the metal icon/editor.
  function toolPreview(itemKey, choice, fresh = false) {
    const def = deps?.TOOL_ITEM_DEFS[itemKey]; // Literal modular or ordinary equipment definition.
    if (!def) return null;
    const base = deps.METAL_DEFS[def.metalKey]; // The weapon's actual underlying alloy.
    if (!base) return null;
    let active = fresh ? null : deps.toolPlating(itemKey);
    let note = fresh ? 'Newly forged' : 'Current finish';
    if (choice === 'clear') { active = null; note = 'Proposed: live verdigris'; }
    else if (choice === 'resistant') { active = { mode: 'resistant' }; note = 'Proposed: resistant coat'; }
    else if (choice?.startsWith('cosmetic:')) { active = { mode: 'cosmetic', metalKey: choice.slice(9) }; note = 'Proposed: cosmetic finish'; }
    else if (choice?.startsWith('unlock:')) { active = { mode: 'cosmetic', metalKey: choice.slice(7) }; note = `Unlock required: ${COSMETIC_FINISH_MOTE_COST} Motes of Prowess`; }
    else if (choice?.startsWith('library-pattern:')) {
      active = { mode: 'pattern', patternLibraryId: choice.slice('library-pattern:'.length) };
      note = 'Proposed: verdigris removal';
    }
    const metal = active?.mode === 'cosmetic' ? (deps.METAL_DEFS[active.metalKey] || base) : base;
    const pattern = active?.mode === 'pattern' ? (active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null) : null;
    const amount = fresh ? 0 : Math.round(deps.toolVerdigrisFraction(itemKey) * 10) / 10;
    const clean = active?.mode === 'cosmetic' || active?.mode === 'resistant';
    const assembly = def.weaponAssembly?.flail ? def.weaponAssembly : window.WEAPON_SPRITE_ASSEMBLY_CONFIG?.weapons?.[def.shapeKey];
    return { label: def.label, sprite: def.sprite, note, assembly: assembly?.flail ? assembly : null, options: {
      targetHex: metal.hex, verdigrisHex: clean ? null : base.verdigrisHex,
      oxidationAmount: clean ? 0 : pattern ? 1 : amount, authoredPattern: pattern,
      carving: fresh ? null : window.WoodEngraving?.toolCarving(itemKey) || null,
    } };
  }

  // ── Menu layout ─────────────────────────────────────────────────────────
  // Four pages instead of one long scroll: Forge (standard tools), Foundry
  // (custom haft + head), Armor (metal clothing), My Gear (finishes and
  // reforging for everything already owned). Weapons are picked by picture.
  let activeTab = 'forge';
  let forgeMetal = null; // Selected metal on the Forge page.
  let gearSelection = null; // Preview key of the owned item open on My Gear.
  let lastPanelEpoch = 0; // Changes only when the main menu dispatches this panel, not when an action redraws it.

  function finishStatusText(itemKey) {
    const plating = deps.toolPlating(itemKey);
    if (plating?.mode === 'cosmetic') return `${deps.METAL_DEFS[plating.metalKey]?.label || plating.metalKey} finish — clean metal, verdigris hidden`;
    if (plating?.mode === 'resistant') return 'Resistant coat — stays clean, no verdigris';
    if (plating?.mode === 'pattern') {
      const library = plating.patternLibraryId ? window.PatternLibrary?.getById?.(plating.patternLibraryId) : null;
      return `Verdigris pattern${library?.label ? ' “' + library.label + '”' : ''} — motif stripped to bare metal`;
    }
    const level = deps.toolMasteryLevel(itemKey);
    return `Live verdigris, ${Math.round(deps.toolVerdigrisFraction(itemKey) * 100)}% grown` + (level >= 5 ? '' : ' — it spreads as Mastery rises');
  }

  function currentFinishValue(itemKey) {
    const plating = deps.toolPlating(itemKey);
    if (!plating) return 'clear';
    if (plating.mode === 'resistant') return 'resistant';
    if (plating.mode === 'cosmetic') return 'cosmetic:' + plating.metalKey;
    if (plating.mode === 'pattern') return plating.patternLibraryId ? 'library-pattern:' + plating.patternLibraryId : 'keep';
    return 'keep';
  }

  function renderForgeTab(panel) {
    const ui = window.SmithyMenuUI;
    const shapes = deps.UNLOCKED_TOOL_SHAPES;
    const metals = deps.VERDIGRIS_METAL_KEYS;
    if (!shapes.length || !metals.length) { panel.appendChild(ui.el('p', 'smithy-hint', 'No tool shapes discovered yet.')); return; }
    if (!metals.includes(forgeMetal)) forgeMetal = metals[0];
    const gearInventory = deps.getGearInventory();
    const ownedIn = shape => metals.filter(metal => gearInventory?.tools?.[deps.craftedToolItemKey(shape, metal)]).length;
    panel.appendChild(ui.pictureGrid({
      label: '1 · Choose a tool or weapon',
      items: shapes.map(key => {
        const shape = deps.TOOL_SHAPE_DEFS[key];
        const owned = ownedIn(key);
        const recipe = deps.craftedToolItemKey(key, forgeMetal); // Thumbnail is the real forged sprite in the chosen metal, flail heads included.
        return { key, label: shape.label, icon: shape.icon, note: owned ? `${owned}/${metals.length} metals` : '',
          ...(deps.TOOL_ITEM_DEFS[recipe] ? { visual: () => toolPreview(recipe, undefined, true) } : { sprite: shape.baseSprite || shape.sprite }) };
      }),
      value: metalCraftActiveShape,
      onPick: key => { metalCraftActiveShape = key; renderMetalCraftShopPage(); window.SmithyItemPreview?.saved('forge-recipe'); },
    }));
    const forgeBars = window.MetalReinforcement.forgeBarCost(CRAFT_BAR_COST, forgeMetal, deps.METAL_DEFS); // Visible smithing bar cost matches purchase validation.
    const ownedBars = deps.inventory[deps.metalBarItemKey(forgeMetal)] || 0;
    const itemKey = deps.craftedToolItemKey(metalCraftActiveShape, forgeMetal);
    const alreadyOwned = !!gearInventory?.tools?.[itemKey];
    const fields = ui.el('div', 'smithy-fields');
    fields.appendChild(ui.metalSelect({ label: '2 · Metal', keys: metals, metals: deps.METAL_DEFS, value: forgeMetal,
      optionLabel: key => deps.METAL_DEFS[key].label + (gearInventory?.tools?.[deps.craftedToolItemKey(metalCraftActiveShape, key)] ? ' ✓ owned' : ` (${deps.inventory[deps.metalBarItemKey(key)] || 0} bars)`),
      onChange: value => { forgeMetal = value; renderMetalCraftShopPage(); window.SmithyItemPreview?.saved('forge-recipe'); } }));
    panel.appendChild(fields);
    const card = ui.el('div', 'shop-row smithy-card');
    const info = ui.el('div', 'sh-info');
    info.appendChild(ui.el('div', 'sh-name', `${deps.METAL_DEFS[forgeMetal].label} ${deps.TOOL_SHAPE_DEFS[metalCraftActiveShape].label}`));
    info.appendChild(ui.el('div', 'sh-desc', materialSummary(forgeMetal)));
    info.appendChild(ui.el('div', 'sh-desc', `Bars: ${ownedBars}/${forgeBars}${alreadyOwned ? ' · already smithed' : ''}`));
    info.appendChild(ui.el('div', 'sh-price', `${forgeBars} bars + ${CRAFT_LABOR_GOLD}g`));
    card.appendChild(info);
    const button = ui.el('button', 'shop-buy-btn', alreadyOwned ? 'Owned' : 'Smith');
    button.type = 'button';
    button.dataset.metal = forgeMetal;
    button.disabled = alreadyOwned;
    button.onclick = () => craftMetalTool(metalCraftActiveShape, forgeMetal);
    card.appendChild(button);
    window.SmithyItemPreview?.register(card, 'forge-recipe', () => toolPreview(itemKey, undefined, true));
    panel.appendChild(card);
    panel.appendChild(ui.el('p', 'smithy-hint', 'Every metal costs the same; each trades combat bonuses for penalties. Owned tools get finishes and reforging under My Gear.'));
  }

  function renderToolDetail(panel, itemKey, previewKey) {
    const ui = window.SmithyMenuUI;
    const def = deps.TOOL_ITEM_DEFS[itemKey];
    const gearInventory = deps.getGearInventory();
    const plating = deps.toolPlating(itemKey);
    const reinforcement = deps.toolReinforcementProgress(itemKey); // Current saved reforge rank (legacy saves already converted).
    const card = ui.el('div', 'shop-row smithy-card smithy-detail mc-tool-row');
    const info = ui.el('div', 'sh-info');
    info.appendChild(ui.el('div', 'sh-name', def.label));
    info.appendChild(ui.el('div', 'sh-desc', `Mastery ${deps.toolMasteryLevel(itemKey)}/5 · ${materialSummary(def.metalKey)}`));

    // Reforge: one rank at a time, with what is still missing spelled out.
    const reforge = ui.el('div', 'smithy-subsection');
    reforge.appendChild(ui.el('div', 'smithy-subsection-title', 'Reforge'));
    const next = nextReforge(itemKey); // The one affordable-or-unaffordable step shown in the shop.
    if (reinforcement) reforge.appendChild(ui.el('div', 'smithy-current', `Now: ${reinforcement.label} (${reinforcement.displayRank}/${reinforcement.maxRank + 1}) · Power ${reinforcement.multiplier.toFixed(3)}×`));
    if (next) {
      const oreLabel = window.MetalReinforcement.MATERIAL_BY_KEY[next.oreKey]?.label || next.oreKey;
      const oreOwned = stock(oreItemKey(next.oreKey));
      const barsOwned = stock(deps.metalBarItemKey(def.metalKey));
      reforge.appendChild(ui.el('div', 'sh-desc', `Next: ${next.label} → ${next.multiplier.toFixed(3)}× · ${oreLabel} Ore ${oreOwned}/${next.oreCount} · ${deps.METAL_DEFS[def.metalKey].label} bars ${barsOwned}/${next.bars} · ${next.gold}g`));
      const button = ui.el('button', 'shop-buy-btn mc-reinforce-btn', `Reforge to ${next.label}`);
      button.type = 'button';
      button.onclick = () => { window.SmithyItemPreview?.saved(previewKey); reinforceMetalTool(itemKey); };
      reforge.appendChild(button);
    } else reforge.appendChild(ui.el('div', 'sh-desc', 'No further reforge is possible yet.'));
    info.appendChild(reforge);

    // Finish: the dropdown starts on what the weapon has NOW, so Apply never
    // silently reverts a pattern to plain verdigris.
    const finish = ui.el('div', 'smithy-subsection');
    finish.appendChild(ui.el('div', 'smithy-subsection-title', 'Finish'));
    finish.appendChild(ui.el('div', 'smithy-current', 'Now: ' + finishStatusText(itemKey)));
    const current = currentFinishValue(itemKey);
    const unlocked = cosmeticFinishUnlocks(); // One read per render; unlocks are shared by every weapon.
    const others = Object.keys(deps.METAL_DEFS).filter(k => k !== def.metalKey);
    const patternEligible = deps.toolVerdigrisPatternEligible(itemKey);
    const library = patternEligible ? (window.PatternLibrary?.listAvailable?.() || []).map(entry => ({ value: 'library-pattern:' + entry.id, label: entry.label || entry.id })) : [];
    const currentLabel = current.startsWith('library-pattern:') ? window.PatternLibrary?.getById?.(current.slice('library-pattern:'.length))?.label : null;
    if (current.startsWith('library-pattern:') && !library.some(option => option.value === current)) library.unshift({ value: current, label: currentLabel ? 'Current: ' + currentLabel : 'Current pattern' });
    const motes = Math.max(0, Number(gearInventory?.motesOfProwess) || 0);
    const chooser = window.SmithyMenuUI.finishChooser({
      ariaLabel: 'Weapon finish',
      current, currentPattern: plating?.mode === 'pattern' ? plating.pattern : null,
      groups: [
        { label: 'Plain', options: [
          { value: 'clear', label: 'Live verdigris (grows with Mastery)' },
          { value: 'resistant', label: `Resistant coat — stays clean ${deps.METAL_DEFS[def.metalKey].label}` },
        ] },
        { label: 'Metal finishes (unlocked)', options: others.filter(k => unlocked.has(k)).map(k => ({ value: 'cosmetic:' + k, label: deps.METAL_DEFS[k].label })) },
        { label: `Unlock a finish (${COSMETIC_FINISH_MOTE_COST} motes · you have ${motes})`, options: others.filter(k => !unlocked.has(k)).map(k => ({ value: 'unlock:' + k, label: deps.METAL_DEFS[k].label })) },
        { label: patternEligible ? 'Verdigris patterns' : 'Verdigris patterns (unlock at Mastery 5)', options: [
          ...(current === 'keep' ? [{ value: 'keep', label: 'Current pattern (adjusted)' }] : []),
          ...library, // Includes the current library pattern even below Mastery 5, so the dropdown never opens blank.
          ...(patternEligible ? [{ value: 'pattern', label: 'Draw / edit a pattern…' }] : [{ value: 'pattern-locked', label: 'Reach Mastery 5 to strip new patterns', disabled: true }]),
        ] },
      ],
      describe: value => value === 'pattern' ? { label: 'Open pattern editor…' }
        : !value || value === current || value === 'keep' || value === 'pattern-locked' ? { label: 'Current finish', disabled: true }
        : value === 'clear' ? { label: 'Strip back to live verdigris' }
        : value.startsWith('unlock:') ? { label: `Unlock — ${COSMETIC_FINISH_MOTE_COST} motes`, disabled: motes < COSMETIC_FINISH_MOTE_COST }
        : value.startsWith('cosmetic:') ? { label: `Apply — ${PLATE_LABOR_GOLD}g` }
        : { label: `Apply — ${PLATE_BAR_COST} bar + ${PLATE_LABOR_GOLD}g` },
      onPreview: value => window.SmithyItemPreview?.choose(previewKey, value),
      onApply: choice => {
        window.SmithyItemPreview?.choose(previewKey, choice);
        if (choice === 'pattern') { openVerdigrisPatternEditor(itemKey); return; }
        if (choice.startsWith('library-pattern:')) {
          const patternId = choice.slice('library-pattern:'.length); // Selected owned library motif, without the authoring editor.
          const pattern = window.PatternLibrary?.getById?.(patternId);
          if (pattern) applyVerdigrisPattern(itemKey, pattern, patternId);
          else deps.showToast('That pattern is unavailable.', false);
          return;
        }
        applyMetalToolPlating(itemKey, choice);
      },
    });
    finish.appendChild(chooser.element);
    if (plating?.mode === 'pattern') {
      const placement = ui.el('div', 'smithy-pattern-placement');
      placement.appendChild(ui.el('div', 'smithy-subsection-title', 'Pattern placement'));
      placement.appendChild(ui.el('div', 'smithy-hint', 'Changes here apply instantly and are free — no Apply needed.'));
      finish.appendChild(placement);
      window.PatternQuickControls?.mount(placement, {
        title: 'Verdigris pattern placement',
        summary: 'Fine-tune scale, position and rotation',
        randomLabel: 'Randomize framing',
        getPattern: () => {
          const active = deps.toolPlating(itemKey);
          return active?.mode === 'pattern' ? (active.pattern || window.PatternLibrary?.getById?.(active.patternLibraryId) || null) : null;
        },
        onChange: pattern => {
          if (updateToolPatternPlacement(itemKey, pattern)) window.SmithyItemPreview?.saved(previewKey);
        }, // No second plating charge for instance placement edits.
      });
    }
    info.appendChild(finish);

    card.appendChild(info);
    window.SmithyItemPreview?.register(card, previewKey, choice => toolPreview(itemKey, choice));
    panel.appendChild(card);
  }

  function gearEntries() {
    const gearInventory = deps.getGearInventory();
    const tools = Object.keys(gearInventory?.tools || {}).filter(key => gearInventory.tools[key] && deps.TOOL_ITEM_DEFS[key]?.metalKey);
    const equipped = window.EquipmentPanel?.equippedGearSnapshot?.(); // Current gear assignments, independent of acquisition order.
    return [
      ...tools.map(itemKey => ({ key: 'tool:' + itemKey, label: deps.TOOL_ITEM_DEFS[itemKey].label, icon: deps.TOOL_ITEM_DEFS[itemKey].icon, equipped: equipped?.toolKeys.has(itemKey),
        visual: () => toolPreview(itemKey), renderDetail: host => renderToolDetail(host, itemKey, 'tool:' + itemKey) })),
      ...(window.MetalArmorSystem?.smithyGearItems?.() || []),
    ].sort((a, b) => Number(!!b.equipped) - Number(!!a.equipped));
  }

  function renderGearTab(panel, resetSelection = false) {
    const ui = window.SmithyMenuUI;
    const entries = gearEntries(); // Re-evaluate eligibility and equipped order after every rebuild.
    if (!entries.length) { panel.appendChild(ui.el('p', 'smithy-hint', 'Nothing smithed yet. Weapons and metal clothing you own appear here for finishes and reforging.')); return; }
    if (resetSelection || !entries.some(entry => entry.key === gearSelection)) gearSelection = entries[0].key;
    panel.appendChild(ui.pictureGrid({ label: `Your metal gear · Motes of Prowess: ${Math.max(0, Number(gearInventory?.motesOfProwess) || 0)}`,
      items: entries.map(entry => ({ key: entry.key, label: entry.label, icon: entry.icon, note: entry.equipped ? "Equipped" : "", visual: entry.visual })),
      value: gearSelection, onPick: key => { gearSelection = key; renderMetalCraftShopPage(); window.SmithyItemPreview?.saved(key); } }));
    entries.find(entry => entry.key === gearSelection).renderDetail(panel);
  }

  function renderMetalCraftShopPage({ resetSelection = false } = {}) {
    const epoch = window.MenuPanelRenderers?.renderEpoch?.('metalCraftShop') || 0; // A newly opened shop starts at equipped gear.
    resetSelection ||= epoch !== lastPanelEpoch;
    lastPanelEpoch = epoch;
    window.WeaponTrustVisits?.syncSmithingShapeUnlocks?.();
    if (!deps.UNLOCKED_TOOL_SHAPES.includes(metalCraftActiveShape)) metalCraftActiveShape = deps.UNLOCKED_TOOL_SHAPES[0];
    const goldEl = document.getElementById('mcGoldDisplay');
    if (goldEl) goldEl.innerHTML = `${deps.inventory.gold || 0}<span class="wallet-unit">g</span>`;
    const title = document.querySelector('#mpMetalCraftShop .menu-section-title'); // Reflects the permanent building upgrade in the existing shop header.
    if (title) title.textContent = window.TownMine?.hasImprovement?.('foundry') ? "Sloomi & Kzubug's Foundry" : "Sloomi & Kzubug's Smithing Counter";
    const list = document.getElementById('metalCraftShopList');
    if (!list || !window.SmithyMenuUI) return;
    const ui = window.SmithyMenuUI;
    const scrollHost = document.getElementById('smithyShopControls'); // Preserve the player's reading position when the list is rebuilt.
    const tabs = [
      { key: 'forge', label: '🔨 Forge' },
      ...(window.FoundryShop && window.TownMine?.improvementStatus?.('foundry') ? [{ key: 'foundry', label: '⚒️ Foundry' }] : []),
      ...(window.MetalArmorSystem?.ARMOR_BLUEPRINTS && Object.keys(window.MetalArmorSystem.ARMOR_BLUEPRINTS).length ? [{ key: 'armor', label: '🛡 Armor' }] : []),
      { key: 'gear', label: '✨ My Gear' },
    ];
    if (!tabs.some(tab => tab.key === activeTab)) activeTab = 'forge';
    const sameTab = list.dataset.smithyPage === activeTab;
    const scrollTop = sameTab ? (scrollHost?.scrollTop || 0) : 0; // A new page starts at its top.
    list.dataset.smithyPage = activeTab;
    window.SmithyItemPreview?.begin();
    list.innerHTML = '';
    list.appendChild(ui.tabs(tabs, activeTab, key => { activeTab = key; renderMetalCraftShopPage(); }));
    const panel = ui.el('div', 'smithy-tab-panel');
    panel.setAttribute('role', 'tabpanel');
    list.appendChild(panel);
    if (activeTab === 'forge') renderForgeTab(panel);
    else if (activeTab === 'foundry') window.FoundryShop.render(panel);
    else if (activeTab === 'armor') window.MetalArmorSystem?.renderSmithyCraftSection?.(panel); // Registered armor blueprints can occupy any clothing slot; finishes for owned pieces live under My Gear.
    else renderGearTab(panel, resetSelection || !sameTab);
    window.SmithyItemPreview?.finish();
    if (scrollHost) scrollHost.scrollTop = scrollTop;
  }

  window.MetalCraftShop = {
    init,
    render: renderMetalCraftShopPage,
    refreshAllMetalToolWorldTextures,
    toolPreview, // Gear thumbnails reuse the same complete, finished assembly preview.
    __test: Object.freeze({ gearEntries, craftMetalTool, resolvedForEditing, updateToolPatternPlacement, cosmeticFinishUnlocks, unlockCosmeticFinish, applyMetalToolPlating, COSMETIC_FINISH_MOTE_COST }),
  };
})();
