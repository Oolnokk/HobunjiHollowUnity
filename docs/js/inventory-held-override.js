(() => {
  'use strict';
  if (window.InventoryHeldOverride) return;

  let equipmentDeps = null; // Used to read/write game.js's existing manualHeldItem slot and inventory counts.
  let itemDeps = null; // Used by direct Inventory actions to resolve canonical item metadata and refresh/save bag state.
  let actionRaw = null; // Used to control the real heldMode/activeItemIndex without the arch-facing wrappers recursing.
  let hudRawCycle = null; // Used to let the inventory scroll relinquish a manual Hold before normal cycling.
  let originalWheelEligible = null; // Used to preserve the canonical item-arch eligibility rules underneath the one-item override.
  let clearQueued = false; // Used to coalesce stale/empty held-item cleanup discovered during wheel filtering.
  let directUseObserver = null; // Used to keep the Inventory detail's direct-use button synchronized with existing renderers.
  let directUseQueued = false; // Used to coalesce Inventory detail mutations into one direct-use render pass.
  let lastDirectUse = null; // Used by mobile-safe diagnostics to report the most recent Inventory action attempt.
  let lastDirectUseUi = null; // Used by diagnostics to explain why a direct-use button did or did not resolve.
  let clickedDetailKey = null; // Tracks the actual Pack slot clicked so the item-detail action does not scan every owned item after each DOM mutation.

  const state = {
    manualKey: null, // Used to remember which off-arch bag item currently owns the held-item override.
    previousWheelKey: null, // Used to restore the arch's prior real selection when the override ends.
    previousHeldMode: null, // Used only when the player explicitly presses "Holding — Stop".
    pendingSnapshot: null, // Used to capture pre-click state before game.js changes manualHeldItem in the Hold button callback.
    lastEvent: null, // Used by mobile-safe diagnostics.
  };

  function rawManualHeldItem() {
    return equipmentDeps?.getManualHeldItem?.() || null;
  }

  function rawManualBagKey() {
    const held = rawManualHeldItem();
    return held?.kind === 'bagItem' && held.key ? held.key : null;
  }

  function liveManualBagKey() {
    const key = rawManualBagKey();
    if (!key) return null;
    return (Number(equipmentDeps?.inventory?.[key]) || 0) > 0 ? key : null;
  }

  function rawStacks() {
    return actionRaw?.getInventoryStackItems?.() || [];
  }

  function rawActiveWheelKey() {
    const stacks = rawStacks();
    if (!stacks.length) return null;
    const index = Math.max(0, Math.min(stacks.length - 1, Number(actionRaw?.getActiveItemIndex?.()) || 0));
    return stacks[index]?.key || null;
  }

  function refreshHeldUi() {
    window.HudUpdate?.refreshItemScroll?.();
    actionRaw?.refreshActionBar?.();
  }

  function restoreWheelKey(key) {
    if (!actionRaw?.setActiveItemIndex) return -1;
    const stacks = rawStacks();
    if (!stacks.length) {
      actionRaw.setActiveItemIndex(0);
      return -1;
    }
    const index = key ? stacks.findIndex(item => item?.key === key) : -1;
    const safe = index >= 0 ? index : Math.max(0, Math.min(stacks.length - 1, Number(actionRaw.getActiveItemIndex?.()) || 0));
    actionRaw.setActiveItemIndex(safe);
    return safe;
  }

  function finishClear({ clearManual = false, restorePriorMode = false, reason = 'clear' } = {}) {
    if (!state.manualKey && !rawManualBagKey()) return false;
    const previousWheelKey = state.previousWheelKey;
    const previousHeldMode = state.previousHeldMode;
    const oldKey = state.manualKey || rawManualBagKey();

    if (clearManual && rawManualBagKey()) equipmentDeps?.setManualHeldItem?.(null);
    state.manualKey = null;
    state.previousWheelKey = null;
    state.previousHeldMode = null;
    state.pendingSnapshot = null;

    restoreWheelKey(previousWheelKey);
    if (restorePriorMode && previousHeldMode != null) actionRaw?.setHeldMode?.(previousHeldMode);
    state.lastEvent = { type: 'clear', key: oldKey, reason, restorePriorMode, at: Date.now() };
    refreshHeldUi();
    return true;
  }

  function queueExternalClear(reason, clearManual) {
    if (clearQueued) return;
    clearQueued = true;
    queueMicrotask(() => {
      clearQueued = false;
      finishClear({ clearManual, restorePriorMode: false, reason });
    });
  }

  function capturePreHoldSnapshot() {
    if (state.manualKey) {
      state.pendingSnapshot = {
        previousWheelKey: state.previousWheelKey,
        previousHeldMode: state.previousHeldMode,
      };
      return;
    }
    state.pendingSnapshot = {
      previousWheelKey: rawActiveWheelKey(),
      previousHeldMode: actionRaw?.getHeldMode?.() ?? null,
    };
  }

  function syncFromManualHold({ restorePriorModeOnClear = false } = {}) {
    const key = liveManualBagKey();
    if (!key) {
      const hadOverride = Boolean(state.manualKey);
      const selectedGarment = rawManualHeldItem()?.kind === 'clothing'; // A new garment Hold cannot restore the old tool mode.
      if (hadOverride) finishClear({ clearManual: false, restorePriorMode: restorePriorModeOnClear && !selectedGarment, reason: selectedGarment ? 'switch-to-clothing' : restorePriorModeOnClear ? 'hold-stop' : 'external-clear' });
      state.pendingSnapshot = null;
      return false;
    }

    if (state.manualKey !== key) {
      const snapshot = state.pendingSnapshot || {
        previousWheelKey: state.previousWheelKey || rawActiveWheelKey(),
        previousHeldMode: state.previousHeldMode ?? actionRaw?.getHeldMode?.() ?? null,
      };
      state.manualKey = key;
      state.previousWheelKey = snapshot.previousWheelKey || null;
      state.previousHeldMode = snapshot.previousHeldMode;
    }
    state.pendingSnapshot = null;

    const stacks = rawStacks();
    const index = stacks.findIndex(item => item?.key === key);
    if (index < 0) {
      state.lastEvent = { type: 'activate-failed', key, reason: 'not-in-resolved-stack', at: Date.now() };
      return false;
    }

    actionRaw?.setActiveItemIndex?.(index);
    actionRaw?.setHeldMode?.('item');
    state.lastEvent = { type: 'activate', key, previousWheelKey: state.previousWheelKey, previousHeldMode: state.previousHeldMode, at: Date.now() };
    refreshHeldUi();
    return true;
  }

  function releaseForNormalSelection(reason = 'normal-selection') {
    const bagReleased = finishClear({ clearManual: true, restorePriorMode: false, reason }); // Clear any prior off-wheel Hold still pending synchronization.
    const garmentReleased = rawManualHeldItem()?.kind === 'clothing'; // Selecting an item/tool must release a manually held garment.
    if (garmentReleased) {
      equipmentDeps?.setManualHeldItem?.(null); // Game owns the actual held-garment presentation cache.
      state.lastEvent = { type: 'clear-clothing', reason, at: Date.now() };
      refreshHeldUi();
    }
    return bagReleased || garmentReleased;
  }
  function hasManualSelection() {
    return !!liveManualBagKey() || rawManualHeldItem()?.kind === 'clothing'; // Both Pack Hold types share the normal-selection release policy.
  }

  function clearExhaustedBagHold(key) {
    if (!key || rawManualBagKey() !== key || liveManualBagKey()) return false;
    return finishClear({ clearManual: true, restorePriorMode: false, reason: 'consumed-last-copy' }); // Cleans the actual manual slot and restores wheel state after any final consumable.
  }

  function captureItemDeps(injected = {}) {
    if (!injected?.inventory) return;
    itemDeps = { ...itemDeps, ...injected }; // Merged because CookingSystem/FarmCrates expose complementary item helpers.
    scheduleDirectUseUi();
  }

  function canonicalDef(key) {
    return itemDeps?.ITEM_DEFS?.[key] || null;
  }

  function recipeScrollId(key, def) {
    const authored = def?.alchemyRecipeScrollId;
    if (authored && window.AlchemySystem?.RECIPE_DEFS?.[authored]) return authored;
    const match = /^alchemy_recipe_(.+)$/.exec(String(key || '')); // Generated physical recipe keys remain self-describing even before metadata sync.
    const keyed = match?.[1] || null;
    return keyed && window.AlchemySystem?.RECIPE_DEFS?.[keyed] ? keyed : null;
  }

  function techniqueScrollTier(key, def) {
    const authored = Number(def?.techniqueScrollTier) || 0;
    if (authored > 0) return authored;
    const scroll = Object.entries(window.TechniqueScrolls?.SCROLLS || {}).find(([, value]) => value?.key === key);
    return scroll ? Number(scroll[0]) || 0 : 0;
  }

  function hasUnlearnedLesson(key) {
    const def = canonicalDef(key); // Canonical inventory metadata, including dynamically registered lessons.
    if (!def) return false;
    const wagon = window.WagonUpgrades?.blueprintForItem?.(key); // Shared farm lesson, not a character mastery.
    if (wagon) return window.WagonGarage?.knownBlueprints?.().has(wagon.id) === false;
    const blueprint = window.CraftingPanel?.blueprintForItem?.(key); // Plans use the crafting owner's permanent knowledge.
    if (blueprint) return window.CraftingPanel.ownsBlueprint?.(blueprint) === false && !blueprint.moteOnly && !blueprint.masteryUnlockId;
    if (def.masteryUnlock) {
      const lesson = def.masteryUnlock; // Exact damage family, rank and mastery effect.
      return window.CombatProgression?.hasEffectUnlock?.(lesson.type, lesson.rank, lesson.effectId) === false;
    }
    if (def.battleTacticUnlock) return window.TechniqueScrolls?.isBattleTacticUnlocked?.(def.battleTacticUnlock) === false;
    if (def.combatManualAbilityId) return window.TechniqueScrolls?.isUnlocked?.(def.combatManualAbilityId) === false;
    const tier = techniqueScrollTier(key, def); // Randomized scrolls glow only if their roll can still teach something.
    if (tier > 0) return window.TechniqueScrolls?.hasUnlearnedTechniqueForTier?.(tier) === true;
    if (def.ammoPouchId) return window.RangedWeapons?.isSpecialAmmoUnlocked?.(def.ammoPouchId) === false;
    const recipe = recipeScrollId(key, def); // A known recipe can still be read but should not advertise new knowledge.
    return !!recipe && window.AlchemySystem?.isRecipeKnown?.(recipe) === false;
  }

  function unlearnedLessonScope(key) {
    if (!hasUnlearnedLesson(key)) return null;
    return window.WagonUpgrades?.blueprintForItem?.(key) ? 'farm' : 'character';
  }

  function inventoryUseAction(key) {
    const inventory = itemDeps?.inventory || equipmentDeps?.inventory;
    if (!key || !(Number(inventory?.[key]) > 0)) return null;
    const def = canonicalDef(key);
    if (!def) return null;

    const wagon = window.WagonUpgrades?.blueprintForItem?.(key); // Wagon lessons use the same Read control as character lessons.
    if (wagon) {
      const known = window.WagonGarage?.knownBlueprints?.().has(wagon.id);
      const canRead = window.WagonGarage?.canLearnBlueprint?.() === true;
      return { key, kind: 'wagonBlueprint', verb: known ? 'Already learned' : canRead ? 'Read' : 'Host reads', icon: def.icon || '📜',
        itemLabel: def.label || key, allowed: known === false && canRead };
    }
    const blueprint = window.CraftingPanel?.blueprintForItem?.(key); // Furniture recipe items share the bag's existing permanent-unlock Read action.
    if (blueprint) {
      const learned = !!window.CraftingPanel.ownsBlueprint(blueprint); // Leaves duplicate lessons intact for storage or sale.
      return { key, kind: 'furnitureBlueprint', verb: learned ? 'Already learned' : 'Read', icon: '📜', itemLabel: def.label || key, allowed: !learned && !blueprint.moteOnly && !blueprint.masteryUnlockId };
    }
    if (def.masteryUnlock) {
      const lesson = def.masteryUnlock; // Use the same unlock owner as the mastery spend boundary.
      const learned = !!window.CombatProgression?.hasEffectUnlock?.(lesson.type, lesson.rank, lesson.effectId); // The learned bonus persists, but reading consumes one copy.
      return { key, kind: 'masteryUnlock', verb: learned ? 'Already learned' : 'Read', icon: def.icon, itemLabel: def.label || key, allowed: !learned };
    }
    if (def.battleTacticUnlock) {
      const learned=window.TechniqueScrolls?.isBattleTacticUnlocked?.(def.battleTacticUnlock); // Preserve known duplicate lessons like mastery scrolls.
      const item=window.BattleTactics?.UNLOCK_ITEMS?.[def.battleTacticUnlock];
      return {key,kind:'battleTactic',verb:learned?'Already learned':item?.verb||'Read',icon:def.icon,itemLabel:def.label||key,allowed:learned===false&&!!window.TechniqueScrolls?.consumeBattleTacticItem};
    }
    if (def.combatManualAbilityId) {
      const learned = !!window.TechniqueScrolls?.isUnlocked?.(def.combatManualAbilityId); // Used to disable a manual whose exact technique is already known.
      return { key, kind: 'combatManual', verb: learned ? 'Already learned' : 'Read', icon: def.icon || '📕', itemLabel: def.label || key, allowed: !learned };
    }
    if (techniqueScrollTier(key, def) > 0) return { key, kind: 'techniqueScroll', verb: 'Read', icon: def.icon || '📜', itemLabel: def.label || key, allowed: true };
    if (def.mysteryDyePoolId) return { key, kind: 'mysteryDye', verb: 'Use', icon: def.icon || '🎨', itemLabel: def.label || key, allowed: true };
    if (def.ammoPouchId) {
      const learned = !!window.RangedWeapons?.isSpecialAmmoUnlocked?.(def.ammoPouchId);
      return { key, kind: 'ammoPouch', verb: learned ? 'Already learned' : 'Open', icon: def.icon || '👝', itemLabel: def.label || key, allowed: !learned };
    }
    if (def.isCookedFood) {
      const kind = window.CookingSystem?.foodUseKind?.(def); // Cooked tea shares the food owner but displays Drink.
      if (!kind) return null; // Match held classification, including preparation and use-mode restrictions.
      return { key, kind: 'cookedFood', verb: kind === 'foodDrink' ? 'Drink' : 'Eat', icon: def.icon || '🍲', itemLabel: def.label || key, allowed: true };
    }
    if (window.AlchemySystem?.REAGENT_DEFS?.[key]) return { key, kind: 'rawReagent', verb: 'Eat', icon: def.icon || '🌿', itemLabel: def.label || key, allowed: true };
    if (recipeScrollId(key, def)) return { key, kind: 'recipe', verb: 'Read', icon: def.icon || '📜', itemLabel: def.label || key, allowed: true };

    const potionPayload = window.AlchemySystem?.POTION_ITEMS?.[key] || window.AlchemySystem?.parseBrewedItemKey?.(key); // Used to reject target-dependent flask/livestock recipes before generic drink detection.
    const potionRecipe = potionPayload?.recipeId && window.AlchemySystem?.RECIPE_DEFS?.[potionPayload.recipeId];
    const explicitUseMode = potionRecipe?.useMode || def.useMode || null; // Used so throw/livestock items never gain a misleading direct Inventory button.
    if (explicitUseMode === 'throw' || explicitUseMode === 'livestock' || explicitUseMode === 'gift') return null; // A perfume has Hold/Gift, never Drink or Eat.

    const bridge = window.HobunjiDrunkGameplayBridge;
    const foodKind = bridge?.foodActionKind?.(key, def); // Canonical classification separates culinary liquids from potions.
    if (foodKind === 'foodDrink') return { key, kind: 'foodDrink', verb: 'Drink', icon: def.icon || '🥤', itemLabel: def.label || key, allowed: true };
    if (foodKind === 'food') return { key, kind: 'food', verb: 'Eat', icon: def.icon || '🍽️', itemLabel: def.label || key, allowed: true };
    if (foodKind === 'drink' || (!bridge?.foodActionKind && (explicitUseMode === 'drink' || potionPayload?.legacyEffects || bridge?.isPotionOrDrink?.(key, def)))) {
      return { key, kind: 'drink', verb: 'Drink', icon: def.icon || '🥤', itemLabel: def.label || key, allowed: true };
    }
    if (!bridge?.foodActionKind && bridge?.isFood?.(def)) return { key, kind: 'food', verb: 'Eat', icon: def.icon || '🍽️', itemLabel: def.label || key, allowed: true };
    return null;
  }

  function withTemporaryManualBagItem(key, callback) {
    const previous = rawManualHeldItem(); // Used to let TechniqueScrolls reuse its canonical held-item mutation path without changing the player's actual Hold state.
    equipmentDeps?.setManualHeldItem?.({ kind: 'bagItem', key });
    try {
      return callback();
    } finally {
      const previousKey = previous?.kind === 'bagItem' ? previous.key : null; // Used to avoid restoring an empty stack consumed by the direct action.
      const safePrevious = previousKey && !(Number(equipmentDeps?.inventory?.[previousKey]) > 0) ? null : previous;
      equipmentDeps?.setManualHeldItem?.(safePrevious || null);
    }
  }

  function refreshAfterInventoryUse(key, alreadySaved = false) {
    const refreshDeps = itemDeps || equipmentDeps; // Used to share the same bag/HUD/save side effects as held-item actions.
    refreshDeps?.refreshItemScroll?.();
    refreshDeps?.buildInventoryGrid?.();
    refreshDeps?.refreshActionBar?.();
    if (!alreadySaved) refreshDeps?.saveMemberWorldData?.(); // Wagon lessons commit the inventory and farm ledger together.
    const remaining = Math.max(0, Number((refreshDeps?.inventory || equipmentDeps?.inventory)?.[key]) || 0); // Remaining stack count used to synchronize the selected blueprint detail after reading.
    if (!remaining) {
      equipmentDeps?.clearInventoryDetail?.();
      clearExhaustedBagHold(key);
    } else if (window.CraftingPanel?.blueprintForItem?.(key) || window.WagonUpgrades?.blueprintForItem?.(key)) {
      const detailName = document.getElementById('iiName'); // Live Pack detail currently selected when a blueprint is read.
      const itemLabel = canonicalDef(key)?.label; // Canonical name without the displayed quantity suffix.
      if (detailName && itemLabel && normalizeDetailLabel(detailName.textContent).replace(/\s+×\s*\d+$/, '') === normalizeDetailLabel(itemLabel)) {
        detailName.textContent = `${itemLabel} ×${remaining}`; // Avoid displaying the old stack size until the next selection.
      }
    }
    scheduleDirectUseUi();
  }

  function useInventoryItem(key, selectedStars = null) {
    const action = inventoryUseAction(key);
    if (!action || action.allowed === false) {
      lastDirectUse = { key: key || null, kind: action?.kind || null, ok: false, reason: action ? 'not-allowed' : 'not-direct-usable', at: Date.now() };
      return false;
    }

    let result = null; // Used to normalize the various existing item-owner return shapes into one Inventory action result.
    let ownerHandlesFeedback = false; // TechniqueScrolls already owns its read toast/refresh path, so do not duplicate it here.
    if (action.kind === 'wagonBlueprint') {
      result = window.WagonGarage?.readBlueprint?.(key, { refresh: false });
    } else if (action.kind === 'furnitureBlueprint') {
      result = window.CraftingPanel?.readBlueprint?.(key);
    } else if (action.kind === 'masteryUnlock') {
      ownerHandlesFeedback = true;
      result = { ok: !!window.CombatProgression?.readMasteryItem?.(key), message: '' };
    } else if (action.kind === 'battleTactic') {
      ownerHandlesFeedback = true;
      result = {ok:!!window.TechniqueScrolls?.consumeBattleTacticItem?.(key),message:''};
    } else if (action.kind === 'combatManual') {
      ownerHandlesFeedback = true;
      result = { ok: !!withTemporaryManualBagItem(key, () => window.TechniqueScrolls?.consumeManual?.()), message: '' };
    } else if (action.kind === 'techniqueScroll') {
      ownerHandlesFeedback = true;
      result = { ok: !!withTemporaryManualBagItem(key, () => window.TechniqueScrolls?.consumeScroll?.()), message: '' };
    } else if (action.kind === 'mysteryDye') {
      result = window.DyeSystem?.useMysteryDye?.(key) || { ok: false, message: 'That dye cannot be used.' };
    } else if (action.kind === 'cookedFood') {
      result = window.CookingSystem?.consumeFood?.(key, selectedStars, { refresh: false }) || { ok: false, message: 'That meal cannot be eaten.' };
    } else if (action.kind === 'rawReagent') {
      result = window.AlchemySystem?.consumeRawReagent?.(key) || { ok: false, message: 'That reagent cannot be eaten.' };
    } else if (action.kind === 'ammoPouch') {
      result = window.AlchemySystem?.openAmmoPouch?.(key) || { ok: false, message: 'That pouch cannot be opened.' };
    } else if (action.kind === 'recipe') {
      result = window.AlchemySystem?.readRecipeItem?.(key) || { ok: false, message: 'That recipe cannot be read.' };
    } else if (action.kind === 'drink') {
      result = window.AlchemySystem?.drinkPotion?.(key) || { ok: false, message: 'That drink cannot be consumed.' };
    } else if (action.kind === 'food' || action.kind === 'foodDrink') {
      result = window.CookingSystem?.consumeFood?.(key, selectedStars, { refresh: false }) || { ok: false, message: 'That food cannot be consumed.' };
    }

    const ok = !!result?.ok;
    if (!ownerHandlesFeedback) itemDeps?.showToast?.(result?.message || (ok ? `${action.verb} ${action.itemLabel}.` : `Could not ${action.verb.toLowerCase()} that item.`), ok);
    if (ok && !ownerHandlesFeedback) refreshAfterInventoryUse(key, action.kind === 'wagonBlueprint');
    else {
      if (ok && !(Number((itemDeps?.inventory || equipmentDeps?.inventory)?.[key]) > 0)) {
        equipmentDeps?.clearInventoryDetail?.(); // An exhausted manuscript/scroll must not leave its old detail panel selected.
        clearExhaustedBagHold(key);
      }
      scheduleDirectUseUi();
    }
    lastDirectUse = { key, kind: action.kind, verb: action.verb, ok, message: result?.message || null, at: Date.now() };
    return ok;
  }

  function normalizeDetailLabel(value) {
    return String(value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  function resolveInventoryDetailAction() {
    if (typeof document?.getElementById !== 'function') return null;
    const nameEl = document.getElementById('iiName');
    const actionsEl = document.getElementById('iiActions');
    const detailEl = document.getElementById('iiDetail');
    if (!nameEl || !actionsEl || !detailEl || detailEl.style?.display === 'none') return null;
    if (detailEl.dataset?.itemKind === 'clothing' || document.getElementById('mpInventory')?.classList?.contains?.('inv-mode-gear')) return null; // Direct bag-use never appears on clothing or permanent gear.
    const detailName = normalizeDetailLabel(nameEl.textContent).replace(/\s+×\s*\d+$/, ''); // Pack displays "Tablet ×2" while metadata stores "Tablet".
    if (!detailName) return null;

    // The selected Pack slot is the item identity. Looking it up by name through
    // every owned stack on each observed DOM change can stall large inventories.
    const selected = document.querySelector?.('#invGrid .inv-item-box.selected[data-key]:not(.pack-clothing-tile)');
    const selectedKey = detailEl.dataset?.itemKey || selected?.dataset?.key || clickedDetailKey; // Bind direct use to displayed preview, never a stale selected stack.
    if (selectedKey) {
      const action = inventoryUseAction(selectedKey); // Exactly one canonical metadata lookup for the selected item.
      const def = canonicalDef(selectedKey);
      const matchesName = [def?.label, itemDeps?.inventoryItems?.find?.(entry => entry?.key === selectedKey)?.label]
        .filter(Boolean).some(label => normalizeDetailLabel(label) === detailName);
      if (!action || !def || !matchesName) {
        lastDirectUseUi = { detailName, resolvedKey: null, reason: matchesName ? 'not-direct-usable' : 'stale-selection', selectedKey, at: Date.now() };
        return null; // A stale right-panel label must never activate the newly clicked item's Read action.
      }
      lastDirectUseUi = { detailName, resolvedKey: selectedKey, kind: action.kind, reason: 'selected-slot', at: Date.now() };
      return { key: selectedKey, action, actionsEl };
    }

    // Programmatically displayed detail panels have no clicked slot. Preserve
    // their existing label matching, but never use it over an explicit key.
    const inventory = itemDeps?.inventory || equipmentDeps?.inventory || {};
    const candidates = Object.keys(inventory).filter(key => Number(inventory[key]) > 0).map(key => {
      const def = canonicalDef(key);
      if (!def || ![def.label, itemDeps?.inventoryItems?.find?.(item => item?.key === key)?.label]
        .filter(Boolean).some(label => normalizeDetailLabel(label) === detailName)) return null;
      const action = inventoryUseAction(key); // Only classify matching names; don't inspect every item family in the bag.
      return action ? { key, action } : null;
    }).filter(Boolean);
    if (candidates.length !== 1) {
      lastDirectUseUi = { detailName, resolvedKey: null, reason: candidates.length ? 'ambiguous-label' : 'not-direct-usable', candidates: candidates.map(candidate => candidate.key), at: Date.now() };
      return null;
    }
    lastDirectUseUi = { detailName, resolvedKey: candidates[0].key, kind: candidates[0].action.kind, reason: 'resolved', at: Date.now() };
    return { ...candidates[0], actionsEl };
  }

  function renderDirectUseButton() {
    if (typeof document?.getElementById !== 'function') return;
    const actionsEl = document.getElementById('iiActions');
    const existing = document.getElementById('inventoryDirectUseBtn');
    const resolved = resolveInventoryDetailAction();
    if (!resolved) {
      existing?.remove?.();
      return;
    }
    const { key, action } = resolved;
    const button = existing || document.createElement('button'); // Used as the one shared direct-action control beside Sell/Hold/Transfer actions.
    button.id = 'inventoryDirectUseBtn';
    if (button.className !== 'ii-btn inventory-direct-use') button.className = 'ii-btn inventory-direct-use'; // Avoid self-triggering the Inventory MutationObserver.
    const changedKey = button.dataset.itemKey !== key; // Rebinding after changing the selected Pack slot never preserves a stale Read target.
    if (changedKey) button.dataset.itemKey = key;
    if (button.disabled !== (action.allowed === false)) button.disabled = action.allowed === false;
    const buttonLabel = `${action.icon || '✦'} ${action.verb}`; // Used to skip redundant child mutations that would schedule another render.
    // GenericHudIcons may replace the authored emoji with a fallback/image.
    // Compare the requested label, not that decorated text: controller section
    // reconciliation otherwise restores the emoji and starts a microtask loop.
    if (button.dataset.directUseLabel !== buttonLabel) {
      button.textContent = buttonLabel;
      button.dataset.directUseLabel = buttonLabel;
    }
    const tooltip = `${action.verb} ${action.itemLabel} directly from Inventory`; // Used only when the readable action text changes.
    if (button.title !== tooltip) button.title = tooltip;
    if (!existing || changedKey) button.onclick = () => {
      const detail = document.getElementById('iiDetail'); // Read the current selected quality, even when the item key has not changed.
      const stars = Number(detail?.dataset?.itemStars) || null;
      return useInventoryItem(key, stars);
    };
    if (!existing) actionsEl?.prepend?.(button);
  }

  function scheduleDirectUseUi() {
    if (directUseQueued) return;
    directUseQueued = true;
    queueMicrotask(() => {
      directUseQueued = false;
      renderDirectUseButton();
    });
  }

  function installDirectUseUi() {
    if (directUseObserver || typeof document?.getElementById !== 'function') return;
    const root = document.getElementById('mpInventory');
    if (!root) return;
    root.addEventListener?.('click', event => {
      const slot = event.target?.closest?.('#invGrid .inv-item-box[data-key]:not(.pack-clothing-tile)'); // Capture before game.js updates selection in the bubble phase.
      if (slot) clickedDetailKey = slot.dataset.key || null;
      else if (event.target?.closest?.('.inv-cat, #invTabPack, #invTabGear, .pack-clothing-tile')) clickedDetailKey = null;
    }, true);
    if (typeof MutationObserver === 'function') {
      directUseObserver = new MutationObserver(records => {
        // Our own Read button is a decoration, not a request to refresh it again.
        if (records.some(record => !(record.target?.closest?.('#inventoryDirectUseBtn')))) scheduleDirectUseUi();
      });
      directUseObserver.observe(root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'style'] });
    } else directUseObserver = { observe() {} };
    scheduleDirectUseUi();
  }

  function patchItemProcessing(api) {
    if (!api?.isWheelEligible || api.__inventoryHeldOverridePatched) return;
    const base = api.isWheelEligible.bind(api); // Used so authored food/seed/processor eligibility remains unchanged.
    originalWheelEligible = base;
    api.isWheelEligible = function inventoryHeldWheelEligibility(key, ...rest) {
      const heldKey = rawManualBagKey();
      const count = heldKey ? (Number(equipmentDeps?.inventory?.[heldKey]) || 0) : 0;
      const stackFilterCall = rest.length >= 2 && Array.isArray(rest[1]); // Used to affect getInventoryStackItems().filter(...) without making Inventory's Hold button think the item belongs on the arch.

      if (state.manualKey && !heldKey) queueExternalClear('manual-slot-cleared', false);
      if (heldKey && count <= 0) queueExternalClear('held-stack-empty', true);
      if (stackFilterCall && heldKey && count > 0 && key === heldKey) return true;
      return base(key, ...rest);
    };
    api.__inventoryHeldOverridePatched = true;
  }

  function patchEquipmentPanel(api) {
    if (!api?.init || api.__inventoryHeldOverridePatched) return;
    const init = api.init.bind(api);
    api.init = (deps, ...rest) => {
      equipmentDeps = deps; // Used by the Hold-button click bridge, direct Inventory actions, and temporary wheel-eligibility override.
      captureItemDeps(deps);
      const result = init(deps, ...rest);
      installDirectUseUi();
      scheduleDirectUseUi();
      return result;
    };
    api.__inventoryHeldOverridePatched = true;
  }

  function patchItemInit(api, marker) {
    if (!api?.init || api[marker]) return;
    const init = api.init.bind(api); // Used to capture ITEM_DEFS/inventory helpers without taking ownership of the source system.
    api.init = (deps, ...rest) => {
      const result = init(deps, ...rest);
      captureItemDeps(deps);
      return result;
    };
    api[marker] = true;
  }

  function patchActionArc(api) {
    if (!api?.init || api.__inventoryHeldOverridePatched) return;
    const init = api.init.bind(api);
    api.init = (deps, ...rest) => {
      actionRaw = {
        getInventoryStackItems: deps.getInventoryStackItems,
        getActiveItemIndex: deps.getActiveItemIndex,
        setActiveItemIndex: deps.setActiveItemIndex,
        getHeldMode: deps.getHeldMode,
        setHeldMode: deps.setHeldMode,
        cycleActiveInventoryItem: deps.cycleActiveInventoryItem,
        putAwayHeldEquipment: deps.putAwayHeldEquipment,
        refreshActionBar: deps.refreshActionBar,
      }; // Used as the authoritative unwrapped game.js state bridge.

      const archStacks = () => {
        const heldKey = liveManualBagKey(); // Used to keep the manually held off-arch item out of the actual selection arch.
        const stacks = rawStacks();
        return heldKey ? stacks.filter(item => item?.key !== heldKey) : stacks;
      };

      deps.getInventoryStackItems = archStacks;
      deps.getActiveItemIndex = () => {
        const heldKey = liveManualBagKey();
        if (!heldKey) return actionRaw.getActiveItemIndex();
        const stacks = archStacks();
        if (!stacks.length) return 0;
        const previousIndex = state.previousWheelKey ? stacks.findIndex(item => item?.key === state.previousWheelKey) : -1;
        return previousIndex >= 0 ? previousIndex : Math.max(0, Math.min(stacks.length - 1, Number(actionRaw.getActiveItemIndex()) || 0));
      };
      deps.setActiveItemIndex = index => {
        if (!hasManualSelection()) return actionRaw.setActiveItemIndex(index);
        const selectedKey = archStacks()[index]?.key || null; // Used to translate the arch's filtered index back into the normal stack after releasing Hold.
        releaseForNormalSelection('arch-item-select');
        const normal = rawStacks();
        const realIndex = selectedKey ? normal.findIndex(item => item?.key === selectedKey) : -1;
        return actionRaw.setActiveItemIndex(realIndex >= 0 ? realIndex : Math.max(0, Number(index) || 0));
      };
      deps.cycleActiveInventoryItem = dir => {
        if (hasManualSelection()) releaseForNormalSelection('arch-item-cycle');
        return actionRaw.cycleActiveInventoryItem(dir);
      };
      deps.setHeldMode = mode => {
        if (mode !== 'item' && hasManualSelection()) releaseForNormalSelection('switch-held-mode');
        return actionRaw.setHeldMode(mode);
      };
      deps.putAwayHeldEquipment = (...args) => {
        if (hasManualSelection()) releaseForNormalSelection('put-away');
        return actionRaw.putAwayHeldEquipment(...args);
      };
      return init(deps, ...rest);
    };
    api.__inventoryHeldOverridePatched = true;
  }

  function patchHud(api) {
    if (!api?.init || api.__inventoryHeldOverridePatched) return;
    const init = api.init.bind(api);
    api.init = (deps, ...rest) => {
      if (typeof deps.cycleActiveInventoryItem === 'function') {
        hudRawCycle = deps.cycleActiveInventoryItem; // Used by the prev/next item-scroll buttons after a manual override is relinquished.
        deps.cycleActiveInventoryItem = dir => {
          if (hasManualSelection()) releaseForNormalSelection('hud-item-cycle');
          return hudRawCycle(dir);
        };
      }
      return init(deps, ...rest);
    };
    api.__inventoryHeldOverridePatched = true;
  }

  function futureGlobal(name, patch) {
    if (window[name]) { patch(window[name]); return; }
    const descriptor = Object.getOwnPropertyDescriptor(window, name);
    if (descriptor && !descriptor.configurable) return;
    const prevGet = descriptor?.get;
    const prevSet = descriptor?.set;
    let value = descriptor?.value;
    Object.defineProperty(window, name, {
      configurable: true,
      enumerable: descriptor?.enumerable ?? true,
      get() { return prevGet ? prevGet.call(window) : value; },
      set(next) {
        if (prevSet) prevSet.call(window, next); else value = next;
        patch(prevGet ? prevGet.call(window) : (prevSet ? next : value));
      },
    });
  }

  patchItemProcessing(window.ItemProcessing);
  futureGlobal('ItemProcessing', patchItemProcessing);
  futureGlobal('EquipmentPanel', patchEquipmentPanel);
  futureGlobal('ActionArcUI', patchActionArc);
  futureGlobal('HudUpdate', patchHud);
  futureGlobal('CookingSystem', api => patchItemInit(api, '__inventoryDirectUseItemHooked'));
  futureGlobal('FarmCrates', api => patchItemInit(api, '__inventoryDirectUseItemHooked'));

  document.addEventListener('click', event => {
    const button = event.target?.closest?.('#iiActions button');
    if (button && button.closest?.('#mpInventory') && /\bHold(?:ing)?\b/i.test(button.textContent || '')) {
      capturePreHoldSnapshot();
      setTimeout(() => syncFromManualHold({ restorePriorModeOnClear: true }), 0); // Runs after the button's own onclick mutates manualHeldItem.
    }
    if (event.target?.closest?.('#mpInventory')) scheduleDirectUseUi();
  }, true);

  if (typeof document?.addEventListener === 'function') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installDirectUseUi, { once: true });
    else installDirectUseUi();
  }

  window.InventoryHeldOverride = {
    sync: syncFromManualHold,
    clear: () => finishClear({ clearManual: true, restorePriorMode: false, reason: 'api-clear' }),
    releaseForNormalSelection,
    clearExhaustedBagHold,
    getInventoryUseAction: inventoryUseAction,
    hasUnlearnedLesson, unlearnedLessonScope,
    useInventoryItem,
    refreshInventoryUseButton: scheduleDirectUseUi,
    getDebug() {
      const held = rawManualHeldItem();
      const stacks = rawStacks();
      const index = Number(actionRaw?.getActiveItemIndex?.()) || 0;
      return {
        held,
        liveManualBagKey: liveManualBagKey(),
        overrideKey: state.manualKey,
        previousWheelKey: state.previousWheelKey,
        previousHeldMode: state.previousHeldMode,
        heldMode: actionRaw?.getHeldMode?.() ?? null,
        activeResolvedKey: stacks[index]?.key || null,
        resolvedStackKeys: stacks.map(item => item?.key).filter(Boolean),
        originalWheelEligibleReady: typeof originalWheelEligible === 'function',
        directUseReady: !!itemDeps?.ITEM_DEFS,
        lastDirectUse: lastDirectUse && { ...lastDirectUse },
        lastDirectUseUi: lastDirectUseUi && { ...lastDirectUseUi },
        lastEvent: state.lastEvent && { ...state.lastEvent },
      };
    },
    formatDebug() {
      const d = this.getDebug();
      return `Inventory Hold: manual=${d.liveManualBagKey || 'none'} override=${d.overrideKey || 'none'} mode=${d.heldMode || 'none'} active=${d.activeResolvedKey || 'none'} previous=${d.previousWheelKey || 'none'} direct=${d.lastDirectUse ? `${d.lastDirectUse.kind}:${d.lastDirectUse.ok ? 'ok' : 'blocked'}` : 'none'} event=${d.lastEvent?.type || 'none'}`;
    },
  };
})();
