// CoopWorld: the shared world of a co-op session (stage 4, see "Two-window co-op" in MULTIPLAYER.md).
//
//   Farm soil and crops   the host's grid is the farm. A guest's tool use is sent to the host, which checks it against the
//                         tile and the farmhand grant, then sends the result to everyone. Growth, rain and family chores
//                         happen on the host only; whatever a guest's own simulation does to the grid is put back.
//   Farm storage          both sides send what they added or took, never the whole box, so two people can use it at once.
//   World records         crafting mastery, museum collection, map discoveries and key items, the same way.
//   Furniture, buildings  the host's, with the animals: js/coop-farm-objects.js.
//   Wilderness ground     felled trees, mined rocks, cut plants and digging, as single edits.
//   Townspeople           every window runs the same schedules; whoever runs an area (the host, else the guest there with
//                         the lowest id) says where its people are and the others are nudged to match.
//   Weather, farm grant   the host's.
//   The guest's farmer    sent to the host, which writes it into the real save.
//
// NOT shared, on purpose: anything lootable. Corpses, chests, dig spots, berries and herbs are each farmer's own, in the
// save as well. Also per farmer: the shipping box, supply orders and progress
// inside ruins with their chests (kept in member.coopPrivate).
//
// Messages are `world` messages (js/coop-session.js) whose `k` starts with "w:".
(() => {
  'use strict';

  const SCAN_MS = 250, WATER_MS = 2000, RESTORE_MS = 1000, SHARED_MS = 500, SLOW_MS = 2000;
  const NPC_MS = 100, NPC_ROSTER_MS = 1000, NPC_MOVED_MS = 4000, NPC_SNAP_TILES = 4, NPC_PULL = 8, TALK_MS = 1000, TALK_LOCK_MS = 2500;
  const GUEST_SAVE_MS = 10000, HOST_WRITE_MS = 30000, JOIN_RETRY_MS = 2000;
  const MAX_HELD_EDITS = 5000;
  const MAX_LIST = 20000, MAX_SAVE = 1500000, ONLINE_SAVE_MS = 60000, HOME_SAVE_MS = 3000;
  const GUEST_MAY = new Set(['plant', 'harvest', 'storage', 'alterSoil', 'ownHome', 'stations', 'livestock']); // ownHome: furnishing their own cabin. stations: processing stations, farmhands only. livestock: js/coop-farm-animals.js. Everything else on the farm would only change the guest's copy.
  const HOST_MEMBER_FIELDS = ['residence', 'visiting', 'departure']; // The world's side of a membership: a guest's copy never replaces it.

  let deps = null;                // See init() in game.js.
  let link = null;                // creatureLink in js/coop-session.js.
  let synced = false, askedAt = -Infinity, everSynced = false;
  let shadow = new Map();         // "c,r" -> the last tile record both sides agreed on
  let pending = new Map();        // Guest: "c,r" -> number of the edit the host has not answered yet
  let editNum = 0, ack = new Map(), echo = new Set(); // Host: last edit taken from each guest, and tiles to send back whatever they hold.
  let scanAt = -Infinity, waterAt = -Infinity, restoreAt = -Infinity, sharedAt = -Infinity, slowAt = -Infinity;
  let sharedShadow = {}, sharedRevision;
  let zoneLog = new Map();        // zone -> Map("c,r" -> cut-plant edit); the only zone edit the save does not already hold
  let zoneGrids = new WeakSet();  // Zone grids that already have those.
  let lastCycle = null, heldEdits = []; // Tothal cycle the wilderness was last checked for; edits that came while its maps were being replaced.
  let npcAt = -Infinity, npcRosterAt = -Infinity, talkAt = -Infinity, frameAt = 0;
  let npcSeen = new Map();        // npc id -> { area, x, z, at, by, wrongSince }
  const talkLocks = new Map();    // npc id -> lock
  let lastWeather = '', lastGrants = new Map(), lastDay = null;
  let guestSaveAt = -Infinity, forcedAt = -Infinity, sentSave = '', saveState = 'none';
  let guestSaves = new Map(), writeAt = -Infinity;
  const stats = { tilesSent: 0, tilesTaken: 0, refused: 0, restored: 0, shared: 0, zone: 0, npcMoves: 0, npcTransfers: 0, saves: 0, writes: 0 };

  const now = () => performance.now();
  const finite = value => typeof value === 'number' && Number.isFinite(value);
  const key = (c, r) => c + ',' + r;
  const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  const isGuest = () => !!window.HobunjiCoopGuest;
  const isHost = () => !!link && link.isHost;
  const open = () => !!deps && !!link && (isHost() ? hasPeers() : synced);
  const hasPeers = () => !link.peers().next().done;
  const worldId = () => window.__hobunjiPlayerProfile?.worldId ?? null;
  const ownCharacter = () => window.__hobunjiPlayerProfile?.characterId ?? null;
  const farmObjects = () => window.CoopFarmObjects;
  const field = name => window.WorldMetaStore?.readField?.(worldId(), name);

  // ── Farm tiles ────────────────────────────────────────────────────────
  // [col, row, type, depth, crop, age, ready, fertilized, dew pile, water, stress]
  const T = Object.freeze({ TYPE: 2, DEPTH: 3, CROP: 4, AGE: 5, READY: 6, FERT: 7, DEW: 8, WATER: 9, STRESS: 10 });
  const record = (tile, c, r) => [c, r, tile.type, Number(tile.depth) || 0, tile.crop || '', Number(tile.cropAge) || 0, !!tile.cropReady, !!tile.fertilized, tile.dewPile || '', Number(tile.water) || 0, tile.stress || ''];
  const sameTile = (tile, rec) => tile.type === rec[T.TYPE] && Math.abs((Number(tile.depth) || 0) - rec[T.DEPTH]) < 0.1 && (tile.crop || '') === rec[T.CROP]
    && Math.abs((Number(tile.cropAge) || 0) - rec[T.AGE]) < 1e-6 && !!tile.cropReady === rec[T.READY] && !!tile.fertilized === rec[T.FERT] && (tile.dewPile || '') === rec[T.DEW];
  const validTile = rec => Array.isArray(rec) && Number.isInteger(rec[0]) && Number.isInteger(rec[1]) && Object.values(deps.TileType).includes(rec[T.TYPE])
    && [T.DEPTH, T.AGE, T.WATER].every(i => finite(rec[i])) && [T.CROP, T.DEW, T.STRESS].every(i => typeof rec[i] === 'string' && rec[i].length < 200);

  function eachTile(visit) {
    const grid = deps.getGrid(), { minCol = 0, cols, rows } = window.FarmExpansion?.bounds || { cols: deps.COLS, rows: deps.ROWS };
    for (let r = 0; r < rows; r++) for (let c = minCol; c < cols; c++) { const tile = grid[r]?.[c]; if (tile) visit(tile, c, r); }
  }

  function writeTile(tile, rec) {
    const look = tile.type !== rec[T.TYPE] || Math.abs((Number(tile.depth) || 0) - rec[T.DEPTH]) > 0.01 || (tile.crop || '') !== rec[T.CROP]
      || (Number(tile.cropAge) || 0) !== rec[T.AGE] || !!tile.cropReady !== rec[T.READY] || (tile.dewPile || '') !== rec[T.DEW];
    const shape = tile.type !== rec[T.TYPE];
    if (rec[T.CROP]) window.CropVarieties?.ensure?.(rec[T.CROP]);
    tile.type = rec[T.TYPE]; tile.depth = rec[T.DEPTH]; tile.crop = rec[T.CROP] || deps.CropType.NONE; tile.cropAge = rec[T.AGE]; tile.cropReady = rec[T.READY];
    tile.fertilized = rec[T.FERT]; tile.water = rec[T.WATER]; tile.stress = rec[T.STRESS];
    if ((tile.dewPile || '') !== rec[T.DEW]) { tile.dewPile = rec[T.DEW] || null; if (!tile.dewPile) window.DewVats?.removeMesh?.(rec[0], rec[1]); }
    if (look) deps.markTileDirty(rec[0], rec[1]);
    return shape;
  }

  // Host: everything that changed since the last look, whoever changed it (tools, rain, growth, family, editor).
  function scanFarm(at) {
    const water = at - waterAt >= WATER_MS, list = [], maxWater = deps.MAX_WATER || 1;
    if (water) waterAt = at;
    eachTile((tile, c, r) => {
      const k = key(c, r), rec = shadow.get(k);
      if (rec && !echo.has(k) && sameTile(tile, rec)) {
        const wet = Number(tile.water) || 0;
        if (!water || (Math.abs(wet - rec[T.WATER]) < maxWater * 0.05 && (wet > 0) === (rec[T.WATER] > 0))) return;
      }
      const next = record(tile, c, r);
      shadow.set(k, next); list.push(next);
    });
    echo.clear();
    if (!list.length) return;
    stats.tilesSent += list.length;
    link.send({ k: 'w:tiles', list, ack: Array.from(ack) });
  }

  // Called where the player's own tool, seed or harvest changed a farm tile.
  function noteFarmEdit(col, row) {
    if (!isGuest() || !synced) return;
    const tile = deps.getGrid()[row]?.[col], was = shadow.get(key(col, row));
    if (!tile || !was || sameTile(tile, was)) return;
    const n = ++editNum;
    const rec = record(tile, col, row);
    pending.set(key(col, row), n);
    shadow.set(key(col, row), rec); // The next edit of this tile builds on this one.
    stats.tilesSent++;
    link.send({ k: 'w:edit', n, tile: rec, was: [was[T.TYPE], was[T.CROP], was[T.READY]] }, link.hostId);
  }

  const grantOf = characterId => (field('farmhands') || []).find(grant => grant?.characterId === characterId) || null;

  function onGuestEdit(author, message) { // Host.
    const rec = message.tile;
    if (!finite(message.n) || !validTile(rec)) { stats.refused++; return; }
    const k = key(rec[0], rec[1]), tile = deps.getGrid()[rec[1]]?.[rec[0]];
    ack.set(author, message.n);
    if (!tile) return;
    echo.add(k); // Taken or not, the sender hears what the tile really holds.
    const may = grantOf(link.profileOf(author)?.characterId)?.permissions || {}, was = message.was || [];
    const soil = rec[T.TYPE] !== tile.type || Math.abs(rec[T.DEPTH] - (Number(tile.depth) || 0)) > 0.01 || rec[T.DEW] !== (tile.dewPile || '');
    const allowed = soil ? may.alterFarm : rec[T.CROP] && !tile.crop ? may.plant : !rec[T.CROP] && tile.crop ? may.harvest || may.alterFarm : may.plant;
    if (!allowed || was[0] !== tile.type || was[1] !== (tile.crop || '') || was[2] !== !!tile.cropReady) { stats.refused++; return; } // Somebody was faster.
    rec[T.WATER] = soil ? 0 : Number(tile.water) || 0;
    if (rec[T.CROP] && rec[T.CROP] === tile.crop) { rec[T.AGE] = Number(tile.cropAge) || 0; rec[T.READY] = !!tile.cropReady; }
    stats.tilesTaken++;
    if (writeTile(tile, rec)) window.WaterSystem?.recomputeWater?.(false);
    deps.scheduleSave(true);
  }

  function onTiles(message) { // Guest.
    if (!Array.isArray(message.list) || message.list.length > MAX_LIST) return;
    const answered = (message.ack || []).find(entry => entry[0] === link.selfId)?.[1] ?? 0, grid = deps.getGrid();
    let shape = false;
    for (const rec of message.list) {
      if (!validTile(rec)) continue;
      const k = key(rec[0], rec[1]), tile = grid[rec[1]]?.[rec[0]];
      if (!tile) continue;
      shadow.set(k, rec);
      if (pending.has(k)) { if (pending.get(k) > answered) continue; pending.delete(k); } // Our newer edit is still on its way.
      shape = writeTile(tile, rec) || shape;
    }
    if (shape) window.WaterSystem?.recomputeWater?.(false);
  }

  function restoreFarm() { // Guest: undo what this window's own simulation did to the farm.
    eachTile((tile, c, r) => {
      const k = key(c, r), rec = shadow.get(k);
      if (!rec || pending.has(k) || sameTile(tile, rec)) return;
      stats.restored++; writeTile(tile, rec);
    });
  }

  // ── Farm storage and other records of the world ───────────────────────
  // true: numbers are counts, so what each side added is summed. Otherwise the newest value wins.
  const SHARED_FIELDS = Object.freeze({ storage: true, craftingMastery: true, artifactCollection: false, discoveredLocales: false, keyItems: false, wagonBlueprints: false });
  const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const readShared = name => (name === 'storage' ? deps.loadStorage() : field(name)) ?? undefined;
  function saveShared(name, value) {
    if (name === 'storage') return deps.saveStorage(value || {});
    if (name === 'artifactCollection' && Array.isArray(value?.donated)) return window.WorldMetaStore?.saveArtifactCollection?.(worldId(), value);
    return window.WorldMetaStore?.saveField?.(worldId(), name, value);
  }
  // A change as {d: added}, {o: {key: change}}, {v: new value} or {x: 1} (gone). A missing count and 0 are the same.
  function diff(a, b, counts) {
    if (counts && (finite(a) || a === undefined) && (finite(b) || b === undefined)) { const d = (b || 0) - (a || 0); return d ? { d } : null; }
    if (isMap(a) && isMap(b)) {
      let out = null;
      for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) { const change = diff(a[k], b[k], counts); if (change) (out ||= {})[k] = change; }
      return out && { o: out };
    }
    if (b === undefined) return a === undefined ? null : { x: 1 };
    return JSON.stringify(a) === JSON.stringify(b) ? null : { v: b };
  }
  function patch(value, change) { // Returns undefined when nothing is left.
    if (finite(change?.d)) return Math.max(0, (Number(value) || 0) + change.d) || undefined;
    if (isMap(change?.o)) {
      const out = isMap(value) ? value : {};
      for (const k of Object.keys(change.o)) { if (k === '__proto__') continue; const next = patch(out[k], change.o[k]); if (next === undefined) delete out[k]; else out[k] = next; }
      return out;
    }
    return change?.x ? undefined : clone(change?.v);
  }
  const metaRevision = () => window.HobunjiStorageQuota?.getSaveMetaRevision?.();
  const readAllShared = () => Object.fromEntries(Object.keys(SHARED_FIELDS).map(name => [name, clone(readShared(name))]));

  function pollShared(force) {
    const revision = metaRevision();
    if (!force && revision !== undefined && revision === sharedRevision) return;
    sharedRevision = revision;
    for (const name of Object.keys(SHARED_FIELDS)) {
      if (name === 'wagonBlueprints' && !isHost()) continue; // Only the authoritative farm publishes learned wagon upgrades.
      const value = readShared(name), change = diff(sharedShadow[name], value, SHARED_FIELDS[name]);
      if (!change) continue;
      sharedShadow[name] = clone(value); stats.shared++;
      link.send({ k: 'w:shared', name, change });
    }
  }
  function onShared(author, { name, change }) {
    if (!Object.hasOwn(SHARED_FIELDS, name) || !isMap(change)) return;
    if (name === 'wagonBlueprints' && (isHost() || author !== link.hostId)) return; // Never accept a guest replica as farm knowledge.
    pollShared(true); // Ours first.
    if (isHost() && name === 'storage') { // Anyone may add; only a farmhand with the grant may take.
      const taking = !isMap(change.o) || Object.entries(change.o).some(([k, one]) => !k.startsWith('__') && !(one?.d > 0));
      if (taking && !grantOf(link.profileOf(author)?.characterId)?.permissions?.storage) {
        stats.refused++;
        for (const id of link.peers()) link.send({ k: 'w:sharedAll', values: sharedShadow }, id);
        return false;
      }
    }
    setShared(name, patch(readShared(name), change));
  }
  function setShared(name, value) {
    if (diff(readShared(name), value, SHARED_FIELDS[name])) {
      if (saveShared(name, value) === false) deps.debugLog?.(`Co-op: ${name} could not be saved.`, 'error');
      else if (name === 'wagonBlueprints') {
        window.InventoryUI?.refreshPackClothing?.(); // Reconcile blue lesson indicators on a guest's Pack.
        window.InventoryHeldOverride?.refreshInventoryUseButton?.();
      }
    }
    sharedShadow[name] = clone(readShared(name)); sharedRevision = metaRevision(); stats.shared++;
  }
  function setAllShared(values) { if (isMap(values)) for (const name of Object.keys(SHARED_FIELDS)) setShared(name, values[name]); }

  // Opened ruin chests are saved with the world. A guest keeps their own, in the tombs the host's world has.
  function ownRuins(hostRuins, own) {
    if (!isMap(hostRuins)) return own || null;
    const sameCycle = own?.cycle === hostRuins.cycle, authored = {};
    for (const [theme, tomb] of Object.entries(hostRuins.authored || {})) {
      const { progress, completed, ...place } = tomb || {}, mine = own?.authored?.[theme];
      authored[theme] = mine?.siteId === place.siteId ? { ...place, completed: mine.completed === true, ...(mine.progress ? { progress: mine.progress } : {}) } : { ...place, completed: false };
    }
    return { version: hostRuins.version, cycle: hostRuins.cycle, sites: sameCycle && isMap(own.sites) ? own.sites : {}, authored };
  }

  // ── Wilderness ────────────────────────────────────────────────────────
  // kind: 'tree' | 'rock' | 'cut' | 'ground' (then `tile` is the saved chunk record)
  function noteZoneEdit(kind, zone, col, row, tile) {
    if (!open() || !deps.isZoneArea(zone)) return;
    if (kind === 'cut') logCut(zone, col, row);
    link.send({ k: 'w:zone', list: [[kind, zone, col, row, kind === 'ground' ? clone(tile) : null]] });
  }
  function logCut(zone, col, row) { let log = zoneLog.get(zone); if (!log) zoneLog.set(zone, log = new Map()); log.set(key(col, row), [col, row]); }

  // Each window makes the maps of a new Tothal cycle itself, from the same seed. The host's clock handlers start it there; a guest has none.
  function followTothal() {
    const cycle = deps.tothalCycle();
    if (cycle !== lastCycle) {
      if (lastCycle !== null) { zoneLog = new Map(); zoneGrids = new WeakSet(); } // Those plants stood on the old maps.
      lastCycle = cycle;
      if (isGuest()) deps.reshapeWilderness();
    }
    if (heldEdits.length && !deps.isWildernessChanging()) for (const edit of heldEdits.splice(0)) applyZoneEdit(edit);
  }
  function takeZoneEdits(list) {
    for (const edit of list.slice(0, 200)) {
      if (!Array.isArray(edit)) continue;
      if (!deps.isWildernessChanging()) applyZoneEdit(edit);
      else if (heldEdits.length < MAX_HELD_EDITS) heldEdits.push(edit); // The sender may be done before us: their edit is for the new map.
    }
  }

  function applyZoneEdit([kind, zone, col, row, saved]) {
    if (!deps.isZoneArea(zone) || !Number.isInteger(col) || !Number.isInteger(row)) return;
    stats.zone++;
    const tile = deps.zoneScenes.get(zone)?.grid?.[row]?.[col], { TileType } = deps;
    if (kind === 'tree' || kind === 'rock') {
      const standing = kind === 'tree' ? tile?.type === TileType.SHRUB : tile?.type === TileType.ROCK;
      if (standing) {
        if (kind === 'tree') window.ClimbSystem?.collapseTree?.(zone, col, row);
        if (window.ZoneRegrowth?.npcCompleteResourceWork?.(zone, { kind, col, row })) return;
      }
      if (tile) return; // Already down here.
      const store = kind === 'tree' ? deps.felled : deps.mined, entries = store.get(zone) || [], day = deps.calendar.day; // Not loaded: the zone is built with it.
      if (!entries.some(entry => entry.col === col && entry.row === row)) { entries.push(kind === 'tree' ? { col, row, feltDay: day } : { col, row, minedDay: day }); store.set(zone, entries); }
    } else if (kind === 'cut') {
      logCut(zone, col, row);
      if (tile) cutTile(zone, tile, col, row);
    } else if (kind === 'ground' && isMap(saved) && Object.values(TileType).includes(saved.type) && saved.col === col && saved.row === row) {
      if (!deps.storeZoneTile(zone, saved) || !tile) return;
      const { col: _c, row: _r, ...fields } = saved, previousType = tile.type;
      Object.assign(tile, fields);
      window.ZoneRegrowth?.refreshZoneGroundVisuals?.(zone, col, row, { singleGrassDig: saved.type === TileType.TRENCH, previousType });
    }
  }
  function cutTile(zone, tile, col, row) {
    const was = tile.type, { TileType } = deps;
    if (tile.crop || (was !== TileType.WEEDS && was !== TileType.SHRUB) || (was === TileType.SHRUB && tile.floraKind === 'copse')) return;
    tile.type = TileType.GRASS;
    window.ZoneRegrowth?.updateClearedZoneVegetationVisual?.(zone, col, row, was);
  }
  function applyZoneLog() { // A zone built after the plants were cut.
    const zone = deps.getCurrentArea(), log = zoneLog.get(zone), grid = log && deps.zoneScenes.get(zone)?.grid;
    if (!grid || zoneGrids.has(grid)) return;
    zoneGrids.add(grid);
    for (const [col, row] of log.values()) { const tile = grid[row]?.[col]; if (tile) cutTile(zone, tile, col, row); }
  }

  // ── Townspeople ───────────────────────────────────────────────────────
  function runnerOf(area) { // The same rule as the creatures, for every kind of area.
    let best = link.selfId;
    for (const id of link.peers()) if (link.areaOf(id) === area && link.rank(id) < link.rank(best)) best = id;
    return best;
  }
  // Following someone, carried, riding, dancing or acting: that is between them and one player.
  const PRIVATE_ERRANDS = /^(companions|romance|opening|fey|dev-)/; // Target overrides (NpcScheduling) that follow one player's own story.
  const isBusy = w => !w?.root || !w.rec?.id || !!w.combatTutorialSuspended || !!w._residentBabyCarried || !!w._familyBabyFollowing || w._wagonSeatIndex != null
    || !!w._marchPriorVisible || PRIVATE_ERRANDS.test(w.currentScheduleTarget?.overrideOwner || '')
    || !!window.FestivalWheelDanceRuntime?.isPartner?.(w) || window.RomanceSystem?.getSpouse?.()?.npcId === w.rec.id;
  const r2 = value => Math.round(value * 100) / 100;

  function publishNpcs(area, at) {
    if (at - npcAt < NPC_MS) return;
    npcAt = at;
    const roster = at - npcRosterAt >= NPC_ROSTER_MS, list = [];
    let audience = false;
    for (const id of link.peers()) if (link.areaOf(id) === area) { audience = true; break; }
    if (!audience) return;
    if (roster) npcRosterAt = at;
    for (const w of deps.npcWalkers) {
      if (isBusy(w) || (!roster && w.area !== area)) continue;
      list.push(w.area === area ? [w.rec.id, r2(w.root.position.x), r2(w.root.position.z)] : [w.rec.id, r2(w.root.position.x), r2(w.root.position.z), w.area]);
    }
    if (list.length) link.send({ k: 'w:npc', area, list }, null, { reliable: false });
  }
  function onNpcs(author, message) {
    if (!Array.isArray(message.list) || message.area !== deps.getCurrentArea() || runnerOf(message.area) !== author) return;
    const at = now();
    for (const entry of message.list) {
      if (typeof entry?.[0] !== 'string' || !finite(entry[1]) || !finite(entry[2])) continue;
      let seen = npcSeen.get(entry[0]);
      if (!seen) npcSeen.set(entry[0], seen = { wrongSince: 0 });
      seen.x = entry[1]; seen.z = entry[2]; seen.area = typeof entry[3] === 'string' ? entry[3] : message.area; seen.at = at; seen.by = author;
    }
  }
  function followNpcs(area, runner, at) { // Before the walkers' own update, so legs and footing follow the real movement.
    const dt = Math.min(0.1, Math.max(0, (at - frameAt) / 1000)), k = 1 - Math.exp(-NPC_PULL * dt), talking = deps.getDialogueWalker();
    for (const w of deps.npcWalkers) {
      const seen = npcSeen.get(w.rec?.id);
      if (!seen || seen.by !== runner || at - seen.at > 2500 || w === talking || isBusy(w)) { if (seen) seen.wrongSince = 0; continue; }
      if (w.area !== seen.area) {
        if (w.area !== area && seen.area !== area) { seen.wrongSince = 0; continue; } // Nobody here can see it.
        if (!seen.wrongSince) { seen.wrongSince = at; continue; } // Usually a step behind or ahead at a door.
        if (at - seen.wrongSince < NPC_MOVED_MS) continue;
        seen.wrongSince = 0; stats.npcTransfers++;
        w.transferToArea(seen.area, { c: Math.floor(seen.x), r: Math.floor(seen.z) }, { deferLoad: seen.area !== area });
        continue;
      }
      seen.wrongSince = 0;
      if (w.area !== area) continue;
      const p = w.root.position, dx = seen.x - p.x, dz = seen.z - p.z, far = Math.hypot(dx, dz);
      if (far < 0.05 || (w._seatedPose && far < 0.6)) continue;
      stats.npcMoves++;
      if (far > NPC_SNAP_TILES) { p.x = seen.x; p.z = seen.z; w.resetRouteState?.(); }
      else { p.x += dx * k; p.z += dz * k; }
    }
  }
  function tellTalking(runner, at) { // Whoever runs this person must not walk them out of our conversation.
    const w = deps.getDialogueWalker();
    if (!w?.rec?.id || at - talkAt < TALK_MS) return;
    talkAt = at;
    link.send({ k: 'w:talk', id: w.rec.id }, runner);
  }
  function onTalk(message) {
    const id = message.id;
    if (typeof id !== 'string' || !deps.npcWalkers.some(w => w.rec?.id === id)) return;
    talkLocks.get(id)?.release?.();
    talkLocks.set(id, window.CharacterActionLocks?.acquire?.({ owner: 'coop-conversation', participants: [{ id: 'npc:' + id, channels: ['movement'] }], timeoutMs: TALK_LOCK_MS }));
  }

  // ── Weather and the farm grant ────────────────────────────────────────
  const weather = () => ({ weather: deps.calendar.weather, nextRainWindows: deps.calendar.nextRainWindows, lastRainDay: deps.calendar.lastRainDay });
  function applyWeather(value) {
    if (!value || !Array.isArray(value.nextRainWindows) || typeof value.weather !== 'string') return;
    Object.assign(deps.calendar, { weather: value.weather, nextRainWindows: clone(value.nextRainWindows), lastRainDay: value.lastRainDay });
    window.WeatherFX?.updateRainState?.();
  }
  function applyGrant({ grant, residence }) { // The owner can accept or change a farmhand while they are playing.
    const profile = window.__hobunjiPlayerProfile;
    if (!profile || profile.isWorldOwner) return;
    const had = profile.membershipRole === 'farmhand';
    profile.membershipRole = grant ? 'farmhand' : 'visitor';
    profile.farmhandPermissions = { ...window.FarmMembership?.permissions?.(null, null), ...(grant?.permissions || {}) };
    if (JSON.stringify(profile.residence || null) !== JSON.stringify(residence || null)) { profile.residence = residence || null; window.FarmAccess?.invalidateOtherHouseholds?.(); }
    window.WorldMetaStore?.saveField?.(worldId(), 'farmhands', (field('farmhands') || []).filter(entry => entry?.characterId !== profile.characterId).concat(grant ? [grant] : []));
    if (grant && !had) deps.showToast('You are a farmhand here now.', true);
  }

  // What the owner decided about a farmer: the grant, and which cabin is theirs.
  function standing(author) {
    const id = link.profileOf(author)?.characterId, grant = grantOf(id);
    return { grant, residence: (grant && field('members')?.[id]?.residence) || null };
  }
  function builtHomeOf(author) {
    const home = standing(author).residence?.id;
    return home && window.HousePieces?.cabinForHome?.(home)?.stage === 'built' ? home : null;
  }

  // ── The guest's farmer ────────────────────────────────────────────────
  const readMeta = () => JSON.parse(localStorage.getItem('hobunjiSaveMeta') || 'null');
  const isPlainId = id => typeof id === 'string' && !!id && id !== '__proto__' && id.length < 200;

  function sendSave(force, urgent = false) { // Guest.
    if (!synced) return;
    try {
      if (force) { deps.saveMember(); window.CharacterMetaSave?.flush?.(); }
      const meta = readMeta(), id = ownCharacter();
      const character = meta?.characters?.find(entry => entry.id === id), member = meta?.worlds?.find(entry => entry.id === worldId())?.members?.[id];
      if (!character || !member) return;
      const body = { character, member, own: { shipping: window.FarmCrates?.serializeShipping?.() || null, orders: clone(deps.getPendingOrders()), ruins: field('ruinProgress') || null, cargoOrigins: field('wagonCargoOrigins') || null } }; // cargoOrigins: wild things they put on a wagon, gone from their maps.
      const json = JSON.stringify(body);
      if (json === sentSave) return;
      sentSave = json; stats.saves++;
      link.send({ k: 'w:save', ...body, ...(urgent ? { now: true } : {}) }, link.hostId, { immediate: !!force });
    } catch (error) { setSaveState('failed'); console.warn('[coop] could not send this farmer to the host', error); }
  }
  function setSaveState(next) { if (saveState === next) return; saveState = next; link?.changed?.(); }

  function onGuestSave(author, message) { // Host: keep it, and write it with the others now and then.
    const id = link.profileOf(author)?.characterId, same = Array.from(guestSaves).some(([peer, save]) => peer !== author && save.id === id);
    if (!isPlainId(id) || id === ownCharacter() || same || message.character?.id !== id || !isMap(message.member)) { link.send({ k: 'w:saved', ok: false }, author); return; }
    if (!guestSaves.has(author)) writeAt = -Infinity; // The first one goes in at once: the owner may want to accept a new farmer.
    const known = readMeta()?.characters?.find(entry => entry.id === id)?.playerId; // Only the farmer's own computer knows their playerId.
    if ((known && known !== message.character.playerId) || JSON.stringify([message.character, message.member, message.own]).length > MAX_SAVE) { link.send({ k: 'w:saved', ok: false }, author); return; }
    if (message.now === true) writeAt = -Infinity; // Their home is already in the host's save.
    guestSaves.set(author, { id, character: message.character, member: message.member, own: message.own || null, dirty: true });
  }
  function writeGuests() {
    const due = Array.from(guestSaves).filter(([, save]) => save.dirty);
    if (!due.length) return;
    writeAt = now();
    let ok = false;
    try {
      const meta = readMeta(), world = meta?.worlds?.find(entry => entry.id === worldId());
      if (world) {
        meta.characters ||= []; world.members ||= {};
        for (const [, { id, character, member, own }] of due) {
          const index = meta.characters.findIndex(entry => entry.id === id), before = world.members[id], next = { ...member, coopPrivate: own };
          if (index < 0) meta.characters.push(character); else meta.characters[index] = character;
          for (const name of HOST_MEMBER_FIELDS) { if (before && before[name] !== undefined) next[name] = before[name]; else delete next[name]; }
          if (!before) next.visiting = true;
          world.members[id] = next;
        }
        localStorage.setItem('hobunjiSaveMeta', JSON.stringify(meta));
        ok = true;
      }
    } catch (error) { console.warn('[coop] could not save a guest', error); }
    for (const [peer, save] of due) { if (ok) save.dirty = false; link.send({ k: 'w:saved', ok }, peer); }
    if (ok) { stats.writes++; window.FarmAccess?.invalidateOtherHouseholds?.(); }
    else deps.showToast('A guest’s progress could not be saved. Free up browser storage.', false);
  }

  // ── Joining ───────────────────────────────────────────────────────────
  function onJoin(author) { // Host: everything a guest's copy may be behind on.
    const characterId = link.profileOf(author)?.characterId, tiles = [];
    const farm = farmObjects()?.everything() || null; // Before the tiles, like every change to the land.
    scanFarm(now());
    eachTile((tile, c, r) => tiles.push(record(tile, c, r)));
    pollShared(true); // So nothing in the full copy is also sent as a change afterwards.
    const cuts = [];
    for (const [zone, log] of zoneLog) for (const [col, row] of log.values()) cuts.push(['cut', zone, col, row, null]);
    lastGrants.set(author, JSON.stringify(standing(author)));
    link.send({ k: 'w:sync', farm, tiles, shared: sharedShadow, ruins: field('ruinProgress') || null, terrain: deps.serializeTerrain(), cuts, weather: weather(), ...standing(author),
      own: isPlainId(characterId) ? field('members')?.[characterId]?.coopPrivate || null : null }, author);
  }
  function onSync(message) { // Guest.
    if (!Array.isArray(message.tiles)) return;
    if (message.farm) farmObjects()?.receive(message.farm); // First: it may open land the tiles lie on.
    shadow = new Map(); pending = new Map(); // A reconnect starts from the host's farm again.
    onTiles({ list: message.tiles });
    setAllShared(message.shared);
    applyWeather(message.weather);
    applyGrant(message);
    if (isMap(message.terrain)) {
      deps.restoreTerrain(message.terrain);
      for (const edit of terrainEdits(message.terrain)) if (deps.zoneScenes.get(edit[1])?.grid) applyZoneEdit(edit);
    }
    for (const edit of message.cuts || []) applyZoneEdit(edit);
    if (!everSynced) { // This farmer's own box and orders, not a copy of the host's.
      everSynced = true;
      window.FarmCrates?.restoreShipping?.(message.own?.shipping || null);
      window.WorldMetaStore?.saveField?.(worldId(), 'wagonCargoOrigins', message.own?.cargoOrigins || null);
      window.WorldMetaStore?.saveField?.(worldId(), 'ruinProgress', ownRuins(message.ruins, message.own?.ruins));
      const orders = deps.getPendingOrders();
      orders.splice(0, orders.length, ...(Array.isArray(message.own?.orders) ? message.own.orders : []));
    }
    lastDay = deps.calendar.day;
    synced = true; sentSave = ''; guestSaveAt = -Infinity;
    link.changed?.();
  }
  function* terrainEdits({ chunks, felled, mined }) {
    for (const [zone, parts] of Object.entries(chunks?.zones || {})) for (const tiles of Object.values(parts)) for (const tile of tiles) yield ['ground', zone, tile.col, tile.row, tile];
    for (const [zone, entries] of Object.entries(felled || {})) for (const entry of entries) yield ['tree', zone, entry.col, entry.row, null];
    for (const [zone, entries] of Object.entries(mined || {})) for (const entry of entries) yield ['rock', zone, entry.col, entry.row, null];
  }

  // ── Session side ──────────────────────────────────────────────────────
  function receive(author, message) {
    if (!deps || !link) return;
    if (isHost()) {
      if (!link.profileOf(author)) return;
      if (message.k === 'w:join') return onJoin(author);
      if (message.k === 'w:edit') return onGuestEdit(author, message);
      if (message.k === 'w:save') return onGuestSave(author, message);
      if (message.k === 'w:home') return farmObjects()?.takeHome(author, builtHomeOf(author), message);
      if (message.k === 'w:work') { const grant = grantOf(link.profileOf(author)?.characterId); return farmObjects()?.takeWork(author, grant?.characterId || null, message, grant?.permissions || null); }
    } else if (author === link.hostId) {
      if (message.k === 'w:sync') return onSync(message);
      if (!synced) return;
      if (message.k === 'w:tiles') return onTiles(message);
      if (message.k === 'w:farm') return farmObjects()?.receive(message);
      if (message.k === 'w:sharedAll') return setAllShared(message.values);
      if (message.k === 'w:weather') return applyWeather(message.value);
      if (message.k === 'w:grant') return applyGrant(message);
      if (message.k === 'w:homeDone') return farmObjects()?.onHomeDone(message);
      if (message.k === 'w:workDone') return farmObjects()?.onWorkDone(message);
      if (message.k === 'w:saved') return setSaveState(message.ok ? 'saved' : 'refused');
    }
    if (!open()) return;
    if (message.k === 'w:shared') return onShared(author, message);
    if (message.k === 'w:zone') { if (Array.isArray(message.list)) takeZoneEdits(message.list); }
    else if (message.k === 'w:npc') onNpcs(author, message);
    else if (message.k === 'w:talk') onTalk(message);
    else if (message.k === 'w:herd') { if (deps.getCurrentArea() === 'farm' && runnerOf('farm') === author) farmObjects()?.onHerd(message); }
  }

  function frame() {
    if (!deps || !link) return;
    const at = now();
    if (!isHost()) {
      if (!link.hostId) { synced = false; return; }
      if (!synced) { if (at - askedAt >= JOIN_RETRY_MS) { askedAt = at; link.send({ k: 'w:join' }, link.hostId); } return; }
      followTothal();
      if (at - restoreAt >= RESTORE_MS) { restoreAt = at; restoreFarm(); }
      const homeSave = at - forcedAt >= HOME_SAVE_MS && farmObjects()?.takeSaveRequest() === true; // Nothing may be both in the bag and on the farm.
      if (homeSave || at - guestSaveAt >= GUEST_SAVE_MS) { guestSaveAt = at; const force = sentSave === '' || homeSave || (window.HobunjiCoopGuest?.online && at - forcedAt >= ONLINE_SAVE_MS); if (force) forcedAt = at; sendSave(force, homeSave); } // The first one makes sure this world knows the farmer.
      if (deps.calendar.day !== lastDay) { const later = deps.calendar.day > lastDay; lastDay = deps.calendar.day; if (later) deps.onGuestMorning(); } // The host's clock runs no day effects here.
    } else {
      followTothal();
      if (at - writeAt >= HOST_WRITE_MS) writeGuests();
      if (!hasPeers()) { shadow.clear(); return; }
      if (at - scanAt >= SCAN_MS) { scanAt = at; farmObjects()?.beforeTiles(); scanFarm(at); }
      if (at - slowAt >= SLOW_MS) {
        slowAt = at;
        const sky = JSON.stringify(weather());
        if (sky !== lastWeather) { lastWeather = sky; link.send({ k: 'w:weather', value: weather() }); }
        for (const id of link.peers()) {
          const mine = standing(id), json = JSON.stringify(mine);
          if (lastGrants.has(id) && lastGrants.get(id) !== json) { lastGrants.set(id, json); link.send({ k: 'w:grant', ...mine }, id); }
        }
      }
    }
    if (at - sharedAt >= SHARED_MS) { sharedAt = at; pollShared(false); }
    applyZoneLog();
    farmObjects()?.frame(at, runnerOf('farm') === link.selfId);
    const area = deps.getCurrentArea(), runner = runnerOf(area);
    if (runner === link.selfId) publishNpcs(area, at); else { followNpcs(area, runner, at); tellTalking(runner, at); }
    frameAt = at;
  }

  function begin(nextLink) {
    link = nextLink;
    synced = false; askedAt = writeAt = -Infinity; shadow = new Map(); pending = new Map(); ack = new Map(); echo = new Set(); npcSeen = new Map();
    zoneLog = new Map(); zoneGrids = new WeakSet(); lastCycle = null; heldEdits = []; lastGrants = new Map(); guestSaves = new Map(); lastWeather = ''; saveState = 'none';
    sharedShadow = deps && worldId() ? readAllShared() : {}; sharedRevision = undefined;
    farmObjects()?.begin(link);
  }
  function peerLeft(id) { if (isHost()) { writeGuests(); guestSaves.delete(id); ack.delete(id); lastGrants.delete(id); } }
  function leaving() { if (!deps || !link) return; if (isHost()) writeGuests(); else sendSave(true); } // While messages still go out.
  function end() { for (const lock of talkLocks.values()) lock?.release?.(); talkLocks.clear(); farmObjects()?.end(); link = null; synced = false; }

  window.CoopWorld = Object.freeze({
    init(injected) { deps = injected; },
    saveNow() { deps?.saveMember(); window.CharacterMetaSave?.flush?.(); },
    begin, end, receive, frame, peerLeft, leaving, noteFarmEdit, noteZoneEdit, isGuest,
    guestMay: action => synced && GUEST_MAY.has(action), // Asked by FarmAccess in a joined window.
    saveState: () => saveState,
    mapCycle: area => deps?.tothalCycleOfArea(area) ?? null, // Told to the others by js/coop-session.js; read by tothalZoneOccupied in game.js.
    debug: () => ({ synced, tiles: shadow.size, pending: pending.size, npcs: npcSeen.size, saveState, guestSaves: guestSaves.size, ...stats }),
  });
})();
