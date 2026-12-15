(() => {
  'use strict';

  // Honeyfuzzle House: the 1x1 farm building every honeyfuzzle swarm lives in
  // (swarms are never barn animals, and there is no incubator for them). It is
  // registered as a FarmProduction building (config/farm-specializations.js,
  // key 'honeyfuzzleHouse'), so placing, moving, rotating, saving and the
  // carpenter's plan all come from js/farm-production.js. Like a processor it
  // is never entered: the player manages it from outside.
  //
  // One slot per house: a queen settles first, then becomes a live swarm record.
  // Old house.egg saves migrate in ensure(), without resetting their countdown.
  //             (kind 'honeyfuzzle', houseId = entry.id); it hovers over the house
  //             and can be moved to the personal stable from the Livestock list.

  const KEY = 'honeyfuzzleHouse';
  const KIND = 'honeyfuzzle';
  const QUEEN_ITEM = 'honeyfuzzleQueen'; // One queen comes from each harvested stump.
  const LEGACY_EGG_ITEM = 'fertileHoneyfuzzleEgg'; // Existing saved eggs are accepted as queens.
  const DEFAULT_ESTABLISH_DAYS = 2; // Founding a colony takes the former incubation time.
  const SCHEDULER_ID = 'honeyfuzzle-house-swarms';
  const HOVER_HEIGHT = 0.95; // World units above the farm surface: just over the stump's cap.

  let deps = null; // { THREE, getCamera, getCurrentArea, inventory, loadWorldLivestock, saveWorldLivestock, hasFarmPermission, showToast, saveFarmLayout, saveMemberWorldData, surfaceY, refreshInventory, scene }
  const visuals = new Map(); // entry.id -> { entry, avatar, group }
  let schedulerRegistered = false;
  let lastFrameMs = 0;
  let rosterReadError = null; // Last batched livestock read error, available to mobile diagnostics.

  function registerQueenItem(itemDefs) {
    if (!itemDefs) return;
    const base = { ...(itemDefs[LEGACY_EGG_ITEM] || {}), ...(itemDefs[QUEEN_ITEM] || {}) }; // Honor explicit queen tuning, else inherit old trade value.
    itemDefs[QUEEN_ITEM] = {
      ...base, label: 'Honeyfuzzle Queen', icon: '👑', cat: 'livestock',
      tags: ['Livestock', 'Queen'], desc: 'A wild queen that can establish a swarm in a Honeyfuzzle House.',
    }; // Shared item registry, used by both the farm and wilderness initializers.
  }
  function init(injectedDeps) { deps = injectedDeps; registerQueenItem(deps?.ITEM_DEFS); }

  const definition = () => window.FARM_SPECIALIZATIONS_CONFIG?.buildings?.[KEY] || {};
  const establishDays = () => Number(definition().establishDays ?? definition().hatchDays) || DEFAULT_ESTABLISH_DAYS;

  const tonicKey = () => window.ANIMAL_GROWTH_CONFIG?.item?.key || 'growthTonic';
  const isHouse = entry => entry?.key === KEY;

  function ensure(entry) { // Convert old saved eggs into establishing queens without discarding their inherited coat.
    if (!entry.house || typeof entry.house !== 'object') entry.house = { queen: null, livestockId: null };
    if (entry.house.queen == null && entry.house.egg) entry.house.queen = entry.house.egg;
    if (entry.house.queen && !Number.isFinite(entry.house.queen.readyAt)) {
      const queen = entry.house.queen;
      queen.readyAt = Number.isFinite(queen.hatchAt) ? queen.hatchAt : (Number(queen.placedAt) || 0) + establishDays();
    }
    delete entry.house.egg;
    if (!('queen' in entry.house)) entry.house.queen = null;
    if (!('livestockId' in entry.house)) entry.house.livestockId = null;
    return entry.house;
  }
  function swarmRecord(entry, byId = null) {
    const house = ensure(entry);
    if (!house.livestockId || !deps) return null;
    const candidate = byId ? byId.get(house.livestockId) : deps.loadWorldLivestock().find(item => item.id === house.livestockId);
    const record = candidate?.kind === KIND ? candidate : null;
    if (!record) house.livestockId = null; // A moved/sold colony leaves the house empty.
    return record;
  }
  function phase(entry) {
    const house = ensure(entry);
    if (swarmRecord(entry)) return 'swarm';
    return house.queen ? 'queen' : 'empty';
  }

  const bagCount = key => Math.max(0, Number(deps?.inventory?.[key]) || 0); // Missing keys are 0, never NaN.

  function persist() {
    deps.saveFarmLayout?.();
    deps.saveMemberWorldData?.();
    deps.refreshInventory?.();
  }

  // ---- actions --------------------------------------------------------------

  function placementChoices() {
    const colors = window.HoneyfuzzleColors;
    const worldId = deps?.getWorldId?.(); // Same world scope used by hive harvest and placement.
    const choices = []; // Built only on opening the panel or confirming a selection.
    for (const itemKey of [QUEEN_ITEM, LEGACY_EGG_ITEM]) {
      const count = Math.floor(bagCount(itemKey));
      const appearances = (itemKey === QUEEN_ITEM ? colors?.listQueenAppearances?.(worldId) : colors?.listEggAppearances?.(worldId)) || [];
      for (let index = 0; index < count; index++) {
        const appearance = appearances[index] || null; // Old/untracked bag items remain selectable.
        choices.push({ itemKey, index, appearance, count, worldId, signature: JSON.stringify(appearance) });
      }
    }
    return choices;
  }

  function placeQueen(entry, selection = null) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    if (phase(entry) !== 'empty') return { ok: false, message: 'This house is already occupied.' };
    const choices = placementChoices(); // Re-read live inventory and lineage so stale modal choices cannot consume the wrong item.
    const selected = selection ? choices.find(choice => choice.itemKey === selection.itemKey &&
      choice.index === selection.index && choice.count === selection.count &&
      choice.worldId === selection.worldId && choice.signature === selection.signature) : choices[0];
    if (!selected) return { ok: false, message: selection ? 'Your Honeyfuzzle inventory changed. Choose again.' : 'You have no Honeyfuzzle Queen.' };
    const { itemKey, index, worldId } = selected; // Exact stack and lineage to consume.
    const now = window.FarmProduction.now();
    const colors = window.HoneyfuzzleColors;
    const appearance = selected.appearance ? (itemKey === QUEEN_ITEM
      ? colors?.takeQueenAppearance?.(worldId, index)
      : colors?.takeEggAppearance?.(worldId, index)) : null;
    if (selected.appearance && !appearance) return { ok: false, message: 'That Honeyfuzzle is no longer available.' };
    deps.inventory[itemKey] = bagCount(itemKey) - 1;
    // An untracked queen should roll a fresh coat, never steal a queued legacy egg genotype.
    const color = typeof appearance === 'string' ? appearance : appearance?.color
      || colors?.pickForKey('', 'queen' + Math.random()) || null;
    ensure(entry).queen = { placedAt: now, readyAt: now + establishDays(), color,
      genotype: appearance?.genotype || null }; // Preserve the hive queen's inherited primary and secondary markings.
    persist();
    return { ok: true, message: `👑 The queen is settling into her house. Her colony forms in ${establishDays()} days.` };
  }

  function establish(entry) {
    const house = ensure(entry);
    if (!house.queen) return { ok: false, message: 'There is no queen establishing a colony.' };
    const list = deps.loadWorldLivestock();
    const id = 'livestock_' + Math.random().toString(36).slice(2, 10);
    const name = window.CreatureGenetics?.defaultLivestockName?.(KIND) || 'Honeyfuzzle Swarm';
    const genotype = house.queen.genotype || window.CreatureGenetics?.makeDefaultGenotype?.(KIND) || null;
    if (genotype?.base && house.queen.color) genotype.base.color = house.queen.color;
    list.push({
      id, kind: KIND, barnId: null, houseId: entry.id, troughIndex: null, releasedAt: Date.now(),
      lifeStage: 'adult', // House colonies enter the stable as adults, not incubator babies.
      name, genotype, swarmColor: house.queen.color || null, daysUntilResource: null, resourceReady: false, heartLevel: 2,
    });
    deps.saveWorldLivestock(list);
    house.queen = null;
    house.livestockId = id;
    syncVisual(entry);
    persist();
    return { ok: true, message: `🍯 The queen established her colony: a ${name} now lives in the house.` };
  }

  function useTonic(entry) {
    if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
    if (phase(entry) !== 'queen') return { ok: false, message: 'There is no queen establishing a colony.' };
    if (bagCount(tonicKey()) < 1) return { ok: false, message: 'You have no Growth Tonic.' };
    deps.inventory[tonicKey()] = bagCount(tonicKey()) - 1;
    return establish(entry); // Growth Tonic speeds colony founding, rather than hatching an adult queen.
  }

  // The existing one-second farm timer remains the sole colony scheduler.
  function tick(buildings, now) {
    if (!deps) return;
    const houses = buildings.filter(isHouse); // Farm houses only; unrelated production buildings are ignored.
    for (const entry of houses) {
      const house = ensure(entry);
      if (house.queen && Number.isFinite(house.queen.readyAt) && now >= house.queen.readyAt) {
        const result = establish(entry);
        if (result.ok) deps.showToast(result.message, true);
      }
    }
    const occupied = houses.some(entry => !!entry.house?.livestockId);
    let recordsById = null; // One validated roster snapshot serves all occupied houses this tick.
    if (occupied) {
      try {
        const roster = deps.loadWorldLivestock();
        if (!Array.isArray(roster)) throw new TypeError('Livestock roster unavailable');
        recordsById = new Map(roster.filter(item => item?.kind === KIND).map(item => [item.id, item]));
        rosterReadError = null;
      } catch (error) {
        const message = String(error?.message || error);
        if (rosterReadError !== message) window.__farmLog?.(`[honeyfuzzle] house roster read failed: ${message}`, 'warn');
        rosterReadError = message; // Preserve existing animals and visuals while the roster is unavailable.
      }
    }
    for (const entry of houses) {
      if (entry.house?.livestockId && !recordsById) continue; // Never erase a saved house occupant on a transient read failure.
      if (entry.house?.livestockId || visuals.has(entry.id)) syncVisual(entry, undefined, recordsById);
    }
  }

  // ---- hovering swarm visual --------------------------------------------------

  function ensureScheduler() {
    const scheduler = window.RuntimeFrameScheduler;
    if (!scheduler) return;
    if (!schedulerRegistered) {
      scheduler.register(SCHEDULER_ID, updateFrame, { phase: 'post-game', owner: 'HoneyfuzzleHouse', description: 'Animates the swarms hovering over occupied Honeyfuzzle Houses on the farm.', enabled: false });
      schedulerRegistered = true;
    }
    scheduler.setEnabled(SCHEDULER_ID, visuals.size > 0);
  }

  function updateFrame({ timestamp }) {
    if (!deps || deps.getCurrentArea?.() !== 'farm') return;
    const camera = deps.getCamera?.();
    const dt = lastFrameMs ? Math.min(0.1, (timestamp - lastFrameMs) / 1000) : 0;
    lastFrameMs = timestamp;
    for (const { avatar, group } of visuals.values()) {
      avatar.update(30, timestamp, dt, 150); // A slow drift (leaders/trailers show) while hovering.
      if (camera) avatar.frontPlane.rotation.y = Math.atan2(camera.position.x - group.position.x, camera.position.z - group.position.z) - group.rotation.y;
    }
  }

  function removeVisual(entry) {
    const visual = visuals.get(entry?.id);
    if (!visual) return;
    visual.group.parent?.remove(visual.group);
    visual.avatar.dispose();
    visuals.delete(entry.id);
    ensureScheduler();
  }

  function appearanceKey(record) {
    const g = record?.genotype;
    return [record?.swarmColor || g?.base?.color || '', g?.tailfeathers?.color || '',
      g?.tailfeathers?.copies ?? '', g?.tailfeathers?.enabled ?? '',
      g?.spectacles?.color || '', g?.spectacles?.copies ?? '', g?.spectacles?.enabled ?? ''].join('|');
  } // Primitive snapshot detects in-place genetics edits without redundant shader writes.

  function syncVisual(entry, size, recordsById = null) {
    if (!deps || !isHouse(entry) || !window.HoneyfuzzleSwarm || !deps.THREE) return;
    let record = null;
    try { record = entry.house?.livestockId ? swarmRecord(entry, recordsById) : null; }
    catch (error) { window.__farmLog?.(`[honeyfuzzle] house ${entry.id} livestock lookup failed: ${error?.message || error}`, 'warn'); }
    const existing = visuals.get(entry.id);
    if (!record) { if (existing) removeVisual(entry); return; }
    const w = size?.w ?? 1, h = size?.h ?? 1;
    const x = entry.col + w / 2, z = entry.row + h / 2;
    const key = appearanceKey(record); // Only changed primary/secondary pigment should touch GPU color uniforms.
    if (existing) {
      existing.group.position.set(x, deps.surfaceY(x, z) + HOVER_HEIGHT, z);
      if (existing.appearanceKey !== key) {
        existing.avatar.setColor(record.swarmColor || record.genotype?.base?.color);
        existing.avatar.setGenotype(record.genotype);
        existing.appearanceKey = key;
      }
      existing.entry = entry;
      return;
    }
    const avatar = window.HoneyfuzzleSwarm.buildAvatar(deps.THREE, { name: 'house_' + entry.id, seed: window.HoneyfuzzleSwarm.seedFromString(entry.id), modelWidth: 1.2, memberWidth: 0.22, hoverY: 0, color: record.swarmColor || record.genotype?.base?.color || undefined, genotype: record.genotype || null });
    avatar.group.position.set(x, deps.surfaceY(x, z) + HOVER_HEIGHT, z);
    deps.scene.add(avatar.group);
    visuals.set(entry.id, { entry, avatar, group: avatar.group, appearanceKey: key });
    ensureScheduler();
  }

  // ---- management panel ----------------------------------------------------

  function choiceLabel(choice) {
    return `${choice.itemKey === QUEEN_ITEM ? 'Honeyfuzzle Queen' : 'Fertile Honeyfuzzle Egg (Legacy)'} ${choice.index + 1}`;
  }

  function previewGenotype(choice) {
    if (!choice.appearance) return null;
    const genotype = choice.appearance.genotype || {}; // Preserve all alleles while using the saved swarm color as primary.
    return { ...genotype, base: { ...genotype.base, color: choice.appearance.color } };
  }

  function renderPlacementPicker(panel, entry, act) {
    const choices = placementChoices(); // Snapshot used by this modal; confirmation revalidates against live inventory.
    if (!choices.length) {
      const empty = document.createElement('p');
      empty.className = 'farm-note';
      empty.textContent = 'No Honeyfuzzle Queens or fertile Honeyfuzzle eggs in your bag.';
      panel.append(empty);
      return;
    }
    const permitted = deps.hasFarmPermission('livestock'); // Read-only farmhands can still inspect the bag.
    const pageSize = 12; // Bounded portrait composition and controller targets, matching compact inventory-style pages.
    let page = 0, selected = null, selectedCard = null; // Local selection, never spends an item on focus or click.
    const layout = document.createElement('div');
    layout.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr) minmax(0,42%);gap:8px;align-items:start';
    const left = document.createElement('div');
    left.style.minWidth = '0';
    const hint = document.createElement('div');
    hint.className = 'farm-note';
    hint.textContent = 'Select a portrait to inspect it, then choose Place.';
    left.append(hint);
    const grid = document.createElement('div');
    grid.style.cssText = 'display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:5px';
    grid.setAttribute('data-ctrl-transparent', '');
    left.append(grid);
    const pages = document.createElement('div');
    pages.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:4px;margin:6px 0';
    left.append(pages);
    const detail = document.createElement('div');
    detail.id = 'honeyfuzzlePlacementDetail';
    detail.setAttribute('data-ctrl-detail-panel', '');
    detail.style.cssText = 'min-width:0;border-left:1px solid var(--border,#444);padding-left:8px;overflow-wrap:anywhere';
    const portrait = document.createElement('div');
    portrait.style.cssText = 'height:70px;border-radius:6px;background:rgba(0,0,0,.18) center/contain no-repeat;display:grid;place-items:center;font-size:30px';
    const name = document.createElement('strong');
    const traits = document.createElement('div');
    traits.className = 'farm-note';
    const place = document.createElement('button');
    place.type = 'button';
    place.className = 'settings-small-btn';
    place.textContent = 'Place';
    place.setAttribute('data-ctrl-default', '');
    place.disabled = true;
    place.onclick = () => { if (selected) act(() => placeQueen(entry, selected))(); };
    detail.append(portrait, name, traits, place);
    layout.append(left, detail);
    panel.append(layout);

    function loadPortrait(target, choice, isCurrent) {
      const genotype = previewGenotype(choice); // Use the same cached, recolored head art as Pack and Nursery.
      target.textContent = choice.itemKey === QUEEN_ITEM ? '👑' : '🥚';
      target.style.backgroundImage = '';
      if (!genotype) return; // Missing saved lineage must not be depicted as a known color.
      window.InventoryStacks?.headIcon?.(KIND, genotype)?.then(url => {
        if (!url || !target.isConnected || !isCurrent()) return;
        target.textContent = '';
        target.style.backgroundImage = `url("${url}")`;
      });
    }

    function select(choice, card) {
      if (selected === choice && selectedCard === card) return; // Native focus and controller focus can both fire.
      selectedCard?.classList.remove('selected');
      selectedCard?.setAttribute('aria-pressed', 'false');
      selected = choice;
      selectedCard = card;
      card.classList.add('selected');
      card.setAttribute('aria-pressed', 'true');
      name.textContent = choiceLabel(choice);
      place.disabled = !permitted;
      traits.replaceChildren();
      const genotype = previewGenotype(choice);
      const visible = choice.appearance && window.HoneyfuzzleSwarm?.appearanceColors?.(choice.appearance.color, genotype); // Actual expressed colors, not stale per-pattern mirrors.
      const genetics = genotype && window.CreatureGenetics?.genotypeTraits?.(KIND, genotype);
      const addTrait = (label, color) => {
        const row = document.createElement('div');
        if (/^#[0-9a-f]{6}$/i.test(color || '')) {
          const swatch = document.createElement('span');
          swatch.style.cssText = `display:inline-block;width:9px;height:9px;border:1px solid #999;border-radius:50%;margin-right:4px;background:${color}`;
          row.append(swatch);
        }
        row.append(document.createTextNode(label));
        traits.append(row);
      };
      if (!genotype) addTrait('Unknown appearance — determined when placed.');
      else {
        const color = choice.appearance.color;
        addTrait(`Coat: ${genetics?.colors?.find(c => c.id === 'base')?.colorName || color}`, color);
        if (visible?.distinctTail) addTrait('Tailfeathers', visible.tailColor);
        if (visible?.spectaclesColor) addTrait('Spectacles', visible.spectaclesColor);
        for (const pattern of genetics?.patterns || []) if (pattern.carrier && !pattern.enabled) addTrait(`${pattern.label} carrier`, pattern.color);
      }
      loadPortrait(portrait, choice, () => selected === choice);
    }

    function renderPage(nextPage) {
      page = nextPage;
      selected = selectedCard = null;
      place.disabled = true;
      grid.replaceChildren();
      pages.replaceChildren();
      const first = page * pageSize;
      for (const choice of choices.slice(first, first + pageSize)) {
        const card = document.createElement('button');
        card.type = 'button';
        card.className = 'inv-item-box';
        card.style.cssText = 'height:auto;aspect-ratio:1;min-width:0;font-size:26px;background-position:center;background-repeat:no-repeat;background-size:contain';
        card.setAttribute('data-key', `${choice.itemKey}:${choice.index}`);
        card.setAttribute('data-ctrl-detail', detail.id);
        card.setAttribute('aria-label', choiceLabel(choice));
        card.setAttribute('aria-pressed', 'false');
        card.onclick = () => select(choice, card);
        card.addEventListener('focus', () => select(choice, card));
        card.addEventListener('hobunji-controller-focus', () => select(choice, card));
        const icon = document.createElement('span'); // Portrait remains independent of the type badge and slot identity.
        icon.style.cssText = 'position:absolute;inset:2px;display:grid;place-items:center;background:center/contain no-repeat;pointer-events:none';
        loadPortrait(icon, choice, () => true);
        const badge = document.createElement('span');
        badge.className = 'iib-count';
        badge.style.cssText = 'color:#fff;text-shadow:0 1px 2px #000;font-size:11px';
        badge.textContent = choice.itemKey === QUEEN_ITEM ? '👑' : '🥚';
        card.append(icon, badge);
        grid.append(card);
        if (grid.children.length === 1) {
          card.setAttribute('data-ctrl-default', '');
          select(choice, card);
        }
      }
      if (choices.length <= pageSize) return;
      const pager = (label, target, disabled) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'settings-small-btn';
        b.textContent = label;
        b.setAttribute('aria-label', target < page ? 'Previous page' : 'Next page');
        b.disabled = disabled;
        b.onclick = () => { renderPage(target); grid.firstElementChild?.focus({ preventScroll: true }); };
        pages.append(b);
      };
      pager('‹', page - 1, page === 0);
      const counter = document.createElement('span');
      counter.className = 'farm-note';
      counter.textContent = `${page + 1}/${Math.ceil(choices.length / pageSize)}`;
      pages.append(counter);
      pager('›', page + 1, first + pageSize >= choices.length);
    }
    renderPage(0);
  }

  function open(entry) {
    if (!deps || !deps.hasFarmPermission('storage')) return;
    ensure(entry);
    document.getElementById('farmProductionModal')?.remove();
    const modal = document.createElement('div');
    modal.id = 'farmProductionModal';
    modal.style.cssText = 'position:fixed;inset:0;background:#000b;z-index:11000;display:grid;place-items:center;padding:12px';
    modal.setAttribute('data-ctrl-panel', '');
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-label', 'Honeyfuzzle House');
    const panel = document.createElement('div');
    panel.style.cssText = 'background:#27231e;color:#eee;padding:12px;border:1px solid #89785d;border-radius:12px;max-height:85vh;overflow:auto;width:min(520px,90vw);box-sizing:border-box';
    panel.setAttribute('data-ctrl-scroll', '');
    const title = document.createElement('h3');
    title.className = 'menu-section-title';
    title.textContent = '🍯 Honeyfuzzle House';
    panel.append(title);
    const line = text => { const p = document.createElement('p'); p.textContent = text; panel.append(p); return p; };
    const button = (label, action, disabled = false) => {
      const b = document.createElement('button');
      b.textContent = label; b.className = 'settings-small-btn'; b.disabled = disabled;
      b.onclick = action; panel.append(b); return b;
    };
    const act = fn => () => { const result = fn(); deps.showToast(result.message, result.ok); open(entry); };

    const current = phase(entry);
    if (current === 'empty') {
      line('Empty. Place one Honeyfuzzle Queen here to establish a swarm, or use a Growth Tonic to speed colony formation.');
      renderPlacementPicker(panel, entry, act);
    } else if (current === 'queen') {
      const left = Math.max(0, Math.ceil(entry.house.queen.readyAt - window.FarmProduction.now()));
      line(`👑 A queen is establishing her colony. It forms in about ${left} day${left === 1 ? '' : 's'}.`);
      button(`Use Growth Tonic (${bagCount(tonicKey())} in bag)`, act(() => useTonic(entry)), bagCount(tonicKey()) < 1 || !deps.hasFarmPermission('livestock'));
    } else {
      const record = swarmRecord(entry);
      line(`${record?.name || 'A honeyfuzzle swarm'} lives here.`);
      line('Open the Farm tab\'s Livestock list to move it to your stable as a companion. Its house is empty again afterwards.');
    }
    const close = button('Close', () => modal.remove());
    close.setAttribute('data-ctrl-cancel', '');
    const debug = document.createElement('details'); // On-device diagnostics use the same disclosure pattern as other production buildings.
    const heading = document.createElement('summary');
    heading.textContent = 'House diagnostics';
    heading.setAttribute('tabindex', '0');
    const report = document.createElement('pre');
    report.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere';
    report.textContent = JSON.stringify({ mostRecentChange: 'Inventory portrait picker with explicit placement confirmation.', phase: current, queenCount: bagCount(QUEEN_ITEM), legacyEggCount: bagCount(LEGACY_EGG_ITEM), house: entry.house, rosterReadError }, null, 2);
    debug.append(heading, report);
    panel.append(debug);
    modal.append(panel);
    document.body.append(modal);
  }

  function forEachAudioSource(visitor) { // Gives the shared soundscape only the positions of actually occupied, rendered houses.
    if (typeof visitor !== 'function') return;
    for (const [id, visual] of visuals) {
      const position = visual.group?.position; // Farm models use world-tile units (unlike wilderness creature pixel coordinates).
      if (position && visual.group.visible !== false) visitor(String(id), position.x, position.z);
    }
  }

  window.HoneyfuzzleHouse = {
    KEY, KIND, QUEEN_ITEM, LEGACY_EGG_ITEM, registerQueenItem,
    init, ensure, phase, placementChoices, placeQueen, establish, useTonic, tick, open, syncVisual, removeVisual,
    placeEgg: placeQueen, hatch: establish, // Obsolete API aliases keep older integrations functional.
    visualCount: () => visuals.size,
    debugSnapshot: () => ({ occupiedVisuals: visuals.size, rosterReadError }), // Inspect degraded farm roster reads without opening mobile devtools.
    forEachAudioSource, // Used by HoneyfuzzleAudio's 350ms source scan; no extra per-frame renderer work.
  };
})();
