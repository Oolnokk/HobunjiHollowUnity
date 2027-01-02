// Physical burdens the farm save remembers: what they hold, and which map and tile they are on.
//
// An ordinary burden (js/shattercasks.js) lives only as long as its scene. One created here has a record in the farm
// save (world storage, key STORE_KEY) that outlives the model: the record is rebuilt into a real burden whenever its
// map is entered, however it got there. It can be carried, thrown, loaded on a wagon, or stolen and left at a bandit
// camp; it is never lost until its owner calls remove(). Trade barrels (js/trade-barrels.js) and delivery-quest cargo
// (js/burden-deliveries.js) are both built on it.
//
//   { id, kind, tag, label, data, where, at: { area, x, z }, camp?: { zoneId, key, session } }
//   where: 'ground' | 'carried' (carrySlot: 'hands' | 'back', carrierId) | 'wagon' | 'thief' | 'camp'
//
// `at` is always the last place on a map that keeps its shape between visits. A burden left in a den, mine or ruin
// (rebuilt on every visit) turns up again where it was last seen outside.
(() => {
  'use strict';
  if (window.PersistentBurdens) return;
  const STORE_KEY = '__persistentBurdens';
  const SESSION = Math.random().toString(36).slice(2);
  const TICK_S = 0.4, CARRIED_SAVE_S = 20;
  const UNSTABLE = /_(den|cave|mine|ruin|dev|tribal)_|town_mine|random_ruin|^map_dev|_lab$/;
  const kinds = new Map(); // kind -> { build(record) -> { group, data }, label(record), interaction(record) }
  const live = new Map();  // record id -> Burden
  const pending = new Set(); // Records whose model is being built.
  const held = new Set();    // Records a courier is bringing: saved where they will land, whatever the model is doing.
  const busy = id => pending.has(id) || held.has(id);
  let deps = null, records = [], worldId = null, clock = 0, saveClock = 0, dirty = false, lastArea = '';
  const debug = { latestChange: 'Fast travel leaves personal trade cargo at the last exterior position', travelDrops: 0, registryRepairs: 0, spawned: 0, relocated: 0, saves: 0, failedSaves: 0, lastError: null };

  const burdens = () => window.Shattercasks;
  const area = () => String(deps?.getArea?.() || '');
  const characterId = () => window.__hobunjiPlayerProfile?.characterId || null; // A shared farm's saved carry belongs to its character.
  const clone = value => JSON.parse(JSON.stringify(value));
  const isStable = id => !!id && !UNSTABLE.test(id);
  const get = id => records.find(record => record.id === id) || null;
  const liveFor = record => {
    const burden = live.get(record?.id);
    if (!burden) return null;
    if (burden.exploded) { live.delete(record.id); return null; }
    if (!(burden.group?.parent || burdens().isPlayerCarried(burden))) return null; // Keep the stale reference for reconcileRegistry to retire.
    return burden;
  };
  const recordOf = burden => (burden?.payloadId ? get(burden.payloadId) : null);

  // ── Saving ───────────────────────────────────────────────────────────
  function sync() { // Another world's burdens never follow the player into this one.
    const id = deps?.worldId?.() || null;
    if (!id || id === worldId) return !!id;
    if (worldId && dirty) flush();
    worldId = id; live.clear(); pending.clear(); held.clear(); dirty = false; lastArea = '';
    const saved = deps.loadStore()?.[STORE_KEY];
    records = Array.isArray(saved?.records) ? clone(saved.records).filter(r => r?.id && r.kind && r.at) : [];
    return true;
  }
  const withRecords = store => ({ ...store, [STORE_KEY]: { version: 1, records: clone(records) } });
  function flush() {
    if (!worldId || worldId !== deps?.worldId?.()) return false;
    if (deps.saveStore(withRecords(deps.loadStore() || {})) === false) { debug.failedSaves++; return false; }
    dirty = false; saveClock = 0; debug.saves++;
    return true;
  }
  // One save for a change to a burden together with the Pack and Farm Storage. `change(store)` edits the records and
  // the detached storage copy, and returns false to call it off. Everything it did to the records is undone if the save fails;
  // `undo` puts back what it did to the Pack.
  function transaction(change, undo = null) {
    if (!sync()) return false;
    const before = clone(records), store = deps.loadStore() || {};
    const next = clone(store);
    let ok = false;
    try { ok = change(next) !== false && deps.commitStore(withRecords(next), store) !== false; }
    catch (error) { debug.lastError = String(error); }
    if (ok) { dirty = false; return true; }
    records = before;
    undo?.();
    return false;
  }

  // ── Creating and rebuilding ──────────────────────────────────────────
  function registerKind(kind, definition) {
    kinds.set(kind, definition);
    burdens()?.registerBurdenFactory?.(kind, async options => {
      const record = get(options.payloadId);
      if (!record) return null; // Sold or delivered while its cargo slot was being restored.
      const built = await definition.build(record);
      return built && {
        ...built, displayName: definition.label(record), payloadId: record.id, travels: true,
        primaryInteraction: definition.interaction?.(record) || null,
        fallGroundY: at => deps.groundY(at.x, at.z),
        onCreated: burden => live.set(record.id, burden),
      };
    });
  }
  // `pendingModel`: the caller shows the burden arriving (a courier) and calls spawn() itself.
  function create({ kind, tag = null, label = '', data = {}, area: mapId, x, z }, { save = true, pendingModel = false } = {}) {
    if (!kinds.has(kind) || !sync()) return null;
    const record = { id: 'burden_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7), kind, tag, label, data, where: 'ground', at: { area: mapId, x, z } };
    records.push(record);
    if (save && !flush()) { records.pop(); return null; }
    if (pendingModel) held.add(record.id);
    return record;
  }
  async function spawn(record, place = {}) {
    if (!record || liveFor(record)) return liveFor(record);
    pending.add(record.id);
    const spawnWorld = worldId, spawnCharacter = characterId(); // Reject async restoration into a different save.
    try {
      const mapId = area(), origin = place.carrySlot ? deps.playerTile() : record.at;
      const placement = record.where; // An in-flight restore must not undo a fast-travel drop.
      const isCurrent = () => spawnWorld === deps.worldId() && spawnCharacter === characterId() && mapId === area()
        && get(record.id)?.where === placement && (!place.carrySlot || get(record.id)?.carrySlot === place.carrySlot || !get(record.id)?.carrySlot);
      const markedGround = record.dropped && placement === 'ground' && !place.carrySlot;
      // Reserve the validated tile before awaiting art so two travel drops never choose the same open tile.
      const excluded = markedGround ? records.filter(other => other !== record && other.dropped && other.where === 'ground' && other.at.area === mapId).map(other => other.at) : null;
      let spot = place.exact ? origin : markedGround ? deps.openSpot(origin.x, origin.z, 0, excluded) : deps.openSpot(origin.x, origin.z);
      if (markedGround && !spot) { // Terrain can regenerate while cargo is unattended; never spawn it embedded in solid ground.
        const nearby = deps.playerTile();
        spot = deps.openSpot(nearby.x, nearby.z, 0, excluded);
        if (!spot) return null; // Retain the saved marker and retry when safe ground becomes available.
      }
      spot ||= origin;
      if (markedGround && (record.at.x !== spot.x || record.at.z !== spot.z)) {
        record.at = { area: mapId, x: spot.x, z: spot.z };
        dirty = true; saveClock = Infinity;
      }
      const x = place.x ?? spot.x, z = place.z ?? spot.z;
      const burden = await burdens()?.createHangingBurden?.({
        id: record.id, kind: record.kind, payloadId: record.id, mapId, hanging: false,
        x, y: place.y ?? deps.groundY(x, z), z,
        isCurrent,
      });
      if (!burden) return null;
      if (!isCurrent()) {
        burdens().discardBurden(burden); live.delete(record.id); return null;
      }
      if (place.carrySlot && !burdens().restorePlayerCarry(burden, place.carrySlot)) {
        // A competing carry (or an area transition during loading) must never be overwritten.
        burdens().discardBurden(burden); live.delete(record.id); return null;
      }
      live.set(record.id, burden);
      debug.spawned++;
      return burden;
    } catch (error) { debug.lastError = String(error?.stack || error); return null; }
    finally { pending.delete(record.id); }
  }
  // The burden is finished with: sold, delivered or handed in. Inside a transaction pass `save: false, model: false`
  // and call discardModel(id) once it has gone through.
  function remove(id, { save = true, model = true } = {}) {
    const record = get(id), burden = liveFor(record);
    if (!record) return false;
    records = records.filter(other => other !== record);
    if (save && !flush()) dirty = true;
    if (!model) return true;
    if (burden) burdens().discardBurden(burden);
    live.delete(id);
    return true;
  }
  const discardModel = id => { const burden = live.get(id); live.delete(id); if (burden && !burden.exploded) burdens().discardBurden(burden); };
  // The name and buttons follow the contents.
  function refresh(record) {
    const burden = liveFor(record), kind = kinds.get(record?.kind);
    if (!burden || !kind) return;
    burden.displayNameOverride = kind.label(record);
    burden.primaryInteraction = kind.interaction?.(record) || null;
    burden.promptButtons = null; burden.primaryButtons = null; burden.toolSelectPromptButtons = null;
  }

  // ── Bandit camps ─────────────────────────────────────────────────────
  const campsIn = zoneId => window.BanditCamps?.campInstances?.get?.(zoneId) || [];
  const campCentre = camp => {
    const site = camp.instance?.site;
    return site ? { x: site.x + site.w / 2, z: site.y + site.h / 2 } : { x: camp.homeX / deps.TILE, z: camp.homeY / deps.TILE };
  };
  // A cave hideout keeps its loot inside; tent camps and fort yards are out in the open.
  const campInterior = camp => (camp.hideoutMapId && !window.RuinedForts?.isFortMapId?.(camp.hideoutMapId) ? camp.hideoutMapId : null);
  function nearestCamp(zoneId, x, z) {
    let best = null, range = Infinity;
    for (const camp of campsIn(zoneId)) {
      if (window.BanditCamps?.isCampCleared?.(camp)) continue;
      const at = campCentre(camp), d = Math.hypot(at.x - x, at.z - z);
      if (d < range) { best = camp; range = d; }
    }
    return best;
  }
  function assignCamp(record, camp, zoneId = camp?.zoneId) {
    record.where = 'camp';
    record.camp = { zoneId, key: camp?.instance?.id || null, session: SESSION };
    const inside = camp && campInterior(camp);
    if (camp) record.at = { area: inside || zoneId, ...campCentre(camp) };
    if (inside) record.camp.inside = true;
    dirty = true;
  }
  // Bandits have it now. `at` is where a thief actually put it down, if anyone saw.
  function leaveAtCamp(record, camp, at = null) {
    if (camp) {
      assignCamp(record, camp);
      if (at) { record.at = { area: at.area, x: at.x, z: at.z }; delete record.camp.inside; }
      kinds.get(record.kind)?.onCamp?.(record);
    } else moveToRandomCamp(record);
    flush();
  }
  // The wagon is being called or sent home with this aboard: it stays where the wagon stood (or where it was last
  // seen) and is marked on the map until the player has it again (BurdenDeliveries.mapMarkers).
  function dropped(id, at = null) {
    const record = sync() && get(id);
    if (!record) return false;
    record.where = 'ground'; record.dropped = true;
    delete record.carrySlot; delete record.carrierId;
    delete record.camp; delete record.sighting;
    if (at && isStable(at.area)) record.at = { area: at.area, x: at.x, z: at.z };
    if (!flush()) dirty = true;
    return true;
  }
  // Commit the loss of both personal slots before changing scenes or destroying their visual models.
  // A saved wagon slot takes precedence over a stale personal carry record, just as in reconcile().
  function dropTradeCargoForTravel() {
    const physical = [burdens()?.heldBurdenInfo?.(), burdens()?.backCarriedInfo?.()].filter(info => info?.kind === 'tradeBarrel');
    if (!deps || !sync()) return physical.length === 0; // A real carried load must not travel without its durable ledger.
    const wagonPayloads = savedWagonPayloads();
    const cargo = records.filter(record => {
      if (record.kind !== 'tradeBarrel' || wagonPayloads.has(record.id)) return false;
      if (record.carrierId && record.carrierId !== characterId()) return false;
      const burden = liveFor(record);
      return burden ? burdens().isPlayerCarried(burden) : record.where === 'carried';
    });
    if (physical.some(info => !cargo.some(record => record.id === info.payloadId))) {
      deps.showToast?.('Trade cargo is still being reconciled. Try travelling again shortly.', false);
      return false; // An untracked personal model may not be silently teleported or lost.
    }
    if (!cargo.length) return true;
    const exterior = deps.travelDropOrigin?.(); // Last overworld doorway or the current outdoor tile.
    const spots = []; // One planned ground position per cargo record, before mutating the ledger.
    for (const record of cargo) {
      const origin = exterior || (deps.isExteriorArea?.(record.at.area) ? record.at : null);
      if (!origin || !Number.isFinite(origin.x) || !Number.isFinite(origin.z)) {
        deps.showToast?.('Cannot find a safe exterior spot for your trade cargo.', false);
        return false;
      }
      const x = Math.floor(origin.x) + 0.5, z = Math.floor(origin.z) + 0.5;
      const occupied = spots.filter(spot => spot.area === origin.area);
      const spot = origin.area === area()
        ? deps.openSpot(x, z, 0, occupied)
        : { x: x + occupied.length, z }; // The destination map will validate the tile when restored.
      if (!spot) {
        deps.showToast?.('No open ground to leave your trade cargo.', false);
        return false;
      }
      spots.push({ area: origin.area, x: spot.x, z: spot.z });
    }
    if (!transaction(() => {
      cargo.forEach((record, i) => {
        record.where = 'ground'; record.dropped = true; record.at = spots[i];
        delete record.carrySlot; delete record.carrierId;
        delete record.camp; delete record.sighting;
      });
    })) {
      deps.showToast?.('Could not save your trade cargo. Travel cancelled.', false);
      return false;
    }
    for (const record of cargo) discardModel(record.id);
    debug.travelDrops += cargo.length;
    deps.showToast?.('Trade cargo left behind and marked on your map.', true);
    return true;
  }
  function moveToRandomCamp(record) {
    const all = deps.zoneIds().flatMap(campsIn).filter(camp => camp.instance?.id !== record.camp?.key);
    const pick = list => list[Math.floor(deps.random() * list.length)];
    if (all.length) assignCamp(record, pick(all));
    else assignCamp(record, null, pick(deps.zoneIds())); // No camp seen yet this session: settled when that zone is entered.
    debug.relocated++;
    saveClock = Infinity; // The news below is permanent, so the move it reports is saved at once.
    kinds.get(record.kind)?.onCamp?.(record);
  }
  // A stolen burden follows its bandits. When their camp is struck or reshaped, another gang somewhere has it.
  function settleCamps(zoneId) {
    if (!deps.zoneIds().includes(zoneId) || !campsIn(zoneId).length || window.BanditCamps?.isZonePreparing?.(zoneId)) return;
    for (const record of records) {
      if (record.where !== 'camp' || record.camp?.zoneId !== zoneId || liveFor(record)) continue;
      if (record.camp.key && campsIn(zoneId).some(camp => camp.instance?.id === record.camp.key)) continue;
      if (record.camp.key && record.camp.session === SESSION) { moveToRandomCamp(record); continue; } // Its camp is gone.
      const camp = record.camp.key ? nearestCamp(zoneId, record.at.x, record.at.z) : campsIn(zoneId)[Math.floor(deps.random() * campsIn(zoneId).length)];
      assignCamp(record, camp); // Same zone after a reload (camps get new ids), or first sight of the zone.
    }
  }

  // ── Following them around ────────────────────────────────────────────
  // Only the wagon's successfully committed cargo slots are authoritative; the ledger may be one sample behind.
  const savedWagonPayloads = () => new Set((deps.loadWagons?.() || []).flatMap(wagon => (wagon.cargo || []).map(slot => slot?.payloadId).filter(Boolean)));
  function track(record, burden) {
    const player = burdens().isPlayerCarried(burden), here = area();
    const carrySlot = player ? (burdens().backCarriedInfo()?.payloadId === record.id ? 'back' : 'hands') : null;
    const carrierId = player ? characterId() : null;
    if (player && record.where === 'carried' && record.carrierId && record.carrierId !== carrierId) return; // Never transfer a logged-out character's carry to a newly selected avatar.
    const onWagon = !player && burden.plinthAttached && burden.plinthSurfaceId === 'wagon-bed';
    const where = player ? 'carried' : onWagon ? 'wagon' : burden.enemyCarrier ? 'thief' : record.where === 'camp' ? 'camp' : 'ground';
    const spot = player ? deps.playerTile() : burden.group.getWorldPosition(scratch ||= new window.THREE.Vector3());
    const moved = isStable(burden.mapId) && (record.at.area !== burden.mapId || Math.hypot(record.at.x - spot.x, record.at.z - spot.z) > 0.6);
    const changedPlacement = where !== record.where; // Snap actual drop/transfer coordinates even within the movement tolerance.
    if (changedPlacement || (player && (record.carrySlot !== carrySlot || (record.carrierId || null) !== carrierId))) {
      record.where = where;
      if (player) { record.carrySlot = carrySlot; record.carrierId = carrierId; }
      else { delete record.carrySlot; delete record.carrierId; }
      if (where === 'carried' || where === 'wagon') { delete record.camp; delete record.dropped; delete record.sighting; } // Taken back.
      saveClock = Infinity; dirty = true;
    }
    const keepExterior = player && record.kind === 'tradeBarrel' && deps.isExteriorArea && !deps.isExteriorArea(here);
    if (keepExterior) { // Persist the exact outer doorway, even when entering before the next outdoor sample.
      const exterior = deps.travelDropOrigin?.();
      if (exterior && deps.isExteriorArea(exterior.area) && Number.isFinite(exterior.x) && Number.isFinite(exterior.z)
          && (record.at.area !== exterior.area || Math.hypot(record.at.x - exterior.x, record.at.z - exterior.z) > 0.6)) {
        record.at = { area: exterior.area, x: exterior.x, z: exterior.z };
        dirty = true;
      }
    }
    if (!keepExterior && (moved || changedPlacement) && isStable(burden.mapId) && (!burden.flying || changedPlacement) && burden.mapId === here) {
      record.at = { area: burden.mapId, x: spot.x, z: spot.z };
      if (where === 'ground') saveClock = Infinity;
      dirty = true;
    }
  }
  // Slot changes are infrequent, so save immediately rather than waiting for a frame or browser exit.
  function captureCarryChange(burden) {
    if (!burden?.payloadId || !deps || worldId !== deps.worldId() || busy(burden.payloadId)) return;
    const record = recordOf(burden);
    if (!record || liveFor(record) !== burden) return;
    track(record, burden);
    if (dirty && saveClock === Infinity) flush();
  }
  let scratch = null;
  // Scene/cycle eviction drops the physical registry, not the durable cargo. Never track an orphan as ground.
  function reconcileRegistry(mapId) {
    const api = burdens(), scene = deps.getScene?.();
    for (const record of records) {
      const burden = live.get(record.id);
      if (!burden || burden.exploded) continue;
      const registered = api.isRegisteredBurden(burden, burden.mapId === mapId ? scene : null);
      const player = api.isPlayerCarried(burden);
      if (player && record.where === 'carried' && record.carrierId && characterId() && record.carrierId !== characterId()) {
        discardModel(record.id); // A same-world character switch can leave the old physical slot on the local avatar.
        continue;
      }
      if (registered && (burden.group?.parent || player)) continue;
      if (player) {
        if (burden.mapId === mapId && api.rebindRegisteredBurden(burden)) debug.registryRepairs++;
        continue; // The real carry slot remains authoritative until the physical map migration runs.
      }
      // The wagon alone repairs its anchored cargo, or suspends it while preserving the saved slot.
      if (burden.plinthAttached && burden.plinthSurfaceId === 'wagon-bed' && burden.group?.parent) continue;
      discardModel(record.id);
      debug.registryRepairs++;
    }
  }
  function reconcile(mapId) {
    let wagonPayloads = null; // Read garage storage at most once, only when a missing model may need restoration.
    for (const record of records) {
      const burden = liveFor(record);
      if (burden) { // Left behind somewhere that will not look the same again: back to the last lasting place.
        if (burden.mapId !== mapId && !isStable(burden.mapId) && !burden.carried) discardModel(record.id);
        continue;
      }
      if (record.where === 'thief') { moveToRandomCamp(record); continue; } // Nobody saw where the thief went.
      if (busy(record.id)) continue;
      if (record.at.area !== mapId && record.where !== 'carried' && record.where !== 'wagon') continue;
      wagonPayloads ||= savedWagonPayloads();
      if (wagonPayloads.has(record.id)) {
        // An exit between committing the wagon load and saving the ledger must not spawn a second copy.
        if (record.where !== 'wagon') {
          record.where = 'wagon'; delete record.carrySlot; delete record.carrierId;
          delete record.camp; delete record.dropped; delete record.sighting;
          dirty = true; saveClock = Infinity;
        }
        continue;
      }
      if (record.where === 'carried') {
        if (record.carrierId && record.carrierId !== characterId()) continue; // Another character's load is not ours.
        const slot = record.carrySlot === 'hands' ? 'hands' : 'back'; // Legacy records did not remember the slot; prefer the back.
        const occupied = slot === 'back' ? burdens().backCarriedInfo() : burdens().heldBurdenInfo();
        if (!occupied) { void spawn(record, { carrySlot: slot }); continue; }
        if (occupied.payloadId === record.id) continue; // Already restored by its original owner.
        // A full slot leaves the saved item at its last stable location instead of replacing the current load.
        record.where = 'ground'; delete record.carrySlot; delete record.carrierId;
        dirty = true; saveClock = Infinity;
      }
      if (record.at.area !== mapId) continue;
      if (record.where === 'wagon') { record.where = 'ground'; dirty = true; saveClock = Infinity; }
      if (record.camp?.inside) {
        const spot = deps.farthestSpot();
        if (!spot) continue; // The room is still being laid out.
        record.at = { area: mapId, ...spot };
      }
      void spawn(record);
    }
  }
  function tick({ deltaMs }) {
    clock += deltaMs / 1000;
    if (clock < TICK_S || !deps?.ready?.()) return;
    const step = clock; clock = 0;
    if (!sync()) return;
    if (!records.length) { if (dirty) flush(); return; }
    const mapId = area();
    reconcileRegistry(mapId);
    settleCamps(mapId);
    reconcile(mapId);
    for (const record of records) { const burden = liveFor(record); if (burden && !busy(record.id)) track(record, burden); }
    lastArea = mapId;
    if (dirty && (saveClock += step) >= CARRIED_SAVE_S) flush();
  }

  function init(injected) {
    deps = { random: Math.random, ...injected };
    window.RuntimeFrameScheduler?.register?.('persistent-burdens', tick, { phase: 'pre-render', owner: 'PersistentBurdens', description: 'Keeps saved burdens (trade barrels, delivery cargo) in step with their models, wagons and camps.' });
    window.addEventListener?.('pagehide', () => {
      // Catch a pickup, stow, retrieval or drop made since the previous 400ms sample.
      if (!worldId || worldId !== deps.worldId()) return;
      if (deps.ready?.()) for (const record of records) {
        const burden = liveFor(record);
        if (burden && !busy(record.id) && (burdens().isPlayerCarried(burden) || burdens().isRegisteredBurden(burden))) track(record, burden);
      }
      if (dirty) flush();
    });
  }

  const debugSnapshot = () => ({ ...debug, world: worldId, area: lastArea, dirty, records: clone(records), live: [...live.keys()], pending: [...pending], held: [...held] });
  window.PersistentBurdens = Object.freeze({
    STORE_KEY, init, registerKind, create, spawn, remove, discardModel, refresh, get, transaction, flush, tick, captureCarryChange,
    list: () => records.slice(), live: liveFor, recordOf, nearestCamp, campCentre, campInterior, leaveAtCamp, dropped, dropTradeCargoForTravel, debugSnapshot,
    hold: id => held.add(id), unhold: id => held.delete(id),
    markDirty: () => { dirty = true; },
  });
  window.DevCompanion?.registerStateProvider?.('persistentBurdens', debugSnapshot);
})();
