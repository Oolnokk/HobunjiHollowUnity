// Technique Scrolls: Motes of Prowess source + unlock gate for slottable attacks.
(() => {
  'use strict';
  if (window.TechniqueScrolls) return;

  const CATS = ['quickAttack', 'defensiveHold', 'offensiveHold']; // Used to separate scroll-unlocked attacks from always-available weapon combos.
  const SCROLLS = {
    1: { key: 'techniqueScrollTier1', icon: '📜', label: 'Tier 1 Technique Scroll', desc: 'Grants 1 Mote of Prowess and may reveal a slottable technique.' },
    2: { key: 'techniqueScrollTier2', icon: '📜', label: 'Tier 2 Technique Scroll', desc: 'Grants 2 Motes of Prowess and has a better chance to reveal a slottable technique.' },
    3: { key: 'techniqueScrollTier3', icon: '📜', label: 'Tier 3 Technique Scroll', desc: 'Grants 3 Motes of Prowess and strongly favors offensive heavy techniques.' },
  }; // Used as canonical inventory metadata for the three scroll tiers.
  const SOURCE_WEIGHTS = {
    0: { 1: 80, 2: 18, 3: 2 },
    1: { 1: 60, 2: 32, 3: 8 },
    2: { 1: 35, 2: 45, 3: 20 },
    3: { 1: 18, 2: 42, 3: 40 },
  }; // Used to bias, but never determine, scroll tier from bandit/bounty tier.
  const UNLOCK_WEIGHTS = {
    1: { none: 45, quickAttack: 12, defensiveHold: 40, offensiveHold: 3 },
    2: { none: 25, quickAttack: 45, defensiveHold: 15, offensiveHold: 15 },
    3: { none: 10, quickAttack: 35, defensiveHold: 0, offensiveHold: 55 },
  }; // Used for each scroll tier's overall success chance and technique-family preference.
  const MANUAL_PREFIX = 'combatManual'; // Used to give every slottable technique one deterministic inventory key.

  let itemDeps = null; // Used for scroll inventory, selected-item actions, UI refreshes, and saves.
  let bountyDeps = null; // Used to detect the exact bounty transition that deserves a scroll reward.
  let devComboUnlock = false; // Session-only availability override; never serialized or included in manual ownership.
  let unlocked = new Set(); // Used as the authoritative persisted set of learned slottable attacks.
  let rawList = null; // Used by scroll rolls to see locked registry entries after the public list is filtered.
  let rawLoadoutLoad = null; // Used to rewrite legacy/default-polluted loadout records into explicit player choices only.
  let lastEvent = null; // Used by mobile-friendly debug inspection.
  let decoratePending = false; // Used to coalesce loadout UI placeholder/status repairs after rerenders.

  function weightedPick(entries) {
    const list = entries.filter(e => Number(e.weight) > 0); // Used to remove unavailable/zero-weight outcomes before rolling.
    const total = list.reduce((sum, e) => sum + Number(e.weight), 0); // Used as the weighted roll ceiling.
    if (!total) return null;
    let roll = Math.random() * total; // Used to walk the weighted list without normalizing it first.
    for (const entry of list) { roll -= Number(entry.weight); if (roll <= 0) return entry.value; }
    return list.at(-1)?.value ?? null;
  }

  function rollScrollTier(sourceTier) {
    const tier = Math.max(0, Math.min(3, Math.floor(Number(sourceTier) || 0))); // Used to select the current 0-3 source difficulty row.
    return Number(weightedPick(Object.entries(SOURCE_WEIGHTS[tier]).map(([value, weight]) => ({ value: Number(value), weight })))) || 1;
  }

  function ability(id) { return window.Combat?.abilities?.get?.(id) || window.ComboManeuvers?.get(id) || null; }
  function isTechnique(value) {
    const def = typeof value === 'string' ? ability(value) : value; // Used to accept either an ability id or registry definition.
    return !!def && CATS.includes(def.category);
  }
  function isUnlocked(id) {
    const def = ability(id); // Used to leave non-scroll combat abilities such as combos unaffected.
    if (window.ComboManeuvers?.isManual(id)) return unlocked.has(id); // Separate from ordinary technique categories.
    return !!def && (!isTechnique(def) || unlocked.has(id));
  }
  function isDevComboUnlockActive() {
    if (devComboUnlock && !window.Combat?.deps?.isDevMode?.()) {
      devComboUnlock = false;
      window.Combat?.loadout?.clearDevComboSelections?.(); // Leaving developer mode immediately revokes temporary equipment.
    }
    return devComboUnlock;
  }
  function isComboManeuverAvailable(id) {
    return isUnlocked(id) || (window.ComboManeuvers?.isManual(id) === true && isDevComboUnlockActive());
  }
  function setDevComboUnlock(enabled) {
    if (enabled === true && !window.Combat?.deps?.isDevMode?.()) return false;
    devComboUnlock = enabled === true;
    if (!devComboUnlock) window.Combat?.loadout?.clearDevComboSelections?.();
    return true;
  }
  function categoryTechniques(category) {
    return rawList ? rawList([category]).filter(isTechnique) : [];
  }
  function allTechniques() {
    const map = new Map(); // Used to deduplicate future techniques exposed through more than one category.
    CATS.forEach(cat => categoryTechniques(cat).forEach(def => map.set(def.id, def)));
    return [...map.values()];
  }
  function manualKeyForAbility(abilityId) {
    const id = String(abilityId || ''); // Used to form the stable save/inventory key for this ability's manual.
    return id ? MANUAL_PREFIX + id[0].toUpperCase() + id.slice(1) : '';
  }
  function manualForAbility(abilityId) {
    const def = ability(abilityId); // Used to derive the manual label from the live combat ability registry.
    const maneuver = window.ComboManeuvers?.isManual(abilityId) ? window.ComboManeuvers.get(abilityId) : null; // Combo manuals do not register dispatched attacks.
    if (maneuver) return {key: manualKeyForAbility(abilityId), abilityId, icon:'📕', label:maneuver.label + ' Combo Manual', desc:'Read to permanently unlock this maneuver for every compatible melee weapon.'};
    if (!def || !isTechnique(def)) return null;
    return {
      key: manualKeyForAbility(abilityId), abilityId,
      icon: '📕', label: `${def.label || abilityId} Combat Manual`,
      desc: `Read to permanently learn ${def.label || abilityId}.`,
    };
  }
  function allManuals() { return allTechniques().map(def => manualForAbility(def.id)).filter(Boolean); }
  function allComboManeuverManuals() { return (window.ComboManeuvers?.list() || []).filter(def => !def.isDefault).map(def => manualForAbility(def.id)); }
  function rollComboManeuverManualKey({source, random = Math.random, excludeKeys = null} = {}) {
    const id = window.ComboManeuvers?.rollDiscovery(source, random, candidate =>
      unlocked.has(candidate) || excludeKeys?.has(manualKeyForAbility(candidate))); // Exclude learned lessons and already-granted/held manuals in the current treasure award.
    return id ? manualKeyForAbility(id) : null;
  }

  function hasUnlearnedTechniqueForTier(scrollTier) {
    const weights = UNLOCK_WEIGHTS[Number(scrollTier)]; // Match the actual randomized scroll's eligible categories without rolling.
    return !!weights && CATS.some(category => weights[category] > 0 &&
      categoryTechniques(category).some(def => !unlocked.has(def.id)));
  }

  function rollTechniqueUnlock(scrollTier) {
    const tier = Math.max(1, Math.min(3, Math.floor(Number(scrollTier) || 1))); // Used to select the requested scroll outcome row.
    const weights = UNLOCK_WEIGHTS[tier]; // Used to build the final weighted list after learned attacks are removed.
    const entries = [{ value: null, weight: weights.none }]; // Used as the explicit chance for a scroll to reveal no attack.
    CATS.forEach(category => {
      const candidates = categoryTechniques(category).filter(def => !unlocked.has(def.id)); // Used to remove already-learned attacks from the roll.
      if (!candidates.length || !weights[category]) return;
      const each = weights[category] / candidates.length; // Used to preserve the category's total probability regardless of candidate count.
      candidates.forEach(def => entries.push({ value: def.id, weight: each }));
    });
    return weightedPick(entries);
  }

  function saveUnlocks() {
    const value = [...unlocked].sort(); // Used for both the live profile and persistent character record.
    if (window.__hobunjiPlayerProfile) window.__hobunjiPlayerProfile.combatTechniqueUnlocks = value;
    try {
      const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null'); // Used to follow combat-loadout/progression's current save path.
      const id = window.__hobunjiPlayerProfile?.characterId; // Used to target the currently loaded character only.
      const ch = (meta?.characters || []).find(entry => entry.id === id); // Used to store unlocks beside combatLoadout/abilityProgression.
      if (ch) { ch.combatTechniqueUnlocks = value; localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta)); }
    } catch (_) {}
  }
  function loadUnlocks(data) {
    setDevComboUnlock(false); // Never carry temporary availability to another character or a newly loaded save.
    const hasUnlockSave = Array.isArray(data?.combatTechniqueUnlocks); // Used to distinguish post-scroll saves from legacy saves whose loadout may contain implicit defaults.
    const saved = hasUnlockSave ? data.combatTechniqueUnlocks : []; // Used so old saves migrate to the new locked-by-default rules rather than being grandfathered.
    unlocked = new Set(saved.filter(id => typeof id === 'string' && id));
    if (rawLoadoutLoad) {
      const source = hasUnlockSave && data?.combatLoadout && typeof data.combatLoadout === 'object' ? data.combatLoadout : {}; // Used to discard legacy implicit defaults while preserving explicit learned choices from new-format saves.
      const clean = {}; // Used to keep only saved slots whose techniques are currently learned.
      const mountedKey = window.Combat?.loadout?.MOUNTED_STORAGE_KEY || '__mountedCombatLoadouts'; // Separate mount selections are migrated without treating the section as a weapon.
      Object.entries(source).forEach(([weapon, slots]) => {
        if (weapon === mountedKey) return;
        const kept = {};
        ['tap2', 'hold1', 'hold2'].forEach(slot => {
          const savedId = slots?.[slot]; // Saved technique used to migrate disabled Jab slots.
          const id = savedId; // Previously learned Jab owners retain the restored technique.
          if (typeof id === 'string' && !window.ComboManeuvers?.get(id) && isUnlocked(id)) kept[slot] = id;
        });
        if (Array.isArray(slots?.comboManeuvers) && window.ComboManeuvers) {
          const choices = window.ComboManeuvers.normalize(slots.comboManeuvers, id => unlocked.has(id)); // Keep learned, role-correct choices during migration.
          if (choices.some((id, i) => id !== window.ComboManeuvers.defaults[i])) kept.comboManeuvers = choices;
        }
        if (Object.keys(kept).length) clean[weapon] = kept;
      });
      const savedMounted = source[mountedKey]; // Keep unlocked mounted Quick Attacks during migration from older character saves.
      if (savedMounted && typeof savedMounted === 'object') {
        const mounted = {};
        for (const [weapon, slots] of Object.entries(savedMounted)) {
          const id = slots?.tap2;
          if (typeof id === 'string' && !window.ComboManeuvers?.get(id) && isUnlocked(id)) mounted[weapon] = { tap2: id };
        }
        clean[mountedKey] = mounted;
      }
      rawLoadoutLoad(clean);
      if (window.__hobunjiPlayerProfile) window.__hobunjiPlayerProfile.combatLoadout = JSON.parse(JSON.stringify(clean));
      try {
        const meta = JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null'); // Used to persist the migration so stale legacy defaults cannot revive after a later unlock/restart.
        const id = window.__hobunjiPlayerProfile?.characterId; // Used to update only the active character's cleaned combat loadout.
        const ch = (meta?.characters || []).find(entry => entry.id === id); // Used to store the same clean loadout the runtime now uses.
        if (ch) { ch.combatLoadout = clean; localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta)); }
      } catch (_) {}
    }
    queueDecorate();
  }
  function unlockAbility(id, source = 'Technique Scroll') {
    const maneuver = window.ComboManeuvers?.isManual(id) ? window.ComboManeuvers.get(id) : null; // Share permanent character unlock storage.
    const def = maneuver || ability(id);
    if (!def || (!maneuver && !isTechnique(def)) || unlocked.has(id)) return false;
    unlocked.add(id); saveUnlocks();
    if (maneuver) window.Combat?.loadout?.promoteDevComboSelection?.(id); // A real manual can make its temporary equipped choice permanent.
    lastEvent = { type: 'unlock', id, label: def.label || id, source, at: Date.now() };
    window.__farmLog?.(`[techniques] Learned ${def.label || id} from ${source}.`, 'combat');
    window.dispatchEvent(new CustomEvent('hobunji-technique-unlocks-change', { detail: { abilityId: id, source } }));
    refreshLoadout();
    return true;
  }

  function patchLoadout() {
    const combat = window.Combat; // Used as the single registry/dispatch owner for technique gating.
    if (!combat?.abilities?.listForCategories || !combat?.loadout?.getSlot || combat.loadout.__techniqueScrollsPatched) return;
    rawList = combat.abilities.listForCategories.bind(combat.abilities);
    const getSlot = combat.loadout.getSlot.bind(combat.loadout); // Used to preserve the underlying per-weapon storage/default behavior before gating.
    const getLoadout = combat.loadout.get.bind(combat.loadout); // Used to preserve the loadout object shape while replacing gated slots.
    const setSlot = combat.loadout.setSlot.bind(combat.loadout); // Used after validating the requested technique is learned.
    const load = combat.loadout.load.bind(combat.loadout); // Used to remove defaults that original setSlot injects when a weapon gets its first explicit choice.
    rawLoadoutLoad = load;
    combat.abilities.listForCategories = cats => rawList(cats).filter(def => !isTechnique(def) || unlocked.has(def.id));
    combat.loadout.getSlot = (slot, mode = 'auto') => {
      const mounted = mode === 'mounted' || (mode === 'auto' && combat.loadout.isMounted?.()); // Active gameplay context, or the context explicitly selected in the menu.
      if (mounted && slot !== 'tap2') return getSlot(slot, mode); // Locked mount attacks never depend on technique-scroll unlock state.
      if (!mounted) {
        const training = window.CombatTutorial?.slotOverride?.(slot); // Temporary tutorials override only ordinary on-foot loadout slots.
        if (training !== undefined) return training;
      }
      const id = getSlot(slot, mode); // Underlying per-weapon mount/foot choice before unlocking.
      if (!mounted && slot === 'tap1') return id;
      const key = combat.deps?.currentWeaponKey?.() || 'none'; // Used to inspect exact weapon's explicit persisted slot choices.
      const explicit = combat.loadout.getExplicitSlot(slot, key, mounted);
      return explicit === id && !window.ComboManeuvers?.get(id) && isUnlocked(id) ? id : null;
    };
    combat.loadout.get = (mode = 'auto') => ({ ...getLoadout(mode), tap1: combat.loadout.getSlot('tap1', mode), tap2: combat.loadout.getSlot('tap2', mode), hold1: combat.loadout.getSlot('hold1', mode), hold2: combat.loadout.getSlot('hold2', mode) });
    combat.loadout.setSlot = (slot, id, mode = 'auto') => {
      const mounted = mode === 'mounted' || (mode === 'auto' && combat.loadout.isMounted?.()); // Keeps the current action routing distinct from an inspected loadout.
      if (mounted && slot !== 'tap2') return false;
      if (slot !== 'tap1' && id && (window.ComboManeuvers?.get(id) || !isUnlocked(id))) return false;
      if (mounted) return setSlot(slot, id, mode); // Mounted tap2 writes only its own slot and does not seed default on-foot abilities.
      return setSlot(slot, id, mode, true); // Explicit write preserves temporary combo choices and persists only once.
    };
    combat.loadout.isTechniqueUnlocked = isUnlocked;
    combat.loadout.getUnlockedTechniqueIds = () => [...unlocked].filter(id=>!id.startsWith('battleTactic:')).sort();
    combat.loadout.__techniqueScrollsPatched = true;
  }

  const battleTacticId=id=>'battleTactic:'+id; // Namespaced keys share the existing character save without becoming ordinary abilities.
  function isBattleTacticUnlocked(id){return !!window.BattleTactics?.UNLOCK_ITEMS?.[id]&&unlocked.has(battleTacticId(id));}
  function battleTacticItem(id){return window.BattleTactics?.UNLOCK_ITEMS?.[id]||null;}
  function registerBattleTacticItems(deps){
    for(const [id,item] of Object.entries(window.BattleTactics?.UNLOCK_ITEMS||{})){
      const old=deps.ITEM_DEFS[item.key]||{};
      deps.ITEM_DEFS[item.key]={...old,label:item.label,icon:item.icon,cat:item.cat,sellPrice:item.sellPrice,
        tags:['Combat','Consumable','Battle Tactic'],desc:'Permanently unlocks '+window.BattleTactics.TACTICS[id].label+'.',battleTacticUnlock:id};
      if(!deps.inventoryItems.some(entry=>entry.key===item.key))deps.inventoryItems.push({key:item.key,icon:item.icon,label:item.label.toUpperCase(),max:99});
    }
  }
  function ownedBattleTacticItem(key){
    const id=itemDeps?.ITEM_DEFS?.[key]?.battleTacticUnlock;
    const item=battleTacticItem(id);
    return item&&item.key===key&&Number(itemDeps?.inventory?.[key])>0?{id,...item}:null;
  }
  function heldBattleTacticItem(){return ownedBattleTacticItem(selectedHeldBagItem()?.key);}
  function consumeBattleTacticItem(key=selectedHeldBagItem()?.key){
    const held=ownedBattleTacticItem(key); // Direct inventory use and held Item Action share the same validated debit.
    if(!held||isBattleTacticUnlocked(held.id)||!window.BattleTactics?.TACTICS?.[held.id]?.implemented)return false;
    itemDeps.inventory[held.key]=Math.max(0,Number(itemDeps.inventory[held.key])-1);
    itemDeps.clampInventoryStack?.(held.key);clearManualHeldBagItem(held.key);
    unlocked.add(battleTacticId(held.id));saveUnlocks();
    itemDeps.showToast?.(held.icon+' Learned '+window.BattleTactics.TACTICS[held.id].label+'!',true);
    lastEvent={type:'battle-tactic-unlock',id:held.id,source:held.key,at:Date.now()};
    refreshInventory();refreshLoadout();
    window.dispatchEvent(new CustomEvent('hobunji-technique-unlocks-change',{detail:{battleTacticId:held.id,source:held.key}}));
    return true;
  }
  function registerItems(deps) {
    if (!deps?.ITEM_DEFS || !Array.isArray(deps.inventoryItems)) return;
    window.CombatProgression?.registerItems?.(deps);
    Object.entries(SCROLLS).forEach(([tierText, scroll]) => {
      const tier = Number(tierText); // Used to identify held scrolls directly from canonical item metadata.
      const old = deps.ITEM_DEFS[scroll.key] || {}; // Used to preserve future authored art/economy overrides.
      deps.ITEM_DEFS[scroll.key] = { ...old, icon: old.icon || scroll.icon, label: old.label || scroll.label, cat: 'scroll', sellPrice: Math.max(Number(old.sellPrice) || 0, [0, 90, 180, 300][tier]), tags: [...new Set([...(old.tags || []), 'Technique Scroll', 'Combat', 'Consumable'])], desc: old.desc || scroll.desc, techniqueScrollTier: tier };
      if (!deps.inventoryItems.some(entry => entry.key === scroll.key)) deps.inventoryItems.push({ key: scroll.key, icon: scroll.icon, label: scroll.label.toUpperCase(), max: 99 });
    });
    [...allManuals(), ...allComboManeuverManuals()].forEach(manual => {
      const old = deps.ITEM_DEFS[manual.key] || {}; // Used to preserve authored art/economy overrides for this specific manual.
      deps.ITEM_DEFS[manual.key] = { ...old, icon: old.icon || manual.icon, label: old.label || manual.label, cat: 'scroll', sellPrice: Math.max(Number(old.sellPrice) || 0, 160), tags: [...new Set([...(old.tags || []), 'Combat Manual', 'Combat', 'Consumable'])], desc: old.desc || manual.desc, combatManualAbilityId: manual.abilityId };
      if (!deps.inventoryItems.some(entry => entry.key === manual.key)) deps.inventoryItems.push({ key: manual.key, icon: manual.icon, label: manual.label.toUpperCase(), max: 99 });
    });
    registerBattleTacticItems(deps);
    window.ObjectSpriteCatalog?.applyAll?.(deps); // Manual and tiered scroll registrations share the same palette-aware paper/binding art.
    window.HobunjiInventoryActionMetadataBridge?.refresh?.();
  }
  function captureItemDeps(deps) {
    // Merged, not replaced: no single hooked system's init() deps bag
    // actually carries everything heldScroll()/consumeScroll() need —
    // CookingSystem's has ITEM_DEFS but not getActiveInventoryItem/
    // getHeldMode, FarmCrates' has those but not ITEM_DEFS, and
    // BountyBoard's (captured last, via patchBounties) has neither.
    // Replacing itemDeps wholesale on each call left it pinned to
    // whichever of those three happened to init last — usually
    // BountyBoard's bare-bones bag — so heldScroll() could never resolve
    // a real tier and the scroll was never recognized as held at all.
    // Spreading only adds keys a given bag actually provides, so already-
    // captured fields from an earlier call are never clobbered by a
    // later, more limited one.
    if (deps?.inventory) itemDeps = { ...itemDeps, ...deps };
    registerItems(deps);
  }
  function manualHeldBagItem() {
    const held = itemDeps?.getManualHeldItem?.(); // Used to let Inventory Hold select an off-arch bag stack without changing the wheel selection.
    const key = held?.kind === 'bagItem' ? held.key : null; // Used as the authoritative key for the explicitly held off-arch item.
    if (!key || !(Number(itemDeps?.inventory?.[key]) > 0)) return null;
    const def = itemDeps?.ITEM_DEFS?.[key] || {}; // Used to give held-item consumers the same metadata shape as a wheel-selected item.
    return { ...def, key };
  }
  function selectedHeldBagItem() {
    const manual = manualHeldBagItem(); // Used to give an explicit Inventory Hold selection priority over the item arch.
    if (manual) return manual;
    if (itemDeps?.getHeldMode?.() != null && itemDeps.getHeldMode() !== 'item') return null;
    return itemDeps?.getActiveInventoryItem?.() || null;
  }
  function clearManualHeldBagItem(key) {
    const held = itemDeps?.getManualHeldItem?.(); // Used to clear the Hold button after its selected stack is consumed away.
    if (held?.kind === 'bagItem' && held.key === key && !(Number(itemDeps?.inventory?.[key]) > 0)) itemDeps?.setManualHeldItem?.(null);
  }
  function heldScroll() {
    const active = selectedHeldBagItem(); // Used as the authoritative wheel-or-inventory-Hold selected inventory entry.
    if (!active) return null;
    const tier = Number(active?.techniqueScrollTier || itemDeps?.ITEM_DEFS?.[active?.key]?.techniqueScrollTier) || 0; // Used to recognize registered scrolls after inventory metadata enrichment.
    if (tier < 1 || tier > 3 || !(Number(itemDeps?.inventory?.[active?.key]) > 0)) return null;
    return { key: active.key, tier, def: itemDeps.ITEM_DEFS?.[active.key] || active };
  }
  function heldManual() {
    const active = selectedHeldBagItem(); // Used as the authoritative wheel-or-inventory-Hold selected manual stack.
    if (!active) return null;
    const abilityId = active?.combatManualAbilityId || itemDeps?.ITEM_DEFS?.[active?.key]?.combatManualAbilityId; // Used to resolve the exact ability this manual teaches.
    const manual = manualForAbility(abilityId);
    if (!manual || manual.key !== active?.key || !(Number(itemDeps?.inventory?.[manual.key]) > 0)) return null;
    return { ...manual, def: itemDeps.ITEM_DEFS?.[manual.key] || manual };
  }
  function refreshInventory() {
    itemDeps?.refreshItemScroll?.(); itemDeps?.buildInventoryGrid?.(); itemDeps?.refreshActionBar?.(); itemDeps?.saveMemberWorldData?.();
  }
  function grantScroll(tier, source = 'Reward') {
    const safe = Math.max(1, Math.min(3, Math.floor(Number(tier) || 1))); // Used to normalize all grants to one canonical tier.
    const scroll = SCROLLS[safe]; // Used to resolve the inventory stack receiving the reward.
    if (!itemDeps?.inventory) return null;
    itemDeps.inventory[scroll.key] = Math.min(window.InventoryStacks.MAX_TOTAL, (Number(itemDeps.inventory[scroll.key]) || 0) + 1);
    itemDeps.clampInventoryStack?.(scroll.key); refreshInventory();
    lastEvent = { type: 'grant', tier: safe, source, at: Date.now() };
    window.__farmLog?.(`[techniques] ${source}: Tier ${safe} Technique Scroll.`, 'combat');
    return safe;
  }
  function consumeScroll() {
    const held = heldScroll(); // Used to validate the selected stack again at the moment Item Action fires.
    const awardMotes = window.Combat?.deps?.awardMotesOfProwess; // Used as the existing canonical Motes mutation/persistence path.
    if (!held || typeof awardMotes !== 'function') return false;
    itemDeps.inventory[held.key] = Math.max(0, Number(itemDeps.inventory[held.key]) - 1); itemDeps.clampInventoryStack?.(held.key);
    clearManualHeldBagItem(held.key);
    awardMotes(held.tier);
    const learnedId = rollTechniqueUnlock(held.tier); // Used only after already-learned attacks have been removed from the weighted list.
    const learnedDef = learnedId ? ability(learnedId) : null; // Used for player-facing reward text.
    if (learnedId) unlockAbility(learnedId, held.def.label || `Tier ${held.tier} Technique Scroll`);
    const moteText = `+${held.tier}◆ Mote${held.tier === 1 ? '' : 's'} of Prowess`;
    itemDeps.showToast?.(`${held.def.icon || '📜'} ${held.def.label}: ${moteText}. ${learnedDef ? `Learned ${learnedDef.label || learnedId}!` : 'No new technique was revealed.'}`, true);
    refreshInventory();
    lastEvent = { type: 'consume', tier: held.tier, motes: held.tier, learnedId: learnedId || null, at: Date.now() };
    return true;
  }
  function consumeManual() {
    const held = heldManual(); // Used to validate the selected stack immediately before reading it.
    if (!held) return false;
    if (isUnlocked(held.abilityId)) {
      itemDeps?.showToast?.(`${held.label}: ${ability(held.abilityId)?.label || held.abilityId} is already learned.`, false);
      return false;
    }
    itemDeps.inventory[held.key] = Math.max(0, Number(itemDeps.inventory[held.key]) - 1);
    itemDeps.clampInventoryStack?.(held.key);
    clearManualHeldBagItem(held.key);
    const learned = unlockAbility(held.abilityId, held.label); // Used as the same authoritative persisted unlock path as Technique Scroll discoveries.
    if (!learned) return false;
    itemDeps.showToast?.(`📕 Read ${held.label}. Learned ${ability(held.abilityId)?.label || held.abilityId}!`, true);
    refreshInventory();
    lastEvent = { type: 'manual-consume', abilityId: held.abilityId, manualKey: held.key, at: Date.now() };
    return true;
  }
  function rollManualKey({ preferLocked = false, random = Math.random } = {}) {
    const manuals = allManuals(); // Used as the complete specific-manual loot pool for every current slottable technique.
    const candidates = preferLocked ? manuals.filter(manual => !unlocked.has(manual.abilityId)) : manuals;
    const pool = candidates.length ? candidates : manuals;
    if (!pool.length) return null;
    const index = Math.min(pool.length - 1, Math.floor(Math.max(0, Math.min(0.999999, Number(random()) || 0)) * pool.length)); // Used to choose one manual without depending on global RNG in seeded loot callers.
    return pool[index].key;
  }
  function ensureManualItemDef(abilityId) {
    const manual = manualForAbility(abilityId); // Used by shops to resolve authored manual goods against the live ability registry.
    if (manual && itemDeps) registerItems(itemDeps);
    return manual ? itemDeps?.ITEM_DEFS?.[manual.key] || manual : null;
  }

  function patchHeldActions(api) {
    if (!api?.getHeldItemAction || !api?.beginHeldItemAction || !api?.consumeHeldItemImmediate || api.__techniqueScrollsPatched) return;
    const getAction = api.getHeldItemAction.bind(api); // Used for every ordinary held item after combat-literature detection gets first refusal.
    const begin = api.beginHeldItemAction.bind(api); // Used by legacy/programmatic callers that still enter through the press-start route.
    const consumeImmediate = api.consumeHeldItemImmediate.bind(api); // Used by the current action-arch dispatcher for non-hold Read actions.
    api.getHeldItemAction = () => {
      const tactic=heldBattleTacticItem();
      if(tactic)return {icon:tactic.icon,label:isBattleTacticUnlocked(tactic.id)?tactic.label+' already learned':tactic.verb+' '+tactic.label,action:'consume_held_item',style:'primary',allowed:!isBattleTacticUnlocked(tactic.id)};
      const mastery = heldMasteryItem(); // Single-use mastery literature shares the existing Read input path.
      if (mastery) return { icon: mastery.icon, label: `Read ${mastery.label}`, action: 'consume_held_item', style: 'primary', allowed: !window.CombatProgression.hasEffectUnlock(mastery.masteryUnlock.type, mastery.masteryUnlock.rank, mastery.masteryUnlock.effectId) };
      const manual = heldManual(); // Used to expose exact manual reading through the configurable Item Action 1 path.
      if (manual) return { icon: manual.def.icon || '📕', label: isUnlocked(manual.abilityId) ? `${ability(manual.abilityId)?.label || manual.abilityId} already learned` : `Read ${manual.label}`, action: 'consume_held_item', style: 'primary', allowed: !isUnlocked(manual.abilityId) };
      const held = heldScroll(); // Used to expose scroll reading through the already-configurable Item Action 1 path.
      return held ? { icon: held.def.icon || '📜', label: `Read ${held.def.label}`, action: 'consume_held_item', style: 'primary', allowed: true } : getAction();
    };
    api.beginHeldItemAction = () => heldBattleTacticItem() ? consumeBattleTacticItem() : heldMasteryItem() ? window.CombatProgression.readMasteryItem(heldMasteryItem().key) : heldManual() ? consumeManual() : heldScroll() ? consumeScroll() : begin();
    api.consumeHeldItemImmediate = () => heldBattleTacticItem() ? consumeBattleTacticItem() : heldMasteryItem() ? window.CombatProgression.readMasteryItem(heldMasteryItem().key) : heldManual() ? consumeManual() : heldScroll() ? consumeScroll() : consumeImmediate();
    api.__techniqueScrollsPatched = true;
  }

  function heldMasteryItem() {
    const active = selectedHeldBagItem(); // Honor Inventory Hold before the item arch, as for technique manuals.
    return active?.key && Number(itemDeps?.inventory?.[active.key]) > 0 && itemDeps?.ITEM_DEFS?.[active.key]?.masteryUnlock ? { ...itemDeps.ITEM_DEFS[active.key], key: active.key } : null;
  }

  function patchCaptains(api) {
    if (!api?.makeCorpseWorldObject || api.__techniqueScrollsPatched) return;
    const make = api.makeCorpseWorldObject.bind(api); // Used to preserve normal corpse loot/clothing before adding a captain scroll.
    api.makeCorpseWorldObject = c => {
      const corpse = make(c); // Used as the canonical corpse interaction object to extend.
      if (!corpse?.onAction || c?.banditRank !== 'captain') return corpse;
      const act = corpse.onAction.bind(corpse); // Used to award only after the normal loot action succeeds.
      let paid = false; // Used to prevent duplicate scroll grants if the corpse action is replayed before despawn finishes.
      corpse.onAction = action => {
        const finish = result => {
          if (action !== 'obj_loot_corpse' || !result?.ok || paid) return result;
          const tier = grantScroll(rollScrollTier(c.banditTier), `${c.name || 'Bandit Captain'} loot`); // Used to bias the drop by actual captain difficulty tier.
          if (!tier) return result;
          paid = true;
          return { ...result, message: `${result.message || 'Looted the Bandit Captain.'} 📜 Tier ${tier} Technique Scroll×1` };
        };
        const result = act(action); // Used to remain safe if corpse actions become async later.
        return result?.then ? result.then(finish) : finish(result);
      };
      return corpse;
    };
    api.__techniqueScrollsPatched = true;
  }

  function patchBounties(api) {
    if (!api?.init || !api?.updateTracking || api.__techniqueScrollsPatched) return;
    const init = api.init.bind(api); // Used to capture bounty/inventory dependencies before normal bounty setup.
    const update = api.updateTracking.bind(api); // Used to detect one-time available-to-completed transitions after canonical gold payment.
    api.init = deps => { bountyDeps = deps; captureItemDeps(deps); return init(deps); };
    api.updateTracking = dt => {
      const before = new Map(); // Used to retain tier/name because completion clears/replaces bounty progress.
      Object.entries(bountyDeps?.getQuestProgress?.() || {}).forEach(([id, state]) => { if (state?.status === 'available' && state?.progress?.kind === 'bounty') before.set(id, { ...state.progress }); });
      const result = update(dt);
      const after = bountyDeps?.getQuestProgress?.() || {}; // Used to isolate bounties that completed on this exact tracking call.
      before.forEach((bounty, id) => {
        if (after[id]?.status !== 'completed') return;
        const tier = grantScroll(rollScrollTier(bounty.tier), `Bounty reward: ${bounty.captainName || 'Bandit Captain'}`); // Used to share the same source-tier bias rule as captain loot.
        if (tier) bountyDeps?.showToast?.(`📜 Bounty reward: Tier ${tier} Technique Scroll.`, true);
      });
      return result;
    };
    api.__techniqueScrollsPatched = true;
  }

  function futureGlobal(name, patch) {
    if (window[name]) { patch(window[name]); return; }
    const d = Object.getOwnPropertyDescriptor(window, name); // Used to preserve compatibility setters already installed by other runtime bridges.
    if (d && !d.configurable) return;
    const prevGet = d?.get, prevSet = d?.set; // Used to chain prior lazy-global behavior instead of replacing it.
    let value = d?.value; // Used only when no previous accessor owns storage.
    Object.defineProperty(window, name, { configurable: true, enumerable: d?.enumerable ?? true,
      get() { return prevGet ? prevGet.call(window) : value; },
      set(next) { if (prevSet) prevSet.call(window, next); else value = next; patch(prevGet ? prevGet.call(window) : (prevSet ? next : value)); },
    });
  }
  function hookItemInit(name) {
    futureGlobal(name, api => {
      if (!api?.init || api.__techniqueScrollItemHooked) return;
      const init = api.init.bind(api); // Used to preserve the owning system's init while capturing its item-capable dependency bag.
      api.init = (deps, ...rest) => { const result = init(deps, ...rest); captureItemDeps(deps); return result; };
      api.__techniqueScrollItemHooked = true;
    });
  }

  function refreshLoadout() {
    const tab = document.querySelector('.mp-tab[data-mpanel="loadout"]'); // Used to reuse combat-loadout-ui's own renderer after an unlock.
    if (tab && document.getElementById('combatLoadoutPane')) tab.dispatchEvent(new Event('click', { bubbles: true }));
    queueDecorate();
  }
  function queueDecorate() {
    if (decoratePending) return;
    decoratePending = true;
    requestAnimationFrame(() => { decoratePending = false; decorateLoadout(); });
  }
  function decorateLoadout() {
    const pane = document.getElementById('combatLoadoutPane'); // Used for visible learned-count guidance and empty-slot clarity.
    if (!pane || (window.CombatLoadoutUI?.getSubtab?.() || 'weapon') !== 'weapon') return; // Weapon technique guidance is irrelevant on companion and instrument tabs.
    const status = pane.querySelector('[data-technique-status-slot]'); // Absent on other pages; avoid registry/catalog enumeration there.
    if (!status) return;
    const all = allTechniques(); // Used to calculate visible learned/total progression.
    // The observer watches the pane subtree, and .textContent = is itself a
    // childList change even when the string is unchanged -- so writing this
    // unconditionally kept re-triggering the observer, and thus this whole
    // function, forever. Compare before writing.
    const comboManuals = window.ComboManeuvers?.list().filter(def => !def.isDefault) || []; // Manual-only progression is independent of ordinary slottable techniques.
    const statusText = `${all.filter(def => unlocked.has(def.id)).length}/${all.length} techniques learned · ${comboManuals.filter(def => unlocked.has(def.id)).length}/${comboManuals.length} combo maneuvers learned.`;
    if (status.textContent !== statusText) status.textContent = statusText;

  }

  patchLoadout(); patchCaptains(window.BanditCamps); patchBounties(window.BountyBoard);
  futureGlobal('HobunjiDrunkGameplayBridge', patchHeldActions);
  hookItemInit('CookingSystem'); hookItemInit('FarmCrates'); hookItemInit('EquipmentPanel');
  document.addEventListener('change', e => {
    if (e.target?.id === 'settingDevMode' && !e.target.checked && devComboUnlock) {
      setDevComboUnlock(false); // Revoke even if Dev Mode is switched off and immediately back on without a combat/UI query.
    }
  });
  document.addEventListener('hobunjiPlayerReady', e => loadUnlocks(e.detail));
  if (window.__hobunjiPlayerProfile) loadUnlocks(window.__hobunjiPlayerProfile);
  document.addEventListener('DOMContentLoaded', () => {
    const root = document.getElementById('combatLoadoutPane') || document.body; // Used as the narrowest stable DOM root for loadout rerender observation.
    if (root) new MutationObserver(queueDecorate).observe(root, { childList: true, subtree: true });
    queueDecorate();
  }, { once: true });

  window.TechniqueScrolls = {
    SCROLLS, SOURCE_WEIGHTS, UNLOCK_WEIGHTS, isUnlocked, hasUnlearnedTechniqueForTier, unlockAbility, rollScrollTier, rollTechniqueUnlock, grantScroll, consumeScroll, consumeTechniqueScroll: consumeScroll,
    isComboManeuverAvailable, isDevComboUnlockActive, setDevComboUnlock,
    manualKeyForAbility, manualForAbility, allManuals, allComboManeuverManuals, ensureManualItemDef, rollManualKey, rollComboManeuverManualKey, consumeManual,
    isBattleTacticUnlocked,consumeBattleTacticItem,
    getUnlockedTechniqueIds: () => [...unlocked].filter(id=>!id.startsWith('battleTactic:')).sort(),
    getDebug() {
      const all = allTechniques(); // Used to expose learned/locked state and scroll inventory through existing mobile debug inspection.
      return { devComboUnlock: isDevComboUnlockActive(), ready: !!itemDeps, manualHeldItem: itemDeps?.getManualHeldItem?.() || null, resolvedHeldBagKey: selectedHeldBagItem()?.key || null, unlocked: [...unlocked].sort(), locked: all.filter(def => !unlocked.has(def.id)).map(def => ({ id: def.id, label: def.label, category: def.category })), manuals: [...allManuals(), ...allComboManeuverManuals()].map(manual => ({ ...manual, count: Number(itemDeps?.inventory?.[manual.key]) || 0, learned: unlocked.has(manual.abilityId) })), scrollCounts: Object.fromEntries(Object.entries(SCROLLS).map(([tier, s]) => [tier, Number(itemDeps?.inventory?.[s.key]) || 0])), lastEvent: lastEvent && { ...lastEvent } };
    },
    devGrantScroll(tier) { return window.Combat?.deps?.isDevMode?.() ? !!grantScroll(tier, 'Dev debug') : false; },
  };
})();
