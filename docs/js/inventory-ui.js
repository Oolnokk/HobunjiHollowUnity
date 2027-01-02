(() => {
  'use strict';

  let deps = null; // Injected UI-only adapters; used by the mobile-friendly debug toggle.
  let inventoryObserver = null; // Watches inventory rebuilds so presentation survives existing render functions.
  let decorateQueued = false; // Coalesces mutation bursts into one presentation pass.
  let menuReadabilityObserver = null; // Re-applies menu readability rules after dynamic menu content/state changes.
  let menuReadabilityQueued = false; // Coalesces menu mutation/click refreshes into one computed-style pass.
  const menuReadabilityOverrides = new WeakMap(); // Remembers each authored inline declaration temporarily replaced by a readability correction.
  const menuReadabilityScopes = new Set(); // Dirty subtrees prevent each Pack rebuild from rescanning every other menu tab.
  let menuReadabilityFullScan = false; // Opening the menu or an explicit refresh still checks all visible menu content.
  const menuReadabilityStats = { passes: 0, fullPasses: 0, elementsLastPass: 0, lastMs: 0 }; // Exposed by the existing mobile Inventory debug snapshot.
  let lastControllerPackPreview = null; // Exposed by debugSnapshot() to diagnose controller Pack highlighting on mobile.
  const categoryWheelStrips = new WeakSet(); // Ensures each Pack category scroller gets only one hover-wheel listener, including repeated init calls.

  const STYLE_ID = 'inventoryUiPolishStyles'; // Prevents duplicate injected styles across repeated init calls.
  const DEBUG_BUTTON_ID = 'inventoryUiDebugButton'; // Stable id for the in-menu layout-debug control.
  const MENU_MIN_FONT_PX = 11; // Matches Farm > Buildings > Edit Layout (.settings-small-btn); except deliberately compact Gear tile text and measured Gear details.
  const MENU_READABILITY_ROOTS = '#menuPanel, #houseLayoutModal'; // Main menu plus its full-screen House Layout editor.
  const TOOL_MASTERY_XP_THRESHOLDS = Object.freeze([40, 90, 150, 220, 300]); // Mirrors the canonical per-tool XP thresholds; UI-only fallback if the runtime does not expose them.

  // Mirrors #mpInventory.active onto #menuPanel as .inv-pane-active for the sizing rules in installStyles().
  let inventoryPaneClassObserver = null;
  function syncInventoryPaneClass() {
    const panel = document.getElementById('menuPanel');
    if (!panel) return;
    const active = !!document.getElementById('mpInventory')?.classList.contains('active');
    if (panel.classList.contains('inv-pane-active') !== active) panel.classList.toggle('inv-pane-active', active);
  }
  function installInventoryPaneClassSync() {
    syncInventoryPaneClass();
    const pane = document.getElementById('mpInventory');
    if (inventoryPaneClassObserver || !pane || typeof MutationObserver !== 'function') return;
    inventoryPaneClassObserver = new MutationObserver(syncInventoryPaneClass);
    inventoryPaneClassObserver.observe(pane, { attributes: true, attributeFilter: ['class'] });
  }

  function init(injectedDeps = {}) {
    deps = injectedDeps;
    installStyles();
    installInventoryPaneClassSync();
    installCategoryScroll();
    installObserver();
    installMenuReadability();
    decorate();
    ensureDebugButton();
    scheduleMenuReadability();
  }

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style'); // Owns presentation only; inventory state/actions stay in existing systems.
    style.id = STYLE_ID;
    style.textContent = `
      /* Main menu uses spare real-screen width when available, capped so very-wide displays do not turn it into an unreadable ribbon. */
      #menuPanel[data-ctrl-panel] {
        /* The early boot splash puts the base stylesheet in the body; keep this override more specific than its #menuPanel rule. */
        --menu-fluid-width:min(calc(36 * var(--col)),calc(100vw - 24px));
        left:calc(50vw - var(--menu-fluid-width) * .5);
        width:var(--menu-fluid-width);
      }
      /* Inventory also gets two extra virtual rows vertically; its own sizing unit follows the real fluid panel width.
         .inv-pane-active mirrors #mpInventory.active (syncInventoryPaneClass). It replaced a descendant :has() on
         #menuPanel: once the inventory had been opened, that rule made every DOM text write in the page (e.g. the
         FPS counter, twice a second) restyle ~800 elements in a player trace. */
      #menuPanel.inv-pane-active {
        top:calc(var(--oy) + 1 * var(--row));
        height:calc(16 * var(--row));
      }
      #menuPanel.inv-pane-active #mpInventory {
        container-type:inline-size; /* Inventory geometry uses the actual pane width, not an assumed outer-menu width. */
        --inv-col:calc(100cqw / 54);
        --inv-row:calc((16 * var(--row) - 1.18 * var(--row)) / 28);
        --inv-font-xs:11px;
        --inv-font-sm:clamp(11px,calc(.23 * var(--row)),14px);
      }
      #menuPanel.inv-pane-active #mpInventory .iib-icon { font-size:clamp(18px,calc(.64 * var(--row)),30px); }
      #menuPanel.inv-pane-active #mpInventory .ii-icon { font-size:clamp(28px,calc(.98 * var(--row)),46px); }

      #mpInventory { --inv-ui-accent:rgba(249,226,138,.92); --inv-font-xs:11px; --inv-font-sm:clamp(11px,calc(.23 * var(--row)),14px); }
      #mpInventory .inv-wallet { border:1px solid rgba(240,208,64,.26); border-radius:999px; background:rgba(240,208,64,.07); font-weight:700; text-shadow:0 1px 2px #0008; }

      #mpInventory .inv-sub-tabs { gap:2px; padding:2px; border:1px solid #ffffff1c; border-radius:calc(.95 * var(--inv-row)); background:#0003; overflow:visible; }
      #mpInventory .inv-sub-tab { flex:1 1 0; min-width:0; height:calc(1.75 * var(--inv-row)); padding:0 4px; border:1px solid transparent; border-radius:calc(.78 * var(--inv-row)); display:flex; flex-direction:column; align-items:center; justify-content:center; line-height:1.03; transition:transform 80ms ease,background 100ms ease,border-color 100ms ease,color 100ms ease,box-shadow 100ms ease; }
      #mpInventory .inv-sub-tab::after { display:block; margin-top:1px; font-size:var(--inv-font-xs); letter-spacing:.12em; opacity:.62; }
      #mpInventory #invTabPack::after { content:'WORLD'; }
      #mpInventory #invTabOrders::after { content:'LETTERS'; }
      #mpInventory #invTabGear::after { content:'CHARACTER'; }
      #mpInventory .inv-sub-tab:hover { background:#ffffff12; }
      #mpInventory .inv-sub-tab:active { transform:translateY(1px) scale(.975); }
      #mpInventory .inv-sub-tab.active { color:#1a211b; border-color:var(--inv-ui-accent); background:linear-gradient(#ffefa4fa,#e7cb63f0); box-shadow:0 2px 8px #0004,inset 0 1px #fff8; }

      /* Two original-width category bars share the same left edge; search stays alongside them. */
      #mpInventory { --pack-key-height:max(48px,calc(4 * var(--inv-row))); --pack-cat-gap:2px; --pack-cat-row:max(30px,calc(1.85 * var(--inv-row))); --pack-cat-top:calc(3 * var(--inv-row)); --pack-cat-bottom:calc(var(--pack-cat-top) + 2 * var(--pack-cat-row) + 2 * var(--pack-cat-gap)); }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats { display:flex; gap:var(--pack-cat-gap); width:calc(26 * var(--inv-col)); height:var(--pack-cat-row); padding:0; box-sizing:border-box; align-items:stretch; overflow:hidden; }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats-broad { top:var(--pack-cat-top); }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats-specific { top:calc(var(--pack-cat-top) + var(--pack-cat-row) + var(--pack-cat-gap)); }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats :is(.inv-cat,.inv-cat-group) { flex:1 1 0; height:100%; min-width:0; padding:1px 2px; line-height:1; white-space:normal; overflow-wrap:anywhere; text-overflow:clip; text-transform:none; letter-spacing:0; border-radius:5px; font-family:inherit; font-size:var(--inv-font-xs); color:var(--muted); border:1px solid #ffffff24; background:#ffffff09; cursor:pointer; box-sizing:border-box; transition:transform 80ms ease,background 100ms ease,border-color 100ms ease,color 100ms ease; }
      #menuPanel #mpInventory .inv-cats [hidden] { display:none!important; }
      #mpInventory .pack-cat-short { display:none; }
      @container (max-width:640px) {
        #mpInventory .pack-cat-full { display:none; }
        #mpInventory .pack-cat-short { display:inline; }
      }
      @container (max-width:400px) {
        #menuPanel #mpInventory.inv-mode-pack .inv-cats :is(.inv-cat,.inv-cat-group) { padding:0; letter-spacing:-.15px; }
      }
      #menuPanel #mpInventory.inv-mode-pack #invSearch { left:calc(27 * var(--inv-col)); top:var(--pack-cat-top); width:calc(9 * var(--inv-col)); height:calc(2 * var(--pack-cat-row) + var(--pack-cat-gap)); }
      #menuPanel #mpInventory.inv-mode-pack #invGridArea,
      #menuPanel #mpInventory.inv-mode-pack #invPgScroll { top:var(--pack-cat-bottom); bottom:0; height:auto; max-height:none; }
      /* The non-controller Pack also contains Key Items above the grid; keep both independent and reachable. */
      #menuPanel #mpInventory.inv-mode-pack:not(.ctrl-nav-subtabs) #invKeySection { top:var(--pack-cat-bottom); height:var(--pack-key-height); padding:2px 3px; gap:2px; }
      #menuPanel #mpInventory.inv-mode-pack:not(.ctrl-nav-subtabs) :is(#invGridArea,#invPgScroll) { top:calc(var(--pack-cat-bottom) + var(--pack-key-height)); }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats-broad [data-pack-group="equipment"]:not(.active),
      #menuPanel #mpInventory.inv-mode-pack .inv-cats-broad [data-pack-group="recent"]:not(.active) { border-color:#f9e28a77; color:var(--text); font-weight:700; }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats :is(.inv-cat,.inv-cat-group):hover { color:var(--text); background:#ffffff13; }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats :is(.inv-cat,.inv-cat-group):active { transform:translateY(1px) scale(.97); }
      #menuPanel #mpInventory.inv-mode-pack .inv-cats :is(.inv-cat,.inv-cat-group).active { color:#192019; border-color:var(--inv-ui-accent); background:rgba(249,226,138,.86); font-weight:700; box-shadow:0 1px 5px #0004; }

      /* Pack clothing now participates in the normal grid. The old dedicated clothing strip stays as a hidden data/event source. */
      #mpInventory .inv-pack-clothing { display:none !important; }
      #menuPanel #mpInventory.inv-mode-pack #invGridArea.inv-grid-area--short:not(.ctrl-nav-subtab-selected) { max-height:none; }
      #mpInventory .inv-grid-area { border:1px solid #ffffff12; border-radius:var(--inv-radius); background:#0000001a; }
      #mpInventory .inv-item-box { border-color:#ffffff24; background:linear-gradient(#ffffff11,#ffffff08); box-shadow:inset 0 1px #ffffff09,0 1px 3px #0003; transition:transform 80ms ease,background 100ms ease,border-color 100ms ease,box-shadow 100ms ease; }
      #mpInventory .inv-item-box:not(.empty):hover { transform:translateY(-1px); border-color:#ffffff4d; background:linear-gradient(#ffffff1c,#ffffff0e); box-shadow:inset 0 1px #ffffff0f,0 3px 8px #0004; }
      #mpInventory .inv-item-box:not(.empty):active { transform:translateY(1px) scale(.965); }
      #mpInventory .inv-item-box.selected { transform:translateY(-1px); border-color:var(--inv-ui-accent); background:linear-gradient(#f9e28a33,#f9e28a17); box-shadow:0 0 0 1px #f9e28a33,0 0 12px #f9e28a1f,inset 0 1px #ffffff14; }
      #mpInventory .inv-item-box.empty { opacity:.62; }
      /* Drop shadow uses the composed icon's alpha, not the rectangular slot or its stack counter. */
      #mpInventory .inv-item-box.unlearned-lesson .iib-icon {
        filter:drop-shadow(0 0 1px #8aff91) drop-shadow(0 0 3px #35ef59);
      }
      /* Blue identifies a permanent farm-wide lesson; green remains character-specific. */
      #mpInventory .inv-item-box.unlearned-farm-lesson .iib-icon {
        filter:drop-shadow(0 0 1px #a6defe) drop-shadow(0 0 3px #399eff);
      }
      #mpInventory .inventory-clothing-reserved-empty { display:none !important; }
      #mpInventory .pack-clothing-tile { padding:0; }
      #mpInventory .pack-clothing-tile .ipc-sprite { width:68%; height:68%; object-fit:contain; image-rendering:pixelated; }
      #mpInventory .pack-clothing-tile .ipc-name { display:none; }
      #mpInventory .clothing-nest { min-width:0; }
      /* Use 75% of the original seven-across tile edge; preserve a small-screen floor for item counters.
         Extra width adds columns instead of enlarging the tiles. */
      #mpInventory #invGrid {
        --pack-cell:max(28px,calc(.75 * min(max(1px,calc(33 * var(--inv-col) - 2 * var(--inv-pad) - 16px)),max(36px,calc((33 * var(--col) / 2 - 8 * var(--inv-gap) - 2 * var(--inv-pad)) / 7)))));
        --pack-tile-gap:max(2px,calc(.5 * var(--inv-gap)));
        --clothing-cell:var(--pack-cell);
        grid-template-columns:repeat(auto-fill,min(100%,var(--pack-cell)));
        grid-auto-rows:var(--pack-cell);
        gap:var(--pack-tile-gap); padding:var(--pack-tile-gap);
      }
      #mpInventory #invGrid:has(> .clothing-nest-open) { grid-auto-rows:minmax(var(--pack-cell),auto); }
      #mpInventory #invGrid .inv-item-box { height:var(--pack-cell); box-sizing:border-box; border-radius:calc(.5 * var(--inv-radius)); }
      #menuPanel.inv-pane-active #mpInventory #invGrid .iib-icon { font-size:clamp(12px,calc(.65 * var(--pack-cell)),24px); }
      #mpInventory #invGrid .iib-count { right:0; bottom:0; min-height:0; min-width:0; max-width:100%; box-sizing:border-box; padding:0 1px; border:0; border-radius:3px; display:block; text-align:right; overflow-wrap:anywhere; }
      #mpInventory #invGrid .iib-equip-badge { top:0; left:0; padding:0 1px; }
      #mpInventory #invGrid .pack-clothing-tile::after { content:none; }
      #mpInventory .clothing-nest-pack { display:grid; grid-template-columns:minmax(0,1fr); align-content:start; }
      #mpInventory .clothing-nest-pack.clothing-nest-open { grid-column:1 / -1; }
      #mpInventory .clothing-nest-toggle { position:relative; min-width:0; overflow:hidden; }
      #mpInventory .clothing-nest-pack > .clothing-nest-toggle { width:100%; height:var(--clothing-cell); flex-direction:column; }
      #mpInventory .clothing-nest-pack .clothing-nest-body > .inv-item-box { height:var(--clothing-cell); }
      #mpInventory .clothing-nest-pack.clothing-nest-open > .clothing-nest-toggle { width:var(--clothing-cell); max-width:100%; }
      #mpInventory .clothing-nest-body { display:grid; grid-template-columns:repeat(auto-fill,minmax(calc(4 * var(--inv-col)),1fr)); gap:var(--inv-gap); padding:var(--inv-gap); border-left:1px solid #f9e28a66; min-width:0; }
      #mpInventory #invGrid .clothing-nest-body { grid-template-columns:repeat(auto-fill,min(100%,var(--pack-cell))); gap:var(--pack-tile-gap); padding:var(--pack-tile-gap); }
      #mpInventory #invGrid .clothing-nest-body > .clothing-nest-open { grid-column:1 / -1; }
      #mpInventory .clothing-nest-body[hidden] { display:none !important; }
      #mpInventory .clothing-stack-art { position:relative; display:block; width:90%; height:68%; min-height:0; pointer-events:none; }
      #mpInventory .clothing-stack-art > img, #mpInventory .clothing-stack-art > span { position:absolute; left:50%; top:50%; width:70% !important; height:90% !important; object-fit:contain; image-rendering:pixelated; transform:translate(calc(-50% + var(--clothing-stack-x,0%)),calc(-50% + var(--clothing-stack-y,0%))); pointer-events:none; }
      #mpInventory .clothing-stack-name { font-size:var(--inv-font-xs,11px); overflow:hidden; white-space:nowrap; text-overflow:ellipsis; width:100%; text-align:center; }
      #mpInventory .pack-clothing-tile.clothing-nest-toggle::after { content:none; }
      #mpInventory .clothing-nest-toggle .ipc-stack-count { top:3px; bottom:auto; }
      #mpInventory #invGrid .clothing-nest-toggle .ipc-stack-count { top:0; bottom:auto; }
      #mpInventory .clothing-nest-gear { flex:0 0 calc((100% - 3 * var(--inv-gap)) / 4); min-width:0; }
      #mpInventory .clothing-nest-gear.clothing-nest-open { flex-basis:100%; grid-column:1 / -1; }
      #mpInventory .clothing-nest-gear > .clothing-nest-toggle { width:100%; height:calc(3.2 * var(--inv-row)); min-height:calc(3.2 * var(--inv-row)); display:flex; flex-direction:column; align-items:center; justify-content:center; }
      #mpInventory .clothing-nest-gear.clothing-nest-open > .clothing-nest-toggle { width:calc((100% - 3 * var(--inv-gap)) / 4); }
      #mpInventory .clothing-nest-gear .clothing-nest-body { grid-template-columns:repeat(4,minmax(0,1fr)); }
      #mpInventory .clothing-nest-gear .clothing-nest-body > .clothing-nest-open { grid-column:1 / -1; }
      #mpInventory .clothing-nest-gear .clothing-nest-body > .inv-equip-slot { min-width:0; width:100%; }
      #mpInventory .pack-clothing-tile::after { content:'CLOTHING'; position:absolute; left:3px; bottom:3px; max-width:calc(100% - 6px); overflow:hidden; text-overflow:ellipsis; font-size:var(--inv-font-xs); letter-spacing:.08em; color:#dce9dd94; pointer-events:none; }
      #mpInventory .iib-count { bottom:3px; right:3px; min-width:16px; min-height:14px; padding:2px 4px 1px; border:1px solid #ffffff29; border-radius:999px; display:inline-flex; align-items:center; justify-content:center; color:#fff; background:#030906d4; font-weight:800; line-height:1; text-shadow:0 1px 2px #000; }
      #mpInventory .iib-count.zero { color:var(--danger); opacity:.72; }
      #mpInventory .iib-equip-badge { top:3px; left:3px; border:1px solid #f9e28a85; border-radius:999px; padding:1px 3px; background:#f9e28af0; font-weight:800; }

      /* Tags were never the useful information here; item descriptions own this space now. */
      #mpInventory #iiTags { display:none !important; }
      #mpInventory .inv-info { border-left-color:#ffffff29; background:linear-gradient(#ffffff06,#0000001a); }
      #mpInventory .ii-empty { opacity:.72; line-height:1.5; }
      #mpInventory .ii-icon-wrap { border:1px solid #ffffff1a; background:radial-gradient(circle at 50% 42%,#f9e28a1a,#ffffff06 58%,#0000000d); box-shadow:inset 0 1px #ffffff09; }
      #mpInventory .ii-name { color:var(--text); font-weight:800; line-height:1.25; }
      #mpInventory .ii-price { color:var(--accent); opacity:.88; }
      #mpInventory .ii-tool-mastery { order:3; display:flex; flex-direction:column; gap:4px; padding:6px 7px; border:1px solid #f9e28a45; border-radius:var(--inv-radius); background:#17251ecc; color:var(--text); }
      #mpInventory .ii-tool-mastery[hidden] { display:none !important; }
      #mpInventory .ii-tool-mastery-head,#mpInventory .ii-tool-mastery-foot { display:flex; align-items:center; justify-content:space-between; gap:8px; min-width:0; font-size:var(--inv-font-xs); }
      #mpInventory .ii-tool-mastery-label { color:var(--accent); font-weight:800; letter-spacing:.07em; text-transform:uppercase; }
      #mpInventory .ii-tool-mastery-xp,#mpInventory .ii-tool-mastery-next { color:var(--muted); font-weight:700; white-space:nowrap; }
      #mpInventory .ii-tool-mastery-level { color:var(--text); font-weight:800; white-space:nowrap; }
      #mpInventory .ii-tool-mastery-track { height:8px; border:1px solid #7fe89a4d; border-radius:999px; overflow:hidden; background:#08140d; }
      #mpInventory .ii-tool-mastery-fill { height:100%; width:0%; border-radius:inherit; background:linear-gradient(90deg,#7fe89a,#f9e28a); transition:width 160ms ease; }
      #mpInventory .ii-desc { order:4; min-height:calc(4.2 * var(--inv-row)); padding:calc(.45 * var(--inv-row)) calc(.45 * var(--inv-row)); border:1px solid #ffffff14; border-radius:var(--inv-radius); background:#0000001f; line-height:1.48; overflow-y:auto; }
      #mpInventory .ii-desc::before { content:'DESCRIPTION'; display:block; margin-bottom:4px; color:#f9e28ab8; font-size:var(--inv-font-xs); font-weight:800; letter-spacing:.11em; }
      #mpInventory .ii-actions { order:5; }
      #mpInventory .ii-btn { min-height:28px; border-color:#ffffff2b; background:#ffffff0b; transition:transform 80ms ease,background 100ms ease,border-color 100ms ease; }
      #mpInventory .ii-btn:hover { background:#ffffff17; border-color:#ffffff4d; }
      #mpInventory .ii-btn:active { transform:translateY(1px) scale(.985); }
      #mpInventory .ii-btn.equip { background:#50c87814; border-color:#5ede878c; }

      /* Gear: current loadout is deliberately a different shape than the owned collection beneath it. */
      #mpInventory .inv-equip-section { display:block; padding:calc(.6 * var(--inv-gap)) var(--inv-pad); border-radius:var(--inv-radius); background:#00000013; overflow-y:auto; }
      #mpInventory .gear-loadout-grid { display:grid; grid-template-columns:minmax(54px,.62fr) minmax(112px,1.38fr) minmax(54px,.62fr) minmax(112px,1.38fr); gap:calc(1.2 * var(--inv-gap)); min-height:calc(12.2 * var(--inv-row)); padding-bottom:calc(1.4 * var(--inv-gap)); border-bottom:1px solid #ffffff1a; }
      #mpInventory .gear-flask-loadout { grid-column:1 / -1; min-width:0; width:100%; box-sizing:border-box; align-self:start; flex:0 0 auto; display:grid; gap:3px; margin:0; padding:calc(.5 * var(--inv-gap)); border:1px solid #ffffff17; border-radius:var(--inv-radius); background:#0000001c; }
      #mpInventory .gear-flask-loadout .gear-loadout-heading { margin:0; min-height:0; font-size:var(--inv-font-xs); }
      #mpInventory .gear-flask-slot { display:grid; grid-template-columns:2ch minmax(0,1fr); gap:4px; align-items:center; min-width:0; font-size:var(--inv-font-xs); }
      #mpInventory .gear-flask-slot select { width:100%; min-width:0; max-width:100%; box-sizing:border-box; font-size:inherit; text-overflow:ellipsis; }
      #mpInventory .gear-loadout-column { min-width:0; display:flex; flex-direction:column; gap:var(--inv-gap); }
      #mpInventory .gear-loadout-heading { min-height:calc(1.45 * var(--inv-row)); display:flex; align-items:center; color:#f9e28ae6; font-size:var(--inv-font-xs); font-weight:800; letter-spacing:.10em; text-transform:uppercase; }
      #mpInventory .gear-slot-column .inv-equip-label { display:none; }
      #mpInventory .gear-slot-column .inv-equip-row { flex:0 0 auto; min-height:0; display:flex; flex-direction:column; gap:var(--inv-gap); }
      #mpInventory .gear-slot-column .inv-equip-slot { flex:0 0 calc(1.62 * var(--inv-row)); min-height:calc(1.62 * var(--inv-row)); width:100%; flex-direction:row; justify-content:flex-start; gap:3px; padding:2px 3px; overflow:hidden; }
      #mpInventory .gear-slot-column .ies-sprite,#mpInventory .gear-slot-column .ies-cloth-sprite { width:calc(1.15 * var(--inv-row)); height:calc(1.15 * var(--inv-row)); flex:0 0 auto; }
      #mpInventory .gear-slot-column .ies-label { flex:1; min-width:0; font-size:var(--inv-font-xs); text-align:left; overflow:hidden; text-overflow:ellipsis; }
      #mpInventory .gear-slot-column .ies-cloth-name { display:none; }
      #mpInventory .gear-slot-column .ies-unequip { width:15px; height:15px; top:1px; right:1px; }

      #mpInventory .gear-stats-panel { min-width:0; padding:calc(.5 * var(--inv-gap)); border:1px solid #ffffff17; border-radius:var(--inv-radius); background:#0000001c; overflow:hidden; }
      #mpInventory .gear-stat-list { display:flex; flex-direction:column; gap:calc(.72 * var(--inv-gap)); overflow-y:auto; min-height:0; }
      #mpInventory .gear-stat-item { padding:4px 5px; border:1px solid #ffffff13; border-radius:calc(.75 * var(--inv-radius)); background:#ffffff07; }
      #mpInventory .gear-stat-item-head { display:flex; align-items:baseline; gap:4px; min-width:0; }
      #mpInventory .gear-stat-slot { flex:0 0 auto; color:#f9e28aa8; font-size:var(--inv-font-xs); font-weight:800; letter-spacing:.08em; text-transform:uppercase; }
      #mpInventory .gear-stat-name { min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--text); font-size:var(--inv-font-xs); font-weight:700; }
      #mpInventory .gear-stat-chips { display:flex; flex-wrap:wrap; gap:3px; margin-top:3px; }
      #mpInventory .gear-stat-chip { padding:1px 4px; border:1px solid #ffffff18; border-radius:999px; background:#0003; color:#c9dccb; font-size:var(--inv-font-xs); line-height:1.25; white-space:nowrap; }
      #mpInventory .gear-stat-chip.emphasis { border-color:#f9e28a4f; color:#f7e9a7; }
      #mpInventory .gear-stats-empty { color:var(--muted); font-size:var(--inv-font-xs); line-height:1.45; opacity:.75; }
      #mpInventory .outfit-stats-placeholder { display:flex; flex:1; min-height:0; align-items:center; justify-content:center; padding:8px; border:1px dashed #ffffff20; border-radius:var(--inv-radius); color:#a9bbaa; background:#ffffff05; text-align:center; font-size:var(--inv-font-xs); line-height:1.5; }

      #mpInventory .gear-owned-section { padding-top:calc(1.2 * var(--inv-gap)); }
      #mpInventory .gear-owned-group + .gear-owned-group { margin-top:calc(1.25 * var(--inv-gap)); }
      #mpInventory .gear-owned-section .inv-equip-label { margin-bottom:calc(.65 * var(--inv-gap)); color:#f9e28ae6; font-weight:800; letter-spacing:.10em; }
      #mpInventory .gear-owned-section .inv-equip-row { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:var(--inv-gap); min-height:0; }
      #mpInventory .gear-owned-section .inv-equip-slot { min-height:calc(3.1 * var(--inv-row)); }
      #mpInventory .gear-owned-section .inv-equip-empty { padding:6px; border:1px dashed #ffffff18; border-radius:var(--inv-radius); color:var(--muted); font-size:var(--inv-font-xs); }
      #mpInventory .gear-archive-section { border-top:1px solid #ffffff1d; margin-top:calc(1.1 * var(--inv-gap)); padding-top:calc(.75 * var(--inv-gap)); }
      #mpInventory .gear-archive-toggle { display:block; width:100%; text-align:left; min-height:30px; margin-bottom:calc(.45 * var(--inv-gap)); }
      #mpInventory .gear-owned-section .gear-archive-section .inv-equip-row { margin-top:calc(.5 * var(--inv-gap)); }
      #mpInventory .gear-owned-section .gear-archiveable-cell { min-height:calc(3.7 * var(--inv-row)); }
      #mpInventory .gear-archive-action { position:relative; z-index:1; flex:0 0 auto; max-width:95%; padding:2px 4px; font-size:var(--inv-font-xs); line-height:1.1; white-space:nowrap; }
      /* Attunement cards belong to the owned-gear scroller, not extra rows of the outer two-column workspace. */
      #mpInventory .gear-owned-trinkets .trinket-inventory-list { display:flex; flex-direction:column; min-width:0; gap:var(--inv-gap); }
      #mpInventory .gear-owned-trinkets .trinket-inventory-row { flex:0 0 auto; width:100%; height:auto; box-sizing:border-box; flex-wrap:wrap; }
      #mpInventory .gear-owned-trinkets .trinket-inventory-row > .ii-btn { flex:0 0 auto; margin-left:auto; max-width:100%; white-space:normal; }

      #mpInventory .inv-equip-slot { border-color:#ffffff24; background:linear-gradient(#ffffff10,#ffffff07); box-shadow:inset 0 1px #ffffff09,0 1px 3px #0003; transition:transform 80ms ease,background 100ms ease,border-color 100ms ease,box-shadow 100ms ease,opacity 100ms ease; }
      #mpInventory .inv-equip-slot[role='button']:hover { transform:translateY(-1px); border-color:#ffffff4f; background:linear-gradient(#ffffff1b,#ffffff0c); }
      #mpInventory .inv-equip-slot[role='button']:active { transform:translateY(1px) scale(.975); }
      #mpInventory .inv-equip-slot.occupied { border-color:#ffffff45; }
      #mpInventory .inv-equip-slot.active-slot { border-color:var(--inv-ui-accent); background:linear-gradient(#f9e28a33,#f9e28a13); box-shadow:0 0 0 1px #f9e28a2e,0 0 10px #f9e28a1a; }
      #mpInventory .inv-equip-slot.gear-empty-slot { background:#ffffff06; border-style:dashed; }
      #mpInventory .ies-label { color:#dae8dab8; font-weight:700; }
      #mpInventory .ies-cloth-name,#mpInventory .gear-item-name,#mpInventory .gear-owned-clothing-name { color:var(--text); font-weight:700; }
      #mpInventory .ies-mastery { font-size:var(--inv-font-xs); color:#f9e28ad4; line-height:1; pointer-events:none; }
      #mpInventory .inventory-slot-state { position:absolute; top:3px; left:3px; max-width:calc(100% - 20px); padding:1px 4px; border:1px solid #ffffff21; border-radius:999px; background:#030906b8; color:#f0ffe6d1; font-size:var(--inv-font-xs); font-weight:800; line-height:1.2; letter-spacing:.04em; text-transform:uppercase; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none; }
      #mpInventory .gear-slot-column .inventory-slot-state { display:none; }
      #mpInventory .inventory-slot-state.worn { border-color:#f9e28a7a; background:#f9e28ae6; color:#182019; }
      #mpInventory .ies-unequip { top:3px; right:3px; width:18px; height:18px; border:1px solid #ffffff1f; border-radius:50%; display:inline-flex; align-items:center; justify-content:center; background:#030906ad; opacity:.75; }

      #mpInventory button:focus-visible,#mpInventory [role='button']:focus-visible { outline:2px solid #f9e28af2; outline-offset:2px; }
      #${DEBUG_BUTTON_ID} { position:absolute; right:4px; bottom:4px; z-index:5; padding:3px 6px; border:1px solid #6ec6f057; border-radius:999px; background:#061114c2; color:#aae1f5e6; font-size:var(--inv-font-xs); line-height:1.2; opacity:.74; }
      #${DEBUG_BUTTON_ID}:hover { opacity:1; background:#0a1f25eb; }

      @media (pointer:coarse) {
        #mpInventory .inv-item-box:not(.empty):hover,#mpInventory .inv-equip-slot[role='button']:hover { transform:none; }
        #mpInventory .ii-btn { min-height:32px; }
        #mpInventory .ies-unequip { width:21px; height:21px; }
        #mpInventory .gear-slot-column .inv-equip-slot { min-height:calc(1.8 * var(--inv-row)); }
      }
      @media (max-width:720px) {
        #mpInventory .gear-loadout-grid { grid-template-columns:minmax(48px,.55fr) minmax(96px,1.45fr) minmax(48px,.55fr) minmax(96px,1.45fr); gap:2px; }
        #mpInventory .gear-owned-section .inv-equip-row { grid-template-columns:repeat(3,minmax(0,1fr)); }
      }
      @media (prefers-reduced-motion:reduce) { #mpInventory .inv-sub-tab,#mpInventory .inv-cat,#mpInventory .inv-cat-group,#mpInventory .inv-item-box,#mpInventory .inv-equip-slot,#mpInventory .ii-btn,#mpInventory .ii-tool-mastery-fill { transition:none!important; } }
    `;
    document.head.appendChild(style);
  }

  function installCategoryScroll() {
    for (const strip of document.querySelectorAll('#mpInventory .inv-cats')) { // Both Pack rows share the overflow guard.
      if (categoryWheelStrips.has(strip)) continue;
      categoryWheelStrips.add(strip);
      strip.addEventListener('wheel', onCategoryWheel, { passive:false });
    }
  }

  function onCategoryWheel(event) {
    const strip = event.currentTarget;
    if (!strip || strip.scrollWidth <= strip.clientWidth || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.deltaX && Math.abs(event.deltaX) >= Math.abs(event.deltaY)) {
      event.stopPropagation(); // Preserve native horizontal trackpad scrolling without cycling anything behind the menu.
      return;
    }
    const wheelUnit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? strip.clientWidth : 1; // Wheel deltas may arrive in pixels, lines, or pages.
    const delta = Number(event.deltaY) * wheelUnit; // Only vertical wheel input over category tabs becomes horizontal movement.
    if (!Number.isFinite(delta) || !delta) return;
    strip.scrollLeft = Math.max(0, Math.min(strip.scrollWidth - strip.clientWidth, strip.scrollLeft + delta));
    event.preventDefault(); // The strip owns vertical wheel input even at either end; do not scroll the page behind the menu.
    event.stopPropagation(); // Never send a tab-hover wheel to background inventory/game controls.
  }

  function installObserver() {
    const pane = document.getElementById('mpInventory'); // Shared mutation root for both inventory views.
    if (!pane || inventoryObserver) return;
    inventoryObserver = new MutationObserver((records) => {
      // Generated stat/mastery rows are presentation owned by decorate() itself; ignore their child mutations so they cannot schedule a self-refresh loop.
      const meaningful = records.some((record) => {
        const target = record.target?.nodeType === 1 ? record.target : record.target?.parentElement;
        return !target?.closest?.('.gear-stat-list, .ii-tool-mastery');
      });
      if (meaningful) scheduleDecorate();
    });
    inventoryObserver.observe(pane, { childList:true, subtree:true, attributes:true, attributeFilter:['src'] }); // Async clothing composites finish by changing <img src>; observe only that attribute so Pack clones refresh once without polling/per-frame work.
    pane.addEventListener('hobunji-controller-focus', previewControllerPackItem); // The pad's focus event previews Pack items without entering their actions.
    pane.addEventListener('click', scheduleDecorate, true);
    pane.addEventListener('click', event => {
      const categoryButton = event.target.closest?.('.inv-cat, .inv-cat-group'); // Both category levels retain their native selection behavior.
      categoryButton?.scrollIntoView?.({ block:'nearest', inline:'nearest', behavior:'auto' });
    }, true);
  }

  function previewControllerPackItem(event) {
    const pane = document.getElementById('mpInventory'); // Limits previews to the currently visible Pack page.
    if (!pane?.classList.contains('active') || pane.classList.contains('inv-mode-gear')) return;
    const tile = event.target?.closest?.('#invGrid .inv-item-box:not(.empty)'); // Includes normal item stacks and integrated Pack clothing.
    if (!tile || !pane.contains(tile) || tile.disabled || tile.style.display === 'none') return;
    lastControllerPackPreview = { key: tile.dataset.key || null, stackId: tile.dataset.stackId || null, clothing: tile.classList.contains('pack-clothing-tile') }; // Read-only preview identity for in-game diagnostics.
    if (tile.classList.contains('pack-clothing-tile') && !tile.classList.contains('clothing-nest-toggle')) window.EquipmentPanel?.previewPackClothingItem?.(tile.dataset.key, !!tile.closest('.clothing-nest')); // Ordinary stacks preview in game.js using their exact variant; clothing uses its own detail renderer without a click.
  }

  function installMenuReadability() {
    if (menuReadabilityObserver) return;
    const roots = document.querySelectorAll(MENU_READABILITY_ROOTS);
    if (!roots.length) return;
    menuReadabilityObserver = new MutationObserver((records) => {
      for (const record of records) {
        const target = record.target?.nodeType === 1 ? record.target : record.target?.parentElement; // Class changes and rebuilt children both belong to their nearest live subtree.
        if (target?.closest?.(MENU_READABILITY_ROOTS)) scheduleMenuReadability(target);
      }
    });
    roots.forEach((root) => {
      menuReadabilityObserver.observe(root, { childList:true, subtree:true, attributes:true, attributeFilter:['class','hidden','disabled','aria-selected','aria-pressed'] });
      root.addEventListener('click', scheduleMenuReadability, true);
      root.addEventListener('input', scheduleMenuReadability, true);
    });
  }

  function scheduleMenuReadability(eventOrElement = null) {
    const candidate = eventOrElement?.target || eventOrElement; // A click/input event and a mutation record both name their changed DOM subtree.
    const scope = candidate?.nodeType === 1 ? candidate : candidate?.parentElement;
    if (!scope?.closest?.(MENU_READABILITY_ROOTS)) {
      menuReadabilityFullScan = true;
      menuReadabilityScopes.clear();
    } else if (!menuReadabilityFullScan) {
      menuReadabilityScopes.add(scope);
    }
    if (menuReadabilityQueued) return;
    menuReadabilityQueued = true;
    requestAnimationFrame(() => {
      menuReadabilityQueued = false;
      const scopes = menuReadabilityFullScan ? null : [...menuReadabilityScopes]; // Null requests the historical whole-menu refresh.
      menuReadabilityFullScan = false;
      menuReadabilityScopes.clear();
      enforceMenuReadability(scopes);
    });
  }

  function enforceMenuReadability(scopes = null) {
    const startedAt = performance.now(); // Measures just this pass for mobile Inventory diagnostics.
    const requested = scopes || [...document.querySelectorAll(MENU_READABILITY_ROOTS)]; // Initial/menu-open checks still visit every visible section.
    const requestedSet = new Set(requested); // Ancestor detection stays linear in the number of changed nodes rather than comparing every pair.
    const targets = requested.filter(candidate => {
      for (let parent = candidate.parentElement; parent; parent = parent.parentElement) {
        if (requestedSet.has(parent)) return false;
      }
      return true;
    }); // Ancestor scopes already cover nested dirty elements.
    const gearInfoByRoot = new Map(); // Resolves the gear detail exception once for each actual menu root, not per changed tile.
    let elementsVisited = 0; // Counts candidate DOM elements inspected this pass, including invisible wrappers.
    targets.forEach((scope) => {
      const root = scope.closest?.(MENU_READABILITY_ROOTS);
      // Closed panels sit at opacity:0 rather than display:none (see #menuPanel.open).
      // Nothing in them needs computed-style work until the panel opens again.
      if (!root?.classList.contains('open')) return;
      // Gear's detail fitter deliberately manages its own font size.
      if (!gearInfoByRoot.has(root)) gearInfoByRoot.set(root, root.querySelector('#mpInventory.inv-mode-gear #invInfo'));
      const gearInfo = gearInfoByRoot.get(root);
      const elements = [scope, ...scope.querySelectorAll('*')]; // Only the mutated subtree, never unrelated open menu pages.
      elementsVisited += elements.length;
      elements.forEach((element) => {
        if (gearInfo && gearInfo.contains(element)) return;
        if (!isMenuTextCarrier(element)) return; // Avoid forcing layout for wrapper divs, icons and pictures with no text.
        if (element !== root && element.offsetParent === null) return;

        // Remove only our own prior overrides before measuring. A previously
        // written inline !important must never mask new ancestor CSS, and an
        // authored inline value/priority must be restored byte-for-byte.
        restoreMenuReadabilityOverrides(element);
        const computed = getComputedStyle(element);
        const overrides = {}; // Holds authored declarations for corrections made during this pass only.
        const fontPx = Number.parseFloat(computed.fontSize);
        const compactGearTile = element.closest?.('#mpInventory.inv-mode-gear .inv-equip-slot:not(.trinket-inventory-row)'); // Allow the tile's explicitly sized text, not unrelated menu labels.
        if (!compactGearTile && Number.isFinite(fontPx) && fontPx < MENU_MIN_FONT_PX - 0.01) {
          applyMenuReadabilityOverride(element, overrides, 'font-size', `${MENU_MIN_FONT_PX}px`);
          element.dataset.menuFontFloor = '1';
        }

        const color = parseCssColor(computed.color);
        if (color && isGrayMenuText(color)) {
          const alpha = Math.max(0, Math.min(1, color.a));
          const mutedGreen = alpha < 0.995 ? `rgba(138,173,143,${alpha})` : 'rgb(138,173,143)';
          applyMenuReadabilityOverride(element, overrides, 'color', mutedGreen);
          element.dataset.menuGrayText = '1';
        }
        if (overrides['font-size'] || overrides.color) menuReadabilityOverrides.set(element, overrides);
      });
    });
    menuReadabilityStats.passes++;
    if (!scopes) menuReadabilityStats.fullPasses++;
    menuReadabilityStats.elementsLastPass = elementsVisited;
    menuReadabilityStats.lastMs = Math.round((performance.now() - startedAt) * 100) / 100;
  }

  function restoreMenuReadabilityOverrides(element) {
    const overrides = menuReadabilityOverrides.get(element); // Scoped per DOM node so detached nodes are garbage-collected.
    if (!overrides) return;
    for (const [property, original] of Object.entries(overrides)) {
      // Another subsystem may have changed this declaration since our pass.
      // In that case its newer value wins; do not restore an obsolete snapshot.
      if (element.style.getPropertyValue(property) !== original.applied ||
          element.style.getPropertyPriority(property) !== 'important') continue;
      if (original.value) element.style.setProperty(property, original.value, original.priority);
      else element.style.removeProperty(property);
    }
    menuReadabilityOverrides.delete(element);
    delete element.dataset.menuFontFloor;
    delete element.dataset.menuGrayText;
  }

  function applyMenuReadabilityOverride(element, overrides, property, applied) {
    overrides[property] = {
      value: element.style.getPropertyValue(property),
      priority: element.style.getPropertyPriority(property),
      applied,
    }; // Exact inline declaration to restore when an ancestor class or CSS variable changes.
    element.style.setProperty(property, applied, 'important');
  }

  function isMenuTextCarrier(element) {
    if (!(element instanceof HTMLElement)) return false;
    if (['SCRIPT','STYLE','TEMPLATE','CANVAS','IMG','SVG','PATH'].includes(element.tagName)) return false;
    if (['INPUT','SELECT','TEXTAREA','OPTION','BUTTON'].includes(element.tagName)) return true;
    return [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim());
  }

  function parseCssColor(value) {
    const match = String(value || '').match(/^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:\s*[,/]\s*([\d.]+))?\s*\)$/i);
    if (!match) return null;
    return { r:Number(match[1]), g:Number(match[2]), b:Number(match[3]), a:match[4] == null ? 1 : Number(match[4]) };
  }

  function isGrayMenuText(color) {
    if (!Number.isFinite(color.r) || !Number.isFinite(color.g) || !Number.isFinite(color.b) || !Number.isFinite(color.a) || color.a <= 0.02) return false;
    const max = Math.max(color.r, color.g, color.b);
    const min = Math.min(color.r, color.g, color.b);
    if (max - min > 4) return false; // Even subtle intentional tint counts as colored; notably preserves dark-green selected-control text.
    const average = (color.r + color.g + color.b) / 3;
    if (average >= 248 && color.a >= 0.95) return false; // Solid white is text, not gray; keep it white.
    if (average <= 22 && color.a >= 0.95) return false; // Solid black on light selected controls remains intentional contrast.
    return true; // Truly neutral gray or faded white gets the green muted tone.
  }

  // Every item pickup re-renders the inventory DOM, and this observer used to
  // run the full decorate() (77-87 ms on the player's desktop) while the menu
  // was closed and nothing was visible: a frame hitch per pickup outdoors.
  // While the inventory pane is not on screen the pass is deferred and runs
  // once when the menu opens on it (class changes on #menuPanel/#mpInventory).
  let decoratePending = false;
  let deferredDecorates = 0; // Diagnostics: observer-driven passes skipped while hidden (debugSnapshot()).
  let visibilityObserver = null;
  function inventoryPaneVisible() {
    const panel = document.getElementById('menuPanel');
    const pane = document.getElementById('mpInventory');
    return !!panel?.classList.contains('open') && !!pane?.classList.contains('active');
  }
  function installDecorateVisibilityObserver() {
    if (visibilityObserver || typeof MutationObserver !== 'function') return;
    const targets = ['menuPanel', 'mpInventory'].map(id => document.getElementById(id)).filter(Boolean);
    if (!targets.length) return;
    visibilityObserver = new MutationObserver(() => { if (decoratePending && inventoryPaneVisible()) scheduleDecorate(); });
    for (const target of targets) visibilityObserver.observe(target, { attributes: true, attributeFilter: ['class'] });
  }

  function scheduleDecorate() {
    if (decorateQueued) return;
    decorateQueued = true;
    requestAnimationFrame(() => {
      decorateQueued = false;
      if (!inventoryPaneVisible()) { decoratePending = true; deferredDecorates++; installDecorateVisibilityObserver(); return; }
      decoratePending = false;
      decorate();
    });
  }

  function refreshPackClothing() {
    // Keep controller recovery synchronous when Pack is visible; otherwise defer icon/layout work until opening.
    if (!inventoryPaneVisible() || document.getElementById('mpInventory')?.classList.contains('inv-mode-gear')) {
      scheduleDecorate();
      return;
    }
    syncPackClothingTiles();
    decoratePackSlots();
  }

  function decorate() {
    decorateModeTabs();
    const gearActive = document.getElementById('mpInventory')?.classList.contains('inv-mode-gear'); // Hidden Gear work can wait until its tab is shown.
    if (gearActive) {
      buildGearLayout();
      decorateGearSlots();
    } else {
      syncPackClothingTiles();
      decoratePackSlots();
    }
    decorateInfoPanel();
    updateDebugButton();
    // The observer already schedules readability work for changed DOM nodes. An
    // unconditional request here turned every Pack click back into a full-menu scan.
  }

  function decorateModeTabs() {
    const pack = document.getElementById('invTabPack'); // Pack mode button receives save-scope semantics.
    const orders = document.getElementById('invTabOrders'); // Orders mode: active orders, unread/read letters.
    const gear = document.getElementById('invTabGear'); // Gear mode button receives save-scope semantics.
    if (pack) setModeSemantics(pack, 'Pack inventory — saved with this world', 'Pack — saved with this world');
    if (orders) setModeSemantics(orders, 'Orders — active orders and letters', 'Orders — active, unread and read');
    if (gear) setModeSemantics(gear, 'Gear inventory — saved with this character', 'Gear — follows this character between worlds');
    // These action buttons are also watched by arch-button-labels.js's document-wide
    // aria-label/class/title MutationObserver; writing the same value on every
    // decorate() pass still queues a mutation record and needlessly re-triggers its
    // full action-bar relabel pass, so every write here is now conditional.
    document.querySelectorAll('#mpInventory .inv-cat, #mpInventory .inv-cat-group').forEach((button) => {
      const pressed = String(button.classList.contains('active'));
      if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    });
  }

  function setModeSemantics(button, ariaLabel, title) {
    const pressed = String(button.classList.contains('active'));
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    if (button.getAttribute('aria-label') !== ariaLabel) button.setAttribute('aria-label', ariaLabel);
    if (button.title !== title) button.title = title;
  }

  function syncPackClothingTiles() {
    const source = document.getElementById('invPackClothing'); // Existing hidden renderer remains the source of clothing actions/data.
    const grid = document.getElementById('invGrid');
    if (!source || !grid) return;

    const equipment = window.EquipmentPanel; // Modern rendering retains the exact physical garment UID, independent of the legacy hidden strip.
    if (equipment?.buildPackClothingNests && equipment?.getPackClothingRevision) {
      syncPackClothingNests(grid, equipment);
      return;
    }
    const sourceButtons = [...source.querySelectorAll('.inv-pcloth-item')];
    const fingerprint = sourceButtons.map((button) => {
      const img = button.querySelector('img');
      return `${button.getAttribute('data-key') || ''}|${button.textContent.trim()}|${img?.getAttribute('src') || ''}`; // Item UID prevents visually identical clothing from retaining an old action target.
    }).join('||');
    const existing = [...grid.querySelectorAll('.pack-clothing-tile')];
    const needsRebuild = grid.dataset.packClothingFingerprint !== fingerprint || existing.length !== sourceButtons.length;

    if (needsRebuild) {
      existing.forEach((node) => node.remove());
      const firstEmpty = grid.querySelector('.inv-item-box.empty');
      const clothingFragment = document.createDocumentFragment(); // Groups newly cloned clothing tiles into one grid insertion.
      sourceButtons.forEach((sourceButton, index) => {
        const tile = document.createElement('button'); // Clothing uses the exact same box role/geometry as ordinary Pack items.
        tile.type = 'button';
        tile.className = 'inv-item-box pack-clothing-tile';
        tile.dataset.packClothingIndex = String(index);
        tile.setAttribute('data-ctrl-detail', 'invInfo');
        tile.setAttribute('data-key', sourceButton.getAttribute('data-key') || String(index));
        tile.title = sourceButton.textContent.trim() || 'Clothing';
        [...sourceButton.children].forEach((child) => tile.appendChild(child.cloneNode(true)));
        tile.addEventListener('click', () => {
          const liveSourceButton = [...source.querySelectorAll('.inv-pcloth-item')].find(button => button.getAttribute('data-key') === tile.dataset.key); // Rebinds to the current renderer after any inventory rebuild.
          if (!liveSourceButton) return; // Clothing may have been consumed or moved since the last decoration frame.
          liveSourceButton.click();
          document.querySelectorAll('#invGrid .pack-clothing-tile.selected').forEach((other) => other.classList.remove('selected'));
          tile.classList.add('selected');
        });
        clothingFragment.appendChild(tile);
      });
      if (firstEmpty?.parentNode === grid) grid.insertBefore(clothingFragment, firstEmpty);
      else grid.appendChild(clothingFragment);
      grid.dataset.packClothingFingerprint = fingerprint;
    }

    const activeCategory = document.querySelector('#mpInventory .inv-cat.active')?.dataset.cat || 'all'; // Pack clothing belongs to All and the dedicated Clothing tab.
    const showClothing = activeCategory === 'all' || activeCategory === 'clothing' || activeCategory === 'equipment' || activeCategory === 'recent'; // Clothing is stored separately from the item definitions.
    const searchQuery = window.InventorySearch?.query || ''; // Clothing tiles now honor the same pack search as ordinary stacks.
    grid.querySelectorAll('.pack-clothing-tile').forEach((tile) => {
      const matchesSearch = !searchQuery || (window.InventorySearch?.matches?.(tile.dataset.key, { label:tile.title }) ?? (tile.title + ' ' + tile.dataset.key).toLowerCase().includes(searchQuery)); // Uses exactly the ordinary Pack search normalization (including accents).
      const recentMatch = activeCategory !== 'recent' || window.PackRecent?.has('clothing', tile.dataset.key) === true;
      tile.style.display = showClothing && recentMatch && matchesSearch ? '' : 'none';
    });
    // decorate() (this function's ultimate caller) reruns on every childList change
    // inside the pane. Unlike classList.toggle(), .remove()/.add() re-serialize and
    // re-set the class attribute even when the token being removed/added is
    // already absent/present, so unconditionally clearing-then-reapplying this
    // class on the very same elements every single pass was a real per-frame
    // attribute-mutation cost for no actual state change.
    const reservedEmpty = [...grid.querySelectorAll('.inventory-clothing-reserved-empty')];
    const emptySlots = showClothing ? [...grid.querySelectorAll('.inv-item-box.empty')] : []; // Reclaims only slots occupied by currently visible clothing.
    const visibleClothingCount = [...grid.querySelectorAll('.pack-clothing-tile')].filter(tile => tile.style.display !== 'none').length; // Keeps search-filtered clothing from reserving phantom slots.
    const nextReservedEmpty = emptySlots.slice(Math.max(0, emptySlots.length - visibleClothingCount));
    const nextReservedSet = new Set(nextReservedEmpty); // Membership checks stay linear with large Pack grids.
    for (const empty of reservedEmpty) if (!nextReservedSet.has(empty)) empty.classList.remove('inventory-clothing-reserved-empty');
    for (const empty of nextReservedEmpty) if (!empty.classList.contains('inventory-clothing-reserved-empty')) empty.classList.add('inventory-clothing-reserved-empty');
  }

  function syncPackClothingNests(grid, equipment) {
    const category = document.querySelector('#mpInventory .inv-cat.active')?.dataset.cat || 'all'; // Recent gets an exact UID-filtered nest list.
    const recent = category === 'recent'; // Other filters share the full clothing projection.
    const revision = String(equipment.getPackClothingRevision()) + (recent ? ':recent' : ''); // Rebuild when the source or Recent projection changes.
    const oldRoots = [...grid.querySelectorAll(':scope > .clothing-nest-pack')];
    if (grid.dataset.clothingNestRevision !== revision || (grid.dataset.clothingNestCount !== String(oldRoots.length))) {
      oldRoots.forEach(root => root.remove());
      const roots = equipment.buildPackClothingNests(recent ? item => window.PackRecent?.has('clothing', item.uid) === true : undefined);
      const firstEmpty = grid.querySelector('.inv-item-box.empty');
      if (recent) {
        const rank = root => Math.min(...(root.clothingItemUids || []).map(uid => window.PackRecent.rank('clothing', uid))); // Group by the newest member of that garment nest.
        const ordinary = [...grid.querySelectorAll(':scope > .inv-item-box[data-key]:not(.pack-clothing-tile)')]; // Already ordered by item acquisition.
        let index = 0; // Merge the two sorted projections without rebuilding ordinary item tiles.
        for (const root of roots.sort((a,b) => rank(a) - rank(b))) {
          while (index < ordinary.length && window.PackRecent.rank('item', ordinary[index].dataset.key) <= rank(root)) index++;
          grid.insertBefore(root, ordinary[index] || firstEmpty || null);
        }
      } else {
        const fragment = document.createDocumentFragment();
        roots.forEach(root => fragment.appendChild(root));
        if (firstEmpty?.parentNode === grid) grid.insertBefore(fragment, firstEmpty);
        else grid.appendChild(fragment);
      }
      grid.dataset.clothingNestRevision = revision;
      grid.dataset.clothingNestCount = String(roots.length);
    }
    const search = window.InventorySearch?.query || '';
    let occupied = 0;
    for (const root of grid.querySelectorAll(':scope > .clothing-nest-pack')) {
      const matches = !search || (root.clothingSearchLabels || []).some(label =>
        window.InventorySearch?.matches?.(root.dataset.key, { label }) ?? String(label).toLowerCase().includes(search));
      const visible = (category === 'all' || category === 'clothing' || category === 'equipment' || recent) && matches;
      root.style.display = visible ? '' : 'none';
      if (!visible && root.classList.contains('clothing-nest-open')) equipment.closeClothingNests?.();
      if (visible) occupied++;
    }
    const empty = [...grid.querySelectorAll('.inv-item-box.empty')];
    const reserved = new Set(empty.slice(Math.max(0, empty.length - occupied)));
    for (const slot of empty) {
      const next = reserved.has(slot);
      if (slot.classList.contains('inventory-clothing-reserved-empty') !== next) slot.classList.toggle('inventory-clothing-reserved-empty', next);
    }
  }

  function decoratePackSlots() {
    const lessonByKey = new Map(); // One knowledge lookup per distinct visible stack key during a Pack refresh.
    document.querySelectorAll('#mpInventory .inv-item-box').forEach((slot) => {
      const empty = slot.classList.contains('empty'); // Empty Pack slots remain decorative rather than fake controls.
      const key = !empty && !slot.classList.contains('pack-clothing-tile') ? slot.dataset.key : null; // Only canonical item stacks can represent readable lessons.
      if (key && !lessonByKey.has(key)) lessonByKey.set(key, window.InventoryHeldOverride?.unlearnedLessonScope?.(key));
      const scope = key && lessonByKey.get(key); // Shared lessons are blue; personal lessons remain green.
      slot.classList.toggle('unlearned-lesson', scope === 'character' || scope === 'farm');
      slot.classList.toggle('unlearned-farm-lesson', scope === 'farm');
      slot.setAttribute('aria-selected', String(slot.classList.contains('selected')));
      if (empty) {
        slot.removeAttribute('role'); slot.removeAttribute('tabindex'); slot.setAttribute('aria-hidden', 'true');
      } else {
        slot.removeAttribute('aria-hidden'); makeKeyboardClickable(slot, slot.title || 'Inventory item');
      }
    });
  }

  function buildGearLayout() {
    const section = document.getElementById('invEquipSection');
    if (!section) return;
    const existingLayout = directChild(section, 'gear-loadout-grid');
    if (existingLayout) {
      renderToolStats(existingLayout.querySelector('.gear-tool-stats'));
      return;
    }

    const children = [...section.children];
    const toolHeader = findDirectLabel(children, 'Tool Slots');
    const ownedToolHeader = findDirectLabel(children, 'Owned Tools');
    const clothingHeader = findDirectLabel(children, 'Clothing');
    const ownedClothingHeader = findDirectLabel(children, 'Owned Clothing');
    if (!toolHeader || !ownedToolHeader || !clothingHeader || !ownedClothingHeader) return;

    const toolRow = toolHeader.nextElementSibling;
    const ownedToolRow = ownedToolHeader.nextElementSibling;
    const clothingRow = clothingHeader.nextElementSibling;
    const ownedClothingRow = ownedClothingHeader.nextElementSibling;
    const toolsArchive = directChild(section, 'gear-tools-archive'); // Keeps optional tool storage in its own Gear collection after layout reparenting.
    const clothingArchive = directChild(section, 'gear-clothing-archive'); // Keeps stored garments alongside Owned Clothing, not at the bottom of the pane.
    const flaskLoadout = directChild(section, 'gear-flask-loadout'); // Keep the flask controls with equipped gear, not as an orphan workspace grid child.
    const trinketGroup = directChild(section, 'gear-owned-trinkets'); // Moves the existing trinket renderer into the same scrollable owned-gear inventory.
    if (!toolRow || !ownedToolRow || !clothingRow || !ownedClothingRow) return;

    const used = new Set([toolHeader, toolRow, ownedToolHeader, ownedToolRow, clothingHeader, clothingRow, ownedClothingHeader, ownedClothingRow]);
    if (flaskLoadout) used.add(flaskLoadout);
    if (trinketGroup) used.add(trinketGroup);
    if (toolsArchive) used.add(toolsArchive);
    if (clothingArchive) used.add(clothingArchive);
    const leftovers = children.filter((node) => !used.has(node)); // Preserves any future/third-party gear rows instead of dropping them.

    const loadout = document.createElement('div'); // Four-column current-loadout block requested by the UI design.
    loadout.className = 'gear-loadout-grid';

    const toolColumn = makeLoadoutColumn('gear-slot-column gear-tool-slots', 'Tool slots');
    toolHeader.textContent = 'Tools';
    toolColumn.append(toolHeader, toolRow);
    loadout.appendChild(toolColumn);

    const toolStats = makeLoadoutColumn('gear-stats-panel gear-tool-stats', 'Tool effects');
    loadout.appendChild(toolStats);

    const clothingColumn = makeLoadoutColumn('gear-slot-column gear-clothing-slots', 'Clothing slots');
    clothingHeader.textContent = 'Clothing';
    clothingColumn.append(clothingHeader, clothingRow);
    loadout.appendChild(clothingColumn);

    const outfitStats = makeLoadoutColumn('gear-stats-panel gear-outfit-stats', 'Outfit effects');
    const placeholder = document.createElement('div');
    placeholder.className = 'outfit-stats-placeholder';
    placeholder.textContent = 'Outfit-wide stat system in development. This space is reserved for the final combined outfit modifiers.';
    outfitStats.appendChild(placeholder);
    loadout.appendChild(outfitStats);
    if (flaskLoadout) loadout.appendChild(flaskLoadout);

    const ownedSection = document.createElement('div');
    ownedSection.className = 'gear-owned-section';
    const ownedToolsGroup = document.createElement('div');
    ownedToolsGroup.className = 'gear-owned-group gear-owned-tools';
    ownedToolHeader.textContent = 'Owned Tools & Weapons';
    ownedToolsGroup.append(ownedToolHeader, ownedToolRow);
    if (toolsArchive) ownedToolsGroup.appendChild(toolsArchive);
    const ownedClothingGroup = document.createElement('div');
    ownedClothingGroup.className = 'gear-owned-group gear-owned-clothing';
    ownedClothingHeader.textContent = 'Owned Clothing';
    ownedClothingGroup.append(ownedClothingHeader, ownedClothingRow);
    if (clothingArchive) ownedClothingGroup.appendChild(clothingArchive);
    ownedSection.append(ownedToolsGroup, ownedClothingGroup);
    if (trinketGroup) ownedSection.appendChild(trinketGroup);

    section.replaceChildren(loadout, ownedSection, ...leftovers);
    renderToolStats(toolStats);
  }

  function directChild(parent, className) {
    return [...parent.children].find((node) => node.classList.contains(className)) || null;
  }

  function findDirectLabel(children, text) {
    return children.find((node) => node.classList.contains('inv-equip-label') && node.textContent.trim() === text) || null;
  }

  function makeLoadoutColumn(extraClass, headingText) {
    const column = document.createElement('div');
    column.className = `gear-loadout-column ${extraClass}`;
    const heading = document.createElement('div');
    heading.className = 'gear-loadout-heading';
    heading.textContent = headingText;
    column.appendChild(heading);
    return column;
  }

  function renderToolStats(panel) {
    if (!panel) return;
    let list = panel.querySelector('.gear-stat-list');
    if (!list) {
      list = document.createElement('div'); // Reused between rerenders so stat refreshes do not disturb the loadout columns.
      list.className = 'gear-stat-list';
      panel.appendChild(list);
    }
    list.innerHTML = '';

    const toolColumn = panel.parentElement?.querySelector('.gear-tool-slots');
    const equippedCells = [...(toolColumn?.querySelectorAll('.inv-equip-slot.occupied') || [])];
    if (!equippedCells.length) {
      const empty = document.createElement('div');
      empty.className = 'gear-stats-empty';
      empty.textContent = 'No tools assigned. Equip a tool to see its current quality and mastery here.';
      list.appendChild(empty);
      return;
    }

    const combatDeps = window.Combat?.deps || null; // Existing combat adapter exposes read-only access to tool metadata when available.
    const ownedMastery = ownedToolMasteryMap();
    for (const cell of equippedCells) {
      const parsed = parseAssignedToolTitle(cell.title);
      if (!parsed) continue;
      const itemKey = findToolKey(combatDeps, parsed.slot, parsed.label);
      const def = itemKey && combatDeps?.TOOL_ITEM_DEFS ? combatDeps.TOOL_ITEM_DEFS[itemKey] : null;
      const mastery = itemKey && typeof combatDeps?.toolMasteryLevel === 'function'
        ? combatDeps.toolMasteryLevel(itemKey)
        : (ownedMastery.get(parsed.label) ?? null);

      const item = document.createElement('div');
      item.className = 'gear-stat-item';
      const head = document.createElement('div');
      head.className = 'gear-stat-item-head';
      const slot = document.createElement('span');
      slot.className = 'gear-stat-slot'; slot.textContent = parsed.slot;
      const name = document.createElement('span');
      name.className = 'gear-stat-name'; name.textContent = parsed.label;
      head.append(slot, name);
      item.appendChild(head);

      const chips = document.createElement('div');
      chips.className = 'gear-stat-chips';
      if (Number.isFinite(Number(mastery))) addStatChip(chips, `Mastery ${Number(mastery)}/5`, true);

      const quality = resolveToolQuality(combatDeps, itemKey, def);
      if (quality.label) addStatChip(chips, `Quality ${quality.label}`, true);
      if (quality.effectMultiplier != null) addStatChip(chips, `Efficacy ×${formatMultiplier(quality.effectMultiplier)}`);
      if (quality.verdigrisPercent != null) addStatChip(chips, `Verdigris ${quality.verdigrisPercent}%`);
      if (parsed.slot === 'weapon' && def?.metalKey) { // Structural metal's combat-only specialization (work efficacy is rank-based).
        const material = window.MetalReinforcement?.describeMaterial?.(def.metalKey);
        for (const text of material?.bonuses || []) addStatChip(chips, text);
        for (const text of material?.penalties || []) addStatChip(chips, text);
      }

      const damageType = itemKey && typeof combatDeps?.weaponDamageTypeForTool === 'function'
        ? combatDeps.weaponDamageTypeForTool(itemKey)
        : def?.dmgType;
      if (parsed.slot === 'weapon' && damageType) addStatChip(chips, titleCase(String(damageType)));
      if (parsed.slot === 'weapon' && itemKey && window.WeaponShapeStats) {
        const stats = window.WeaponShapeStats.forKey(itemKey, def || combatDeps?.getWeaponDefinition?.(itemKey)); // Same stat math as the combat runtime and the Foundry.
        for (const [label, value] of [['Power', stats.power], ['Speed', stats.speed], ['Stamina eff.', stats.efficiency], ['Range', stats.range]]) {
          addStatChip(chips, `${label} ×${value.toFixed(2)}`);
        }
        addStatChip(chips, `Attack Power ${stats.attackPower.toFixed(0)} (afflictions)`); // Absolute offensive status potency differs from the existing Health-damage multiplier.
      }
      if (parsed.slot === 'ranged' && itemKey) {
        const rangedAttackPower = window.RangedWeapons?.config?.[itemKey]?.attackPower ?? window.WeaponShapeStats?.forKey?.(itemKey, def)?.attackPower; // Ranged mode uses its authored projectile potency, not the equipped melee weapon.
        if (Number.isFinite(Number(rangedAttackPower))) addStatChip(chips, `Attack Power ${Number(rangedAttackPower).toFixed(0)} (afflictions)`);
      }

      if (!chips.children.length) addStatChip(chips, 'Current tool data');
      item.appendChild(chips);
      list.appendChild(item);
    }
  }

  function parseAssignedToolTitle(title) {
    const match = String(title || '').match(/^([^:]+):\s*(.+)$/);
    if (!match || /\(empty\)/i.test(match[2])) return null;
    return { slot: match[1].trim().toLowerCase(), label: match[2].trim() };
  }

  function ownedToolMasteryMap() {
    const map = new Map();
    document.querySelectorAll('#mpInventory .gear-owned-tools .inv-equip-slot[title]').forEach((cell) => {
      const match = cell.title.match(/^(.*?) \(Mastery (\d+)\/5\)/);
      if (match) map.set(match[1].trim(), Number(match[2]));
    });
    return map;
  }

  function findToolKey(combatDeps, slot, label) {
    const direct = combatDeps?.equipmentSlots?.[slot];
    if (direct) return direct;
    if (slot === 'weapon') {
      const currentWeapon = combatDeps?.currentWeaponKey?.();
      if (currentWeapon && currentWeapon !== 'none') return currentWeapon;
    }
    const defs = combatDeps?.TOOL_ITEM_DEFS;
    if (!defs) return null;
    return Object.keys(defs).find((key) => defs[key]?.label === label) || null;
  }

  function resolveToolQuality(combatDeps, itemKey, def) {
    if (!itemKey) return {};
    const effectiveMetalKey = combatDeps?.toolEffectiveMetalKey?.(itemKey) || def?.metalKey || null;
    const metal = effectiveMetalKey ? combatDeps?.METAL_DEFS?.[effectiveMetalKey] : null;
    const reinforcement = combatDeps?.toolReinforcementProgress?.(itemKey); // Display the actual saved reinforcement grade, not only the material tier.
    const rawQuality = def?.qualityLabel ?? def?.quality ?? def?.qualityTier ?? null;
    let label = '';
    if (reinforcement?.label) label = (metal?.label ? metal.label + ' · ' : '') + reinforcement.label;
    else if (metal?.label) label = metal.label;
    else if (rawQuality != null) label = String(rawQuality);
    else if (effectiveMetalKey) label = titleCase(humanizeKey(effectiveMetalKey));

    const effect = combatDeps?.toolMetalMultiplier?.(itemKey);
    const effectMultiplier = Number.isFinite(Number(effect)) ? Number(effect) : null;
    const verdigris = combatDeps?.toolVerdigrisFraction?.(itemKey);
    const verdigrisPercent = Number.isFinite(Number(verdigris)) && Number(verdigris) > 0
      ? Math.round(Number(verdigris) * 100)
      : null;
    return { label, effectMultiplier, verdigrisPercent };
  }

  function addStatChip(parent, text, emphasis = false) {
    const chip = document.createElement('span');
    chip.className = 'gear-stat-chip' + (emphasis ? ' emphasis' : '');
    chip.textContent = text;
    parent.appendChild(chip);
  }

  function humanizeKey(value) {
    return String(value || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ');
  }

  function titleCase(value) {
    return String(value || '').replace(/\b\w/g, (char) => char.toUpperCase());
  }

  function formatMultiplier(value) {
    const rounded = Math.round(Number(value) * 100) / 100;
    return Number.isInteger(rounded) ? rounded.toFixed(1) : String(rounded);
  }

  function decorateGearSlots() {
    document.querySelectorAll('#mpInventory .inv-equip-slot').forEach((slot) => {
      // Trinket cards have their own native Equip/Unequip button. Do not turn the
      // surrounding description into a second, inert controller/keyboard target.
      if (slot.classList.contains('trinket-inventory-row')) return;
      const title = slot.title || ''; // Existing titles remain the source of item/slot identity.
      const empty = title.includes('(empty)');
      const inertEmptyClothing = slot.classList.contains('clothing-slot') && !slot.classList.contains('occupied');
      slot.classList.toggle('gear-empty-slot', empty);
      decorateOwnedGearName(slot, title);

      const isOwnedClothing = slot.classList.contains('clothing-owned-slot');
      setSlotState(slot, isOwnedClothing && slot.classList.contains('active-slot') ? 'Worn' : '', 'worn');

      if (inertEmptyClothing) {
        slot.removeAttribute('role'); slot.removeAttribute('tabindex'); slot.setAttribute('aria-disabled', 'true');
      } else {
        slot.removeAttribute('aria-disabled'); makeKeyboardClickable(slot, title || 'Gear slot');
      }
    });
  }

  function decorateOwnedGearName(slot, title) {
    const toolMatch = title.match(/^(.*?) \(Mastery (\d+)\/5\) — (?:click to assign|stored)$/); // Splits tool name from mastery for legibility.
    const label = slot.querySelector('.ies-label');
    if (toolMatch && label) {
      if (label.textContent !== toolMatch[1]) label.textContent = toolMatch[1];
      if (!label.classList.contains?.('gear-item-name')) label.classList.add('gear-item-name');
      let mastery = slot.querySelector('.ies-mastery');
      if (!mastery) { mastery = document.createElement('span'); mastery.className = 'ies-mastery'; label.insertAdjacentElement('afterend', mastery); }
      const masteryText = `Mastery ${toolMatch[2]}/5`; // Compared before writing to avoid retriggering the inventory observer.
      if (mastery.textContent !== masteryText) mastery.textContent = masteryText;
    }
    if (slot.classList.contains('clothing-owned-slot') && !slot.querySelector('.gear-owned-clothing-name')) {
      const itemName = title.split(' — ')[0].trim();
      if (itemName) {
        const name = document.createElement('span');
        name.className = 'gear-owned-clothing-name';
        name.textContent = itemName;
        const slotLabel = slot.querySelector('.ies-label');
        if (slotLabel) slot.insertBefore(name, slotLabel);
        else slot.appendChild(name);
      }
    }
  }

  function setSlotState(slot, state, tone) {
    let badge = slot.querySelector('.inventory-slot-state');
    if (!state) { badge?.remove(); return; }
    if (!badge) { badge = document.createElement('span'); badge.className = 'inventory-slot-state'; slot.appendChild(badge); }
    badge.className = `inventory-slot-state ${tone || ''}`.trim();
    if (badge.textContent !== state) badge.textContent = state;
  }

  function decorateInfoPanel() {
    const empty = document.getElementById('iiEmpty'); // More explicit prompt helps on touch devices where there is no hover affordance.
    // decorate() reruns every time inventoryObserver sees a childList change inside
    // the pane, and .textContent = is itself a childList change (old text node out,
    // new one in) even when the string is identical to what's already there. Writing
    // this unconditionally on every decorate() pass made it re-trigger its own
    // observer forever, once per animation frame, for the rest of the session.
    const emptyText = 'Select an item to see its description and actions.';
    if (empty && empty.textContent !== emptyText) empty.textContent = emptyText;
    const tags = document.getElementById('iiTags');
    if (tags) tags.setAttribute('aria-hidden', 'true');
    const detail = document.getElementById('iiDetail');
    if (detail) detail.setAttribute('aria-live', 'polite');
    renderSelectedToolMastery();
  }

  function ensureToolMasteryPanel() {
    const desc = document.getElementById('iiDesc');
    if (!desc?.parentElement) return null;
    let panel = document.getElementById('iiToolMastery');
    if (panel) return panel;
    panel = document.createElement('div'); // Presentation-only mastery readout inserted immediately above the existing description.
    panel.id = 'iiToolMastery';
    panel.className = 'ii-tool-mastery';
    panel.hidden = true;
    panel.innerHTML = '<div class="ii-tool-mastery-head"><span class="ii-tool-mastery-label">Tool Mastery</span><span class="ii-tool-mastery-xp"></span></div><div class="ii-tool-mastery-track" role="progressbar"><div class="ii-tool-mastery-fill"></div></div><div class="ii-tool-mastery-foot"><span class="ii-tool-mastery-level"></span><span class="ii-tool-mastery-next"></span></div>';
    desc.parentElement.insertBefore(panel, desc);
    return panel;
  }

  function renderSelectedToolMastery() {
    const panel = ensureToolMasteryPanel();
    if (!panel) return;
    const combatDeps = window.Combat?.deps || null; // The XP/equipment/gear state already lives in the Combat dependency bundle.
    const itemKey = selectedDetailToolKey(combatDeps);
    const xp = readToolMasteryXp(combatDeps, itemKey);
    if (!itemKey || xp == null) {
      panel.hidden = true;
      delete panel.dataset.toolKey;
      return;
    }

    const thresholds = runtimeToolMasteryThresholds(combatDeps);
    const runtimeLevel = typeof combatDeps?.toolMasteryLevel === 'function' ? Number(combatDeps.toolMasteryLevel(itemKey)) : NaN;
    const level = Number.isFinite(runtimeLevel)
      ? Math.max(0, Math.min(thresholds.length, Math.floor(runtimeLevel)))
      : masteryLevelFromXp(xp, thresholds);
    const currentFloor = level > 0 ? thresholds[level - 1] : 0;
    const atMax = level >= thresholds.length;
    const nextThreshold = atMax ? thresholds[thresholds.length - 1] : thresholds[level];
    const levelSpan = atMax ? 1 : Math.max(1, nextThreshold - currentFloor);
    const progress = atMax ? 1 : Math.max(0, Math.min(1, (xp - currentFloor) / levelSpan));

    panel.hidden = false;
    panel.dataset.toolKey = itemKey;
    const xpLabel = panel.querySelector('.ii-tool-mastery-xp');
    const levelLabel = panel.querySelector('.ii-tool-mastery-level');
    const nextLabel = panel.querySelector('.ii-tool-mastery-next');
    const track = panel.querySelector('.ii-tool-mastery-track');
    const fill = panel.querySelector('.ii-tool-mastery-fill');
    if (xpLabel) xpLabel.textContent = atMax ? 'MAX' : `${formatXp(xp)} / ${formatXp(nextThreshold)} XP`;
    if (levelLabel) levelLabel.textContent = `Mastery ${level} / ${thresholds.length}`;
    if (nextLabel) nextLabel.textContent = atMax ? `${formatXp(xp)} XP total` : `${formatXp(Math.max(0, nextThreshold - xp))} XP to next`;
    if (fill) fill.style.width = `${Math.round(progress * 1000) / 10}%`;
    if (track) {
      track.setAttribute('aria-label', `${combatDeps?.TOOL_ITEM_DEFS?.[itemKey]?.label || 'Tool'} mastery progress`);
      track.setAttribute('aria-valuemin', String(atMax ? 0 : currentFloor));
      track.setAttribute('aria-valuemax', String(nextThreshold));
      track.setAttribute('aria-valuenow', String(atMax ? nextThreshold : Math.min(xp, nextThreshold)));
      track.setAttribute('aria-valuetext', atMax ? `Mastery ${level} of ${thresholds.length}, maximum mastery` : `Mastery ${level} of ${thresholds.length}, ${formatXp(xp)} of ${formatXp(nextThreshold)} XP`);
    }
  }

  function liveGearInventory(combatDeps) {
    if (!combatDeps) return null;
    return typeof combatDeps.gearInventory === 'function' ? combatDeps.gearInventory() : combatDeps.gearInventory || null;
  }

  function readToolMasteryXp(combatDeps, itemKey) {
    if (!combatDeps || !itemKey) return null;
    if (typeof combatDeps.toolMasteryXp === 'function') {
      const directXp = Number(combatDeps.toolMasteryXp(itemKey));
      if (Number.isFinite(directXp)) return Math.max(0, directXp);
    }
    // Some Combat dependency builds expose the live character Gear object but not the convenience XP getter. Read the same canonical saved field directly.
    const storedXp = Number(liveGearInventory(combatDeps)?.toolMastery?.[itemKey]?.xp);
    return Number.isFinite(storedXp) ? Math.max(0, storedXp) : null;
  }

  function selectedDetailToolKey(combatDeps) {
    if (!combatDeps) return null;
    const defs = combatDeps.TOOL_ITEM_DEFS || null;
    const gearInventory = liveGearInventory(combatDeps);
    const panelKey = document.getElementById('iiToolMastery')?.dataset.toolKey;
    const selectedGearKey = document.getElementById('iiDetail')?.dataset?.gearToolKey; // Gear's item-selection owner supplies exact identity, independent of duplicate display names.
    const name = document.getElementById('iiName')?.textContent?.trim() || '';
    if (!name) return null;
    const selectedDef = selectedGearKey && defs?.[selectedGearKey]; // Verify the detail title still belongs to this selection before trusting a cached dataset field.
    if (selectedDef && gearInventory?.tools?.[selectedGearKey]
        && name.startsWith(selectedDef.label + ' — Mastery ') && /\(Gear(?: Storage)?\)$/.test(name)) return selectedGearKey;
    const cleanedName = name
      .replace(/\s*\(Gear\)\s*/ig, ' ')
      .replace(/\s+—\s+Mastery\s+\d+\s*\/\s*\d+.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (panelKey && (defs?.[panelKey] || gearInventory?.tools?.[panelKey])) return panelKey;
    if (defs) {
      const registryKey = Object.keys(defs).find((key) => defs[key]?.label === cleanedName);
      if (registryKey) return registryKey;
    }

    // Equipped cells already pair a visible tool label with a canonical equipmentSlots key, so no metadata registry is needed.
    for (const cell of document.querySelectorAll('#mpInventory .gear-tool-slots .inv-equip-slot.occupied')) {
      const parsed = parseAssignedToolTitle(cell.title);
      if (parsed?.label !== cleanedName) continue;
      const equippedKey = combatDeps.equipmentSlots?.[parsed.slot];
      if (equippedKey) return equippedKey;
    }

    // Storage reorders the available/stowed groups; never infer tool identity from a position in the owned list.
    const ownedCells = [...document.querySelectorAll('#mpInventory .gear-owned-tools .inv-equip-slot[title]')];
    const matchedCell = ownedCells.find(cell => {
      const match = cell.title.match(/^(.*?) \(Mastery \d+\/5\)/); // Existing owned-tool titles preserve readable labels.
      return match?.[1]?.trim() === cleanedName;
    });
    const ownedKey = matchedCell?.dataset?.itemKey || matchedCell?.getAttribute?.('data-item-key'); // Per-cell canonical key survives visual archive reordering.
    return ownedKey && gearInventory?.tools?.[ownedKey] ? ownedKey : null;
  }

  function runtimeToolMasteryThresholds(combatDeps) {
    const exposed = combatDeps?.MASTERY_XP_THRESHOLDS;
    if (Array.isArray(exposed) && exposed.length && exposed.every((value) => Number.isFinite(Number(value)))) {
      const numeric = exposed.map(Number);
      if (numeric.every((value, index) => value > 0 && (index === 0 || value > numeric[index - 1]))) return numeric;
    }
    return TOOL_MASTERY_XP_THRESHOLDS;
  }

  function masteryLevelFromXp(xp, thresholds) {
    let level = 0;
    while (level < thresholds.length && xp >= thresholds[level]) level++;
    return level;
  }

  function formatXp(value) {
    const rounded = Math.round(Number(value) * 10) / 10;
    if (!Number.isFinite(rounded)) return '0';
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  }

  function makeKeyboardClickable(element, ariaLabel) {
    if (element.tagName !== 'BUTTON') {
      element.setAttribute('role', 'button');
      if (!element.hasAttribute('tabindex')) element.tabIndex = 0;
      if (!element.dataset.inventoryKeyboardBound) {
        element.dataset.inventoryKeyboardBound = '1';
        element.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter' && event.key !== ' ') return;
          event.preventDefault();
          element.click();
        });
      }
    }
    if (ariaLabel && !element.getAttribute('aria-label')) element.setAttribute('aria-label', ariaLabel);
  }

  function ensureDebugButton() {
    const pane = document.getElementById('mpInventory');
    if (!pane || document.getElementById(DEBUG_BUTTON_ID)) return;
    const button = document.createElement('button'); // Allows layout-bound debugging on mobile without DevTools.
    button.id = DEBUG_BUTTON_ID;
    button.type = 'button';
    button.textContent = 'UI BOUNDS';
    button.addEventListener('click', () => {
      const menu = document.getElementById('menuPanel');
      if (!menu) return;
      menu.classList.toggle('inv-debug');
      updateDebugButton();
      deps?.showToast?.(`Inventory bounds ${menu.classList.contains('inv-debug') ? 'on' : 'off'}.`, true);
    });
    pane.appendChild(button);
    updateDebugButton();
  }

  function updateDebugButton() {
    const button = document.getElementById(DEBUG_BUTTON_ID);
    if (!button) return;
    const dev = !!deps?.isDevMode?.();
    button.style.display = dev ? '' : 'none';
    const active = document.getElementById('menuPanel')?.classList.contains('inv-debug');
    const pressed = String(!!active);
    if (button.getAttribute('aria-pressed') !== pressed) button.setAttribute('aria-pressed', pressed);
    // Same self-triggering-observer hazard as decorateInfoPanel above: this button
    // lives inside the observed pane, so an unconditional textContent write here
    // kept decorate() re-running every frame indefinitely.
    const label = active ? 'UI BOUNDS ON' : 'UI BOUNDS';
    if (button.textContent !== label) button.textContent = label;
  }

  function debugSnapshot() {
    const pane = document.getElementById('mpInventory');
    const mode = pane?.classList.contains('inv-mode-gear') ? 'gear' : 'pack';
    const masteryPanel = document.getElementById('iiToolMastery');
    const combatDeps = window.Combat?.deps || null;
    return {
      mode,
      deferredDecorates, decoratePending, // Observer passes skipped while the inventory was not on screen.
      stackIcons: window.InventoryStacks?.getDebug?.() || null,
      packItems: document.querySelectorAll('#invGrid .inv-item-box:not(.empty)').length,
      unlearnedFarmLessonKeys: [...new Set([...document.querySelectorAll('#invGrid .unlearned-farm-lesson')].map(slot => slot.dataset.key))], // Blue lessons in the live Pack.
      unlearnedLessonKeys: [...new Set([...document.querySelectorAll('#invGrid .unlearned-lesson')].map(slot => slot.dataset.key))], // Mobile diagnostic: currently glowing Pack lessons.
      clothingNests: window.EquipmentPanel?.getClothingNestDebug?.(),
      integratedPackClothing: document.querySelectorAll('#invGrid .pack-clothing-tile').length,
      gearLoadoutColumns: document.querySelectorAll('#invEquipSection .gear-loadout-grid > .gear-loadout-column').length,
      equippedToolSlots: document.querySelectorAll('#invEquipSection .gear-tool-slots .inv-equip-slot.occupied').length,
      ownedGearTiles: document.querySelectorAll('#invEquipSection .gear-owned-section .inv-equip-slot').length,
      trinketTiles: document.querySelectorAll('#invEquipSection .gear-owned-trinkets .trinket-inventory-row').length,
      trinketsWithinOwnedGear: !!document.querySelector('#invEquipSection > .gear-owned-section .gear-owned-trinkets'),
      orphanTrinketGroups: document.querySelectorAll('#invEquipSection > .gear-owned-trinkets').length,
      infoHasDescription: !!document.getElementById('iiDesc')?.textContent?.trim(),
      lastControllerPackPreview, // Reports the most recently highlighted Pack stack/clothing for in-game diagnostics.
      recentPack: window.PackRecent?.snapshot?.() || [], // In-menu diagnostic for acquisition ordering and persistence.
      latestChange: 'Compact Pack/Gear tiles; blue glow and direct Read for unlearned farm-wide wagon blueprints.',
      categoryScroll: (() => {
        const rows = [...document.querySelectorAll('#mpInventory .inv-cats')]; // Explicit diagnostics only; verify both bars and active filters.
        return rows.map(strip => ({ id: strip.id, left: Math.round(strip.scrollLeft), max: Math.max(0, strip.scrollWidth - strip.clientWidth), totalTabs: strip.children.length, visibleTabs: [...strip.children].filter(tab => tab.getClientRects().length).length, clippedLabels: [...strip.children].filter(tab => tab.getClientRects().length && (tab.scrollWidth > tab.clientWidth + 1 || tab.scrollHeight > tab.clientHeight + 1)).map(tab => tab.getAttribute('aria-label')), active: strip.querySelector('.active')?.dataset || null }));
      })(),
      selectedToolMasteryBar: masteryPanel && !masteryPanel.hidden ? masteryPanel.dataset.toolKey || true : false,
      masteryDataAccess: {
        toolDefs: !!combatDeps?.TOOL_ITEM_DEFS,
        xpGetter: typeof combatDeps?.toolMasteryXp === 'function',
        gearInventory: !!liveGearInventory(combatDeps),
      },
      boundsVisible: !!document.getElementById('menuPanel')?.classList.contains('inv-debug'),
      packLayout: (() => {
        const grid = document.getElementById('invGrid'); // Explicit diagnostic only; no per-frame measurements.
        const tile = grid?.querySelector('.inv-item-box');
        const clothing = [...(grid?.querySelectorAll('.pack-clothing-tile') || [])].find(tile => tile.getClientRects?.().length); // Ignore hidden or filtered clothing when reporting the layout.
        const info = document.getElementById('invInfo');
        const box = element => {
          const rect = element?.getBoundingClientRect?.(); // Reports the effective geometry, including desktop scaling.
          return rect ? { x: Math.round(rect.x), width: Math.round(rect.width), height: Math.round(rect.height) } : null;
        };
        return { keyItems: box(document.getElementById('invKeySection')), menu: box(document.getElementById('menuPanel')), backdrop: box(document.getElementById('menuBackdrop')), pane: box(pane), grid: box(grid), tile: box(tile), clothing: box(clothing), info: box(info) };
      })(),
      menuMinFontPx: MENU_MIN_FONT_PX,
      menuReadability: { ...menuReadabilityStats, pendingScopes: menuReadabilityScopes.size, fullScanQueued: menuReadabilityFullScan }, // Performance profile available inside the Inventory debug overlay on mobile.
    };
  }

  window.InventoryUI = { init, decorate, refreshPackClothing, debugSnapshot, enforceMenuReadability, usesClothingNests: true,
    __test: { selectedDetailToolKey, installCategoryScroll, onCategoryWheel }, // Exercise the real mastery resolver and Pack wheel listener in isolated tests.
  };
})();

