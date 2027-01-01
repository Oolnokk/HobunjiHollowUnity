// CoopFarmObjects: furniture, buildings and animals of a co-op farm, live (driven by js/coop-world.js).
//
// The host's farm is the only real one. About once a second the host compares everything placed on it with what it last
// told its guests, and sends the records that changed, by id, in the same shape the save uses (FarmEditor.placedRecords).
// A guest keeps the host's records and rebuilds only the pieces whose record changed; the same records also replace the
// ones in the guest's private copy of the save. Nothing here pays out, refunds or consumes items.
//
//   Lists, by id     furniture (processing stations), decor, buildings (barns, nursery), production, livestock
//   Whole values     house (rooms, doors, walls), objects (shipping box, supply box, bird coop), breeding pairs,
//                    incubators, building colors, land expansions
//   The herd         where each animal stands: one window walks them (the same rule as the townspeople), others follow.
//
// Messages: 'w:farm' {full, set: {list: [record]}, gone: {list: [id]}, whole: {name: value}} from the host,
//           'w:herd' {list: [[livestock id, col, row, in the barn]]} from whoever runs the farm.
(() => {
  'use strict';

  const SCAN_MS = 1000, HERD_MS = 200, HERD_REPEAT_MS = 1000, HERD_STALE_MS = 3000, MAX_RECORDS = 5000, FREE_TILE_RADIUS = 12;
  const LISTS = Object.freeze({
    furniture: record => record.key + '_' + record.col + '_' + record.row, // A station's id is where it stands.
    decor: record => record.id, buildings: record => record.id, production: record => record.id, livestock: record => record.id,
  });
  const LIST_NAMES = Object.freeze(Object.keys(LISTS));
  const WORLD_FIELDS = Object.freeze({ pairs: 'breedingPairs', incubators: 'incubators', colors: 'farmSettings', expansion: 'farmExpansion' });
  const WHOLE_NAMES = Object.freeze(['house', 'objects', ...Object.keys(WORLD_FIELDS)]);

  let deps = null, link = null;     // See init() in game.js, and creatureLink in js/coop-session.js.
  let known = emptyState();         // id -> JSON. Host: what the guests were told. Guest: what the host said.
  let shown = emptyState();         // Guest: what this window has built.
  let waiting = false;              // Guest: told something before its own farm was ready.
  let scanAt = -Infinity, seenBounds = null, seenRevision;
  let herdAt = -Infinity, herdSentAt = -Infinity, herdSent = '', herdSeenAt = -Infinity, herdList = null;
  let barnRoomsStale = false, bodiesDue = false; // bodiesDue: animals were added while this player was elsewhere, where some cannot be placed.
  const stuckIn = new Set();        // Areas whose solid things changed since the player was last checked there.
  const stats = { sent: 0, taken: 0, rebuilt: 0, failed: 0, herd: 0, freed: 0 };

  function emptyState() { return { lists: Object.fromEntries(LIST_NAMES.map(name => [name, new Map()])), whole: new Map() }; }
  const now = () => performance.now();
  const isMap = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const worldId = () => window.__hobunjiPlayerProfile?.worldId ?? null;
  const field = name => window.WorldMetaStore?.readField?.(worldId(), name) ?? null;
  const editor = () => window.FarmEditor;

  // ── What stands on this farm now ──────────────────────────────────────
  function readPlaced() {
    const records = editor()?.placedRecords?.();
    if (!records) return null;
    if (link?.isHost) { const demolished = editor().demolishedCabins(); if (demolished.length) records.house.demolished = demolished; }
    return records;
  }
  function readWorldFields(records) {
    records.livestock = field('livestock') || [];
    for (const [name, saved] of Object.entries(WORLD_FIELDS)) records[name] = field(saved);
    return records;
  }
  function noteDifferences(state, records) { // Updates `state`; returns what changed as a message body, or null.
    let change = null;
    for (const name of LIST_NAMES) {
      if (!Array.isArray(records[name])) continue;
      const before = state.lists[name], after = new Map(), set = [];
      for (const record of records[name]) {
        const json = JSON.stringify(record), id = String(LISTS[name](record));
        after.set(id, json);
        if (before.get(id) !== json) set.push(JSON.parse(json)); // Parsed back: plain data without `undefined`.
      }
      const gone = Array.from(before.keys()).filter(id => !after.has(id));
      state.lists[name] = after;
      if (set.length) ((change ||= {}).set ||= {})[name] = set;
      if (gone.length) ((change ||= {}).gone ||= {})[name] = gone;
    }
    for (const name of WHOLE_NAMES) {
      if (records[name] === undefined) continue;
      const json = JSON.stringify(records[name]);
      if (state.whole.get(name) === json) continue;
      state.whole.set(name, json);
      ((change ||= {}).whole ||= {})[name] = JSON.parse(json);
    }
    return change;
  }

  // ── Host ──────────────────────────────────────────────────────────────
  function tellChanges(all) {
    const records = readPlaced();
    if (!records) return; // Loading, or a piece of the save could not be built: never report that as removed.
    const revision = window.HobunjiStorageQuota?.getSaveMetaRevision?.();
    if (all || revision === undefined || revision !== seenRevision) { seenRevision = revision; readWorldFields(records); }
    const change = noteDifferences(known, records);
    if (!change) return;
    stats.sent++;
    link.send({ k: 'w:farm', ...change });
  }
  // Land that was just opened must reach a guest before its tiles do (called before CoopWorld sends tiles).
  function beforeTiles() {
    const bounds = window.FarmExpansion?.bounds;
    if (bounds === seenBounds) return;
    seenBounds = bounds;
    tellChanges(true);
  }
  function everything() { // For a guest who just joined or came back.
    tellChanges(true); // The others first, so their next changes do not repeat this.
    const values = map => Array.from(map.values(), json => JSON.parse(json));
    return { full: true, set: Object.fromEntries(LIST_NAMES.map(name => [name, values(known.lists[name])])),
      whole: Object.fromEntries(Array.from(known.whole, ([name, json]) => [name, JSON.parse(json)])) };
  }

  // ── Guest ─────────────────────────────────────────────────────────────
  function receive(message) {
    if (!deps || !isMap(message)) return;
    stats.taken++;
    if (message.full) known = emptyState();
    for (const name of LIST_NAMES) {
      const list = known.lists[name], set = message.set?.[name], gone = message.gone?.[name];
      if (Array.isArray(gone)) for (const id of gone) list.delete(String(id));
      if (Array.isArray(set)) for (const record of set.slice(0, MAX_RECORDS)) if (isMap(record)) list.set(String(LISTS[name](record)), JSON.stringify(record));
    }
    for (const name of WHOLE_NAMES) if (isMap(message.whole) && Object.hasOwn(message.whole, name)) known.whole.set(name, JSON.stringify(message.whole[name]));
    if (message.full && window.__hobunjiGameStarted === true) { // Start from what this window really has.
      const records = readPlaced();
      shown = emptyState();
      if (records) noteDifferences(shown, readWorldFields(records));
    }
    waiting = true;
    showHostFarm();
  }

  function attempt(what, work) {
    try { return work(); }
    catch (error) { stats.failed++; console.warn('[coop] could not show the host’s ' + what, error); deps.debugLog?.('Co-op: could not show the host’s ' + what + ': ' + error.message, 'warn'); }
  }

  function showHostFarm() {
    if (!waiting || window.__hobunjiGameStarted !== true || editor()?.isRestoringLayout?.()) return;
    waiting = false;
    const change = {}, whole = {};
    let any = false;
    for (const name of LIST_NAMES) {
      const truth = known.lists[name], mine = shown.lists[name], set = [], gone = [];
      for (const [id, json] of truth) if (mine.get(id) !== json) set.push({ id, record: JSON.parse(json), was: mine.has(id) ? JSON.parse(mine.get(id)) : null });
      for (const id of mine.keys()) if (!truth.has(id)) gone.push(id);
      change[name] = { set, gone };
      any ||= set.length > 0 || gone.length > 0;
      shown.lists[name] = new Map(truth);
    }
    for (const [name, json] of known.whole) if (shown.whole.get(name) !== json) { whole[name] = JSON.parse(json); shown.whole.set(name, json); any = true; }
    if (!any) return;
    stats.rebuilt++;
    attempt('saved farm', () => store(whole));
    if (whole.expansion !== undefined) attempt('land', () => openLand(whole.expansion));
    const barnsChanged = editor().whileRestoring(() => rebuild(change, whole));
    if (whole.incubators !== undefined || barnsChanged) attempt('incubators', () => window.BarnIncubator?.reload?.());
    if (whole.colors) attempt('building colors', () => window.FarmWorldSettings?.refreshStructures?.());
    attempt('animals', () => showLivestock(change.livestock));
    if (change.decor.set.some(({ record }) => record.wallPlacement?.houseWindowLink)) attempt('windows', () => window.HouseWindowLinkage?.restorePairs?.()?.catch?.(() => {}));
    deps.refreshActionBar();
  }

  function store(whole) { // This window's own copy of the save, so its saves and reloads agree with what it shows.
    const list = name => Array.from(known.lists[name].values(), json => JSON.parse(json)), value = name => (known.whole.has(name) ? JSON.parse(known.whole.get(name)) : undefined);
    window.WorldMetaStore?.saveField?.(worldId(), 'livestock', list('livestock'));
    for (const [name, saved] of Object.entries(WORLD_FIELDS)) if (whole[name] !== undefined) window.WorldMetaStore?.saveField?.(worldId(), saved, whole[name]);
    editor().storePlaced({ furniture: list('furniture'), decor: list('decor'), buildings: list('buildings'), production: list('production'), house: value('house'), objects: value('objects') || {} });
  }

  function openLand(state) {
    const before = new Set(window.FarmExpansion.bounds.sections);
    window.FarmExpansion.restore(state);
    for (const section of window.FarmExpansion.bounds.sections) if (!before.has(section)) deps.openFarmSection(section);
  }

  // Everything that changed comes down first, so a piece can take a place another one just left.
  function rebuild({ furniture, decor, buildings, production }, { house, objects }) {
    const { worldObjects, processingFurnitureObjects: stations, interiorFurnitureObjects: pieces } = deps;
    const moved = entry => { const { troughs: _a, ...a } = entry.record, { troughs: _b, ...b } = entry.was || {}; return JSON.stringify(a) !== JSON.stringify(b); };
    const barns = buildings.set.filter(moved), removedBarns = new Set([...buildings.gone, ...barns.map(entry => entry.id)]);
    const sameStation = entry => entry.was && (entry.was.rotYDeg || 0) === (entry.record.rotYDeg || 0);
    const newStations = [];

    for (const entry of furniture.set) {
      const live = sameStation(entry) && Array.from(stations).find(obj => stationId(obj) === entry.id);
      if (live?.setSharedJob) attempt('batch', () => { registerOutputs(entry.record.job); live.setSharedJob(entry.record.job || null); });
      else newStations.push(entry);
    }
    const oldStations = new Set([...furniture.gone, ...newStations.map(entry => entry.id)]);
    for (const obj of Array.from(stations)) if (oldStations.has(stationId(obj))) attempt('furniture', () => {
      window.FarmAnimals?.clearVatWorkerPose?.(obj.id);
      if (worldObjects.get(obj.col + ',' + obj.row) === obj) worldObjects.delete(obj.col + ',' + obj.row);
      stations.delete(obj); obj.reset?.();
    });

    // Taking a table away lets go of its chairs, so those are set again as well.
    const newPieces = new Map(decor.set.map(entry => [entry.id, entry.record])), oldPieces = new Set([...decor.gone, ...newPieces.keys()]);
    for (const [id, json] of known.lists.decor) {
      if (newPieces.has(id)) continue;
      const record = JSON.parse(json);
      if (record.tableId && oldPieces.has(record.tableId)) { newPieces.set(id, record); oldPieces.add(id); }
    }
    for (const obj of pieces.filter(one => oldPieces.has(String(one.id)) && !one.derivedLinkedWindow)) attempt('furniture', () => {
      if (!newPieces.get(String(obj.id))?.wallPlacement) deps.unregisterSavedWallMount(obj.id);
      if (pieces.includes(obj)) deps.disposeDecorativeFurniture(obj, false);
    });

    for (const id of removedBarns) attempt('barn', () => window.FarmBuildings.removeShared(id));
    if (production.gone.length) attempt('farm building', () => window.FarmProduction.applyShared([], production.gone));
    if (objects) attempt('boxes', () => moveBoxes(objects));

    if (house) attempt('house', () => {
      window.FarmhouseRoomPlanner?.restore?.(house.partitions);
      editor().restoreHousePieces({ housePieces: house.pieces });
      window.HousePieces.loadFixtureInventory(house.fixtures);
    });
    for (const { record } of barns) attempt('barn', () => {
      if (record.kind !== 'barn') return;
      const entry = { ...record };
      deps.getFarmBuildings().push(entry);
      window.FarmBuildings.spawnEntry(entry);
    });
    if (barns.length || removedBarns.size) window.FarmBuildings.refreshConnections();
    for (const entry of buildings.set) if (!barns.includes(entry)) attempt('troughs', () => {
      const barn = deps.getFarmBuildings().find(one => one.id === entry.id);
      if (!barn) return;
      barn.troughs = entry.record.troughs || [];
      barn.troughs.forEach((_, index) => window.FarmTroughs?.refreshVisual?.(barn.id, index));
    });
    if (production.set.length) attempt('farm building', () => window.FarmProduction.applyShared(production.set.map(entry => entry.record), []));
    for (const { record } of newStations) attempt('furniture', () => {
      if (!Object.hasOwn(deps.PROCESSING_FURNITURE_DEFS, record.key) || !Number.isInteger(record.col) || !Number.isInteger(record.row)) return;
      registerOutputs(record.job);
      const obj = deps.makeProcessingFurniture(record.col, record.row, record.key, record.job, record.rotYDeg || 0);
      if (!obj) return;
      worldObjects.set(record.col + ',' + record.row, obj); stations.add(obj);
    });
    for (const record of newPieces.values()) editor().restoreDecorRecord(record);
    if (house) attempt('rooms', () => editor().rebuildInterior());
    if (objects) attempt('bird coop', () => window.MessengerCoop?.restore?.(objects.birdCoop));

    if (barns.length || removedBarns.size) leaveChangedBarn(removedBarns);
    if (house || barns.length || production.set.length || newStations.length || newPieces.size || objects) stuckIn.add('farm');
    if (house || newPieces.size) stuckIn.add('interior');
    return removedBarns.size > 0;
  }
  const stationId = obj => obj.furnitureKey + '_' + obj.col + '_' + obj.row;
  function registerOutputs(job) { for (const output of job?.outputs || []) window.ItemProcessing?.ensureProcessedItemDef?.(output); }

  function moveBoxes({ sellCrate, supplyBox }) {
    const { worldObjects } = deps, box = deps.getShippingBox(), supplies = deps.getSupplyBox();
    if (box && Array.isArray(sellCrate) && (box.col !== sellCrate[0] || box.row !== sellCrate[1])) { // Where it stands is the farm's; what is in it stays this farmer's.
      for (const [tile, obj] of worldObjects) if (obj === box) worldObjects.delete(tile);
      box.moveTo(sellCrate[0], sellCrate[1]);
      for (let r = 0; r < (box.h || 1); r++) for (let c = 0; c < (box.w || 1); c++) worldObjects.set((box.col + c) + ',' + (box.row + r), box);
    }
    if (supplies && Array.isArray(supplyBox) && (supplies.col !== supplyBox[0] || supplies.row !== supplyBox[1])) {
      worldObjects.delete(supplies.col + ',' + supplies.row);
      supplies.reset?.();
      const next = window.FarmCrates.makeSupplyBox(supplyBox[0], supplyBox[1]);
      deps.setSupplyBox(next); worldObjects.set(next.col + ',' + next.row, next);
    }
  }

  function showLivestock({ set, gone }) {
    const animals = window.FarmAnimals, looks = record => JSON.stringify([record.kind, record.genotype ?? null, record.lifeStage ?? null, record.barnId ?? null]);
    if (!animals || (!set.length && !gone.length)) return;
    for (const id of gone) animals.removeLive(id);
    let missing = false;
    for (const { id, record, was } of set) if (!was || looks(record) !== looks(was)) { animals.removeLive(id); missing = true; }
    if (!missing) return;
    animals.respawnWorldLivestock(); // Adds only those without a body, by the usual rules.
    bodiesDue = deps.getCurrentArea() !== 'farm';
    followHerd(); // Straight to where the host's animals stand.
  }

  // ── The player, when something is built where they are ────────────────
  function leaveChangedBarn(ids) {
    barnRoomsStale = true;
    const area = String(deps.getCurrentArea());
    if (!area.startsWith('map_i_barn_') || !ids.has(area.slice('map_i_barn_'.length)) || deps.isMovingBetweenAreas()) return;
    deps.showToast('The host is changing this barn.', false);
    deps.leaveBuilding();
  }
  function settlePlayer() {
    if (deps.isMovingBetweenAreas()) return;
    const area = String(deps.getCurrentArea());
    if (barnRoomsStale && !area.startsWith('map_i_barn_')) { barnRoomsStale = false; attempt('barn rooms', () => deps.discardBarnInteriors()); }
    if (!stuckIn.delete(area)) return;
    const player = deps.getPlayer(), { TILE } = deps;
    if (deps.canStandAt(player.x, player.y)) return;
    const col = Math.floor(player.x / TILE), row = Math.floor(player.y / TILE);
    for (let ring = 1; ring <= FREE_TILE_RADIUS; ring++) {
      let best = null, bestFar = Infinity;
      for (let dr = -ring; dr <= ring; dr++) for (let dc = -ring; dc <= ring; dc++) {
        if (Math.max(Math.abs(dr), Math.abs(dc)) !== ring) continue;
        const x = (col + dc + 0.5) * TILE, y = (row + dr + 0.5) * TILE, far = Math.hypot(x - player.x, y - player.y);
        if (far < bestFar && deps.canStandAt(x, y)) { best = { x, y }; bestFar = far; }
      }
      if (!best) continue;
      player.x = best.x; player.y = best.y; player.vx = player.vy = 0; stats.freed++;
      return;
    }
    if (area === 'interior') deps.leaveHouse();
  }

  // ── The herd ──────────────────────────────────────────────────────────
  function tellHerd(at) {
    if (at - herdAt < HERD_MS) return;
    herdAt = at;
    let audience = false;
    for (const id of link.peers()) if (link.areaOf(id) === 'farm') { audience = true; break; }
    if (!audience) return;
    const list = [];
    for (const animal of deps.animalObjects) list.push([animal.livestockId, animal.col, animal.row, animal._barnHome ? 1 : 0]);
    const text = JSON.stringify(list);
    if (!list.length || (text === herdSent && at - herdSentAt < HERD_REPEAT_MS)) return;
    herdSent = text; herdSentAt = at;
    link.send({ k: 'w:herd', list }, null, { reliable: false });
  }
  function onHerd(message) { // From whoever runs the farm (checked by CoopWorld).
    if (!Array.isArray(message.list)) return;
    herdList = message.list; herdSeenAt = now(); stats.herd++;
    followHerd();
  }
  function followHerd() {
    if (!herdList || now() - herdSeenAt > HERD_STALE_MS) return;
    const places = new Map();
    for (const entry of herdList) if (Array.isArray(entry) && Number.isInteger(entry[1]) && Number.isInteger(entry[2])) places.set(entry[0], entry);
    for (const animal of deps.animalObjects) {
      const place = places.get(animal.livestockId);
      if (place) window.FarmAnimals.followTo(animal, place[1], place[2], !!place[3]);
    }
  }

  // ── Driven by CoopWorld ───────────────────────────────────────────────
  function frame(at, runsFarm) { // Only while the world is shared. runsFarm: this window walks the farm's animals.
    if (!deps || !link) return;
    if (link.isHost) { if (at - scanAt >= SCAN_MS) { scanAt = at; tellChanges(false); } }
    else {
      if (waiting) showHostFarm();
      if (bodiesDue && deps.getCurrentArea() === 'farm' && !deps.isMovingBetweenAreas()) { bodiesDue = false; attempt('animals', () => window.FarmAnimals.respawnWorldLivestock()); }
      if (barnRoomsStale || stuckIn.size) settlePlayer();
    }
    const onFarm = deps.getCurrentArea() === 'farm', following = onFarm && !runsFarm && at - herdSeenAt < HERD_STALE_MS;
    window.FarmAnimals?.setHerdFollowed?.(following);
    if (onFarm && runsFarm) tellHerd(at);
  }
  function begin(nextLink) {
    link = nextLink;
    known = emptyState(); shown = emptyState(); waiting = barnRoomsStale = bodiesDue = false; stuckIn.clear();
    scanAt = herdAt = herdSentAt = herdSeenAt = -Infinity; herdSent = ''; herdList = null; seenRevision = undefined; seenBounds = window.FarmExpansion?.bounds;
  }
  function end() { window.FarmAnimals?.setHerdFollowed?.(false); link = null; }

  window.CoopFarmObjects = Object.freeze({
    init(injected) { deps = injected; },
    begin, end, frame, beforeTiles, everything, receive, onHerd,
    debug: () => ({ waiting, lists: Object.fromEntries(LIST_NAMES.map(name => [name, known.lists[name].size])), ...stats }),
  });
})();
