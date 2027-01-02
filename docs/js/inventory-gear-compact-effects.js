(() => {
  'use strict';

  if (Number(window.InventoryGearCompactEffects?.version) >= 2) return;

  const VERSION = 2;
  const STYLE_ID = 'inventoryGearCompactEffectsStyles'; // Keeps the three-panel Gear presentation idempotent across rebuilds.
  const INFO_MAX_FONT_PX = 10.5; // Largest item-detail text size used when the narrowed right panel has room.
  const INFO_MIN_FONT_PX = 2.75; // Emergency floor used only when a very dense item detail must remain non-scrolling.

  let observedSection = null; // Tracks the current Gear equipment root; EquipmentPanel may rebuild it at runtime.
  let observedSummary = null; // Tracks replacement of the left summary even while the enclosing section stays mounted.
  let observedOwned = null; // Tracks replacement of the middle inventory region for ResizeObserver reattachment.
  let observedInfo = null; // Tracks the item-detail panel so resize fitting follows menu/orientation changes.
  let resizeObserver = null; // Watches Gear region dimensions without treating independent left-side resizing as a detail-font change.
  let resizeTargetSizes = new WeakMap(); // Last ResizeObserver content-box size per node; first notifications are baselines, not changes.
  let inventoryMutationObserver = null; // Watches Gear rebuilds, item-detail changes, and readability-floor annotations.
  let fitQueued = false; // Coalesces rebuild/resize/orientation bursts into one presentation pass.
  let lastDebug = null; // Mobile-friendly snapshot of the latest workspace + item-detail fit.
  let pendingGearScroll = null; // One rebuild's two scroll offsets, retained until the replacement rails are ready.
  let detailFitInvalidated = true; // Item-detail mutations, visibility changes, or resizes require a new measured font fit.
  let lastFittedInfo = null; // The specific detail node whose most recent fit can be reused during left-rail updates.
  let lastDetailFit = null; // Result reused when only the independent Gear summary/inventory changes.
  let ownFloorRemovals = null; // Only the pending observer delivery owns self-removal markers.
  const fitStats = { passes: 0, detailFits: 0, reusedDetailFits: 0, inactiveSkips: 0, ignoredMutations: 0, ownFloorSkips:0 }; // Counts layout work avoided or performed for the in-game debug snapshot.

  function installStyles() {
    if (typeof document === 'undefined' || document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      /* Gear gets three horizontal regions: scrollable summary, roomy owned inventory, compact non-scrolling item detail. */
      #mpInventory.inv-mode-gear .inv-equip-section {
        /* One edge for equipped and owned tiles, at 95% of the previous compact size. */
        --gear-cell:calc(.95 * min(clamp(64px,calc(3 * var(--inv-row)),76px),max(28px,calc(13 * var(--inv-col) - 15px))));
        --gear-tile-gap:max(2px,calc(.5 * var(--inv-gap)));
        left:calc(1 * var(--inv-col)) !important;
        top:calc(4 * var(--inv-row)) !important;
        width:calc(36 * var(--inv-col)) !important;
        height:auto !important; /* The designed 23 rows are a cap: a pane shorter than the 28-row model must clip INSIDE the section, not below #mpInventory's overflow edge. */
        bottom:0 !important;
        max-height:calc(23 * var(--inv-row)) !important;
        display:grid !important;
        grid-template-columns:minmax(0,13fr) minmax(0,23fr) !important;
        gap:calc(.5 * var(--inv-gap)) !important;
        padding:0 !important;
        background:transparent !important;
        overflow:hidden !important;
        box-sizing:border-box;
      }

      /* The old four-column loadout becomes one left summary rail. It owns all scrolling for slots/effects. */
      #mpInventory.inv-mode-gear .gear-loadout-grid.gear-summary-panel {
        display:flex !important;
        flex-direction:column !important;
        min-width:0 !important;
        min-height:0 !important;
        height:100% !important;
        max-height:none !important;
        gap:calc(.5 * var(--inv-gap)) !important;
        margin:0 !important;
        padding:calc(.35 * var(--inv-gap)) !important;
        border:1px solid #ffffff17 !important;
        border-radius:var(--inv-radius) !important;
        background:#00000018 !important;
        overflow-y:auto !important;
        overflow-x:hidden !important;
        scrollbar-width:thin;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair {
        flex:0 0 auto;
        min-width:0;
        display:grid;
        grid-template-columns:repeat(auto-fit,minmax(min(100%,var(--gear-cell)),1fr));
        gap:var(--gear-tile-gap);
        align-items:start;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair > .gear-loadout-column {
        min-width:0;
        gap:2px;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair .gear-loadout-heading {
        min-height:calc(1.05 * var(--inv-row));
        font-size:clamp(8px,calc(.5 * var(--inv-row)),11px);
        line-height:1;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair .inv-equip-row {
        display:grid !important;
        grid-template-columns:repeat(auto-fill,min(100%,var(--gear-cell)));
        gap:var(--gear-tile-gap) !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair .inv-equip-slot {
        flex:none !important;
        flex-direction:column;
        justify-content:center;
      }
      #mpInventory.inv-mode-gear .gear-slot-pair :is(.ies-sprite,.ies-cloth-sprite) {
        width:55%; height:55%; min-height:0; flex:0 1 auto; object-fit:contain;
      }
      /* Names can use two lines; the sprite flexes to leave room for the text. */
      #mpInventory.inv-mode-gear :is(.gear-slot-pair,.gear-middle-inventory) .inv-equip-slot:not(.trinket-inventory-row) :is(.ies-cloth-name,.gear-item-name,.gear-owned-clothing-name,.clothing-stack-name) {
        flex:0 0 auto;
        box-sizing:border-box;
        width:100%;
        max-width:100%;
        padding:0 1px;
        font-size:clamp(7px,calc(.14 * var(--gear-cell)),10px);
        line-height:1.05;
        text-align:center;
        display:-webkit-box;
        -webkit-box-orient:vertical;
        -webkit-line-clamp:2;
        overflow-wrap:anywhere;
        white-space:normal;
        overflow:hidden;
        text-transform:none;
        letter-spacing:normal;
      }
      #mpInventory.inv-mode-gear :is(.gear-slot-pair,.gear-middle-inventory) .inv-equip-slot:not(.trinket-inventory-row) :is(.ies-label:not(.gear-item-name),.ies-mastery) {
        flex:0 0 auto;
        min-width:0;
        max-width:100%;
        font-size:clamp(6px,calc(.105 * var(--gear-cell)),8px);
        line-height:1;
        text-align:center;
        white-space:nowrap;
        overflow:hidden;
        text-overflow:ellipsis;
      }

      /* Every effect section grows from its real content; the summary rail scrolls instead of clipping a card. */
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats,
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-outfit-stats {
        flex:0 0 auto !important;
        min-height:0 !important;
        height:auto !important;
        max-height:none !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats > .gear-stat-list {
        display:flex !important;
        flex-direction:column !important;
        gap:2px !important;
        min-height:0 !important;
        height:auto !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats .gear-stat-item {
        flex:0 0 auto !important;
        min-height:0 !important;
        padding:2px 3px !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats .gear-stat-item-head {
        align-items:flex-start;
        line-height:1.05;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats .gear-stat-name {
        white-space:normal !important;
        overflow:visible !important;
        text-overflow:clip !important;
        overflow-wrap:anywhere;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats .gear-stat-chips {
        display:flex !important;
        flex-direction:column !important;
        flex-wrap:nowrap !important;
        align-items:flex-start;
        gap:1px !important;
        margin-top:2px !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-tool-stats .gear-stat-chip {
        max-width:100%;
        white-space:normal !important;
        overflow:visible !important;
        text-overflow:clip !important;
        line-height:1.05 !important;
      }

      /* Outfit Effects + Final Values remain two-column lists, but rows may wrap vertically because the left rail itself scrolls. */
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-outfit-stats.gear-character-effects-host {
        display:flex !important;
        flex-direction:column !important;
        gap:calc(.7 * var(--inv-gap)) !important;
        padding:0 !important;
        border:0 !important;
        background:none !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card {
        flex:0 0 auto !important;
        min-height:0 !important;
        height:auto !important;
        padding:calc(.35 * var(--inv-gap)) !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card .gear-loadout-heading {
        min-height:calc(1.05 * var(--inv-row)) !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card .gear-effects-list {
        flex:none !important;
        display:grid !important;
        grid-template-columns:repeat(2,minmax(0,1fr)) !important;
        gap:1px 2px !important;
        height:auto !important;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card .gear-effect-row {
        min-width:0;
        min-height:0;
        padding:1px 2px !important;
        align-items:flex-start;
        overflow:visible !important;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card .gear-effect-label {
        min-width:0;
        white-space:normal !important;
        overflow:visible !important;
        text-overflow:clip !important;
        overflow-wrap:anywhere;
      }
      #mpInventory.inv-mode-gear .gear-summary-panel .gear-character-effects-card .gear-effect-value {
        flex:0 0 auto;
        white-space:nowrap !important;
        overflow:visible !important;
      }

      /* Owned tools/clothing use one square size across ordinary, nested and archived groups. */
      #mpInventory.inv-mode-gear .gear-owned-section.gear-middle-inventory {
        position:relative !important;
        z-index:0;
        min-width:0 !important;
        min-height:0 !important;
        width:auto !important;
        height:100% !important;
        max-height:none !important;
        margin:0 !important;
        padding:calc(.35 * var(--inv-gap)) !important;
        border:1px solid #ffffff17;
        border-radius:var(--inv-radius);
        background:#00000018;
        overflow-y:auto !important;
        overflow-x:hidden !important;
        scrollbar-width:thin;
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory .gear-owned-group + .gear-owned-group {
        margin-top:calc(.6 * var(--inv-gap)) !important;
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory .inv-equip-label {
        margin:0 0 calc(.35 * var(--inv-gap)) !important;
        padding:1px 2px;
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory :is(.inv-equip-row,.clothing-nest-body) {
        display:grid;
        grid-template-columns:repeat(auto-fill,min(100%,var(--gear-cell))) !important;
        gap:var(--gear-tile-gap) !important;
        min-height:0 !important;
        align-content:start;
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory .clothing-nest-body { padding:var(--gear-tile-gap); }
      #mpInventory.inv-mode-gear .gear-middle-inventory .clothing-nest-body[hidden] { display:none !important; }
      #mpInventory.inv-mode-gear :is(.gear-middle-inventory,.gear-slot-pair) .inv-equip-slot:not(.trinket-inventory-row) {
        box-sizing:border-box;
        width:var(--gear-cell) !important;
        max-width:100%;
        height:var(--gear-cell) !important;
        min-height:0 !important;
        padding:1px;
        gap:0;
        border-radius:calc(.65 * var(--inv-radius));
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory .gear-archiveable-cell :is(.ies-sprite,.ies-cloth-sprite) {
        width:50% !important;
        height:auto !important;
        min-height:0;
        flex:1 1 0;
        object-fit:contain;
      }
      #mpInventory.inv-mode-gear .gear-middle-inventory .gear-archive-action {
        min-height:0 !important;
        padding:1px 2px;
        max-width:100%;
        font-size:clamp(7px,calc(.13 * var(--gear-cell)),9px);
      }

      /* The space reclaimed from the inventory widens the existing item-detail panel. */
      #mpInventory.inv-mode-gear .inv-info {
        --gear-info-font:9px;
        --gear-info-gap:2px;
        --gear-info-pad:3px;
        --gear-info-icon-height:calc(3.2 * var(--inv-row));
        --gear-info-icon-font:28px;
        --gear-info-button-height:22px;
        left:calc(38 * var(--inv-col)) !important;
        width:calc(16 * var(--inv-col)) !important;
        padding:var(--gear-info-pad) !important;
        gap:var(--gear-info-gap) !important;
        overflow:hidden !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-detail {
        gap:var(--gear-info-gap) !important;
        min-height:0 !important;
        overflow:hidden !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-icon-wrap {
        flex:0 0 var(--gear-info-icon-height) !important;
        min-height:0 !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-icon {
        font-size:var(--gear-info-icon-font) !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-name,
      #mpInventory.inv-mode-gear .inv-info .ii-price,
      #mpInventory.inv-mode-gear .inv-info .ii-quality,
      #mpInventory.inv-mode-gear .inv-info .ii-desc,
      #mpInventory.inv-mode-gear .inv-info .ii-desc::before,
      #mpInventory.inv-mode-gear .inv-info .ii-btn,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-head,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-foot,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-label,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-xp,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-next,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-level,
      #mpInventory.inv-mode-gear .inv-info .ii-empty {
        font-size:var(--gear-info-font) !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-name,
      #mpInventory.inv-mode-gear .inv-info .ii-price,
      #mpInventory.inv-mode-gear .inv-info .ii-quality,
      #mpInventory.inv-mode-gear .inv-info .ii-btn,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-head,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-foot,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-xp,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-next,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-level {
        white-space:normal !important;
        overflow-wrap:anywhere;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery {
        gap:var(--gear-info-gap) !important;
        padding:var(--gear-info-pad) !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-head,
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-foot {
        gap:var(--gear-info-gap) !important;
        flex-wrap:wrap;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-tool-mastery-track {
        height:max(3px,.55em) !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-desc {
        flex:1 1 auto !important;
        min-height:0 !important;
        padding:var(--gear-info-pad) !important;
        line-height:1.18 !important;
        overflow:hidden !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-desc::before {
        margin-bottom:var(--gear-info-gap) !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-actions {
        flex:0 0 auto !important;
        max-height:none !important;
        gap:var(--gear-info-gap) !important;
        padding-top:var(--gear-info-gap) !important;
        overflow:hidden !important;
      }
      #mpInventory.inv-mode-gear .inv-info .ii-btn {
        min-height:var(--gear-info-button-height) !important;
        padding:1px var(--gear-info-pad) !important;
        line-height:1.08 !important;
      }
    `;
    document.head?.appendChild(style);
  }

  function ensureGearWorkspace() {
    if (typeof document === 'undefined') return null;
    const section = document.getElementById('invEquipSection');
    const summary = section?.querySelector?.(':scope > .gear-loadout-grid');
    const owned = section?.querySelector?.(':scope > .gear-owned-section');
    if (!section || !summary || !owned) return null;

    if (!summary.classList.contains('gear-summary-panel')) {
      const toolSlots = summary.querySelector('.gear-tool-slots');
      const clothingSlots = summary.querySelector('.gear-clothing-slots');
      const toolStats = summary.querySelector('.gear-tool-stats');
      const outfitStats = summary.querySelector('.gear-outfit-stats');
      if (!toolSlots || !clothingSlots || !toolStats || !outfitStats) return null;

      const slotPair = document.createElement('div'); // Single top container requested for tool slots left + clothing slots right.
      slotPair.className = 'gear-slot-pair';
      slotPair.append(toolSlots, clothingSlots);
      const flaskLoadout=summary.querySelector('.gear-flask-loadout'); // Preserve the equipped flask slots in the left rail during compact reparenting.
      summary.replaceChildren(slotPair, ...(flaskLoadout?[flaskLoadout]:[]), toolStats, outfitStats);
      summary.classList.add('gear-summary-panel');
    }
    // classList.add() rewrites the class attribute even when the token is already
    // present, and this module's own MutationObserver watches `class` under
    // #mpInventory -- so an unconditional add re-queued refreshPresentation()
    // on every frame forever. Only add it once.
    if (!owned.classList.contains('gear-middle-inventory')) owned.classList.add('gear-middle-inventory');
    return { section, summary, owned };
  }

  function releaseInventoryFontFloor(root) {
    if (!root) return 0;
    let released = 0;
    root.querySelectorAll('[data-menu-font-floor="1"]').forEach((element) => {
      element.style.removeProperty('font-size'); // Item detail intentionally scales below the global menu text floor to stay fully visible without scrolling.
      (ownFloorRemovals ||= new WeakSet()).add(element);
      delete element.dataset.menuFontFloor;
      released += 1;
    });
    return released;
  }

  function applyInfoMetrics(info, fontPx) {
    const ratio = Math.max(.2, Math.min(1, fontPx / INFO_MAX_FONT_PX)); // Drives spacing/icon/button density together with text size.
    const iconRows = Math.max(1.45, 3.15 * ratio);
    info.style.setProperty('--gear-info-font', `${fontPx.toFixed(2)}px`);
    info.style.setProperty('--gear-info-gap', `${Math.max(.5, fontPx * .20).toFixed(2)}px`);
    info.style.setProperty('--gear-info-pad', `${Math.max(1, fontPx * .30).toFixed(2)}px`);
    info.style.setProperty('--gear-info-icon-height', `calc(${iconRows.toFixed(2)} * var(--inv-row))`);
    info.style.setProperty('--gear-info-icon-font', `${Math.max(12, fontPx * 3.0).toFixed(2)}px`);
    info.style.setProperty('--gear-info-button-height', `${Math.max(12, fontPx * 2.05).toFixed(2)}px`);
  }

  function infoContentFits(info) {
    const detail = info?.querySelector?.('.ii-detail');
    if (!detail || detail.offsetParent === null) return true;
    if (detail.clientHeight <= 0 || detail.clientWidth <= 0) return true;
    if (detail.scrollHeight > detail.clientHeight + .75 || detail.scrollWidth > detail.clientWidth + .75) return false;

    const constrained = detail.querySelectorAll('.ii-desc,.ii-actions,.ii-tool-mastery,.ii-name,.ii-price,.ii-quality,.ii-btn');
    for (const element of constrained) {
      if (element.clientHeight > 0 && element.scrollHeight > element.clientHeight + .75) return false;
      if (element.clientWidth > 0 && element.scrollWidth > element.clientWidth + .75) return false;
    }
    return true;
  }

  function fitInfoPanel(info) {
    if (!info || !document.getElementById('mpInventory')?.classList.contains('inv-mode-gear')) return null;
    const releasedFloors = releaseInventoryFontFloor(info);
    applyInfoMetrics(info, INFO_MAX_FONT_PX);
    if (infoContentFits(info)) return { fontPx:INFO_MAX_FONT_PX, releasedFloors, fits:true };

    applyInfoMetrics(info, INFO_MIN_FONT_PX);
    if (!infoContentFits(info)) return { fontPx:INFO_MIN_FONT_PX, releasedFloors, fits:false };

    let low = INFO_MIN_FONT_PX;
    let high = INFO_MAX_FONT_PX;
    for (let i = 0; i < 9; i++) { // Largest measured text size that leaves every detail child inside its real box.
      const mid = (low + high) * .5;
      applyInfoMetrics(info, mid);
      if (infoContentFits(info)) low = mid;
      else high = mid;
    }
    applyInfoMetrics(info, low);
    return { fontPx:Number(low.toFixed(2)), releasedFloors, fits:infoContentFits(info) };
  }

  function hookResizeTargets(workspace, info) {
    const section = workspace?.section || null; // Stable workspace identity, including the no-section case while Gear is rebuilding.
    const summary = workspace?.summary || null; // New inner rail nodes must replace stale ResizeObserver targets.
    const owned = workspace?.owned || null; // Middle gear inventory can be rebuilt separately from its parent.
    const detail = info || null; // Actual detail node; replacement always needs a newly measured font fit.
    if (section === observedSection && summary === observedSummary && owned === observedOwned && detail === observedInfo) return;
    resizeObserver?.disconnect?.();
    observedSection = section;
    observedSummary = summary;
    observedOwned = owned;
    observedInfo = detail;
    resizeTargetSizes = new WeakMap(); // Old observed targets must not influence the new workspace's first size notifications.
    resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => {
      let workspaceResized = false; // Non-detail region changes need only to refresh the presentation workspace.
      let detailResized = false; // Only the detail or its overall section can invalidate the fitted font.
      for (const entry of entries) {
        const target = entry?.target;
        const width = entry?.contentRect?.width;
        const height = entry?.contentRect?.height;
        if (!target) continue;
        if (!Number.isFinite(width) || !Number.isFinite(height)) {
          detailResized = true; // Missing dimensions: preserve old fail-safe resize behavior.
          break;
        }
        const previous = resizeTargetSizes.get(target);
        resizeTargetSizes.set(target, { width, height });
        if (!previous || (previous.width === width && previous.height === height)) continue;
        workspaceResized = true;
        if (target === observedInfo || target === observedSection) detailResized = true;
      }
      if (detailResized) invalidateDetailFit();
      else if (workspaceResized) scheduleFit();
    }) : null;
    [section, summary, owned, detail].filter(Boolean).forEach((node) => resizeObserver?.observe?.(node));
  }

  function gearActuallyVisible(pane) {
    const menu = document.getElementById('menuPanel'); // The menu uses opacity, not display:none, so layout measurements still run when closed.
    return !!(pane?.classList.contains('inv-mode-gear') && pane.classList.contains('active')
      && menu?.classList.contains('open'));
  }

  function captureScrollBeforeRebuild(section) {
    if (!gearActuallyVisible(document.getElementById('mpInventory'))) {
      pendingGearScroll = null;
      return;
    }
    const summary = section?.querySelector?.(':scope > .gear-loadout-grid'); // Existing left rail, before EquipmentPanel clears the section.
    const owned = section?.querySelector?.(':scope > .gear-owned-section'); // Existing middle rail, including the trinket collection.
    if (!summary?.classList.contains('gear-summary-panel') || !owned?.classList.contains('gear-middle-inventory')) return; // Another rebuild may already be awaiting decoration; keep its original offsets.
    pendingGearScroll = { section, summary: summary.scrollTop || 0, owned: owned.scrollTop || 0 };
  }

  function restoreGearScroll(workspace) {
    if (!pendingGearScroll || !workspace) return;
    const saved = pendingGearScroll; // Consume only once, so later observer passes cannot pull the user back after a manual scroll.
    pendingGearScroll = null;
    if (workspace.section !== saved.section) return;
    // A fresh left rail may still contain the placeholder instead of its dynamic effects.
    // Populate the existing effects owner before scrolling deep into that rail.
    if (saved.summary > 0 && !workspace.summary.querySelector?.('.gear-character-effects-final')) {
      window.InventoryCharacterEffects?.refresh?.();
    }
    // The browser clamps offsets naturally if equipping/unequipping changes the number of rows.
    if (workspace.summary.scrollTop !== saved.summary) workspace.summary.scrollTop = saved.summary;
    if (workspace.owned.scrollTop !== saved.owned) workspace.owned.scrollTop = saved.owned;
  }

  function refreshPresentation() {
    fitQueued = false;
    if (typeof document === 'undefined') return null;
    const pane = document.getElementById('mpInventory');
    if (!gearActuallyVisible(pane)) {
      // Gameplay continues updating inventory data with the menu closed.
      // Do not measure/reflow a hidden detail panel or keep resize observers
      // attached; the pane's Gear-mode class change schedules the next fit.
      fitStats.inactiveSkips++;
      pendingGearScroll = null; // Leaving Gear ends the in-place refresh transaction; never restore into a later visit.
      hookResizeTargets(null, null);
      lastFittedInfo = null;
      lastDetailFit = null;
      detailFitInvalidated = true; // Hidden Gear can change without tracked item-detail mutations; always fit on the next open.
      lastDebug = { version:VERSION, gearActive:false, workspaceReady:false };
      return lastDebug;
    }
    fitStats.passes++;
    const workspace = ensureGearWorkspace();
    const info = document.getElementById('invInfo');
    hookResizeTargets(workspace, info);
    restoreGearScroll(workspace); // Compact classes and the new independent scrollers now exist.
    if (detailFitInvalidated || info !== lastFittedInfo) {
      lastDetailFit = fitInfoPanel(info);
      lastFittedInfo = info;
      detailFitInvalidated = false;
      fitStats.detailFits++;
    } else {
      fitStats.reusedDetailFits++; // Rebuilding the left summary cannot change the independent right-panel font fit.
    }

    // Debug-only geometry measurements used to force a synchronous layout after
    // every refresh. The on-demand snapshot reads them only when requested.
    lastDebug = {
      version:VERSION,
      gearActive:true,
      workspaceReady:!!workspace,
      detailFit:lastDetailFit,
      viewport:[window.innerWidth || 0, window.innerHeight || 0],
    };
    return lastDebug;
  }

  function invalidateDetailFit() {
    detailFitInvalidated = true;
    scheduleFit();
  }

  function scheduleFit() {
    if (fitQueued || typeof requestAnimationFrame !== 'function') return;
    fitQueued = true;
    requestAnimationFrame(refreshPresentation);
  }

  function start() {
    installStyles();
    const pane = document.getElementById('mpInventory');
    if (!pane) return;

    let lastGearVisible = gearActuallyVisible(pane); // Tracks Gear tab, active inventory pane, AND the menu's actual open class.
    inventoryMutationObserver = new MutationObserver((records) => {
      const gearActive = gearActuallyVisible(pane);
      const visibilityChanged = gearActive !== lastGearVisible;
      lastGearVisible = gearActive;
      const pendingRemovals = ownFloorRemovals;
      ownFloorRemovals = null; // Discard delivered markers, including when the menu closed before delivery.
      if (!gearActive && !visibilityChanged) { fitStats.ignoredMutations += records.length; return; } // No record array allocation while gameplay is active.
      if (pendingRemovals) records = records.filter(record => {
        const target = record.target;
        if (record.type !== 'attributes' || record.attributeName !== 'data-menu-font-floor' || !pendingRemovals.has(target)) return true;
        pendingRemovals.delete(target);
        // An external readability pass that immediately re-adds the floor must still invalidate the fit.
        if (target.dataset?.menuFontFloor === '1') return true;
        fitStats.ownFloorSkips++;
        return false;
      });
      if (!records.length && !visibilityChanged) return;
      const relevant = visibilityChanged || (gearActive && records.some((record) => {
        const target = record.target?.nodeType === 1 ? record.target : record.target?.parentElement;
        if (target?.closest?.('.gear-active-buff-list')) return false; // One-second buff countdown, icon, or description updates cannot change the independent right-hand item-detail geometry.
        if (record.type === 'attributes') {
          // Non-Gear tab changes and class churn on the inventory pane itself
          // are not changes to item-detail geometry.
          if (target === pane || target === document.getElementById('menuPanel')) return false;
          return !!target?.closest?.('#invEquipSection, #invInfo');
        }
        // Gear contents may be rebuilt while the menu is open. A direct pane
        // child change is relevant because it can replace either region.
        return target === pane || !!target?.closest?.('#invEquipSection, #invInfo');
      }));
      if (relevant) {
        if (visibilityChanged || records.some((record) => {
          const target = record.target?.nodeType === 1 ? record.target : record.target?.parentElement;
          // Direct pane replacements can swap the info node; other left-rail
          // mutations only need workspace maintenance, not font measurement.
          return (record.type === 'childList' && target === pane)
            || target === document.getElementById('invInfo')
            || !!target?.closest?.('#invInfo');
        })) detailFitInvalidated = true;
        scheduleFit();
      } else fitStats.ignoredMutations += records.length;
    });
    const menu = document.getElementById('menuPanel'); // Closing/reopening the opacity-hidden menu must also release/restart Gear fitting.
    menu && inventoryMutationObserver.observe(menu, { attributes:true, attributeFilter:['class'] });
    inventoryMutationObserver.observe(pane, {
      childList:true,
      subtree:true,
      characterData:true,
      attributes:true,
      attributeFilter:['class','data-menu-font-floor'],
    });
    window.addEventListener?.('resize', invalidateDetailFit, { passive:true });
    window.addEventListener?.('orientationchange', invalidateDetailFit, { passive:true });
    scheduleFit();
  }

  function debugSnapshot() {
    const snapshot = { ...(lastDebug || { version:VERSION, workspaceReady:false }), fitStats:{ ...fitStats } }; // Public on-demand metrics; never sampled by the frame refresh.
    if (snapshot.gearActive) {
      const summary = observedSection?.querySelector?.('.gear-summary-panel'); // Summary height for the mobile diagnostic readout.
      const owned = observedSection?.querySelector?.('.gear-middle-inventory'); // Middle inventory height for the same readout.
      const info = observedInfo; // Only this explicit debug call reads the right panel's bounding rectangle.
      snapshot.summaryScrollHeight = Number((summary?.scrollHeight || 0).toFixed?.(2) || 0);
      snapshot.summaryClientHeight = Number((summary?.clientHeight || 0).toFixed?.(2) || 0);
      snapshot.ownedClientHeight = Number((owned?.clientHeight || 0).toFixed?.(2) || 0);
      snapshot.summaryScrollTop = summary?.scrollTop || 0; // On-demand mobile diagnostics for both restored rails.
      snapshot.ownedScrollTop = owned?.scrollTop || 0;
      snapshot.scrollRestorePending = !!pendingGearScroll;
      snapshot.detailWidth = Number((info?.getBoundingClientRect?.().width || 0).toFixed?.(2) || 0);
      const tileBounds = selector => { // Only the explicitly requested mobile diagnostic samples tile geometry.
        const rect = observedSection?.querySelector?.(selector)?.getBoundingClientRect?.();
        return rect ? { width:Math.round(rect.width), height:Math.round(rect.height) } : null;
      };
      snapshot.equippedTile = tileBounds('.gear-slot-pair .inv-equip-slot');
      snapshot.ownedTile = tileBounds('.gear-middle-inventory .inv-equip-slot:not(.trinket-inventory-row)');
    }
    return snapshot;
  }

  function refresh() {
    refreshPresentation();
    return debugSnapshot(); // Explicit developer refresh retains the old measured diagnostics.
  }

  window.InventoryGearCompactEffects = Object.freeze({ version:VERSION, refresh, debugSnapshot, captureScrollBeforeRebuild });
  window.__inventoryGearCompactEffectsDebug = debugSnapshot;

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once:true });
    else start();
  }
})();