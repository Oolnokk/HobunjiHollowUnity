// Owned wagons: ordering, draft animal, wood finishes and painted patterns. Wagons belong to the world (saved through
// WorldMetaStore), not to a character. The driving itself is js/vehicles/wagon-prototype.js; the menus are
// js/vehicles/wagon-ui.js. A wagon record:
//   { id, name, livestockId, finish: { <part>: dyeId }, paint: { <part>: paintRecord }, overpass: { <side>: paintRecord }, cargo: [ burdenSnapshot | null ] }
// where paintRecord = { patternId, pattern, dyeId }.
(() => {
  'use strict';
  let deps = null;

  // Parts the player can finish separately, and the chassis faces an overpass can go on.
  const PARTS = [
    { id: 'sides', label: 'Sides' },
    { id: 'bed', label: 'Bed' },
    { id: 'hull', label: 'Hull' },
    { id: 'wheels', label: 'Wheels' },
    { id: 'hitch', label: 'Hitch and hinge' },
    { id: 'shafts', label: 'Shafts' },
  ];
  const SIDES = [
    { id: 'front', label: 'Front' },
    { id: 'back', label: 'Back' },
    { id: 'left', label: 'Left side' },
    { id: 'right', label: 'Right side' },
  ];

  const def = () => window.VehicleDefs.wagon;
  // The chassis used to be one part; its saved finish and paint carry over to the three it became.
  function migrate(wagon) {
    for (const field of ['finish', 'paint']) {
      const old = wagon?.[field]?.chassis;
      if (!old) continue;
      for (const part of ['sides', 'bed', 'hull']) wagon[field][part] ??= structuredClone(old);
      delete wagon[field].chassis;
    }
    return wagon;
  }
  const list = () => deps.loadWagons().map(migrate);
  const get = id => list().find(wagon => wagon.id === id) || null;
  // Update only cargo on the latest garage records; a paint or animal edit
  // must never overwrite a cargo snapshot (or vice versa).
  function saveCargo(worldId, id, cargo, source = null) {
    return window.WorldMetaStore.saveWagonCargo(worldId, id, cargo, source);
  }
  const fail = message => ({ ok: false, message });
  const refuse = doing => fail(window.CoopWorld?.isGuest() ? 'Only the host can order or change wagons while you play together.' : `Only the farm's owner (or a granted farmhand) can ${doing}.`);

  // ── Ordering ─────────────────────────────────────────────────────
  const woodHeld = () => (Number(deps.inventory.pineLog) || 0) + (Number(deps.inventory.shadewoodLog) || 0);
  function ingredients() {
    return Object.entries(def().cost).map(([key, amount]) => ({
      key, amount,
      have: key === 'wood' ? woodHeld() : Number(deps.inventory[key]) || 0,
      label: key === 'gold' ? 'ganang' : key === 'wood' ? 'Wood (Pine/Shadewood Log)' : deps.itemLabel(key),
    }));
  }
  function spend(key, amount) {
    if (key === 'wood') {
      for (const log of ['pineLog', 'shadewoodLog']) {
        const take = Math.min(Number(deps.inventory[log]) || 0, amount);
        if (take > 0) { deps.inventory[log] -= take; deps.clampInventoryStack(log); amount -= take; }
      }
      return;
    }
    deps.inventory[key] -= amount;
    if (key !== 'gold') deps.clampInventoryStack(key);
  }
  function buy() {
    if (!deps.canManage()) return refuse('order a wagon');
    const wagons = list();
    if (wagons.length >= def().maxOwned) return fail(`The farm has room for ${def().maxOwned} wagons.`);
    const rows = ingredients();
    const missing = rows.find(row => row.have < row.amount);
    if (missing) return fail(`Not enough ${missing.label}: need ${missing.amount}.`);
    let number = 1;
    while (wagons.some(wagon => wagon.name === `Wagon ${number}`)) number++;
    wagons.push({ id: 'wagon_' + Math.random().toString(36).slice(2, 10), name: `Wagon ${number}`, livestockId: null, finish: {}, paint: {}, overpass: {} });
    if (!deps.saveWagons(wagons)) return fail('The order could not be saved.'); // Nothing is spent unless the wagon exists.
    for (const row of rows) spend(row.key, row.amount);
    deps.buildInventoryGrid();
    deps.saveMemberWorldData();
    return { ok: true, message: `Wagon ${number} is built. Give it an animal in Farm → Wagons.` };
  }

  // ── Editing ──────────────────────────────────────────────────────
  function edit(id, change) {
    if (!deps.canManage()) return refuse('change wagons');
    const wagons = list();
    const wagon = wagons.find(entry => entry.id === id);
    if (!wagon) return fail('That wagon is gone.');
    const refused = change(wagon, wagons);
    if (refused) return refused;
    if (!deps.saveWagons(wagons)) return fail('The change could not be saved.');
    window.WagonPrototype?.refresh(wagon); // Repaints or re-harnesses it if it is out.
    return { ok: true, wagon };
  }

  function rename(id, name) {
    const clean = String(name || '').trim().slice(0, 24);
    return clean ? edit(id, wagon => { wagon.name = clean; }) : fail('A wagon needs a name.');
  }

  // Any adult, Large, mountable livestock can stand between the shafts, whatever its species.
  const candidates = () => deps.loadLivestock().filter(animal => !window.LivestockNursery?.isBaby?.(animal) && deps.isMountable(animal));
  const draftOf = animal => window.VehicleDefs.draftFor(animal.kind, deps.creatureLabel(animal.kind));
  const animalFor = wagon => (wagon?.livestockId && candidates().find(animal => animal.id === wagon.livestockId)) || null;

  function assign(id, livestockId) {
    const displaced = []; // Refresh displaced wagons only after the garage write succeeds.
    const result = edit(id, (wagon, wagons) => {
      if (livestockId && !candidates().some(animal => animal.id === livestockId)) return fail('That animal cannot pull a wagon.');
      for (const other of wagons) {
        if (other !== wagon && livestockId && other.livestockId === livestockId) { // One animal, one wagon.
          other.livestockId = null;
          displaced.push(other);
        }
      }
      wagon.livestockId = livestockId || null;
    });
    if (result.ok) displaced.forEach(other => window.WagonPrototype?.refresh(other));
    return result;
  }

  const owns = dyeId => !!window.DyeSystem?.owns?.(dyeId);
  const dye = dyeId => (dyeId && window.DyeSystem?.getById?.(dyeId)) || null;

  // A varnish or a paint dye from the player's collection; null returns the part to bare timber.
  function setFinish(id, part, dyeId) {
    if (dyeId && !owns(dyeId)) return fail("You haven't unlocked that shade.");
    return edit(id, wagon => {
      wagon.finish ||= {};
      if (dyeId) wagon.finish[part] = dyeId;
      else delete wagon.finish[part];
    });
  }

  function patternSnapshot(patternId) {
    // The motif travels with the wagon, so players without it in their own collection still see it.
    const pattern = window.PatternLibrary?.getById?.(patternId);
    return pattern && window.PatternLibrary?.getSaved?.(patternId) ? { ...pattern } : null;
  }
  // field: 'paint' (keyed by part) or 'overpass' (keyed by chassis side). choice: { patternId, dyeId, size, pattern }
  // or null. Anything left out keeps what is already there; dyeId: null goes back to dark ink, pattern: null to the
  // library's own framing. `pattern` is a reframed or newly drawn motif, `size` a multiple of the part's usual tile.
  function applyDecal(wagon, field, key, choice) {
    wagon[field] ||= {};
    if (!choice?.patternId) { delete wagon[field][key]; return; }
    const previous = wagon[field][key];
    const kept = previous?.patternId === choice.patternId && choice.pattern !== null ? previous.pattern : patternSnapshot(choice.patternId);
    const size = choice.size !== undefined ? choice.size : previous?.size;
    wagon[field][key] = {
      patternId: choice.patternId, pattern: choice.pattern || kept,
      dyeId: choice.dyeId !== undefined ? choice.dyeId || null : previous?.dyeId || null,
      ...(size && size !== 1 ? { size } : {}),
    };
  }
  const setDecal = (id, field, key, choice) => edit(id, wagon => applyDecal(wagon, field, key, choice));

  // Make a saved livery the wagon's current livery (workshop Apply). The
  // reins menu's temporary livery never comes through here.
  function applyLivery(id, livery) {
    if (!livery) return fail('That livery is gone.');
    const snapshot = window.WagonLiveries.snapshotOf(livery);
    return edit(id, wagon => { for (const field of window.WagonLiveries.FIELDS) wagon[field] = structuredClone(snapshot[field]); });
  }

  // A copy of the wagon with a not-yet-bought change on it, for the workshop's live preview. Nothing is saved.
  function preview(record, change) {
    const copy = structuredClone(record);
    if (change?.field === 'finish') {
      copy.finish ||= {};
      if (change.dyeId) copy.finish[change.key] = change.dyeId;
      else delete copy.finish[change.key];
    } else if (change?.field === 'paint' || change?.field === 'overpass') applyDecal(copy, change.field, change.key, change.choice);
    else if (change?.livery) return window.WagonLiveries.applyToRecord(copy, window.WagonLiveries.snapshotOf(change.livery));
    return copy;
  }

  // ── Summoning ────────────────────────────────────────────────────
  // Calling the wagon moves the farm's one portable base, so it takes the owner or a farmhand granted the wagon.
  // Driving a wagon that is already out, and travelling to it, are open to everyone.
  function summon(id) {
    if (!deps.canSummon()) { deps.showToast("Only the farm's owner or a permitted farmhand can call the wagon.", false); return false; }
    const wagon = get(id);
    if (!wagon) return false;
    const animal = animalFor(wagon);
    if (!animal) { deps.showToast(`${wagon.name} needs an animal. Assign one in Farm → Wagons.`, false); return false; }
    return !!window.WagonPrototype?.summon(wagon, animal);
  }

  // True while this farm animal is out pulling a wagon, so the farm does not show it twice.
  const isHitched = livestockId => !!livestockId && window.WagonPrototype?.hitchedLivestockId === livestockId;

  // ── Upgrades + health (js/vehicles/wagon-upgrades.js owns the rules) ──
  const upgrades = () => window.WagonUpgrades;
  function knownBlueprints() {
    const worldId = window.__hobunjiPlayerProfile?.worldId; // Always read the active farm's canonical ledger.
    const ids = window.WorldMetaStore?.readField?.(worldId, 'wagonBlueprints');
    return new Set(Array.isArray(ids) ? ids.filter(id => Object.hasOwn(upgrades()?.BY_ID || {}, id)) : []);
  }
  function canLearnBlueprint() {
    // Co-op guests have a replica, not the authoritative farm save. Never spend a copy on that replica.
    return !!deps && !!window.__hobunjiPlayerProfile?.worldId && !window.CoopWorld?.isGuest?.();
  }
  function readBlueprint(key, { refresh = true } = {}) {
    const entry = upgrades()?.blueprintForItem(key); // Validated exact catalog item.
    if (!entry) return fail('Unknown wagon blueprint.');
    if (!canLearnBlueprint()) return fail('Only the host can read wagon blueprints during live co-op.');
    if (knownBlueprints().has(entry.id)) return fail('This farm already knows that blueprint.');
    const count = Number(deps.inventory[key]); // Original count is restored if the atomic member/world save fails.
    if (!Number.isSafeInteger(count) || count < 1) return fail('You do not carry that blueprint.');
    deps.inventory[key] = count - 1;
    deps.clampInventoryStack?.(key);
    const committed = deps.saveMemberWorldData?.(false, false, null, world => {
      const current = Array.isArray(world?.wagonBlueprints) ? world.wagonBlueprints : [];
      if (!world || current.includes(entry.id)) throw new Error('Farm blueprint knowledge changed before saving.');
      world.wagonBlueprints = [...current, entry.id];
    });
    if (committed !== true) {
      deps.inventory[key] = count;
      return fail('The blueprint could not be saved. Your copy was kept.');
    }
    if (refresh) deps.buildInventoryGrid?.();
    return { ok: true, message: `${entry.label} blueprint learned for this farm!` };
  }
  function learnBlueprint(id) { return readBlueprint(upgrades()?.blueprintKey(id)).ok; }
  // Chest loot prefers unknown/unowned blueprints; physical duplicates remain tradable.
  function rollBlueprintItem(tier, random) {
    const entry = upgrades()?.rollBlueprint(tier, knownBlueprints(), deps?.inventory || {}, random);
    return entry ? { [upgrades().blueprintKey(entry.id)]: 1 } : null;
  }
  function rollJumpBlueprintItem(buriedTier, random) {
    const entry = upgrades()?.rollJumpBlueprint(buriedTier, knownBlueprints(), deps?.inventory || {}, random);
    return entry ? { [upgrades().blueprintKey(entry.id)]: 1 } : null;
  }
  function applyUpgrade(id, upgradeId) {
    const entry = upgrades()?.BY_ID[upgradeId];
    if (!entry) return fail('Unknown upgrade.');
    if (!knownBlueprints().has(upgradeId)) return fail(`You haven't learned the ${entry.label} blueprint.`);
    const record = get(id);
    if (!record) return fail('That wagon is gone.');
    if (upgrades().appliedIds(record).includes(upgradeId)) return fail('Already installed.');
    const cost = upgrades().costFor(upgradeId, record);
    for (const [key, amount] of Object.entries(cost)) {
      if ((Number(deps.inventory[key]) || 0) < amount) return fail(`Not enough ${key === 'gold' ? 'ganang' : deps.itemLabel(key)}: need ${amount}.`);
    }
    const result = edit(id, wagon => { wagon.upgrades = [...upgrades().appliedIds(wagon), upgradeId]; });
    if (!result.ok) return result; // Nothing spent unless the upgrade is on the wagon.
    for (const [key, amount] of Object.entries(cost)) spend(key, amount);
    deps.buildInventoryGrid(); deps.saveMemberWorldData();
    return { ok: true, message: `${entry.label} installed.` };
  }
  // Blast health/repair: world-record state anyone driving/repairing may change (a guest's
  // repair progress is permanent), so no canManage gate and no model rebuild — the live
  // rig updates its own wheels/stats. Returns false when the write did not persist.
  function setHealth(id, fields) {
    const wagons = list();
    const wagon = wagons.find(entry => entry.id === id);
    if (!wagon) return fail('That wagon is gone.');
    Object.assign(wagon, fields);
    if (!deps.saveWagons(wagons)) return fail('The change could not be saved.');
    window.CoopWagons?.noteHealth(id, fields);
    return { ok: true, wagon };
  }
  function init(injected) { deps = injected; }

  window.WagonGarage = {
    init, PARTS, SIDES, list, get, saveCargo, buy, ingredients, rename, assign, candidates, animalFor, draftOf,
    setFinish, setDecal, applyLivery, preview, dye, summon, isHitched,
    canSummon: () => !!deps?.canSummon(), knownBlueprints, canLearnBlueprint, readBlueprint, learnBlueprint, rollBlueprintItem, rollJumpBlueprintItem, applyUpgrade, setHealth,
    canManage: () => !!deps?.canManage(),
  };
})();
