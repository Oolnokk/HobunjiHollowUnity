// Contextual Potion Select adapter.
// A quick untouched tap starts bandaging; holding/navigating keeps the existing
// contextual potion selector shared by mobile, mouse-wheel, keyboard, and controller inputs.
(() => {
  'use strict';

  const ROOT_MODE = 'potion-contextual-root'; // Used to bypass the legacy Medicine/Utility branch rules in game.js.
  const BUFF_MODE = 'potion-contextual-buffs'; // Used by the shared arch while browsing buff bottles.
  const FLASK_MODE = 'potion-contextual-flasks'; // Used by the shared arch while browsing throwable flasks.
  const FLASK_RECALL_DRAG_PX = 6; // Ignore small pointer jitter at a recalled flask gateway, matching the tool selector's movement tolerance.
  const TAP_BANDAGE_MAX_MS = 300; // Used to distinguish a deliberate quick tap from a held Potion Select browse.

  let installed = false; // Guards the proxy against duplicate installation from load-order retries.
  let stage = null; // Tracks which custom potion view owns the shared arch for release/navigation handling.
  let selectionOriginSlot = null; // Combat slot that was out when the current Potion Select hold began.
  let selectHeldPotion = () => false; // Assigned during install; wheel entries call this shared exact-stack commit bridge.
  let lastRootOrder = []; // Exposed through diagnostics so mobile testing can verify clockwise ordering without DevTools.
  let flaskRecallPointerOrigin = null; // Suppresses incidental motion only until deliberate post-gateway movement or a scroll.
  let lastFlaskRecipeId = null; // Independent flask recall by recipe, surviving potency changes and later drinks.
  let lastSelection = null; // Exposed through diagnostics to report the most recent committed bottle and commit path.
  let lastRestore = null; // Exposed through diagnostics to verify temporary potion handoff and exact combat-slot restoration.
  let lastError = null; // Exposed through diagnostics when a displayed potion cannot be resolved/restored.
  let rootOpenedAt = 0; // Used by releaseSelection to time the current root gesture for tap-to-bandage.
  let rootNavigated = false; // Used to prevent a selector browse that returns to Cancel from accidentally bandaging.
  let lastTapBandage = null; // Exposed through diagnostics so mobile testing can verify quick-tap routing without DevTools.

  const normalized = value => String(value || '').replace(/\s+/g, ' ').trim();
  const activeSlot = () => document.querySelector('.arc-slot.arc-active:not(.arc-arrow):not(.shared-selection-exit-ghost)');
  const activeId = () => activeSlot()?.dataset?.contextualPotionId || '';
  const activeLabel = () => normalized(activeSlot()?.getAttribute?.('aria-label') || activeSlot()?.title || activeSlot()?.querySelector?.('.arc-label')?.textContent || activeSlot()?.textContent);

  function alchemy() {
    return window.AlchemySystem || null;
  }

  function entryPayload(entry) {
    const A = alchemy();
    return entry?.payload || A?.POTION_ITEMS?.[entry?.itemKey] || A?.parseBrewedItemKey?.(entry?.itemKey) || null;
  }

  function entryDefinition(entry) {
    const A = alchemy();
    const payload = entryPayload(entry);
    return entry?.recipe || A?.RECIPE_DEFS?.[payload?.recipeId] || null;
  }

  function inventoryLabel(entry) {
    const payload = entryPayload(entry);
    const definition = entryDefinition(entry);
    if (!definition) return '';
    const tier = Math.max(0, Math.min(4, Number(payload?.potencyTier) || 0));
    return `${definition.label}${tier ? ` · Potency ${tier + 1}` : ''}`;
  }

  function currentCombatSlot() {
    const stanceSlot = window.WeaponToolStances?.debugSnapshot?.()?.activeSlot;
    if (stanceSlot === 'weapon' || stanceSlot === 'ranged') return stanceSlot;
    const actions = [...document.querySelectorAll('#btnAction1,#btnAction2,#btnAction3')].map(button => button?.dataset?.action).filter(Boolean);
    if (actions.includes('shoot') || actions.includes('ammo_select')) return 'ranged';
    if (actions.includes('cut') || actions.includes('slash')) return 'weapon';
    return null;
  }

  function wheelEntry(entry, className = 'potion-contextual') {
    const definition = entryDefinition(entry);
    const label = inventoryLabel(entry);
    if (!entry?.itemKey || !definition || !label) return null;
    return {
      id: entry.itemKey,
      icon: definition.icon || '🧪',
      label: `${label} ×${Math.max(1, Number(entry.count) || 1)}`,
      className,
      disabled: false,
      onSelect: () => selectHeldPotion(entry),
    };
  }

  function rootSpacer(side) {
    return {
      id:`spacer-${side}`,
      icon:'',
      label:'',
      className:`potion-category potion-contextual-spacer potion-contextual-spacer-${side}`,
      disabled:true,
      onSelect:() => false,
    };
  }

  function markEntryIds() {
    // The core arch deliberately keeps entry data private; this small DOM mirror
    // lets this adapter identify its gateways after pointer/wheel navigation.
    document.querySelectorAll('.arc-slot:not(.arc-arrow)').forEach(slot => {
      const label = normalized(slot.getAttribute('aria-label') || slot.title || slot.querySelector?.('.arc-label')?.textContent || slot.textContent);
      if (slot.classList.contains('potion-contextual-spacer')) slot.dataset.contextualPotionId = 'spacer';
      else if (label === 'Buffs') slot.dataset.contextualPotionId = 'buffs';
      else if (label === 'Flasks') slot.dataset.contextualPotionId = 'flasks';
      else if (label === 'Cancel') slot.dataset.contextualPotionId = 'cancel';
      else slot.dataset.contextualPotionId = 'item';
    });
  }

  function install() {
    if (installed) return true;
    const arc = window._desktopSelectionArc;
    const A = alchemy();
    if (!arc?.openEntries || !arc?.openPotions || !arc?.scrollEntries || !arc?.scrollItem || !arc?.openItem || !arc?.commit || !arc?.movePointer || !A?.contextualRestoratives || !A?.potionCategoryState) return false;

    installed = true;
    const baseOpenEntries = arc.openEntries.bind(arc); // Used to render every custom potion view on the existing shared arch.
    const baseScrollEntries = arc.scrollEntries.bind(arc); // Used for custom movement.
    const baseMovePointer = arc.movePointer.bind(arc); // Used by mobile drag and pointer-held Potion Select.
    const baseCommit = arc.commit.bind(arc); // Commits the highlighted custom entry.
    const baseClose = arc.close.bind(arc); // Used to close custom roots/categories and hidden commit bridges.

    const spacerStyle = document.createElement?.('style'); // Keeps balance-only root slots in layout while making them invisible/non-interactive.
    if (spacerStyle && !document.getElementById?.('contextualPotionSelectorSpacerStyle')) {
      spacerStyle.id = 'contextualPotionSelectorSpacerStyle';
      spacerStyle.textContent = `
        body .arc-slot.potion-contextual-spacer {
          --shared-selection-opacity:0 !important;
          opacity:0 !important;
          background:transparent !important;
          border-color:transparent !important;
          box-shadow:none !important;
          pointer-events:none !important;
        }
        body .arc-slot.potion-contextual-spacer .arc-icon,
        body .arc-slot.potion-contextual-spacer .arc-label { display:none !important; }
      `;
      (document.head || document.body)?.appendChild?.(spacerStyle);
    }

    function closeSelector() {
      flaskRecallPointerOrigin = null;
      stage = null;
      selectionOriginSlot = null;
      rootOpenedAt = 0;
      rootNavigated = false;
      baseClose();
    }

    function strongestOwnedFlasks(entries) {
      const byRecipe = new Map(); // Keeps one visible throwable per recipe without changing actual inventory stacks or the legacy exact-key selector.
      for (const entry of entries || []) {
        const payload = entryPayload(entry); // Reads either registered or dynamically brewed flask potency metadata.
        const recipeId = payload?.recipeId; // Identifies a flask type across its different potency item keys.
        const tier = Number(payload?.potencyTier) || 0; // Higher numeric potency wins within the same flask type.
        if (!recipeId || !(Number(entry?.count) > 0)) continue;
        const previous = byRecipe.get(recipeId); // Used to replace a weaker displayed entry with its strongest owned counterpart.
        if (!previous || tier > (Number(entryPayload(previous)?.potencyTier) || 0)) byRecipe.set(recipeId, entry);
      }
      return [...byRecipe.values()];
    }

    function currentCategoryEntries(kind) {
      const state = A.potionCategoryState() || {};
      if (kind === 'buffs') return state.buffs?.items || [];
      return strongestOwnedFlasks(state.flasks?.items || []); // Flasks show only the strongest owned potency for each recipe type.
    }

    function openCategory(kind) {
      flaskRecallPointerOrigin = null; // Every category transition gets a fresh pointer gesture anchor.
      const raw = currentCategoryEntries(kind);
      const itemEntries = raw.map(entry => wheelEntry(entry, `potion-contextual potion-${kind}-item`)).filter(Boolean);
      const remembered = kind === 'flasks' && lastFlaskRecipeId
        ? raw.find(entry => entryPayload(entry)?.recipeId === lastFlaskRecipeId) : null; // Resolve the strongest currently owned stack.
      const recalledEntry = remembered && itemEntries.find(entry => entry.id === remembered.itemKey); // Only a visible entry may override Cancel.
      if (recalledEntry) recalledEntry.active = true;
      const cancel = { id:'cancel', icon:'✕', label:'Cancel', className:'potion-cancel', active:!recalledEntry, disabled:false, onSelect:closeSelector };
      // Buffs extend farther counterclockwise from their left gateway; flasks
      // extend farther clockwise from their right gateway. Cancel occupies the
      // gateway edge so the same continued scroll direction enters the items.
      const entries = kind === 'buffs' ? [...itemEntries.reverse(), cancel] : [cancel, ...itemEntries];
      stage = kind;
      baseOpenEntries(kind === 'buffs' ? BUFF_MODE : FLASK_MODE, entries);
      markEntryIds();
      return !!recalledEntry; // Tell pointer navigation not to overwrite a remembered highlight on the gateway event.
    }

    function contextualRootEntries() {
      const context = (A.contextualRestoratives() || []).slice();
      const categoryState = A.potionCategoryState() || {};
      const contextual = context.reverse().map(entry => wheelEntry(entry)).filter(Boolean); // Highest-scored restorative ends nearest Cancel.
      const buffs = categoryState.buffs?.items || [];
      const flasks = currentCategoryEntries('flasks'); // Root gateway reflects only the actually displayable flask types.
      const buffGateway = buffs.length ? { id:'buffs', icon:'✨', label:'Buffs', className:'potion-category potion-buff-gateway', disabled:false, onSelect:() => openCategory('buffs') } : null;
      const flaskGateway = flasks.length ? { id:'flasks', icon:'🫙', label:'Flasks', className:'potion-category potion-flask-gateway', disabled:false, onSelect:() => openCategory('flasks') } : null;
      const cancel = { id:'cancel', icon:'✕', label:'Cancel', className:'potion-cancel', active:true, disabled:false, onSelect:closeSelector };

      // With no currently useful medicine, keep Cancel physically at the same
      // center point regardless of whether Buffs/Flasks exist. Invisible blocked
      // spacers preserve the three-slot geometry and suppress stale hierarchy UI.
      const entries = contextual.length
        ? [
            ...(buffGateway ? [buffGateway] : []),
            ...contextual,
            cancel,
            ...(flaskGateway ? [flaskGateway] : []),
          ]
        : [buffGateway || rootSpacer('left'), cancel, flaskGateway || rootSpacer('right')];
      lastRootOrder = entries.filter(entry => !String(entry.id).startsWith('spacer-')).map(entry => entry.label);
      return entries;
    }

    function openRoot() {
      if (window.HobunjiDrunkGameplayBridge?.isQuickPotionActive?.() || window.AlchemyFlasks?.isQuickFlaskActive?.()) {
        closeSelector(); // A second potion gesture cannot start bandaging or replace the active drink.
        return false;
      }
      flaskRecallPointerOrigin = null;
      stage = 'root';
      selectionOriginSlot = currentCombatSlot();
      rootOpenedAt = performance.now();
      rootNavigated = false;
      lastError = null;
      baseOpenEntries(ROOT_MODE, contextualRootEntries());
      markEntryIds();
      return true;
    }

    function returnFromSpacer() {
      if (stage !== 'root' || activeId() !== 'spacer') return false;
      const slot = activeSlot();
      const backDir = slot?.classList.contains('potion-contextual-spacer-left') ? 1 : -1;
      baseScrollEntries(backDir);
      markEntryIds();
      return true;
    }

    function maybeEnterGateway(pointerX = null, pointerY = null) {
      if (stage !== 'root') return false;
      const id = activeId();
      if (id !== 'buffs' && id !== 'flasks') return false;
      const slot = activeSlot();
      if (slot?.classList.contains('blocked')) return false;
      const recalled = openCategory(id); // The gateway event is not a new choice inside the sub-arch.
      if (Number.isFinite(pointerX) && Number.isFinite(pointerY)) {
        if (recalled) flaskRecallPointerOrigin = {x:pointerX,y:pointerY};
        else baseMovePointer(pointerX, pointerY);
      }
      return true;
    }

    selectHeldPotion = function selectHeldPotionEntry(entry) {
      const targetLabel = inventoryLabel(entry);
      if (!entry?.itemKey || !targetLabel) {
        lastError = `Potion Select could not resolve ${entry?.itemKey || '(unknown item)'}.`;
        closeSelector();
        return false;
      }

      const priorSlot = selectionOriginSlot || currentCombatSlot();
      flaskRecallPointerOrigin = null;
      stage = null;
      baseClose();

      const bridge = window.HobunjiDrunkGameplayBridge;
      if (bridge?.isQuickPotionActive?.()) {
        selectionOriginSlot = null;
        lastError = 'A quick potion is already being consumed.';
        return false;
      }
      if (entryDefinition(entry)?.useMode === 'drink') {
        const itemKey = entry.itemKey;
        selectionOriginSlot = null;
        const queued = bridge?.queueQuickPotion?.(itemKey, outcome => {
          lastRestore = { itemKey, priorSlot, restoredSlot: currentCombatSlot(),
            reason: outcome.reason, ok: outcome.ok, at: Date.now() };
          lastError = outcome.ok ? null : 'Quick potion did not consume: ' + outcome.reason;
        });
        if (!queued) {
          lastError = 'Quick potion unavailable: ' + targetLabel;
          return false;
        }
        lastSelection = { itemKey, label: targetLabel, priorSlot, commitPath: 'animated-quick-drink', at: Date.now() };
        lastRestore = null;
        lastError = null;
        return true;
      }

      // Throwable flasks use the normal item-mode aim/throw controls, with native exact-slot restoration.
      const itemKey = entry.itemKey;
      selectionOriginSlot = null;
      if (entryDefinition(entry)?.useMode !== 'throw' || !window.AlchemyFlasks?.selectQuickFlask?.(itemKey, outcome => {
        lastRestore = { itemKey, priorSlot: outcome.priorSlot, restoredSlot: outcome.restored ? outcome.priorSlot : null,
          reason: outcome.reason, ok: outcome.ok, restored: outcome.restored, at: Date.now() };
        lastError = outcome.ok && !outcome.restored ? 'Flask thrown but previous weapon was not restored.' : null;
      })) {
        lastError = 'Quick flask unavailable: ' + targetLabel;
        return false;
      }
      lastFlaskRecipeId = entryPayload(entry)?.recipeId || null; // Only successful native flask selection changes recall.
      lastSelection = { itemKey, label: targetLabel, priorSlot, commitPath: 'quick-flask', at: Date.now() };
      lastRestore = null;
      lastError = null;
      return true;
    };

    const overrides = {
      openPotions() { return openRoot(); },
      scrollEntries(dir) {
        if (!stage) return baseScrollEntries(dir);
        if (Number(dir)) flaskRecallPointerOrigin = null; // A real wheel/key/controller step must take precedence over pointer recall.
        if (stage === 'root' && Number(dir)) rootNavigated = true;
        const moved = baseScrollEntries(dir);
        markEntryIds();
        if (returnFromSpacer()) return moved;
        maybeEnterGateway();
        return moved;
      },
      movePointer(x, y) {
        if (stage === 'flasks' && flaskRecallPointerOrigin) {
          if (Math.hypot(x - flaskRecallPointerOrigin.x, y - flaskRecallPointerOrigin.y) <= FLASK_RECALL_DRAG_PX) return true;
          flaskRecallPointerOrigin = null; // Deliberate motion resumes normal absolute-angle browsing.
        }
        const rootGesture = stage === 'root';
        const result = baseMovePointer(x, y);
        markEntryIds();
        if (rootGesture && activeId() !== 'cancel') rootNavigated = true;
        if (returnFromSpacer()) return result;
        maybeEnterGateway(x, y);
        return result;
      },
      releaseSelection() {
        if (!stage) return arc.releaseSelection();
        const elapsedMs = rootOpenedAt ? Math.max(0, performance.now() - rootOpenedAt) : Infinity;
        if (stage === 'root' && activeId() === 'cancel' && !rootNavigated && elapsedMs <= TAP_BANDAGE_MAX_MS) {
          const priorSlot = selectionOriginSlot;
          closeSelector();
          const started = !!window.BandageSystem?.start?.({ source:'potion-select-tap' });
          const bandageDebug = window.BandageSystem?.debugSnapshot?.() || null;
          lastTapBandage = {
            started,
            elapsedMs:Math.round(elapsedMs),
            priorSlot,
            reason:started ? 'started' : (bandageDebug?.lastError || 'bandage-system-unavailable'),
            at:Date.now(),
          };
          return started;
        }
        // A held or navigated gesture keeps the original selector contract:
        // Cancel closes it, while contextual/category items commit normally.
        return baseCommit();
      },
      close() { closeSelector(); },
    };

    const bound = new Map(); // Keeps non-overridden methods stable when accessed through the proxy.
    const proxy = new Proxy(arc, {
      get(target, property) {
        if (Object.prototype.hasOwnProperty.call(overrides, property)) return overrides[property];
        const value = Reflect.get(target, property, target);
        if (typeof value !== 'function') return value;
        if (!bound.has(property)) bound.set(property, value.bind(target));
        return bound.get(property);
      },
      set(target, property, value) { return Reflect.set(target, property, value, target); },
    });

    window._desktopSelectionArc = proxy;
    if (window.SharedSelectionArch === arc) window.SharedSelectionArch = proxy;

    const diagnostics = () => ({
      installed,
      mode:'hold-scroll-contextual',
      stage,
      active:activeLabel(),
      selectionOriginSlot,
      temporarySelection:window.AlchemyFlasks?.quickSelectionSnapshot?.() || null,
      rootOrder:lastRootOrder.slice(),
      contextual:(A.contextualRestoratives() || []).map(entry => ({ itemKey:entry.itemKey, label:inventoryLabel(entry), score:entry.score, count:entry.count })),
      buffs:currentCategoryEntries('buffs').map(entry => ({ itemKey:entry.itemKey, label:inventoryLabel(entry), count:entry.count })),
      flasks:currentCategoryEntries('flasks').map(entry => ({ itemKey:entry.itemKey, label:inventoryLabel(entry), count:entry.count })),
      flaskCandidates:(A.potionCategoryState()?.flasks?.items || []).length, // Lets mobile diagnostics verify that hidden weaker potencies were not deleted.
      lastFlaskRecipeId,
      lastSelection:lastSelection && { ...lastSelection },
      lastRestore:lastRestore && { ...lastRestore },
      tapBandageMaxMs:TAP_BANDAGE_MAX_MS,
      lastTapBandage:lastTapBandage && { ...lastTapBandage },
      lastError,
    });
    const isTapBandageWindowOpen = () => stage === 'root' && rootOpenedAt > 0 && !rootNavigated
      && Math.max(0, performance.now() - rootOpenedAt) <= TAP_BANDAGE_MAX_MS; // Lets controller gameplay preserve pre-existing movement/look until a Potion Select gesture becomes a deliberate hold.
    window.ContextualPotionSelector = Object.freeze({ diagnostics, open:openRoot, isTapBandageWindowOpen });
    window.MobilePotionTapNavigation = window.ContextualPotionSelector; // Compatibility alias for existing mobile debug probes.
    window.MobilePotionCategoryDrag = window.ContextualPotionSelector; // Compatibility alias for the legacy script name.
    return true;
  }

  function ensureReady() {
    if (!window.SceneReadyPoller?.ensureInstalled) return install();
    return window.SceneReadyPoller.ensureInstalled('contextual-potion-selector', install, {timeoutMs:10000,intervalMs:50});
  }
  if (!ensureReady()) {
    // The arc owner publishes after its game-init dependency injection, even after a startup timeout.
    const onArcReady = () => ensureReady();
    document.addEventListener?.('hobunji-action-arc-ready', onArcReady, {once:true});
  }
})();
