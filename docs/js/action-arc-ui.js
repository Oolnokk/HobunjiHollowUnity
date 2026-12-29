(() => {
  'use strict';

  // Desktop/touch radial arc selector (tool wheel, item wheel, ammo/potion
  // entry menus, utilities wheel) — extracted out of game.js following the
  // same window.<Namespace> + init(deps) pattern as its siblings. Already
  // exposed itself globally as window._desktopSelectionArc/
  // window.SharedSelectionArch before this extraction (other code calls
  // those methods directly), so both assignments are preserved as-is;
  // window.ActionArcUI.init(deps) is the only new surface.
  //
  // Audited every reference before extracting: activeTool/currentArea are
  // only ever READ here (reassigned elsewhere), so plain getters suffice.
  // heldMode/activeItemIndex/lastHeldFarmTool ARE reassigned by this
  // cluster, so each gets a getter+setter pair — reusing the exact
  // setHeldMode/getActiveItemIndex+setActiveItemIndex names already
  // established for other modules' identical needs. equipmentSlots/
  // TOOL_ITEM_DEFS/inventory/characterViewMode/player/WHEEL_SLOTS/ITEM_DEFS
  // are `const`s only ever mutated in place, so they're passed by direct
  // reference. setActiveTool/putAwayHeldEquipment/refreshActionBar/
  // cycleActiveInventoryItem/showToast/startSceneTransition/enterBuilding/
  // enterZone/performTravel/setCharacterViewMode are stable game.js
  // `function` declarations passed by direct reference.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  // Resolved in _bindListeners() (called from init(), after game.js's own
  // script tag runs), not here at module top-level — this script loads in
  // <head> before <body> exists, so a top-level getElementById() here would
  // always capture null.
  let _itemBtn = null;
  let _infoQueued = false; // Coalesces highlight changes into one detail-card update per tick.
  // Reports the highlighted slot to js/selection-arch-info.js, which owns the readable detail card.
  function _queueInfo() {
    if (!window.SelectionArchInfo || _infoQueued) return;
    _infoQueued = true;
    queueMicrotask(() => {
      _infoQueued = false;
      if (!_arcOpen) window.SelectionArchInfo.hide();
      else window.SelectionArchInfo.show(_arcOpen.startsWith('entries:') ? 'entries' : _arcOpen, _arcSlots[_arcActive]?.data, deps);
    });
  }
  const ARC_S = 175, ARC_E = 95;
  const mobileControls = window.SCRATCHBONES_CONFIG?.game?.mobileControls || {};
  const configuredSafeMarginPx = Number(mobileControls.safeMarginPx);
  const SAFE_M = Number.isFinite(configuredSafeMarginPx) ? configuredSafeMarginPx : 0;
  const actionArchRadiusClamp = mobileControls.actionArch?.radiusClamp || {};
  const outerArchRadiusClamp = mobileControls.outerArch?.radiusClamp || {};

  function _clampedVmin({ minPx, vmin, maxPx }) {
    const viewportMin = Math.min(window.innerWidth, window.innerHeight);
    const configuredVmin = Number(vmin);
    const preferredPx = viewportMin * (Number.isFinite(configuredVmin) ? configuredVmin : 0) / 100;
    const lowerPx = Number(minPx);
    const upperPx = Number(maxPx);
    if (![preferredPx, lowerPx, upperPx].every(Number.isFinite)) return 0;
    return Math.min(upperPx, Math.max(lowerPx, preferredPx));
  }

  function _outerR() {
    const colPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--col'));
    return Number.isFinite(colPx) && colPx > 0 ? colPx * 10 : _clampedVmin(outerArchRadiusClamp);
  }
  function _innerR() {
    const colPx = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--col'));
    return Number.isFinite(colPx) && colPx > 0 ? colPx * 7.6 : _clampedVmin(actionArchRadiusClamp);
  }
  function _arcPt(deg, radius = _outerR()) {
    const r = radius, a = deg * Math.PI / 180;
    return { x: window.innerWidth  + Math.cos(a) * r - SAFE_M,
             y: window.innerHeight - Math.sin(a) * r - SAFE_M };
  }
  function _cornerAng(px, py) {
    return Math.atan2(-(py - window.innerHeight), px - window.innerWidth) * 180 / Math.PI;
  }

  let _arcEls = [], _arcBd = null, _arcOpen = null, _arcSlots = [], _arcActive = -1;
  let _lastAdventuringToolId = null; // Last confirmed equipment choice in the Adventuring Tools sub-arch (session only).
  let _entryControllerSource = null; // Original physical controller input, used to reject navigation on its release frame.
  let _entryControllerStick = null; // Physical opener's assigned stick for a special held entry arch; cleared with the arch.
  let _heldEntrySelectorKind = null; // Shared by keyboard/controller/pointer adapters so wheel input knows which held selector owns it.
  let _fadingEls = [];
  let _itemCategoryControls = null; // Owns the visible previous/next category prompts while the item wheel is open.
  let _lastItemCategoryJump = null; // Shown by the mobile-friendly item selector diagnostic API.
  let _toolItemSession = false; // Retains item browsing under the original tool opener until its release/cancel.

  function _clearArc(keepBackdrop = false) {
    if (_iScrollT) { clearInterval(_iScrollT); _iScrollT = null; } // A canceled/changed arch cannot keep its item scroll timer alive.
    _iScrollDir = 0; // New wheel opens with no stale edge-sentinel direction.
    _itemCategoryControls?.remove(); _itemCategoryControls = null; // Never leave category controls over a different selection arch.
    if (_arcBd && !keepBackdrop) { _arcBd.remove(); _arcBd = null; }
    _arcEls.forEach(e => e.remove()); _arcEls = [];
    _fadingEls.forEach(e => e.remove()); _fadingEls = [];
    _arcSlots = []; _arcActive = -1; _arcOpen = null; _entryControllerStick = null; _entryControllerSource = null; _toolItemSession = false;
    deps.toolBtn.style.visibility = '';
    if (_itemBtn) _itemBtn.style.visibility = '';
    _queueInfo();
  }

  function _mkSlot(deg, icon, label, extra, radius = _outerR()) {
    const pt = _arcPt(deg, radius);
    const el = document.createElement('div');
    el.className = 'arc-slot' + (extra ? ' ' + extra : '');
    el.style.cssText = `position:fixed;left:${pt.x}px;top:${pt.y}px;z-index:201;pointer-events:none;`;
    el.innerHTML = `<span class="arc-icon">${icon}</span>`
                 + (label ? `<span class="arc-label">${label}</span>` : '')
                 + (extra?.includes('flask-charge-tile') ? '<span class="flask-charge-overlay" aria-hidden="true"></span>' : '');
    if(extra?.includes('flask-charge-tile'))window.AlchemyFlasks?.applyChargeStyle?.(el.style);
    document.body.appendChild(el);
    _arcEls.push(el);
    return el;
  }

  function _setActive(idx) {
    if (_arcActive === idx) return;
    if (_arcSlots[_arcActive]) _arcSlots[_arcActive].el.classList.remove('arc-active');
    _arcActive = idx;
    if (_arcSlots[idx]) _arcSlots[idx].el.classList.add('arc-active');
    _queueInfo();
  }

  function _openToolArc() {
    window.Spyglass?.endAim?.('tool arch opened');
    _clearArc(); _arcOpen = 'tool';
    if (_itemBtn) _itemBtn.style.visibility = 'hidden';
    _arcBd = document.createElement('div');
    _arcBd.className = 'arc-backdrop';
    document.body.appendChild(_arcBd);
    const activeTool = deps.getActiveTool();
    const backBurden=window.Shattercasks?.backCarriedInfo?.(); // Adds one virtual entry without modifying saved equipment slots.
    const slots=['adventuringGateway',...(backBurden?['backBurden']:[]),...deps.WHEEL_SLOTS]; // Carryables sit between the Adventuring gateway and Shovel; regular tools retain their order.
    const n=slots.length,step=n>1?(ARC_S-ARC_E)/(n-1):0;
    slots.forEach((slot, i) => {
      const deg = ARC_S - i * step;
      const isGateway=slot==='adventuringGateway';
      const isBack=slot==='backBurden';
      const eq = !isBack?deps.equipmentSlots[slot]:null, def = eq ? deps.TOOL_ITEM_DEFS[eq] : null;
      const fallbackIcon = {shovel:'⛏️',hoe:'🪓',weapon:'🗡️',axe:'🪓',pick:'⛏️',harpoon:'🎣'}[slot] || '🔧';
      const icon  = isGateway?'🧭':isBack?'🎒':deps.toolSelectIconHTML(def, fallbackIcon, '1.4em');
      const label = isGateway?'Adventuring Tools':isBack?backBurden.displayName:({shovel:'Shovel',hoe:'Hoe',weapon:'Weapon',axe:'Axe',pick:'Pick',harpoon:'Harpoon'}[slot] || slot);
      const el = _mkSlot(deg, icon, label, activeTool === slot ? 'arc-active' : '');
      _arcSlots.push({ angle: deg, el, data: slot });
      if (activeTool === slot) _arcActive = i;
    });
    if (_arcActive < 0) _setActive(Math.max(0, slots.indexOf(deps.WHEEL_SLOTS[0]))); // Default to the first real tool, not the optional burden or gateway.
    if (deps.getInventoryStackItems?.()?.length && document.head) _showItemCategoryControls(); // The same category controls also enter the remembered item group from Tools.
    _queueInfo();
  }

  function _openAdventuringArc() {
    const available = window.AdventuringTools?.entries?.() || [];
    const remembered = available.find(entry => entry.id === _lastAdventuringToolId && !entry.disabled); // Match the current registry by stable tool ID.
    const initial = remembered || available.find(entry => entry.active && !entry.disabled)
      || (available.length === 1 && !available[0].disabled ? available[0] : null); // Preserve the original first-open behavior.
    _openEntries('adventuring', [
      {id:'back',icon:'↩',label:'Back to Tools',onSelect:_openToolArc},
      ...available.map(entry => ({
        ...entry, active:false, initial:entry === initial,
        onSelect:() => {
          if (typeof entry.onSelect !== 'function') return false;
          const result = entry.onSelect(); // Equip via the registry; explicit failures must not change recall.
          if (result !== false && result?.ok !== false) _lastAdventuringToolId = entry.id;
          return result;
        },
      })),
      {id:'instrument',icon:'♫',label:'Play instrument',onSelect:()=>{
        _clearArc(); // Remove the selector before the instrument claims gameplay input and camera ownership.
        window.MusicMinigame?.beginPlayerSession?.({initialMode:'puzzle'});
      }},
    ]); // Instruments are a session action, not an adventuring equipment slot or unlock.
  }

  function _openAmmoArc() {
    const choices = window.RangedWeapons?.ammoChoices?.(deps.equipmentSlots.ranged) || [];
    const activeAmmo = window.RangedWeapons?.activeAmmoId?.(deps.equipmentSlots.ranged) || 'basic';
    _openEntries('ammo', choices.map(choice => ({
      id: choice.id, icon: choice.icon, label: choice.available ? choice.label : `${choice.label} · 0/8`,
      disabled: !choice.available, active: choice.id === activeAmmo,
      onSelect: () => window.RangedWeapons?.setActiveAmmo?.(deps.equipmentSlots.ranged, choice.id),
    }))); // Special ammo uses the same ordinary-radius arch primitive.
  }

  // A short Utility press holsters combat equipment without changing its assigned slot.
  function _tapUtility() {
    if (_arcOpen || deps.getHeldMode() !== 'tool') return false;
    if (!['weapon', 'ranged'].includes(deps.getActiveTool())) return false;
    deps.putAwayHeldEquipment();
    return true;
  }

  // Utilities wheel — opened by holding 'c' (see desktopHoldKeys/
  // openDesktopHoldArc below), for quick actions that don't belong on the
  // per-tile action bar: opening furniture placement, warping back to a
  // placed wilderness campfire or the farm, setting up camp for free,
  // or orbiting around the stationary player.
  function _openUtilitiesArc() {
    if (_arcOpen) return false; // A pending utility hold cannot replace another selector that acquired the arch first.
    window.Spyglass?.endAim?.('utility arch opened'); // Keep the optical mask out of the utility selector while browsing it.
    // A placed campfire now persists indefinitely, including outside its
    // own zone (see wilderness-campfire.js's header comment) — serialize()
    // is the "does one exist, and where" query for that; isHere() only
    // ever answers "is it in the CURRENT zone", which used to be the same
    // question back when leaving destroyed it.
    const campfire = window.WildernessCampfire?.serialize?.();
    const canSetUpCampfire = window.WildernessCampfire?.supportsArea?.(deps.getCurrentArea()) === true; // Disables free setup outside wilderness and mine floors.
    const furniturePlacementAvailable = window.FurniturePlacer?.canOpen?.() === true; // Used to disable the utility entry anywhere normal furniture placement is not permitted.
    _openEntries('utilities', [
      {
        id: 'character-view', icon: '👁️', label: deps.characterViewMode.enabled ? 'Character View: On' : 'Character View: Off',
        active: deps.characterViewMode.enabled,
        initial: true,
        onSelect: () => deps.setCharacterViewMode(!deps.characterViewMode.enabled),
      },
      {
        id: 'spyglass', icon: '🔭', label: window.Spyglass?.isEquipped?.() ? 'Put Away Spyglass' : 'Spyglass',
        active: window.Spyglass?.isEquipped?.() === true,
        onSelect: () => window.Spyglass?.equip?.(), // Select the utility; Action 2 toggles the lens and holding Action 1 looks closer.
      },
      {
        id: 'furniture-placement', icon: '🪑', label: furniturePlacementAvailable ? 'Furniture Placement' : 'Furniture Placement Unavailable',
        disabled: !furniturePlacementAvailable,
        onSelect: () => window.FurniturePlacer?.open?.(),
      },
      ...(window.FarmworkUI?.canOpen?.() ? [{
        id: 'farmwork', icon: '🌱', label: 'Farmwork',
        onSelect: () => window.FarmworkUI?.open?.(), // Marriage and current-area gating live with the normal-play panel.
      }] : []),
      {
        id: 'return-camp', icon: '🏕️', label: campfire ? 'Return to Camp' : 'No Camp Set Up',
        disabled: !campfire,
        onSelect: () => {
          if (!campfire) return;
          if (campfire.mapId === deps.getCurrentArea()) {
            // Already in the right zone — just reposition onto the tile.
            const result = window.WildernessCampfire.returnToCampfire();
            deps.showToast(result.message, result.ok);
            if (result.ok) window.CompanionDowned?.reviveAll?.({ reason: 'return-camp', teleport: true }); // Teleporting to camp revives a downed companion beside you.
            deps.refreshActionBar();
          } else {
            // A different zone (or the farm/town/a building) — travel there
            // first, landing exactly on the campfire's own tile since its
            // saved x/z are passed straight through as the entry col/row
            // (same fire-and-forget async-inside-startSceneTransition
            // pattern performTravel's own 'zone' case uses for an
            // ordinary authored zone transition).
            window.CompanionDowned?.reviveAll?.({ reason: 'return-camp', teleport: 'deferred' }); // The destination scene respawns the companion standing; a deferred teleport covers the in-place case.
            if (window.TownMine?.floorFromMapId?.(campfire.mapId)) {
              window.WildernessCampfire?.requestReturnToCampfire?.();
              deps.startSceneTransition(() => deps.enterBuilding(campfire.mapId));
            } else {
              deps.startSceneTransition(() => deps.enterZone(campfire.mapId, Math.floor(campfire.x), Math.floor(campfire.z)));
            }
          }
        },
      },
      {
        id: 'set-up-camp', icon: '🔥', label: 'Set Up Campfire (Free)',
        disabled: !canSetUpCampfire,
        onSelect: () => {
          const result = window.WildernessCampfire?.placeAtPlayer?.() || { ok: false, message: 'Campfires are unavailable right now.' }; // Reuses the persistent one-campfire placement logic.
          deps.showToast(result.message, result.ok === true);
          if (result.ok) deps.refreshActionBar();
        },
      },
      {
        id: 'travel-wagon', icon: '🛞', label: window.WagonPrototype?.parked ? 'Travel to Wagon' : 'No Wagon Out',
        disabled: !window.WagonPrototype?.parked,
        onSelect: () => {
          if (window.WagonPrototype.travel()) window.CompanionDowned?.reviveAll?.({ reason: 'travel-wagon', teleport: 'deferred' }); // Like camp: a downed companion rejoins you there.
        },
      },
      {
        id: 'return-farm', icon: '🏡', label: 'Return to Farm', // Lands indoors by the bed, so it is useful from the yard too.
        onSelect: () => {
          window.CompanionDowned?.reviveAll?.({ reason: 'return-farm', teleport: 'deferred' }); // Teleporting to the farm revives a downed companion beside you.
          deps.startSceneTransition(() => deps.performTravel({ target: 'home' }));
        },
      },
    ]);
    return true;
  }

  function _openEntries(mode, entries, radius = _outerR()) {
    const keepBackdrop = Boolean(_arcBd && _arcOpen?.startsWith('entries:')); // Keeps one continuous drag alive while potion branches unfold.
    _clearArc(keepBackdrop); _arcOpen = `entries:${mode}`;
    if (_itemBtn) _itemBtn.style.visibility = 'hidden';
    deps.toolBtn.style.visibility = 'hidden';
    if (!_arcBd) {
      _arcBd = document.createElement('div');
      _arcBd.className = 'arc-backdrop';
      let pointerId = null; // One pointer owns general entry-arch navigation until commit/cancel.
      _arcBd.addEventListener('pointerdown', event => {
        if (_arcOpen === 'entries:action-overflow' || _entryControllerStick) { event.preventDefault(); return; } // Only the original physical opener may commit this wheel.
        pointerId = event.pointerId;
        try { _arcBd.setPointerCapture(pointerId); } catch (error) { /* Pointer capture is an optional enhancement. */ }
        _arcMove(event.clientX, event.clientY);
        event.preventDefault();
      });
      _arcBd.addEventListener('pointermove', event => { if (!_entryControllerStick && event.pointerId === pointerId) _arcMove(event.clientX, event.clientY); });
      _arcBd.addEventListener('pointerup', event => { if (event.pointerId === pointerId) { pointerId = null; if (!_entryControllerStick) _arcUp(); } });
      _arcBd.addEventListener('pointercancel', event => { if (event.pointerId === pointerId) { pointerId = null; if (!_entryControllerStick) _clearArc(); } });
      document.body.appendChild(_arcBd);
    }
    const n = entries.length, step = n > 1 ? (ARC_S - ARC_E) / (n - 1) : 0;
    entries.forEach((entry, index) => {
      const deg = ARC_S - index * step;
      const extra = [(entry.initial || (mode !== 'utilities' && entry.active)) ? 'arc-active' : '', entry.disabled ? 'blocked' : '', entry.className || '', (entry.flaskCharge || window.AlchemyFlasks?.isThrowingFlask?.(entry.id)) ? 'flask-charge-tile' : ''].filter(Boolean).join(' ');
      const el = _mkSlot(deg, entry.icon, entry.label, extra, radius);
      _arcSlots.push({ angle: deg, el, data: { ...entry, type: 'entry' } });
      if (entry.initial) _arcActive = index;
      else if (_arcActive < 0 && entry.active) _arcActive = index;
    });
    if (_arcActive < 0 && entries.length) _setActive(Math.floor((entries.length - 1) / 2));
    _queueInfo();
  }

  function _selectHeldInventoryKey(itemKey) {
    window.Spyglass?.stow?.('held item selected');
    const index = deps.getInventoryStackItems().findIndex(item => item.key === itemKey);
    if (index < 0) return;
    deps.setActiveItemIndex(index);
    deps.setHeldMode('item');
    window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
  }

  const CURE_FAMILY_ICONS = { damage: '🩸', control: '🌀', offensiveDebuff: '⚔️', defensiveDebuff: '🛡️' }; // Four-family selector vocabulary.
  function _cureCoverageIcon(coverage, urgent = true) {
    return `<span class="cure-family-grid">${window.AlchemySystem.FAMILY_ORDER.map(family => {
      const state = coverage[family] || {};
      const severity = state.activeAmount >= 45 ? ' severe' : state.activeAmount > 0 ? ' active' : '';
      const missing = state.owned ? '' : `<b class="cure-family-x${state.urgentMissing && urgent ? ' urgent' : ''}">×</b>`;
      return `<span class="cure-family${severity}" data-family="${family}">${CURE_FAMILY_ICONS[family]}${missing}</span>`;
    }).join('')}</span>`;
  }

  function _openPotionRoot() {
    _openEntries('potion-root', [
      { id:'medicine', icon:'✚', label:'Medicine', className:'potion-branch medicine', onSelect:() => _openPotionBranch('medicine') },
      { id:'utility', icon:'⚗️', label:'Utility', className:'potion-branch utility', onSelect:() => _openPotionBranch('utility') },
    ], _outerR());
  }

  function _openPotionBranch(branch) {
    const state = window.AlchemySystem?.potionCategoryState?.(deps.player) || {};
    const healing = state.healing || {}, cures = state.cures || {}, buffs = state.buffs || {};
    const urgent = state.inCombat !== false; // Outside combat, unavailable marks stay muted.
    const healingClass = `potion-category${healing.needed ? '' : ' muted'}${healing.urgentMissing ? ` unavailable${urgent ? ' urgent' : ''}` : ''}`;
    const curesUseful = (cures.usefulItems || []).length > 0;
    const buffsUseful = (buffs.usefulItems || []).length > 0;
    const entries = branch === 'medicine' ? [
      { id:'healing', icon:`💚${healing.urgentMissing ? '<b class="category-x red">×</b>' : ''}`, label:'Healing', className:healingClass, disabled:!(healing.needed && healing.owned), onSelect:() => _openPotionItems('healing') },
      { id:'medicine', icon:'✚', label:'Medicine', className:'potion-branch medicine', onSelect:_openPotionRoot },
      { id:'cures', icon:_cureCoverageIcon(cures.coverage || {}, urgent), label:'Cures', className:`potion-category${curesUseful ? '' : ' muted'}`, disabled:!curesUseful, onSelect:() => _openPotionItems('cures') },
    ] : [
      { id:'buffs', icon:`✨${buffs.owned ? '' : '<b class="category-x white">×</b>'}`, label:'Buffs', className:`potion-category${buffsUseful ? '' : ' muted'}`, disabled:!buffsUseful, onSelect:() => _openPotionItems('buffs') },
      { id:'utility', icon:'⚗️', label:'Utility', className:'potion-branch utility', onSelect:_openPotionRoot },
    ];
    _openEntries(`potion-${branch}`, entries, _outerR());
  }

  function _openPotionItems(category) {
    const state = window.AlchemySystem?.potionCategoryState?.(deps.player) || {};
    const items = category === 'healing' ? state.healing?.usefulItems
      : category === 'cures' ? state.cures?.usefulItems
        : category === 'buffs' ? state.buffs?.items : [];
    const itemEntries = (items || []).map(entry => {
      const definition = entry.recipe || window.AlchemySystem.RECIPE_DEFS[entry.payload.recipeId];
      const active = category === 'buffs' && window.AlchemySystem.activeEffects.some(effect => effect.recipeId === definition.id);
      return { id:entry.itemKey, icon:definition.icon, label:`${definition.label} ×${entry.count}`, className:active?'redundant':'', disabled:false, onSelect:() => _selectHeldInventoryKey(entry.itemKey) };
    });
    const cancelEntry = { id:`cancel-${category}`, icon:'✕', label:'Cancel', className:'potion-cancel', active:true, disabled:false, onSelect:() => _clearArc() }; // Occupies the focused category's former angle and closes only when the held selector is released on it.
    if (category === 'healing' || category === 'buffs') itemEntries.unshift(cancelEntry);
    else itemEntries.push(cancelEntry);
    _openEntries(`potion-items-${category}`, itemEntries, _outerR());
  }

  // Vehicle summon arch: Wagons to the left, Boats to the right (js/vehicles/vehicle-summon.js fills each side).
  function _openVehicleRoot() {
    _openEntries('vehicle-root', ['wagons', 'boats'].map((kind, side) => ({
      id: kind, icon: side ? '⛵' : '🛞', label: side ? 'Boats' : 'Wagons', unfold: true,
      className: `potion-branch ${side ? 'utility' : 'medicine'}`,
      onSelect: () => _openVehicleList(kind),
    })), _outerR());
  }
  function _openVehicleList(kind) {
    const cancel = { id: 'cancel', icon: '✕', label: 'Cancel', className: 'potion-cancel', active: true, onSelect: () => _clearArc() };
    _openEntries(`vehicle-${kind}`, [cancel, ...(window.VehicleSummon?.entries(kind) || [])], _outerR());
  }

  let _iScroll = 0, _iScrollT = null, _iScrollDir = 0;
  const ITEM_VIS = 5;

  function _buildItemSlots() {
    const activeItemIndex = deps.getActiveItemIndex();
    const stacks = deps.getInventoryStackItems(), total = stacks.length;
    const slots = [];
    if (_iScroll > 0) slots.push({ type:'arrow', dir:-1, icon:'◀', label:'' });
    for (let i = 0; i < ITEM_VIS && _iScroll + i < total; i++)
      slots.push({ type:'item', index:_iScroll+i, key:stacks[_iScroll+i].key, icon:stacks[_iScroll+i].icon, label:stacks[_iScroll+i].label });
    if (_iScroll + ITEM_VIS < total) slots.push({ type:'arrow', dir:1, icon:'▶', label:'' });
    const sn = slots.length, step = sn > 1 ? (ARC_S - ARC_E) / (sn - 1) : 0;

    const oldByKey = new Map(_arcSlots.map(s => [
      s.data.type === 'arrow' ? `a${s.data.dir}` : `i${s.data.index}`, s
    ]));
    const kept = new Set(), newSlots = [];

    slots.forEach((s, i) => {
      const deg = ARC_S - i * step, pt = _arcPt(deg);
      const k = s.type === 'arrow' ? `a${s.dir}` : `i${s.index}`;
      const extra = s.type === 'arrow' ? 'arc-arrow' : [s.index === activeItemIndex ? 'arc-active' : '',window.AlchemyFlasks?.isThrowingFlask?.(s.key) ? 'flask-charge-tile' : ''].filter(Boolean).join(' ');
      if (oldByKey.has(k)) {
        const old = oldByKey.get(k); kept.add(k);
        old.el.style.left = pt.x + 'px'; old.el.style.top = pt.y + 'px';
        old.el.className = 'arc-slot' + (extra ? ' ' + extra : '');
        newSlots.push({ angle: deg, el: old.el, data: s });
      } else {
        const el = document.createElement('div');
        el.className = 'arc-slot' + (extra ? ' ' + extra : '');
        el.style.cssText = `position:fixed;left:${pt.x}px;top:${pt.y}px;z-index:201;pointer-events:none;opacity:0;`;
        el.innerHTML = `<span class="arc-icon">${s.icon}</span>`
                     + (s.label ? `<span class="arc-label">${s.label}</span>` : '')
                     + '<span class="flask-charge-overlay" aria-hidden="true"></span>'; // Slot reuse across categories is safe: the flask class owns visibility.
        document.body.appendChild(el);
        _arcEls.push(el);
        requestAnimationFrame(() => { el.style.opacity = '1'; });
        newSlots.push({ angle: deg, el, data: s });
      }
      const slotEl=newSlots[newSlots.length - 1].el;
      if(extra.includes('flask-charge-tile'))window.AlchemyFlasks?.applyChargeStyle?.(slotEl.style);
      const iconEl = slotEl.querySelector('.arc-icon');
      if (s.type === 'item') {
        deps.applyItemSpriteIcon(iconEl, deps.ITEM_DEFS[s.key], s.key);
      }
      else deps.clearItemSpriteIcon(iconEl);
    });

    _arcSlots.forEach(s => {
      const k = s.data.type === 'arrow' ? `a${s.data.dir}` : `i${s.data.index}`;
      if (!kept.has(k)) {
        s.el.style.opacity = '0';
        _arcEls = _arcEls.filter(e => e !== s.el);
        _fadingEls.push(s.el);
        const _el = s.el;
        setTimeout(() => { _el.remove(); _fadingEls = _fadingEls.filter(f => f !== _el); }, 150);
      }
    });

    _arcSlots = newSlots;
    _arcActive = newSlots.findIndex(s => s.data.type === 'item' && s.data.index === activeItemIndex);
    _queueInfo();
  }

  function _jumpItemCategory(direction) {
    if (_arcOpen === 'tool') {
      const stacks = deps.getInventoryStackItems(); // Read the live, ordered inventory only on a category press.
      if (!stacks.length) return false;
      const remembered = deps.getActiveItemIndex(); // First jump recalls this exact stack instead of skipping its category.
      const index = Number.isInteger(remembered) && remembered >= 0 && remembered < stacks.length ? remembered : 0;
      deps.setHeldMode('item');
      deps.setActiveItemIndex(index);
      window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
      _openItemArc();
      _toolItemSession = true;
      window.ItemArchCategoryColors?.refresh?.();
      _lastItemCategoryJump = { from: null, to: stacks[index].key, direction: 'recall', at: Date.now() };
      return true;
    }
    if (_arcOpen !== 'item') return false; // Shortcuts never open a closed wheel or interfere with potion/item commits.
    const stacks = deps.getInventoryStackItems(); // Live owned, wheel-eligible stack order from game.js.
    const oldIndex = deps.getActiveItemIndex(); // Used to preserve the selection if no other category exists.
    const nextIndex = window.ItemArchCategoryColors?.nextCategoryIndex?.(stacks, oldIndex, direction) ?? -1; // One canonical category resolver for every input device.
    if (nextIndex < 0 || nextIndex === oldIndex) return false;
    if (_iScrollT) { clearInterval(_iScrollT); _iScrollT = null; }
    _iScrollDir = 0; // Stops a held edge-sentinel scroll from undoing the category jump.
    deps.setHeldMode('item');
    deps.setActiveItemIndex(nextIndex);
    window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
    _iScroll = Math.max(0, Math.min(Math.max(0, stacks.length - ITEM_VIS), nextIndex - Math.floor(ITEM_VIS / 2))); // Centers the new group's first item when space allows.
    _buildItemSlots();
    window.ItemArchCategoryColors?.refresh?.();
    _lastItemCategoryJump = { from: stacks[oldIndex]?.key || null, to: stacks[nextIndex]?.key || null, direction: direction < 0 ? 'previous' : 'next', at:Date.now() }; // Captures exact item keys for debugging on mobile.
    return true;
  }

  function _positionItemCategoryControls() {
    if (!_itemCategoryControls || (_arcOpen !== 'item' && _arcOpen !== 'tool')) return;
    const promptAngle = 136; // Both prompts share the same arc tangent; Y is radially outside and A is inside.
    const innerPoint = _arcPt(promptAngle, Math.max(48, _innerR() - 28)); // A is the bottom face button, nearest the wheel center.
    const outerPoint = _arcPt(promptAngle, _outerR() + 60); // Y is the top face button, beyond the item and category-label arc.
    const tangentDeg = promptAngle - 180; // SVG text curves follow the ring's local clockwise tangent.
    const previousButton = _itemCategoryControls.querySelector('.item-category-prev'); // Inside prompt for LMB / controller A.
    const nextButton = _itemCategoryControls.querySelector('.item-category-next'); // Outside prompt for RMB / controller Y.
    if (previousButton) { previousButton.style.left = innerPoint.x + 'px'; previousButton.style.top = innerPoint.y + 'px'; previousButton.style.transform = 'translate(-50%,-50%) rotate(' + tangentDeg + 'deg)'; }
    if (nextButton) { nextButton.style.left = outerPoint.x + 'px'; nextButton.style.top = outerPoint.y + 'px'; nextButton.style.transform = 'translate(-50%,-50%) rotate(' + tangentDeg + 'deg)'; }
  }

  function _showItemCategoryControls() {
    if (_itemCategoryControls) return;
    if (!document.getElementById('itemCategoryControlStyle')) {
      const style = document.createElement('style'); // Shared responsive presentation for mouse/controller prompts and stacked mobile arrows.
      style.id = 'itemCategoryControlStyle';
      style.textContent = [
        '#itemCategoryControls{position:fixed;inset:0;z-index:205;pointer-events:none}',
        '#itemCategoryControls .item-category-control{position:fixed;display:grid;place-items:center;width:156px;height:48px;padding:0;box-sizing:border-box;border:0;background:transparent;color:var(--border-bright,#f9e28a);font-weight:800;font-size:12px;line-height:1.15;font-family:inherit;box-shadow:none;pointer-events:auto;touch-action:manipulation;cursor:pointer}',
        '#itemCategoryControls .item-category-desktop-label{display:block;width:156px;height:48px;overflow:visible;filter:drop-shadow(0 1px 2px #000) drop-shadow(0 0 5px rgba(249,226,138,.7))}',
        '#itemCategoryControls .item-category-desktop-label text{fill:currentColor;font-family:inherit;font-size:12px;font-weight:800;letter-spacing:.05em}',
        '#itemCategoryControls .item-category-control:focus-visible{outline:2px solid var(--border-bright,#f9e28a);outline-offset:2px}',
        '#itemCategoryControls .item-category-mobile-arrow{display:none}',
        '@media (pointer:coarse){#itemCategoryControls .item-category-control{left:max(10px,env(safe-area-inset-left,0px))!important;transform:none!important;width:52px;min-width:52px;height:52px;padding:0;border:1px solid var(--border-bright,#f9e28a);border-radius:7px;background:var(--glass,rgba(18,24,34,.85));font-size:25px;top:auto!important}#itemCategoryControls .item-category-prev{top:calc(50vh - 56px)!important}#itemCategoryControls .item-category-next{top:calc(50vh + 4px)!important}#itemCategoryControls .item-category-desktop-label{display:none}#itemCategoryControls .item-category-mobile-arrow{display:block}}',
      ].join('\n');
      document.head.appendChild(style);
    }
    const device = typeof window !== 'undefined' ? window.ActionPromptUI?.getLastInputDevice?.() : null; // Prompts name only the buttons of the device in hand.
    const controls = document.createElement('div'); // Created only for an open item arch and removed by _clearArc().
    controls.id = 'itemCategoryControls';
    for (const [direction, className, desktopLabel, mobileArrow, accessibleLabel] of [
      [-1, 'item-category-prev', device === 'controller' ? '◀  A' : device === 'desktop' ? '◀  LMB' : '◀  LMB / A', '↑', 'Previous item category'],
      [1, 'item-category-next', device === 'controller' ? 'Y  ▶' : device === 'desktop' ? 'RMB  ▶' : 'RMB / Y  ▶', '↓', 'Next item category'],
    ]) {
      const button = document.createElement('button'); // Each on-screen prompt is also a usable control, including for mobile multitouch.
      button.type = 'button'; button.className = 'item-category-control ' + className;
      button.setAttribute('aria-label', accessibleLabel);
      const pathId = className + '-text-arc'; // Unique SVG text path for the same curved typography as the item category heading.
      button.innerHTML = '<svg class="item-category-desktop-label" viewBox="0 0 156 48" aria-hidden="true"><defs><path id="' + pathId + '" d="M 4 40 Q 78 0 152 40"/></defs><text><textPath href="#' + pathId + '" startOffset="50%" text-anchor="middle">' + desktopLabel + '</textPath></text></svg><span class="item-category-mobile-arrow" aria-hidden="true">' + mobileArrow + '</span>';
      button.addEventListener('pointerdown', event => {
        if (event.pointerType !== 'mouse' || event.button !== 2) return;
        event.preventDefault(); event.stopPropagation();
        _jumpItemCategory(1); // Right-click advances even when the pointer is directly over a category prompt.
      });
      button.addEventListener('contextmenu', event => event.preventDefault()); // The desktop shortcut must not open a browser menu over its own prompt.
      button.addEventListener('click', event => { event.preventDefault(); event.stopPropagation(); _jumpItemCategory(direction); });
      controls.appendChild(button);
    }
    document.body.appendChild(controls);
    _itemCategoryControls = controls;
    _positionItemCategoryControls();
  }
  function _openItemArc() {
    window.Spyglass?.endAim?.('item arch opened');
    _clearArc(); _arcOpen = 'item';
    deps.toolBtn.style.visibility = 'hidden';
    _arcBd = document.createElement('div');
    _arcBd.className = 'arc-backdrop';
    document.body.appendChild(_arcBd);
    _iScroll = Math.max(0, deps.getActiveItemIndex() - Math.floor(ITEM_VIS / 2));
    _iScrollDir = 0;
    _buildItemSlots();
    _showItemCategoryControls();
  }

  function _arcMove(px, py) {
    if (!_arcOpen || !_arcSlots.length) return;
    const ang = Math.max(ARC_E, Math.min(ARC_S, _cornerAng(px, py)));
    let best = 0, bd = Infinity;
    _arcSlots.forEach((s, i) => { const d = Math.abs(s.angle - ang); if (d < bd) { bd = d; best = i; } });
    if (_arcOpen === 'item') {
      const newDir = _arcSlots[best]?.data.type === 'arrow' ? _arcSlots[best].data.dir : 0;
      if (newDir !== _iScrollDir) {
        _iScrollDir = newDir;
        if (_iScrollT) { clearInterval(_iScrollT); _iScrollT = null; }
        if (newDir !== 0) {
          _iScrollT = setInterval(() => {
            _iScroll = Math.max(0, Math.min(deps.getInventoryStackItems().length - ITEM_VIS, _iScroll + _iScrollDir));
            _buildItemSlots();
          }, 200);
        }
      }
    }
    _setActive(best);
    if (_arcOpen === 'entries:vehicle-root' && _arcSlots[best]?.data.unfold) {
      _arcSlots[best].data.onSelect();
      _arcMove(px, py);
      return;
    }
    if (_arcOpen === 'entries:potion-root') {
      const branch = _arcSlots[best]?.data.id;
      if (branch === 'medicine' || branch === 'utility') {
        _openPotionBranch(branch); // Dragging toward a side fluidly unfolds it.
        _arcMove(px, py); // Re-evaluate the same continuous drag against the newly populated category arch.
      }
    } else if (_arcOpen === 'entries:potion-medicine' || _arcOpen === 'entries:potion-utility') {
      const category = _arcSlots[best]?.data;
      if (category && !category.disabled && ['healing', 'cures', 'buffs'].includes(category.id)) {
        _openPotionItems(category.id);
        _arcMove(px, py); // The replacement Cancel button becomes selected immediately under the uninterrupted drag.
      }
    }
  }

  function _arcUp() {
    if (_iScrollT) { clearInterval(_iScrollT); _iScrollT = null; }
    if (!_arcOpen) return;
    const slot = _arcSlots[_arcActive];
    const selectedSpyglass = _arcOpen === 'entries:utilities' && slot?.data?.id === 'spyglass'; // Used to restore cursorless camera look only after the utility backdrop is gone.
    if (slot && slot.data?.id !== 'spyglass' && _arcOpen !== 'entries:action-overflow') window.Spyglass?.stow?.('other utility or equipment selected');
    if (_arcOpen === 'tool' && slot) {
      if(slot.data==='adventuringGateway'){_openAdventuringArc();return;}
      if(slot.data==='backBurden')window.Shattercasks?.takeFromBack?.();
      else {
        deps.setHeldMode('tool');
        if (deps.WHEEL_SLOTS.includes(slot.data)) deps.setLastHeldFarmTool(slot.data); // Selecting a weapon is temporary: keep the last farm/adventuring tool in memory.
        deps.setActiveTool(slot.data); // calls refreshActionBar internally
      }
    } else if (_arcOpen === 'item' && slot?.data.type === 'item') {
      deps.setHeldMode('item');
      deps.setActiveItemIndex(slot.data.index);
      window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
    } else if (_arcOpen?.startsWith('entries:') && slot && !slot.data.disabled) {
      const select = slot.data.onSelect;
      if (typeof select === 'function') {
        const previousMode = _arcOpen; // Branch callbacks replace the current arch; item callbacks do not.
        select();
        if (_arcOpen !== previousMode) return;
      }
    }
    _clearArc();
    if (selectedSpyglass && window.Spyglass?.isEquipped?.()) window.ShoulderCamPointerLock?.request?.(); // The arch has closed, so its UI-blocking backdrop no longer rejects pointer lock.
  }

  function _bindListeners() {
    _itemBtn = document.getElementById('itemBtn');
    window.addEventListener?.('resize', _positionItemCategoryControls, { passive:true }); // Keeps desktop prompts aligned; the optional DOM hook preserves headless tool-recall regression tests.
    document.addEventListener('pointerdown', event => {
      if ((_arcOpen !== 'item' && _arcOpen !== 'tool') || event.pointerType !== 'mouse' || (event.button !== 0 && event.button !== 2)) return;
      if (event.target?.closest?.('#itemCategoryControls, #itemBtn, #toolBtn')) return; // Respect the actual item hold gesture and the on-screen prompt buttons.
      _jumpItemCategory(event.button === 0 ? -1 : 1);
      event.preventDefault(); event.stopImmediatePropagation(); // A category click must not swing/use the selected item underneath the arch.
    }, true);
    document.addEventListener('pointerup', event => {
      if ((_arcOpen !== 'item' && _arcOpen !== 'tool') || event.pointerType !== 'mouse' || (event.button !== 0 && event.button !== 2)) return;
      if (event.target?.closest?.('#itemCategoryControls, #itemBtn, #toolBtn')) return;
      event.preventDefault(); event.stopImmediatePropagation(); // Do not release a held world action when the mouse click was a category shortcut.
    }, true);
    document.addEventListener('click', event => {
      if ((_arcOpen !== 'item' && _arcOpen !== 'tool') || (event.button !== 0 && event.button !== 2)) return;
      if (event.target?.closest?.('#itemCategoryControls, #itemBtn, #toolBtn')) return;
      // Some browsers emit click as a MouseEvent without pointerType. The wheel backdrop is
      // the exclusive desktop category-click surface; never swallow touch-generated clicks.
      if (event.pointerType && event.pointerType !== 'mouse') return;
      if (!event.target?.closest?.('.arc-backdrop') && event.pointerType !== 'mouse') return;
      event.preventDefault(); event.stopImmediatePropagation();
    }, true);
    document.addEventListener('contextmenu', event => {
      if ((_arcOpen !== 'item' && _arcOpen !== 'tool') || event.target?.closest?.('#itemCategoryControls')) return;
      event.preventDefault(); event.stopImmediatePropagation(); // Right-click turns categories instead of opening the browser context menu.
    }, true);
    window._desktopSelectionArc = {
      openTool() {
        // Tool Select is claimed outright by the faced Shattercask, even for
        // a held/long controller press. Do not open the selector over Pick Up.
        if(window.Shattercasks?.toolArchAction?.()==='pickup'){
          window.Shattercasks.toolArchTap();return;
        }
        if (_arcOpen === 'item' && _toolItemSession) return; // A wheel tick from the same held tool opener must not reset the item category.
        if (_arcOpen !== 'tool') _openToolArc();
      },
      openItem() { if (_arcOpen !== 'item') _openItemArc(); },
      openAmmo() { if (_arcOpen !== 'entries:ammo') _openAmmoArc(); },
      openPotions() { _openPotionRoot(); },
      openVehicles(openerSource) {
        _openVehicleRoot();
        if (typeof openerSource === 'string' && openerSource.startsWith('controller:')) {
          _entryControllerSource = openerSource;
          _entryControllerStick = window.ControllerSelectionUI?.stickForOpener?.(openerSource) || 'right';
        }
      },
      openUtilities: _openUtilitiesArc,
      tapUtility: _tapUtility, // Shared by the keyboard, controller and touch release paths.
      openEntries(mode, entries, options = {}) {
        _openEntries(mode, entries, options.radius || _outerR());
        if (typeof options.openerSource === 'string' && options.openerSource.startsWith('controller:')) {
          _entryControllerSource = options.openerSource;
          _entryControllerStick = window.ControllerSelectionUI?.stickForOpener?.(options.openerSource) || 'right';
        }
      },
      flaskChargeStyles() { return _arcEls.filter(el=>el.classList.contains('flask-charge-tile')).map(el=>el.style); }, // Called only on a quantized charge change.
      entryControllerSource() { return _entryControllerSource; }, // Original physical opener, not a mutable binding.
      entryControllerStick() { return _entryControllerStick; }, // Shared gameplay poll reads the hand captured from this arch's original press.
      rememberedTool() {
        const fallback = deps.WHEEL_SLOTS.find(slot => deps.equipmentSlots[slot]) || deps.WHEEL_SLOTS[0]; // Used when the selected tool was removed from its gear slot.
        const remembered = deps.getLastHeldFarmTool(); // Also remembers 'adventuring' after explicitly selecting the torch.
        return (deps.WHEEL_SLOTS.includes(remembered) || remembered === 'adventuring') && deps.equipmentSlots[remembered]
          ? remembered : fallback;
      },
      recallLastTool() {
        window.Spyglass?.stow?.('tool recalled');
        const recalled = this.rememberedTool(); // Weapon quick-switch and item selection must not overwrite the selected tool.
        deps.setLastHeldFarmTool(recalled);
        deps.setHeldMode('tool');
        deps.setActiveTool(recalled);
        return recalled;
      },
      scrollTool(dir) {
        window.Spyglass?.stow?.('tool selected');
        if (_arcOpen === 'entries:adventuring') { this.scrollEntries(dir); return; }
        if (_arcOpen === 'item' && _toolItemSession) { this.scrollItem(dir); return; }
        if (_arcOpen !== 'tool') _openToolArc();
        const idx=_arcActive>=0?_arcActive:_arcSlots.findIndex(s=>s.data===deps.getActiveTool());
        const next=(idx+dir+_arcSlots.length)%_arcSlots.length;
        const chosen=_arcSlots[next]?.data;
        if(chosen==='adventuringGateway'){_openAdventuringArc();return;}
        if(chosen!=='backBurden'){
          deps.setHeldMode('tool');
          if (deps.WHEEL_SLOTS.includes(chosen)) deps.setLastHeldFarmTool(chosen); // Scroll-selected weapons must not erase the selected torch.
          deps.setActiveTool(chosen);
        }
        _setActive(next); // Back-carried Burdens are taken into the hands only when the selector commits.
      },
      jumpItemCategory(dir) { return _jumpItemCategory(dir); }, // Category-level shortcuts are separate from ordinary per-item wheel scrolling.
      itemCategoryDebug() { return { open:_arcOpen === 'item', mode:_arcOpen, toolItemSession:_toolItemSession, lastJump:_lastItemCategoryJump, visibleControls:!!_itemCategoryControls }; },
      scrollItem(dir) {
        window.Spyglass?.stow?.('item selected');
        if (_arcOpen !== 'item') _openItemArc();
        deps.setHeldMode('item');
        deps.cycleActiveInventoryItem(dir);
        window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
        const activeItemIndex = deps.getActiveItemIndex();
        _iScroll = Math.max(0, Math.min(deps.getInventoryStackItems().length - ITEM_VIS, activeItemIndex - Math.floor(ITEM_VIS / 2)));
        _buildItemSlots();
        _arcSlots.forEach((s, i) => {
          const active = s.data.type === 'item' && s.data.index === activeItemIndex;
          s.el.classList.toggle('arc-active', active);
          if (active) _arcActive = i;
        });
        _queueInfo();
      },
      scrollAmmo(dir) {
        if (_arcOpen !== 'entries:ammo') _openAmmoArc();
        const available = _arcSlots.map((slot, index) => ({ slot, index })).filter(entry => !entry.slot.data.disabled);
        if (!available.length) return false;
        let position = available.findIndex(entry => entry.index === _arcActive);
        position = (position + (dir < 0 ? -1 : 1) + available.length) % available.length;
        _setActive(available[position].index); // Highlight only; the held input's release commits setActiveAmmo.
        return true;
      },
      scrollEntries(dir) {
        if (!_arcOpen?.startsWith('entries:') || !_arcSlots.length) return false;
        if (_arcOpen === 'entries:vehicle-root') {
          _openVehicleList(dir < 0 ? 'wagons' : 'boats');
          return true;
        }
        if (_arcOpen === 'entries:potion-root') {
          _openPotionBranch(dir < 0 ? 'medicine' : 'utility'); // Direction itself chooses the first hierarchical branch.
          return true;
        }
        if (_arcOpen === 'entries:potion-medicine' || _arcOpen === 'entries:potion-utility') {
          const categoryId = _arcOpen.endsWith('medicine') ? (dir < 0 ? 'healing' : 'cures') : 'buffs';
          const category = _arcSlots.find(slot => slot.data.id === categoryId);
          if (category && !category.data.disabled) _openPotionItems(categoryId);
          else if (category) _setActive(_arcSlots.indexOf(category));
          return true;
        }
        const nextIndex = _arcActive + (dir < 0 ? -1 : 1);
        if (_arcOpen.startsWith('entries:potion-items-')) {
          _setActive(Math.max(0, Math.min(_arcSlots.length - 1, nextIndex))); // Final lists stop at Cancel instead of wrapping past it on repeated wheel events.
        } else {
          _setActive((nextIndex + _arcSlots.length) % _arcSlots.length);
        }
        return true;
      },
      movePointer(x, y) { if (!_entryControllerStick) _arcMove(x, y); }, // Mouse/touch movement cannot steer a controller-owned hold.
      commit() { if (!_entryControllerStick) _arcUp(); }, // Controller-held world entries commit via their paired releaseSelection, not unrelated confirm.
      releaseSelection() {
        if (_arcOpen === 'entries:vehicle-root' || (_arcOpen?.startsWith('entries:potion-') && !_arcOpen.startsWith('entries:potion-items-'))) _clearArc();
        else _arcUp();
      }, // Releasing a held selector commits only a concrete item/ammo choice, never a hierarchy branch.
      beginHeldSelection(kind) { _heldEntrySelectorKind = kind === 'ammo' ? 'ammo' : kind === 'potions' ? 'potions' : null; },
      endHeldSelection() { _heldEntrySelectorKind = null; },
      heldSelectionKind() { return _heldEntrySelectorKind; },
      close() { _clearArc(); },
      entryMenuOpen() { return Boolean(_arcOpen?.startsWith('entries:')); },
      currentMode() { return _arcOpen; }, // A held world interaction may only commit the exact selector it opened, never a replacement menu.
      toolMenuOpen() { return _arcOpen === 'tool'; }
    };
    window.SharedSelectionArch = window._desktopSelectionArc; // One configurable arch presenter for tools/items/ammo/potions.
    if (typeof CustomEvent === 'function') document.dispatchEvent?.(new CustomEvent('hobunji-action-arc-ready')); // Explicit handoff to the contextual potion adapter.
    document.addEventListener('hobunji-alchemy-change', () => {
      if (_arcOpen === 'entries:potion-medicine') _openPotionBranch('medicine');
      else if (_arcOpen === 'entries:potion-utility') _openPotionBranch('utility');
      else if (_arcOpen?.startsWith('entries:potion-items-')) _openPotionItems(_arcOpen.slice('entries:potion-items-'.length));
    }); // Refresh the open hierarchy only when its thresholded context changes.

    let _tPtId = null, _tHeld = false, _tTimer = null, _tDx = 0, _tDy = 0, _tMoved = false, _tShatterPickup = false;
    window.GameplayInputRouter.bindPointerGesture(deps.toolBtn,'toolSelect','touch-tool',{
      press: ev => {
      if (_entryControllerStick || _tPtId !== null) return false;
      _tPtId = ev.pointerId; _tHeld = false; _tMoved = false;
      _tShatterPickup = window.Shattercasks?.toolArchAction?.()==='pickup';
      _tDx = ev.clientX; _tDy = ev.clientY;
      // See handleJoystickPointerDown's comment: an uncaught throw here
      // (possible for a touch starting before the browser considers the
      // pointer fully active) would skip the rest of this handler and
      // leave _tPtId stuck non-null, permanently blocking this button via
      // the pointerdown guard above.
      try { deps.toolBtn.setPointerCapture(ev.pointerId); } catch (err) { /* degrade gracefully */ }
      if(!_tShatterPickup)_tTimer = setTimeout(() => { _tHeld = true; if (!_entryControllerStick) _openToolArc(); }, 350);
      ev.preventDefault();
      },
      move: ev => {
      if (ev.pointerId !== _tPtId) return;
      if (!_tMoved && Math.hypot(ev.clientX - _tDx, ev.clientY - _tDy) > 6) _tMoved = true;
      if (_arcOpen === 'tool' || (_arcOpen === 'item' && _toolItemSession)) _arcMove(ev.clientX, ev.clientY);
      },
      release: ev => {
      if (ev.pointerId !== _tPtId) return;
      _tPtId = null;
      if (_tTimer) { clearTimeout(_tTimer); _tTimer = null; }
      if (_entryControllerStick) { _tHeld = false; _tMoved = false; _tShatterPickup = false; return; }
      if (_tShatterPickup){
        window.Shattercasks?.toolArchTap?.();
      }else if (_arcOpen === 'tool' || (_arcOpen === 'item' && _toolItemSession)) _arcUp();
      else if (!_tHeld && !_tMoved) {
        // Tapping the selected tool again holsters it; a temporary weapon
        // or item instead returns to the remembered tool without opening the arch.
        if (!window.Shattercasks?.toolArchTap?.()) {
          const selectedTool = window._desktopSelectionArc.rememberedTool(); // Tap while a temporary weapon is drawn returns to the selected tool.
          if (deps.getHeldMode() === 'tool' && deps.getActiveTool() === selectedTool) deps.putAwayHeldEquipment();
          else window._desktopSelectionArc.recallLastTool();
        }
      }
      _tHeld = false; _tMoved = false; _tShatterPickup = false;
      },
      cancel: ev => {
      if (ev.pointerId !== _tPtId) return;
      _tPtId = null;
      if (_tTimer) { clearTimeout(_tTimer); _tTimer = null; }
      if (!_entryControllerStick) _clearArc(); _tHeld = false; _tMoved = false; _tShatterPickup = false;
      },
    });

    if (_itemBtn) {
      let _iPtId = null, _iHeld = false, _iTimer = null, _iDx = 0, _iDy = 0, _iMoved = false;
      window.GameplayInputRouter.bindPointerGesture(_itemBtn,'itemSelect','touch-item',{
        press: ev => {
        if (_entryControllerStick || _iPtId !== null) return false;
        _iPtId = ev.pointerId; _iHeld = false; _iMoved = false;
        _iDx = ev.clientX; _iDy = ev.clientY;
        // See handleJoystickPointerDown's comment.
        try { _itemBtn.setPointerCapture(ev.pointerId); } catch (err) { /* degrade gracefully */ }
        _iTimer = setTimeout(() => { _iHeld = true; if (!_entryControllerStick) _openItemArc(); }, 350);
        ev.preventDefault();
        },
        move: ev => {
        if (ev.pointerId !== _iPtId) return;
        if (!_iMoved && Math.hypot(ev.clientX - _iDx, ev.clientY - _iDy) > 6) _iMoved = true;
        if (_arcOpen === 'item') _arcMove(ev.clientX, ev.clientY);
        },
        release: ev => {
        if (ev.pointerId !== _iPtId) return;
        _iPtId = null;
        if (_iTimer) { clearTimeout(_iTimer); _iTimer = null; }
        if (_entryControllerStick) { _iHeld = false; _iMoved = false; return; }
        if (_arcOpen === 'item') _arcUp();
        else if (!_iHeld && !_iMoved) {
          window.Spyglass?.stow?.('item selector tapped');
          if (deps.getHeldMode() === 'item') {
            // An item is already selected — the same tap now dequips
            // instead (replacing the removed dedicated put-away button;
            // see its matching case in toolBtn's own pointerup above).
            deps.putAwayHeldEquipment();
          } else {
            // Tap while holding a tool or hands-free → switch to item mode.
            const activeTool = deps.getActiveTool();
            if (deps.getHeldMode() === 'tool' && deps.WHEEL_SLOTS.includes(activeTool)) deps.setLastHeldFarmTool(activeTool);
            deps.setHeldMode('item');
            window.HudUpdate.refreshItemScroll(); deps.refreshActionBar();
          }
        }
        _iHeld = false; _iMoved = false;
        },
        cancel: ev => {
        if (ev.pointerId !== _iPtId) return;
        _iPtId = null;
        if (_iTimer) { clearTimeout(_iTimer); _iTimer = null; }
        if (_iScrollT) { clearInterval(_iScrollT); _iScrollT = null; }
        if (!_entryControllerStick) _clearArc(); _iHeld = false; _iMoved = false;
        },
      });
    }

    // Utility button: short release stows the drawn weapon; holding opens
    // the entries arch with Character View initially selected.
    const btnUtilityMenu = document.getElementById('btnUtilityMenu');
    if (btnUtilityMenu) {
      let _uPtId = null, _uHeld = false, _uTimer = null, _uTapDeadline = 0; // Captured for release even if the hold timer is delayed.
      let _uDx = 0, _uDy = 0, _uMoved = false; // Distinguishes a short tap from a drag, like the other pointer selectors.
      window.GameplayInputRouter.bindPointerGesture(btnUtilityMenu,'utilityMenu','touch-utility',{
        exclusive: true, // A second device cannot replace the original utility gesture.
        press: ev => {
        if (_entryControllerStick || _uPtId !== null) return false;
        _uPtId = ev.pointerId; _uHeld = false; _uMoved = false;
        _uDx = ev.clientX; _uDy = ev.clientY;
        try { btnUtilityMenu.setPointerCapture(ev.pointerId); } catch (err) { /* degrade gracefully */ }
        const holdMs = window.InputHoldTiming?.thresholdMs?.(350) ?? 350; // Freeze the player's chosen threshold for this press.
        _uTapDeadline = performance.now() + holdMs;
        _uTimer = setTimeout(() => { if (!_entryControllerStick) _uHeld = _openUtilitiesArc(); }, holdMs);
        ev.preventDefault();
        },
        move: ev => {
        if (ev.pointerId !== _uPtId) return;
        if (!_uMoved && Math.hypot(ev.clientX - _uDx, ev.clientY - _uDy) > 6) _uMoved = true;
        if (_uHeld && _arcOpen === 'entries:utilities') _arcMove(ev.clientX, ev.clientY);
        },
        release: ev => {
        if (ev.pointerId !== _uPtId) return;
        _uPtId = null;
        if (_uTimer) { clearTimeout(_uTimer); _uTimer = null; }
        if (!_entryControllerStick) {
          if (_uHeld && _arcOpen === 'entries:utilities') _arcUp();
          else if (!_uHeld && !_uMoved && Math.hypot(ev.clientX - _uDx, ev.clientY - _uDy) <= 6 && performance.now() < _uTapDeadline) _tapUtility();
        }
        _uHeld = false; _uMoved = false; _uTapDeadline = 0;
        },
        cancel: ev => {
        if (ev.pointerId !== _uPtId) return;
        _uPtId = null;
        if (_uTimer) { clearTimeout(_uTimer); _uTimer = null; }
        if (_uHeld && !_entryControllerStick && _arcOpen === 'entries:utilities') _clearArc();
        _uHeld = false; _uMoved = false; _uTapDeadline = 0;
        },
      });
    }
  }

  window.ActionArcUI = {
    init: (injectedDeps) => { init(injectedDeps); _bindListeners(); },
    // Allow nearby world objects to expose contextual Tool Select behavior
    // without retaining or mutating the selector's private equipment state.
    heldMode: () => deps?.getHeldMode?.() ?? null,
    rememberedAdventuringTool: () => _lastAdventuringToolId, // Read by mobile Pixel Probe on demand.
    stowForCarry: () => deps?.putAwayHeldEquipment?.(),
  };
})();
