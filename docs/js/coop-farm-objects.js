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
//   A guest's home   decor only, the other way: a guest furnishes their own cabin by the usual rules in their own window,
//                    which sends the pieces that changed. The host checks that they belong to that farmer's home, puts
//                    them on the real farm and answers; the guest's own list (`pending`) is left alone until then. What the
//                    host does not have afterwards goes back into the guest's bag, and what it still has is set again.
//   A guest's batch  what a guest puts into a processing station leaves their bag and shows in their window at once, and goes
//                    to the host with an id. The host starts the real batch, or refuses and the ingredient goes back. When
//                    done it goes to Farm Storage on the host; one meant for their own bag waits for them. A request can be
//                    sent twice (after a lost connection): the host remembers its answers.
//   A guest's work   the same requests carry what a guest does for the animals (js/coop-farm-animals.js) and in the larger
//                    buildings (js/coop-farm-buildings.js).
//   The herd         where each animal stands: one window walks them (the same rule as the townspeople), others follow.
//
// Messages: 'w:farm' {full, set: {list: [record]}, gone: {list: [id]}, whole: {name: value}} from the host,
//           'w:herd' {list: [[livestock id, col, row, in the barn]]} from whoever runs the farm,
//           'w:home' {seq, set: [decor record], gone: [id]} from a guest, answered with 'w:homeDone' {seq, refused},
//           'w:work' {id, op: load | collect | emptied, station, work, itemKey, job} from a guest, or {id, op: 'animals' | 'buildings', act, args}, answered with 'w:workDone' {id, ok, message, data}.
(() => {
  'use strict';

  const SCAN_MS = 1000, HERD_MS = 200, HERD_REPEAT_MS = 1000, HERD_STALE_MS = 3000, MAX_RECORDS = 5000, MAX_HOME_EDITS = 400, FREE_TILE_RADIUS = 12;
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
  let mine = new Map(), mineHome = null, homeEdited = false, homeSaveDue = false; // Guest: id -> JSON of the pieces at home when last compared.
  let homeSeq = 0, lostLink = false;
  const pending = new Map();        // Guest: id -> number of the message that told the host about it. Outlives a lost connection.
  let homeQueue = [];               // Host: changes to guests' homes and stations not yet on the farm.
  const work = new Map();           // Guest: id -> what was asked of a station and is not answered yet. Outlives a lost connection.
  const answers = new Map();        // Host: id of such a request -> the answer.
  const MAX_ANSWERS = 1000;
  const stuckIn = new Set();        // Areas whose solid things changed since the player was last checked there.
  const stats = { sent: 0, taken: 0, rebuilt: 0, failed: 0, herd: 0, freed: 0, home: 0, work: 0, refused: 0 };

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
    if (message.full) { noteOwnHome(false); known = emptyState(); }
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
      if (lostLink) { lostLink = false; settleHome(Infinity); for (const entry of work.values()) tellWork(entry); } // No answer will come for what was sent before; the stations are asked again.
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
    noteOwnHome(true); // Before the host's word is laid over this farm.
    waiting = false;
    const change = {}, whole = {};
    let any = false;
    for (const name of LIST_NAMES) {
      const have = shown.lists[name], truth = new Map(known.lists[name]), set = [], gone = [];
      if (name === 'decor') for (const id of pending.keys()) { if (have.has(id)) truth.set(id, have.get(id)); else truth.delete(id); } // The host has not answered yet.
      if (name === 'furniture') for (const { body } of work.values()) if (body.op === 'load' || body.op === 'emptied') { if (have.has(body.station)) truth.set(body.station, have.get(body.station)); else truth.delete(body.station); }
      for (const [id, json] of truth) if (have.get(id) !== json) set.push({ id, record: JSON.parse(json), was: have.has(id) ? JSON.parse(have.get(id)) : null });
      for (const id of have.keys()) if (!truth.has(id)) gone.push(id);
      change[name] = { set, gone };
      any ||= set.length > 0 || gone.length > 0;
      shown.lists[name] = truth;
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
    rememberHome();
    deps.refreshActionBar();
  }

  function store(whole) { // This window's own copy of the save, so its saves and reloads agree with what it shows.
    const list = name => Array.from(shown.lists[name].values(), json => JSON.parse(json)), value = name => (known.whole.has(name) ? JSON.parse(known.whole.get(name)) : undefined);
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
    const { worldObjects, processingFurnitureObjects: stations } = deps;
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

    const newPieces = takeDownDecor(decor.gone, decor.set.map(entry => entry.record), Array.from(shown.lists.decor.values(), json => JSON.parse(json)));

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
  // Removes these pieces and the old version of those to set; returns what to set afterwards, by id.
  function takeDownDecor(goneIds, records, all) {
    const pieces = deps.interiorFurnitureObjects;
    const next = new Map(records.map(record => [String(record.id), record])), old = new Set([...goneIds, ...next.keys()]);
    for (const record of all) { // Taking a table away lets go of its chairs, so those are set again as well.
      const id = String(record.id);
      if (!old.has(id) && record.tableId && old.has(record.tableId)) { next.set(id, record); old.add(id); }
    }
    for (const obj of pieces.filter(one => old.has(String(one.id)) && !one.derivedLinkedWindow)) attempt('furniture', () => {
      if (!next.get(String(obj.id))?.wallPlacement) deps.unregisterSavedWallMount(obj.id);
      if (pieces.includes(obj)) deps.disposeDecorativeFurniture(obj, false);
    });
    return next;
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
    const offer = record => JSON.stringify([record?.stableable === true, record?.forSale ?? null]); // Decides which buttons the open Farm menu shows.
    if (gone.length || set.some(({ record, was }) => !was || offer(record) !== offer(was))) window.CoopFarmAnimals?.refreshViews?.();
    let missing = false;
    for (const { id, record, was } of set) if (!was || looks(record) !== looks(was)) { animals.removeLive(id); missing = true; }
    if (!missing) return;
    animals.respawnWorldLivestock(); // Adds only those without a body, by the usual rules.
    bodiesDue = deps.getCurrentArea() !== 'farm';
    followHerd(); // Straight to where the host's animals stand.
  }

  // ── A guest's own home ────────────────────────────────────────────────
  const isWindow = key => window.HouseWindowLinkage?.isWindowKey?.(key) === true; // Windows belong to the outside of the house.
  function ownPieces(records) {
    const list = new Map();
    for (const record of records.decor) if (!isWindow(record.key) && deps.furnitureHomeId(record) === mineHome) list.set(String(record.id), JSON.stringify(record));
    return list;
  }
  function rememberHome() { // What stands there now is no edit.
    mineHome = window.FarmAccess?.ownCabinHomeId?.() || null;
    const records = mineHome && readPlaced();
    mine = records ? ownPieces(records) : new Map();
    if (mineHome && !records) mineHome = null; // Not ready: tried again by frame().
  }
  function noteOwnHome(tell) { // Guest: what this player changed at home since the last look.
    if (!homeEdited || !mineHome) return;
    const records = readPlaced();
    if (!records) return;
    homeEdited = false;
    const before = mine, set = [], gone = [];
    mine = ownPieces(records);
    for (const [id, json] of mine) if (before.get(id) !== json) { set.push(JSON.parse(json)); shown.lists.decor.set(id, json); }
    for (const id of before.keys()) if (!mine.has(id)) { gone.push(id); shown.lists.decor.delete(id); }
    if (!set.length && !gone.length) return;
    homeSeq++; stats.home++; homeSaveDue = true;
    for (const record of set) pending.set(String(record.id), homeSeq);
    for (const id of gone) pending.set(id, homeSeq);
    if (tell) link.send({ k: 'w:home', seq: homeSeq, set, gone }, link.hostId);
  }
  function settleHome(seq) { // The host has answered: its farm decides, and the bag follows.
    for (const [id, sentAs] of pending) {
      if (sentAs > seq) continue;
      pending.delete(id);
      const here = shown.lists.decor.get(id), there = known.lists.decor.get(id);
      if (!!here !== !!there) { deps.giveFurniture(JSON.parse(here || there).key, here ? 1 : -1); homeSaveDue = true; }
    }
    waiting = true;
  }
  function onHomeDone(message) {
    settleHome(Number(message.seq) || 0);
    if (message.refused) deps.showToast('The host’s farm did not take that change to your home.', false);
    showHostFarm();
  }
  function takeHome(author, homeId, message) { homeQueue.push({ author, homeId, message }); placeHomes(); } // Host. homeId: that farmer's built cabin, or null.
  function placeHomes() {
    while (homeQueue.length) {
      const placed = readPlaced();
      if (!placed) return; // Loading; frame() comes back to it.
      const { author, homeId, message, characterId, permissions, isWork } = homeQueue.shift();
      if (isWork) { doWork(author, characterId, message, permissions); continue; }
      const now = new Map(placed.decor.map(record => [String(record.id), record]));
      const theirs = record => !!homeId && !isWindow(record.key) && deps.furnitureHomeId(record) === homeId;
      const asked = Array.isArray(message.set) ? message.set.slice(0, MAX_HOME_EDITS) : [], askedGone = Array.isArray(message.gone) ? message.gone.slice(0, MAX_HOME_EDITS).map(String) : [];
      const set = asked.filter(record => isMap(record) && typeof record.id === 'string' && !!record.id && record.id.length <= 100 && Object.hasOwn(deps.DECORATIVE_FURNITURE_DEFS, record.key)
        && Number.isFinite(record.col) && Number.isFinite(record.row) && record.area === 'interior' && theirs(record) && (!now.has(record.id) || theirs(now.get(record.id))));
      const gone = askedGone.filter(id => now.has(id) && theirs(now.get(id)));
      const refused = asked.length - set.length + askedGone.filter(id => now.has(id)).length - gone.length;
      if (set.length || gone.length) {
        editor().whileRestoring(() => { for (const record of takeDownDecor(gone, set, placed.decor).values()) editor().restoreDecorRecord(record); });
        editor().saveFarmLayout();
        stuckIn.add('interior');
        stats.home++;
      }
      stats.refused += refused;
      tellChanges(false); // Everyone, and before the answer: the guest compares with this.
      link.send({ k: 'w:homeDone', seq: Number(message.seq) || 0, refused }, author);
    }
  }

  // ── A guest at a processing station ───────────────────────────────────
  const newId = () => (window.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2));
  const tellWork = entry => { if (link) link.send({ k: 'w:work', ...entry.body }, link.hostId); };
  function askWork(body, more) {
    const entry = { body: { id: newId(), ...body }, ...more };
    work.set(entry.body.id, entry); stats.work++;
    tellWork(entry);
  }
  function rememberStation(station) { // What this window shows there is already right.
    const record = readPlaced()?.furniture.find(one => LISTS.furniture(one) === station);
    if (record) shown.lists.furniture.set(station, JSON.stringify(record));
  }
  function stationLoaded(obj, itemKey) { // `itemKey` left this player's bag, and the station shows the batch.
    const job = obj.getJob(), station = stationId(obj);
    job.work = newId();
    homeSaveDue = true;
    rememberStation(station);
    askWork({ op: 'load', station, work: job.work, itemKey, job: JSON.parse(JSON.stringify(job)) }, { stars: job.inputStars });
  }
  function stationEmptied(obj, job) { // Its goods are in this player's bag.
    const station = stationId(obj);
    homeSaveDue = true;
    rememberStation(station);
    askWork({ op: 'emptied', station, work: job.work }, { goods: job.outputs.map(output => ({ key: output.key, stars: job.collectionPlan?.stars || job.inputStars, count: job.collectionPlan?.units || 1 })) });
  }
  function askStationDelivery(obj) { // To Farm Storage, by the host.
    const station = stationId(obj);
    for (const { body } of work.values()) if (body.op === 'collect' && body.station === station) return { ok: true, message: 'Already on its way to Farm Storage.' };
    askWork({ op: 'collect', station, work: obj.getJob()?.work || null });
    return { ok: true, message: 'Taking it to Farm Storage…' };
  }
  const helper = op => (op === 'animals' ? window.CoopFarmAnimals : op === 'buildings' ? window.CoopFarmBuildings : null); // Whose run(permissions, message) answers.
  function askHost(op, body, done) { // For those two. done(answer) changes the bag and returns the message to show.
    homeSaveDue = true; // What was given has left the bag.
    askWork({ op, ...body }, { done });
  }
  function onWorkDone(message) {
    const entry = work.get(message.id);
    if (!entry) return;
    work.delete(message.id);
    const { op, itemKey } = entry.body;
    let text = message.message;
    if (entry.done) { text = attempt('answer', () => entry.done(message)) ?? ''; homeSaveDue = true; }
    else if (!message.ok) {
      if (op === 'load') deps.giveIngredient(itemKey, entry.stars);
      if (op === 'emptied') for (const { key, stars, count } of entry.goods) deps.takeGoods(key, stars, count);
      if (op !== 'collect') homeSaveDue = true;
    }
    if (typeof text === 'string' && text) deps.showToast(text, message.ok === true);
    waiting = true;
    showHostFarm();
    if (entry.done) helper(op)?.refreshViews();
  }
  function takeWork(author, characterId, message, permissions = null) { homeQueue.push({ author, characterId, permissions, message, isWork: true }); placeHomes(); } // Host. characterId: null unless they are a farmhand.
  function doWork(author, characterId, message, permissions) {
    const id = typeof message.id === 'string' && message.id.length <= 100 ? message.id : null;
    if (!id) return;
    let answer = answers.get(id);
    if (!answer) {
      answer = attempt('station', () => (helper(message.op) ? helper(message.op).run(permissions, message) : runWork(characterId, message))) || { ok: false, message: 'The host’s farm could not do that.' };
      answers.set(id, answer);
      if (answers.size > MAX_ANSWERS) answers.delete(answers.keys().next().value);
      stats.work++; if (!answer.ok) stats.refused++;
      tellChanges(false); // Before the answer: the guest compares with this.
    }
    link.send({ k: 'w:workDone', id, ok: answer.ok === true, message: answer.message || '', ...(answer.data ? { data: answer.data } : {}) }, author);
  }
  function runWork(characterId, { op, station, work: batch, itemKey, job }) {
    if (!characterId) return { ok: false, message: 'Only the farm’s owner and farmhands can use this.' };
    const stations = Array.from(deps.processingFurnitureObjects);
    const holding = typeof batch === 'string' && batch ? stations.find(obj => obj.getJob?.()?.work === batch) : null; // Found again after it was moved.
    if (op === 'load') {
      if (holding) return { ok: true };
      const obj = stations.find(one => stationId(one) === station);
      if (!obj || typeof itemKey !== 'string' || typeof batch !== 'string') return { ok: false, message: 'That station is not there any more.' };
      return obj.takeGuestLoad({ itemKey, job, work: batch, characterId });
    }
    const obj = holding || (op === 'collect' && !batch ? stations.find(one => stationId(one) === station) : null);
    if (!obj) return { ok: false, message: 'That batch was already collected.' };
    return obj.takeGuestCollect({ characterId, emptied: op === 'emptied' });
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
    if (link.isHost) {
      if (homeQueue.length) placeHomes();
      if (at - scanAt >= SCAN_MS) { scanAt = at; tellChanges(false); }
      if (stuckIn.size) settlePlayer();
    } else {
      if ((window.FarmAccess?.ownCabinHomeId?.() || null) !== mineHome) rememberHome(); // Just accepted, or given another cabin.
      if (homeEdited) noteOwnHome(true);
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
    if (!link.isHost) window.CoopFarmAnimals?.install();
    lostLink = pending.size > 0 || homeEdited || work.size > 0; homeQueue = [];
    known = emptyState(); shown = emptyState(); waiting = barnRoomsStale = bodiesDue = false; stuckIn.clear();
    scanAt = herdAt = herdSentAt = herdSeenAt = -Infinity; herdSent = ''; herdList = null; seenRevision = undefined; seenBounds = window.FarmExpansion?.bounds;
  }
  function end() { window.FarmAnimals?.setHerdFollowed?.(false); link = null; }

  window.CoopFarmObjects = Object.freeze({
    init(injected) { deps = injected; },
    begin, end, frame, beforeTiles, everything, receive, onHerd, takeHome, onHomeDone,
    takeWork, onWorkDone, stationLoaded, stationEmptied, askStationDelivery, askHost,
    noteLayoutSaved() { if (link && !link.isHost) homeEdited = true; }, // From FarmEditor: every change to furniture ends in a save.
    takeSaveRequest() { const due = homeSaveDue; homeSaveDue = false; return due; }, // Their bag must be saved together with their home.
    debug: () => ({ waiting, pending: pending.size, asked: work.size, lists: Object.fromEntries(LIST_NAMES.map(name => [name, known.lists[name].size])), ...stats }),
  });
})();
