(() => {
  'use strict';

  // NPC scheduling: resolving what an NPC should be doing/where they should
  // be right now (resolveNpcScheduleTarget), the station registry that backs
  // it (registerNpcStations/resolveNpcStationTarget), and the on-duty check
  // other systems poll to see if a scheduled NPC has actually arrived
  // (isNpcOnDutyAtStation/listInstrumentPerformers, used by js/music-
  // minigame.js's ambient performance ticker).
  //
  // Pulled out of game.js's ~25k-line closure after two real bugs turned out
  // to live here and took real digging to find, both in resolveNpcScheduleTarget:
  // one where a schedule-overrides.json positionRedirect silently dropped a
  // station's toolKey/label metadata (an NPC still walked to the right tile
  // but never equipped their instrument or registered as on-duty), and one
  // in the walker's own wander-state handling (see game.js's makeNpcWalker)
  // that skipped the same toolKey-equip/on-duty logic entirely whenever a
  // station's wanderRadiusTiles put an NPC into 'station-wander' state.
  // Keeping this logic in one focused file — instead of interleaved among
  // combat/dialogue/rendering/pathfinding in the monolith — is meant to make
  // the next one of these easier to spot.
  //
  // window.__farmDebugTools (below) exists specifically so a bug like either
  // of those can be reproduced and verified in seconds via a headless test,
  // instead of waiting out a real (or simulated) day/night cycle — see
  // jumpTime/forceNpcToTestStation/forceNpcToRedirectedTestStation.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    walkerIndexById.clear(); walkerIndexList = null; walkerIndexAtMs = -Infinity;
    tothalShelterAssignments.clear(); // Do not retain a prior world's generated doorway references.
    floodShelterAssignmentsByNpcId.clear(); floodShelterTownAreaCache.clear();
    floodShelterTownBuildingLinks = null; floodShelterEmergencyWasActive = false;
  }

  function shouldDeferCavernLoad(area) {
    // Cave residents keep their logical schedule while unseen; generating their heavy SDF interior belongs to player entry, not an ambient NPC station lookup.
    return String(area || '').startsWith('map_i_den_') && deps?.getCurrentArea?.() !== area;
  }

  function npcMovementConfig() { return window.SCRATCHBONES_CONFIG?.game?.movement?.npc || {}; }

  function normalizeStationLabel(label) {
    return String(label || '').trim().toLowerCase();
  }

  // Registry of NPCs who perform an instrument at a specific station — each
  // NPC's own station/time window still lives in their scheduleHooks (see
  // hobunji-starter-npc-database.json); this just says which of their
  // stations counts as "performing" and which song they lead there. Add
  // future instrument NPCs here — js/music-minigame.js's leader/backup logic
  // treats every entry identically (whoever started playing first in a given
  // area leads, everyone else who joins falls in as backup — see
  // listInstrumentPerformers).
  const INSTRUMENT_NPC_DEFS = [
    // Foroji busks in the square on his day off (Naru) and plays the inn at
    // night after his shop shift the rest of the week — two stations, same
    // NPC, same song; only one can ever be on duty at once so
    // listInstrumentPerformers below never double-counts him.
    { npcId: 'foroji_funji', stationLabel: 'Playing Music in the Square', songId: 'when-the-kininjis-bloom' },
    { npcId: 'foroji_funji', stationLabel: 'Playing Music at the Inn', songId: 'when-the-kininjis-bloom' },
  ];

  // Generalizes the same idle/station/label gate the general-store and
  // carpenter "is this NPC on duty" checks use, for any station label
  // instead of one hardcoded shop.
  function isNpcOnDutyAtStation(walker, stationLabel) {
    const target = walker?.currentScheduleTarget || null;
    const label = normalizeStationLabel(target?.label);
    const isAtStation = walker?.state === 'idle' && target && Number.isFinite(target.c) && Number.isFinite(target.r)
      && Math.hypot(walker.root.position.x - (target.c + 0.5), walker.root.position.z - (target.r + 0.5)) <= (npcMovementConfig().arrivalRadiusTiles ?? 0.18);
    return isAtStation && label === normalizeStationLabel(stationLabel);
  }

  // Every INSTRUMENT_NPC_DEFS entry currently on duty — read by js/music-
  // minigame.js's ambient-performance ticker (who should be playing
  // ambiently right now) and by the player's own "Play" action (is there
  // someone nearby already leading to join instead).
  function listInstrumentPerformers() {
    const out = [];
    const recitalOwnsTown = window.FestivalSystem?.storyStagePending?.() === true; // One check for both discovery paths, including stale ordinary-town schedule leases.
    const muted = walker => recitalOwnsTown && (walker?.area === 'town' || walker?.area === 'map_hobunji_town'); // Other maps retain their independent musicians.
    for (const def of INSTRUMENT_NPC_DEFS) {
      const walker = deps.npcWalkers.find(w => w.rec?.id === def.npcId);
      if (walker && !muted(walker) && isNpcOnDutyAtStation(walker, def.stationLabel)) {
        out.push({ npcId: def.npcId, name: walker.rec?.name || def.npcId, area: walker.area, songId: def.songId });
      }
    }
    for (const walker of deps.npcWalkers) {
      const target = walker.currentScheduleTarget; // Any authored music station can host a performer, including temporary layouts.
      if (muted(walker) || out.some(entry => entry.npcId === walker.rec?.id) || target?.toolKey !== 'kurraya' || !target.roles?.includes('music-performance') || !isNpcOnDutyAtStation(walker, target.label)) continue;
      const songId = INSTRUMENT_NPC_DEFS.find(def => def.npcId === walker.rec?.id)?.songId || 'when-the-kininjis-bloom';
      out.push({ npcId: walker.rec.id, name: walker.rec.name || walker.rec.id, area: walker.area, songId });
    }
    return out;
  }

  function parseNpcTimeMinutes(t) { const m = String(t || '').match(/^(\d{1,2}):(\d{2})$/); return m ? Number(m[1]) * 60 + Number(m[2]) : null; }
  function currentGameMinutes() { return Math.round(window.CalendarSystem.getHour() * 60); }
  function isNowWithinNpcRuleWindow(now, start, end) {
    if (start === null || end === null) return false;
    if (start <= end) return now >= start && now < end;
    return now >= start || now < end;
  }

  // A rule may restrict itself to one or more weekdays via "day" (single
  // name) or "days" (array); rules with neither run every day.
  function isNpcRuleActiveOnDay(rule, weekday = window.CalendarSystem.currentWeekdayName()) {
    if (rule.day) return rule.day === weekday;
    if (rule.days) return rule.days.includes(weekday);
    return true;
  }

  function weekdayOfNpcRuleStart(now, start, end) {
    const today = window.CalendarSystem.currentWeekdayName(); // Used for ordinary rules and the start of overnight ones.
    if (!(start > end && now < end)) return today;
    const index = VISITOR_WEEKDAYS.indexOf(today); // Finds the preceding weekday when a rule started before midnight.
    return index < 0 ? today : VISITOR_WEEKDAYS[(index + VISITOR_WEEKDAYS.length - 1) % VISITOR_WEEKDAYS.length];
  }

  const VISITOR_WEEKDAYS = ['Anan', 'Hronu', 'Kruru', 'Muunu', 'Naru', 'Tothu', 'Uung']; // Used to compare recurring visitor windows on one canonical Sunday-first week.
  function visitorWeekMinute(day, time) {
    const dayIndex = VISITOR_WEEKDAYS.indexOf(day); // Used to place an authored weekday on the weekly visitor timeline.
    const minute = parseNpcTimeMinutes(time); // Used to place the authored arrival/departure clock time on that day.
    return dayIndex >= 0 && minute !== null ? dayIndex * 1440 + minute : null;
  }
  const presenceProviders = new Map(); // NPC-keyed event windows reuse visitor arrival/departure and flood sheltering.
  function registerPresenceProvider(npcId, provider) {
    if (!npcId) return false;
    if (typeof provider === 'function') presenceProviders.set(String(npcId), provider);
    else presenceProviders.delete(String(npcId));
    targetRevision += 1; // Visitor registration invalidates cached destinations, including departures.
    return true;
  }
  function hasPresenceSchedule(rec) { return !!rec?.visitorPresence || presenceProviders.has(rec?.id); }
  function getVisitorPresence(rec) {
    const provided = presenceProviders.get(rec?.id)?.(rec);
    if (provided) return provided;
    const presence = rec?.visitorPresence; // Used as the optional recurring lifecycle authored by schedule-overrides.json.
    if (!presence?.entrance || !Array.isArray(presence.visits)) return null;
    const dayIndex = VISITOR_WEEKDAYS.indexOf(window.CalendarSystem.currentWeekdayName()); // Used to locate the current game time within the visitor week.
    const current = dayIndex * 1440 + currentGameMinutes(); // Used to test all authored visit windows without date-specific state.
    const activeVisit = presence.visits.find(visit => {
      const arrival = visitorWeekMinute(visit.arrivalDay, visit.arrivalTime);
      let departure = visitorWeekMinute(visit.departureDay, visit.departureTime); // Used as the exclusive visit endpoint.
      if (arrival === null || departure === null) return false;
      if (departure <= arrival) departure += 7 * 1440;
      return (current >= arrival && current < departure) || (current + 7 * 1440 >= arrival && current + 7 * 1440 < departure);
    }) || null;
    return { active: !!activeVisit, visit: activeVisit, entrance: presence.entrance };
  }

  function hashNpcIdToIndex(id, mod) {
    let h = 0;
    const s = String(id || '');
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h) % mod;
  }

  const npcStationsById = new Map(); // stationId → { id, label, area, c, r, rotY, pose, toolKey, toolIntervalSec, ... }
  const logicalStationsById = new Map(); // Authored station metadata, independent of any rendered building.
  const mapStationIds = new Map(); // Area-owned station IDs removed when its editable map/layout is replaced.
  const floodShelterAssignmentsByNpcId = new Map(); // Used to keep each NPC committed to one shelter/seat for the whole flood emergency instead of retargeting every planner tick.
  let floodShelterTownBuildingLinks = null; // Used to cache direct town-to-building doors for one emergency; cleared when schedules resume.
  let floodShelterEmergencyWasActive = false; // Used to clear cached shelter commitments once flood hysteresis releases.
  const floodShelterTownAreaCache = new Map(); // area -> bool; resolveNpcScheduleTarget runs per NPC per frame, so the town-exposure BFS is memoized for one emergency.
  const WALKER_INDEX_TTL_MS = 100; // Refreshes the shared NPC id index at most ten times per second, including normal scheduling.
  const walkerIndexById = new Map(); // NPC id -> live walker, shared by agenda presence checks and both shelter paths.
  let walkerIndexList = null; // Array identity used to invalidate the shared index after scene/world reinitialization.
  let walkerIndexLength = -1; // Array count used to invalidate additions/removals immediately.
  let walkerIndexAtMs = -Infinity; // Time of last rebuild, preventing per-NPC linear scans at 6 Hz.
  let walkerIndexBuilds = 0; // Mobile diagnostic counts roster index rebuilds.
  function walkerForNpcId(id) {
    if (id === null || id === undefined) return null;
    const walkers = deps?.npcWalkers || [];
    const at = typeof performance !== 'undefined' ? performance.now() : Date.now(); // Scheduler uses this same monotonic browser clock.
    if (walkers !== walkerIndexList || walkers.length !== walkerIndexLength
        || at < walkerIndexAtMs || at - walkerIndexAtMs >= WALKER_INDEX_TTL_MS) {
      walkerIndexById.clear();
      for (const walker of walkers) if (walker?.rec?.id !== undefined) walkerIndexById.set(walker.rec.id, walker);
      walkerIndexList = walkers;
      walkerIndexLength = walkers.length;
      walkerIndexAtMs = at;
      walkerIndexBuilds++;
    }
    return walkerIndexById.get(id) || null;
  }

  // Optional ambient gaze target — see game.js's _applyNpcAmbientLook, which
  // reads this off whatever station an idling/seated NPC currently resolves
  // to and aims their neck joint at it (e.g. the temple's spirit_communion
  // benches/eldress station all point at the campfire's tile). `col`/`row`
  // are in the station's own area; `height` (world units above that tile's
  // floor) is optional and defaults to a low, fire-appropriate value.
  function normalizeStationLookAt(lookAt) {
    if (!lookAt || !Number.isFinite(lookAt.col) || !Number.isFinite(lookAt.row)) return null;
    return { col: lookAt.col, row: lookAt.row, height: Number.isFinite(lookAt.height) ? lookAt.height : undefined };
  }

  function normalizeNpcStation(station, fallbackArea) {
    if (!station || !station.id) return null;
    const c = station.c ?? station.col;
    const r = station.r ?? station.row;
    if (!Number.isFinite(c) || !Number.isFinite(r)) return null;
    return {
      id: station.id,
      label: station.label || station.id,
      area: deps.normalizeNpcArea(station.area || station.mapId || fallbackArea || 'farm'),
      c, r,
      rotY: Number.isFinite(station.rotY) ? station.rotY : 0,
      pose: station.pose || 'stand',
      floorSeat: station.floorSeat === true, // Authored ground seats use the existing seated pose without a furniture instance.
      furnitureKey: (deps.decorativeFurnitureDefs?.[station.furnitureKey] ? station.furnitureKey : '')
        || deps.getDecorativeFurnitureKeyByItemKey?.(station.furnitureKey)
        || station.furnitureKey
        || deps.getDecorativeFurnitureKeyByItemKey?.(station.sourceFurnitureKey)
        || (deps.decorativeFurnitureDefs?.[station.sourceFurnitureKey] ? station.sourceFurnitureKey : ''),
      seatIndex: Number.isFinite(station.seatIndex) ? station.seatIndex : 0,
      furnitureId: station.furnitureId || '', // Optional explicit chair instance, shared by table membership and seated pose resolution.
      tableId: station.tableId || '', // Authored relationship; never guessed from nearby tables.
      toolKey: station.toolKey || '',
      toolIntervalSec: Number.isFinite(station.toolIntervalSec) ? station.toolIntervalSec : 0,
      toolAnimStyle: station.toolAnimStyle || '',
      // Multi-tile wander footprint around this station's root tile — see
      // game.js's makeNpcWalker's _updateStationWander/_pickStationWanderTile.
      // wanderMode 'radius' (default) samples a random offset within
      // wanderRadiusTiles of (c,r); 'shape' instead picks uniformly among the
      // hand-painted wanderShapeTiles (each a [dc,dr] offset from (c,r),
      // authored in the Map Editor's station paint tool) — lets an author
      // cover an irregular region a circle can't express (an L-shaped yard, a
      // field that hugs a path, etc). Neither set (radius 0, empty shape)
      // keeps the plain behavior: an NPC freezes exactly at (c,r). A toolKey
      // station never wanders regardless (see game.js's makeNpcWalker) — an
      // NPC has to actually stay at their tool/instrument to use it.
      wanderRadiusTiles: Number.isFinite(station.wanderRadiusTiles) ? Math.max(0, station.wanderRadiusTiles) : 0,
      wanderMode: station.wanderMode === 'shape' ? 'shape' : 'radius',
      wanderShapeTiles: Array.isArray(station.wanderShapeTiles)
        ? station.wanderShapeTiles.filter(t => Array.isArray(t) && Number.isFinite(t[0]) && Number.isFinite(t[1]))
        : [],
      // Semantic destination roles this station advertises (design doc
      // §13/§14 — "Stations Become World Affordances"), e.g. 'music-
      // performance' or 'sit'. Optional and purely additive: a station with
      // no roles authored is simply never returned by findStationsByRole
      // below, and every existing exact-stationId lookup is unaffected.
      roles: Array.isArray(station.roles) ? station.roles.filter(r => typeof r === 'string' && r) : [],
      festivalLocaleKind: station.festivalLocaleKind || '', // Lets the festival controller recognize dancing and dining targets after normalizing the station.
      festivalLocaleParent: station.festivalLocaleParent || '', // Keeps a stable movable locale identity when players relocate its root in the editor.
      festivalRole: station.festivalRole || '', // Preserves guest/musician/diner semantics across the existing pathfinding registry.
      festivalNpcId: station.festivalNpcId || '', // Preserves named host assignment without cloning or mutating NPC schedules.
      lookAt: normalizeStationLookAt(station.lookAt),
    };
  }
  function registerNpcStations(stations, fallbackArea) {
    let changed = false; // Dynamic map/station registration invalidates cached NPC destinations.
    (stations || []).forEach(st => {
      const normalized = normalizeNpcStation(st, fallbackArea);
      if (normalized) { npcStationsById.set(normalized.id, normalized); changed = true; }
    });
    if (changed) targetRevision++;
  }
  // Agenda data names chairs by tile (furniture_chair_<area>_<col>_<row>),
  // but a chair with a furniture instance id registers as
  // furniture_chair_<area>_<furnitureId>. A tile-form id that is not
  // registered resolves to the chair on that tile, under its real id, so
  // occupancy and seating see one seat.
  const TILE_CHAIR_ID = /^furniture_chair_(.+)_(\d+)_(\d+)$/;
  function chairOnTile(stationId, stations = npcStationsById) {
    const match = TILE_CHAIR_ID.exec(String(stationId || ''));
    if (!match) return null;
    const area = match[1], c = Number(match[2]), r = Number(match[3]);
    for (const station of stations.values()) {
      if (station.area === area && station.c === c && station.r === r && station.pose === 'sit'
        && String(station.id).startsWith('furniture_chair_')) return station;
    }
    return null;
  }
  function replaceLogicalMapStations(entries) {
    logicalStationsById.clear();
    for (const { area, stations } of entries || []) for (const source of stations || []) {
      const station = normalizeNpcStation(source, area);
      if (station) logicalStationsById.set(station.id, station);
    }
    targetRevision++;
  }
  function logicalStationAvailable(station) {
    return station && shouldDeferUnoccupiedLoad(station.area) && !deps.buildingScenes?.get?.(station.area);
  }
  function shouldDeferUnoccupiedLoad(area) {
    return !!area && area !== deps.getCurrentArea?.() && !(window.ActorRegistry?.isAnyPlayerInArea?.(area));
  }
  function resolveNpcStationTarget(stationId, { deferUnoccupied = false } = {}) {
    const candidate = deferUnoccupied ? logicalStationsById.get(stationId) || chairOnTile(stationId,logicalStationsById) : null;
    const station = npcStationsById.get(stationId) || chairOnTile(stationId)
      || (logicalStationAvailable(candidate) ? candidate : null);
    return station ? { ...station, stationId: station.id } : null;
  }
  function replaceMapNpcStations(stations, area) {
    const priorIds = mapStationIds.get(area); // Empty replacement maps may remove every old station without introducing a new one.
    if (priorIds?.size) targetRevision++;
    for (const id of priorIds || []) npcStationsById.delete(id);
    registerNpcStations(stations, area);
    mapStationIds.set(area, new Set((stations || []).map(station => normalizeNpcStation(station, area)?.id).filter(Boolean)));
  }

  // Every registered station advertising `role`, optionally narrowed to one
  // area — the semantic counterpart to resolveNpcStationTarget's exact-id
  // lookup, used by npc-activities.js's goToRole so an agenda beat can say
  // "any music-performance spot" instead of a literal station id (design
  // doc §15). Returned objects have the same shape resolveNpcStationTarget
  // produces (station data + `stationId`).
  function findStationsByRole(role, { area, deferUnoccupied = false } = {}) {
    const out = [];
    for (const station of npcStationsById.values()) {
      if (!station.roles || !station.roles.includes(role)) continue;
      if (area && station.area !== area) continue;
      out.push({ ...station, stationId: station.id });
    }
    if (deferUnoccupied) for (const station of logicalStationsById.values()) {
      if (!logicalStationAvailable(station) || npcStationsById.has(station.id) || !station.roles?.includes(role)
          || (area && station.area !== area)) continue;
      out.push({ ...station, stationId: station.id });
    }
    return out;
  }

  function _townFloodEmergencyActive() {
    const storm = (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01; // Town residents seek real indoor stations while the entire wilderness is stormbound.
    const active = !!window.WaterSystem?.isTownFloodEmergency?.() || storm; // Reuse the existing shelter assignment/seat reservation pipeline.
    if (!active && floodShelterEmergencyWasActive) {
      floodShelterAssignmentsByNpcId.clear();
      floodShelterTownBuildingLinks = null;
      floodShelterTownAreaCache.clear();
    }
    floodShelterEmergencyWasActive = active;
    return active;
  }

  function _townBuildingShelterLinks() {
    if (floodShelterTownBuildingLinks?.length) return floodShelterTownBuildingLinks;
    const areaLinksFrom = window.NpcPathfinding?.areaLinksFrom;
    if (typeof areaLinksFrom !== 'function') return [];
    let links = [];
    try {
      links = (areaLinksFrom('town', { warmBuildings: false }) || []).filter(link =>
        deps.isBuildingArea?.(link?.toArea)
        && Number.isFinite(link?.exit?.c) && Number.isFinite(link?.exit?.r));
    } catch (error) {
      window.__farmLog?.('[flood shelter] unable to inspect town building doors: ' + (error?.message || error), 'warn');
      return [];
    }
    if (links.length) floodShelterTownBuildingLinks = links.map(link => ({
      toArea: link.toArea,
      exit: { c: link.exit.c, r: link.exit.r },
      spawn: link.spawn ? { c: link.spawn.c, r: link.spawn.r } : null, // Preserve the door graph's indoor arrival without warming it.
    }));
    return floodShelterTownBuildingLinks || [];
  }

  function _firstTownHopToArea(area) {
    if (!area || area === 'town') return null;
    try { return window.NpcPathfinding?.findNpcAreaLink?.('town', area, { warmBuildings: false }) || null; }
    catch { return null; }
  }

  function _areaBelongsToTown(area, shelterLinks) {
    const normalized = deps.normalizeNpcArea(area || '');
    if (normalized === 'town') return true;
    if (floodShelterTownAreaCache.has(normalized)) return floodShelterTownAreaCache.get(normalized);
    const hop = _firstTownHopToArea(normalized);
    const belongs = !!hop && shelterLinks.some(link => link.toArea === hop.toArea);
    floodShelterTownAreaCache.set(normalized, belongs);
    return belongs;
  }

  function _scheduledTownAnchor(normalTarget, walker) {
    const targetArea = deps.normalizeNpcArea(normalTarget?.area || '');
    if (targetArea === 'town' && Number.isFinite(normalTarget?.c) && Number.isFinite(normalTarget?.r)) {
      return { c: normalTarget.c, r: normalTarget.r };
    }
    const hop = _firstTownHopToArea(targetArea);
    if (Number.isFinite(hop?.exit?.c) && Number.isFinite(hop?.exit?.r)) {
      return { c: hop.exit.c, r: hop.exit.r };
    }
    if (walker?.area === 'town' && Number.isFinite(walker.root?.position?.x) && Number.isFinite(walker.root?.position?.z)) {
      return { c: walker.root.position.x - 0.5, r: walker.root.position.z - 0.5 };
    }
    return null;
  }

  function _shelterSeatIsTaken(station, npcId) {
    const stationId = station?.stationId || station?.id;
    if (!stationId) return true;
    for (const [otherNpcId, assignment] of floodShelterAssignmentsByNpcId) {
      if (otherNpcId !== npcId && assignment?.stationId === stationId) return true; // Used to prevent same-tick flood evacuees from reserving one chair before walker targets catch up.
    }
    if (window.NpcActivities?.isStationOccupied) {
      return window.NpcActivities.isStationOccupied(station, { npcId });
    }
    return (deps.npcWalkers || []).some(walker =>
      walker.rec?.id && walker.rec.id !== npcId && walker.currentScheduleTarget?.stationId === stationId);
  }

  function _buildingExitTile(area) {
    const scene = deps.buildingScenes?.get?.(area); // Used as a guaranteed walkable indoor fallback when a shelter has no available sit station.
    const exit = scene?.transitions?.find?.(transition => transition?.target === 'exit_building');
    return Number.isFinite(exit?.col) && Number.isFinite(exit?.row) ? { c: exit.col, r: exit.row } : null;
  }

  function _pickShelterSeat(rec, assignment) {
    if (assignment.stationId) {
      const existing = resolveNpcStationTarget(assignment.stationId);
      if (existing && existing.area === assignment.buildingArea && !_shelterSeatIsTaken(existing, rec.id)) return existing;
      assignment.stationId = null;
    }
    const seats = findStationsByRole('sit', { area: assignment.buildingArea })
      .filter(station => !_shelterSeatIsTaken(station, rec.id));
    if (!seats.length) return null;
    const indoorEntry = _buildingExitTile(assignment.buildingArea); // Used to prefer a nearby free chair rather than an arbitrary far-corner seat.
    seats.sort((a, b) => {
      const da = indoorEntry ? Math.hypot(a.c - indoorEntry.c, a.r - indoorEntry.r) : 0;
      const db = indoorEntry ? Math.hypot(b.c - indoorEntry.c, b.r - indoorEntry.r) : 0;
      return da - db || String(a.stationId || a.id).localeCompare(String(b.stationId || b.id));
    });
    const chosen = seats[0];
    assignment.stationId = chosen.stationId || chosen.id;
    return chosen;
  }

  function _floodShelterTarget(rec, assignment, logical = false) {
    const storm = (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01; // Only changes human-facing labels; uses identical real building/seat logic.
    const seeking = storm ? 'Seeking blizzard shelter' : 'Seeking flood shelter';
    const sheltered = storm ? 'Sheltering from Tothal blizzard' : 'Sheltering from flood';
    if (logical && !(window.OffAreaNpcTick?.isMapObserved?.('town') ?? (deps.getCurrentArea?.() === 'town' || window.ActorRegistry?.isAnyPlayerInArea?.('town')))) {
      // A doorway's authored indoor spawn is enough to represent sheltering.
      // Do not warm the interior, reserve chairs, or pathfind while unobserved.
      const c = assignment.stayC ?? assignment.spawnC;
      const r = assignment.stayR ?? assignment.spawnR;
      if (Number.isFinite(c) && Number.isFinite(r)) return { area: assignment.buildingArea, c, r, pose: 'stand', activity: sheltered, logicalShelter: true };
      return { area: 'town', c: assignment.entranceC, r: assignment.entranceR, pose: 'stand', activity: seeking, logicalShelter: true };
    }
    const scene = deps.buildingScenes?.get?.(assignment.buildingArea);
    if (!scene) {
      // buildingScenes holds a null sentinel while a load is in flight; loadBuildingScene
      // does not dedupe that state, so only kick it off when nothing is loading yet.
      if (!deps.buildingScenes?.has?.(assignment.buildingArea)) deps.loadBuildingScene?.(assignment.buildingArea);
      return {
        area: 'town', c: assignment.entranceC, r: assignment.entranceR, pose: 'stand',
        activity: seeking, floodShelterWaitingForInterior: true,
      };
    }

    const seat = _pickShelterSeat(rec, assignment);
    if (seat) return { ...seat, stationId: seat.stationId || seat.id, pose: 'sit', activity: sheltered };

    const fallback = assignment.scheduledArea === assignment.buildingArea
      && Number.isFinite(assignment.scheduledC) && Number.isFinite(assignment.scheduledR)
      ? { c: assignment.scheduledC, r: assignment.scheduledR }
      : (Number.isFinite(assignment.stayC) && Number.isFinite(assignment.stayR)
        ? { c: assignment.stayC, r: assignment.stayR }
        : _buildingExitTile(assignment.buildingArea));
    if (!fallback) {
      return {
        area: 'town', c: assignment.entranceC, r: assignment.entranceR, pose: 'stand',
        activity: seeking, floodShelterWaitingForInterior: true,
      };
    }
    return { area: assignment.buildingArea, c: fallback.c, r: fallback.r, pose: 'stand', activity: sheltered };
  }

  function applyTownFloodShelter(rec, normalTarget, options = {}) {
    if (!normalTarget && (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01) {
      const walker = walkerForNpcId(rec?.id); // Shared indexed lookup also serves unscheduled residents.
      if (walker?.area === 'town' && Number.isFinite(walker.root?.position?.x) && Number.isFinite(walker.root?.position?.z))
        normalTarget = { area: 'town', c: walker.root.position.x - 0.5, r: walker.root.position.z - 0.5, activity: 'Seeking blizzard shelter' };
    }
    if (!normalTarget || !_townFloodEmergencyActive()) return normalTarget;
    const shelterLinks = _townBuildingShelterLinks();
    if (!shelterLinks.length) return normalTarget;
    const walker = walkerForNpcId(rec?.id); // Includes anyone actually outdoors without rescanning all NPCs.
    const storm = (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01; // Town shelter is not a destination for residents currently in another region.
    if (storm && walker?.area && !_areaBelongsToTown(walker.area, shelterLinks)) {
      floodShelterAssignmentsByNpcId.delete(rec?.id);
      return normalTarget;
    }
    let assignment = floodShelterAssignmentsByNpcId.get(rec?.id);

    if (!assignment) {
      const targetArea = deps.normalizeNpcArea(normalTarget.area || '');
      const walkerArea = walker?.area ? deps.normalizeNpcArea(walker.area) : null;
      const walkerInTown = !!walkerArea && _areaBelongsToTown(walkerArea, shelterLinks);
      const townExposed = storm && walkerArea ? walkerInTown : _areaBelongsToTown(targetArea, shelterLinks) || walkerInTown;
      if (!townExposed) return normalTarget;

      // Already indoors in a town building → shelter in place. Routing them to
      // the building nearest their outdoor schedule spot would walk them back
      // out through the flooded street, which is exactly what this avoids.
      const walkerHop = walkerArea !== 'town' && deps.isBuildingArea?.(walkerArea) && _areaBelongsToTown(walkerArea, shelterLinks)
        ? _firstTownHopToArea(walkerArea) : null;
      let closest = null;
      if (walkerHop && Number.isFinite(walkerHop.exit?.c) && Number.isFinite(walkerHop.exit?.r)) {
        closest = { toArea: walkerArea, exit: walkerHop.exit, spawn: walkerHop.spawn };
      } else {
        const anchor = _scheduledTownAnchor(normalTarget, walker);
        if (!anchor) return normalTarget;
        closest = [...shelterLinks].sort((a, b) =>
          Math.hypot(a.exit.c - anchor.c, a.exit.r - anchor.r) - Math.hypot(b.exit.c - anchor.c, b.exit.r - anchor.r))[0];
      }
      if (!closest) return normalTarget;
      const staysInPlace = closest.toArea === walkerArea
        && Number.isFinite(walker?.root?.position?.x) && Number.isFinite(walker?.root?.position?.z);

      assignment = {
        buildingArea: closest.toArea,
        entranceC: closest.exit.c,
        entranceR: closest.exit.r,
        spawnC: closest.spawn?.c, spawnR: closest.spawn?.r, // Authored indoor anchor for the unobserved simulation.
        stayC: staysInPlace ? walker.root.position.x - 0.5 : null, // Seatless in-place shelter keeps the NPC where they already stand indoors.
        stayR: staysInPlace ? walker.root.position.z - 0.5 : null,
        scheduledArea: targetArea,
        scheduledC: Number.isFinite(normalTarget.c) ? normalTarget.c : null,
        scheduledR: Number.isFinite(normalTarget.r) ? normalTarget.r : null,
        stationId: null,
      };
      floodShelterAssignmentsByNpcId.set(rec.id, assignment);
    }

    const shelter = _floodShelterTarget(rec, assignment, options.logical || options.deferUnoccupied);
    return {
      ...shelter,
      semanticActivity: 'floodShelter',
      obligation: 'critical',
      plannerSource: (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01 ? 'tothal-blizzard' : 'flood-emergency',
      plannerStatus: 'READY',
      floodShelter: true,
      tothalBlizzardShelter: (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01,
      floodShelterBuildingArea: assignment.buildingArea,
      floodShelterScheduledArea: assignment.scheduledArea,
      floodShelterScheduledC: assignment.scheduledC,
      floodShelterScheduledR: assignment.scheduledR,
    };
  }

  function floodShelterSnapshot(npcId) {
    const assignment = npcId ? floodShelterAssignmentsByNpcId.get(String(npcId)) || null : null; // Used by mobile-friendly debug output for one NPC without dumping every schedule record.
    return {
      emergency: _townFloodEmergencyActive(),
      tothalBlizzard: (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01,
      water: window.WaterSystem?.debugFloodSnapshot?.()?.town || null,
      assignment: assignment ? { ...assignment } : null,
      assignmentCount: floodShelterAssignmentsByNpcId.size,
      shelters: (floodShelterTownBuildingLinks || (_townFloodEmergencyActive() ? _townBuildingShelterLinks() : []))
        .map(link => ({ area: link.toArea, c: link.exit.c, r: link.exit.r })),
    };
  }

  const _scheduleFallbackLogKeys = new Set(); // Bounded recent warning keys, shared by missing stations and timed default fallbacks.
  const MAX_SCHEDULE_LOG_KEYS = 512; // Prevents diagnostic log deduplication from growing forever on long-running worlds.
  function logScheduleKeyOnce(key) {
    if (_scheduleFallbackLogKeys.has(key)) return false;
    _scheduleFallbackLogKeys.add(key);
    if (_scheduleFallbackLogKeys.size > MAX_SCHEDULE_LOG_KEYS) _scheduleFallbackLogKeys.delete(_scheduleFallbackLogKeys.values().next().value);
    return true;
  }
  function logScheduleFallbackOnce(rec, kind, area, c, r) {
    const minuteBucket = Math.floor(currentGameMinutes() / 10);
    const key = [rec?.id || 'npc', kind, deps.getCurrentArea(), area, c, r, minuteBucket].join('|');
    if (!logScheduleKeyOnce(key)) return;
    window.__farmLog?.(`[schedule] ${rec?.id || 'npc'}: no rule matched (playerMap=${deps.getCurrentArea()}) → fallback ${kind} area=${area} c=${c} r=${r}`, 'warn');
  }

  // The original, unmodified resolver: scheduleHooks.rules[] (time+day
  // windowed, stationId or raw c/r with sourceStationId metadata restore) →
  // shared schedules → defaultStationId → defaultPosition → legacy world
  // path → null. Every existing NPC's authored content still runs through
  // this exact function, unchanged — it's now the "legacyScheduleActivity"
  // activity's implementation (see npc-activities.js) and the sole resolver
  // for any NPC with no authored `agenda`. Renamed (from
  // resolveNpcScheduleTarget) so that name could become the new
  // agenda/planner-aware bridge below without disturbing this function's
  // own logic at all.
  // A rule with `seatRole` names a room, not a chair: the seat is picked from
  // whatever that room has registered once it is loaded, then held.
  const heldRuleSeats = new Map(); // npcId|area|role -> stationId
  function pickRoomSeat(rec, role, area, options) {
    const free = findStationsByRole(role, { area, deferUnoccupied: options.deferUnoccupied })
      .filter(s => !window.FurnitureTableSystem?.isSeatTaken?.(area, s, rec?.id))
      .sort((a, b) => a.stationId.localeCompare(b.stationId));
    if (!free.length) return null;
    const key = `${rec?.id}|${area}|${role}`;
    const seat = free.find(s => s.stationId === heldRuleSeats.get(key))
      || free[hashNpcIdToIndex(rec?.id, free.length)];
    heldRuleSeats.set(key, seat.stationId);
    return seat;
  }
  // A household can use a parent's authored home even outside that parent's
  // own sleeping window. Raw redirects must preserve the same station metadata.
  function resolveNpcRulePosition(rec, rule) {
    const hooks = rec?.scheduleHooks || {}; // Supplies the authored default map.
    const c = rule.c ?? rule.position?.c;
    const r = rule.r ?? rule.position?.r;
    const area = deps.normalizeNpcArea(rule.area ?? rule.mapId ?? hooks.defaultMapId ?? 'town');
    if (Number.isFinite(c) && Number.isFinite(r)) {
      // A positionRedirect (see local-db-overrides.js's _applyPositionRedirect)
      // moves a station-backed rule to a raw c/r without rewriting the map file —
      // it deletes rule.stationId, so this branch runs instead of the stationId
      // one above, and a bare {area,c,r} target carries none of the original
      // station's label/toolKey/pose/etc. That's fine for plain wandering rules,
      // but for a redirected rule it silently drops everything that made the
      // station meaningful (an NPC still walks to the right tile but never picks
      // up their toolKey item or matches any label-based on-duty check, e.g.
      // isNpcOnDutyAtStation/listInstrumentPerformers). The redirect preserves
      // sourceStationId exactly so it can be re-attached here.
      const sourceStation = rule.sourceStationId ? npcStationsById.get(rule.sourceStationId) : null;
      if (sourceStation) {
        const { id: _id, c: _sc, r: _sr, area: _sarea, ...stationMetadata } = sourceStation;
        return { ...stationMetadata, area, c, r, routeId: rule.routeId || null, activity: rule.activity || '' };
      }
      return { area, c, r, routeId: rule.routeId || null, activity: rule.activity || '' };
    }
    return null;
  }
  function resolveNpcRuleLocation(rec, rule, options = {}) {
    if (!rule || rule.contentIncomplete) return null;
    const station = rule.stationId && resolveNpcStationTarget(rule.stationId, options);
    return station ? { ...station, routeId: rule.routeId || null, activity: rule.activity || '' }
      : resolveNpcRulePosition(rec, rule);
  }
  function resolveLegacyNpcScheduleTarget(rec, options = {}) {
    const hooks = rec?.scheduleHooks || {};
    const now = currentGameMinutes();
    for (const rule of hooks.rules || []) {
      if (rule.contentIncomplete) continue; // flagged by the Schedule Editor / migration — not a real target yet
      const start = parseNpcTimeMinutes(rule.start ?? rule.from);
      const end   = parseNpcTimeMinutes(rule.end   ?? rule.to);
      const ruleActive = isNowWithinNpcRuleWindow(now, start, end)
        && isNpcRuleActiveOnDay(rule, weekdayOfNpcRuleStart(now, start, end)); // Early-morning tail belongs to the preceding scheduled weekday.
      if (ruleActive && (rule.stationId || rule.seatRole)) {
        const seatArea = rule.seatRole && deps.normalizeNpcArea(rule.area ?? rule.mapId ?? hooks.defaultMapId ?? 'town');
        const stationTarget = rule.seatRole ? pickRoomSeat(rec, rule.seatRole, seatArea, options)
          : resolveNpcStationTarget(rule.stationId, options);
        if (stationTarget) return { ...stationTarget, routeId: rule.routeId || null, activity: rule.activity || '' };
        // The station's building scene may simply not have been visited/loaded
        // yet this session (its npcStations only register once it loads) —
        // warm it up so the lookup succeeds on a later tick, and throttle the
        // warning instead of spamming it every tick until that load completes.
        const missingArea = deps.normalizeNpcArea(rule.area ?? rule.mapId ?? hooks.defaultMapId ?? 'town');
        const deferredCavern = shouldDeferCavernLoad(missingArea);
        const deferScene = deferredCavern || (options.deferUnoccupied && shouldDeferUnoccupiedLoad(missingArea)); // Used to prevent remote den carving and to report why the station is still unregistered.
        if (deps.isBuildingArea(missingArea) && !deferScene && !deps.buildingScenes.has(missingArea)) deps.loadBuildingScene(missingArea);
        const wanted = rule.stationId || `any ${rule.seatRole} seat`;
        const warnKey = `${rec?.id || 'npc'}|${wanted}`;
        if (logScheduleKeyOnce(warnKey)) {
          window.__farmLog?.(`[schedule] ${rec?.id || 'npc'}: stationId "${wanted}" not found (${deferredCavern ? 'cave scene deferred until player entry' : deferScene ? 'unoccupied scene deferred until player entry' : `warming up ${missingArea}`})`, 'warn');
        }
      }
      if (ruleActive) {
        const positionTarget = resolveNpcRulePosition(rec, rule);
        if (positionTarget) return positionTarget;
      }
    }
    for (const shared of deps.getSharedSchedules()) {
      if (!shared || shared.contentIncomplete) continue;
      const start = parseNpcTimeMinutes(shared.from), end = parseNpcTimeMinutes(shared.to);
      if (!isNowWithinNpcRuleWindow(now, start, end)) continue;
      if (weekdayOfNpcRuleStart(now, start, end) !== shared.day) continue;
      if (shared.appliesToTag && !(rec?.tags || []).includes(shared.appliesToTag)) continue;
      if ((shared.excludeNpcIds || []).includes(rec?.id)) continue;
      const ids = shared.stationIds || [];
      if (!ids.length) continue;
      const target = resolveNpcStationTarget(ids[hashNpcIdToIndex(rec?.id, ids.length)], options);
      if (target) return { ...target, activity: shared.label || shared.id || 'Shared Event' };
    }
    if (hooks.defaultStationId) {
      const stationTarget = resolveNpcStationTarget(hooks.defaultStationId, options);
      if (stationTarget) return stationTarget;
      const missingDefaultKey = `${rec?.id || 'npc'}|default|${hooks.defaultStationId}`; // Warn once per missing default instead of once per rendered frame.
      if (logScheduleKeyOnce(missingDefaultKey)) window.__farmLog?.(`[schedule] ${rec?.id || 'npc'}: defaultStationId "${hooks.defaultStationId}" not found`, 'warn');
    }
    // contentIncomplete NPCs (flagged by the migration/Schedule Editor — e.g.
    // a defaultPosition that was only ever a {0,0} placeholder) skip the
    // raw-position fallback entirely rather than spawn at a made-up tile;
    // they fall through to "no target" below, which game.js's
    // spawnScheduledNpcs()/_retrySpawnDeferredNpcs() already treat as "defer
    // and retry" instead of a visible glitch.
    if (!hooks.contentIncomplete && hooks.defaultPosition && Number.isFinite(hooks.defaultPosition.c) && Number.isFinite(hooks.defaultPosition.r)) {
      const defArea = deps.normalizeNpcArea(hooks.defaultPosition.area || hooks.defaultMapId || 'town');
      logScheduleFallbackOnce(rec, 'defaultPosition', defArea, hooks.defaultPosition.c, hooks.defaultPosition.r);
      return { ...hooks.defaultPosition, area: defArea };
    }
    const legacy = deps.getWorldNpcPaths().find(p => p.npcId === rec?.id);
    if (legacy?.nodes?.length) { const [c, r] = legacy.nodes[legacy.nodes.length - 1]; const legArea = deps.normalizeNpcArea(legacy.area || 'farm'); logScheduleFallbackOnce(rec, 'legacy path', legArea, c, r); return { area: legArea, c, r, legacyPath: legacy }; }
    return null;
  }

  function hasExistingNpcWalker(rec) {
    return !!walkerForNpcId(rec?.id); // Normal agenda presence checks share the same O(N)-per-batch index.
  }

  // The real entry point every call site in game.js uses (spawnScheduledNpcs,
  // _retrySpawnDeferredNpcs, the walker's own per-frame update(), and
  // catchNpcsOnPlayerAreaTransition). Delegates to
  // window.NpcActivityPlanner — the Agenda + Activity Planner redesign —
  // when it's loaded, which is what actually fixes the "NPC freezes forever
  // because an authored destination is missing/renamed/unavailable"
  // failure mode: resolveLegacyNpcScheduleTarget above still runs
  // unmodified as that planner's fallback tier for any NPC with no
  // authored `agenda`, but a null result from it no longer has to mean
  // "walker stays frozen in place" for an NPC that's already spawned — see
  // npc-activity-planner.js's resolveNpcTarget for the full replan/
  // free-time/wander fallback chain, and its module comment for exactly
  // why *pre-spawn* resolution (hasExistingWalker === false) deliberately
  // keeps returning bare null, unchanged, instead of synthesizing a first
  // appearance out of nowhere.
  //
  // Falls back to calling resolveLegacyNpcScheduleTarget directly if the
  // planner module didn't load for any reason, so a missing/broken script
  // tag degrades to exactly today's behavior rather than breaking every NPC.
  // Feature-owned target overrides (e.g. js/romance-system.js's date
  // follow/wait and spouse-at-the-farmhouse routines). Each provider gets
  // (rec, { hasExistingWalker }) and returns a target to take over this
  // NPC's schedule outright, or null/undefined to leave it alone. Checked
  // before visitors/agenda/flood shelter so a following date can't be
  // pulled back to their workplace mid-date.
  let targetRevision = 0; // Invalidates all walker decision leases when a dynamic override changes.
  const NEAR_DECISION_MS = 160; // Active-area destination selection at ~6Hz instead of render cadence.
  const FAR_DECISION_MS = 500; // Off-area agendas need fewer polls; movement remains independently updated.
  const targetOverrides = new Map(); // ownerId → provider/priority; equal-priority providers retain their existing insertion order.
  let orderedTargetOverrides = []; // Pre-sorted on registration, not in the per-NPC schedule decision path.
  function registerTargetOverride(ownerId, provider, priority = 0) {
    const id = String(ownerId || '').trim();
    if (!id) return false;
    const rank = Number(priority); // Special scenes can temporarily override social/dining schedules without changing normal priorities.
    if (typeof provider === 'function') targetOverrides.set(id, {provider,priority:Number.isFinite(rank) ? rank : 0});
    else targetOverrides.delete(id);
    orderedTargetOverrides = [...targetOverrides.entries()].sort((a,b) => b[1].priority - a[1].priority);
    targetRevision++;
    return true;
  }
  function resolveTargetOverride(rec) {
    if (!orderedTargetOverrides.length || !rec?.id) return null;
    let hasWalker = null; // Resolved lazily; most providers bail out on npc id first.
    const context = { get hasExistingWalker() { if (hasWalker === null) hasWalker = hasExistingNpcWalker(rec); return hasWalker; } }; // Shared by every provider asked about this NPC.
    for (const [ownerId, {provider}] of orderedTargetOverrides) {
      try {
        const target = provider(rec, context);
        if (target) return { ...target, area: deps.normalizeNpcArea(target.area), overrideOwner: ownerId };
      } catch (error) {
        console.warn('[schedule] target override failed', ownerId, rec.id, error);
      }
    }
    return null;
  }

  const tothalShelterAssignments = new Map(); // Stable per-NPC nearest doorway; avoids retargeting every 160ms during the storm.
  function applyTothalWildernessShelter(rec, target, options = {}) {
    const storm = window.TothalBlizzard?.currentState?.()?.storm || 0; // Shared calendar event, not the daily rain forecast.
    if (storm <= 0.01) {
      if (tothalShelterAssignments.size) tothalShelterAssignments.clear();
      return target;
    }
    if (!rec?.id || target?.floodShelter || target?.tothalBlizzardShelter) return target;
    const walker = walkerForNpcId(rec.id); // Existing resident in any area; indexed rather than an O(N²) search per decision batch.
    if (!target && walker?.root && Number.isFinite(walker.root.position?.x) && Number.isFinite(walker.root.position?.z))
      target = { area: walker.area, c: walker.root.position.x - 0.5, r: walker.root.position.z - 0.5, activity: 'Seeking blizzard shelter' };
    if (!target) return null;
    const walkerArea = walker?.area ? deps.normalizeNpcArea(walker.area) : null; // Missing actors use their scheduled area, not normalizeNpcArea's farm fallback.
    if (walkerArea?.startsWith('map_i_') && Number.isFinite(walker?.root?.position?.x) && Number.isFinite(walker?.root?.position?.z)) {
      return { area: walkerArea, c: walker.root.position.x - 0.5, r: walker.root.position.z - 0.5,
        pose: 'stand', activity: 'Sheltering from Tothal blizzard', obligation: 'critical',
        plannerSource: 'tothal-blizzard', tothalBlizzardShelter: true,
        logicalShelter: !!options.logical && !(window.OffAreaNpcTick?.isMapObserved?.(walkerArea) ?? walkerArea===deps.getCurrentArea?.()) }; // Already inside: never send anyone back into the snow.
    }
    const area = walkerArea || deps.normalizeNpcArea(target.area || '');
    if (area === 'town' || (area !== 'farm' && !window.TothalBlizzard?.wilderness?.(area))) return target;
    let assignment = tothalShelterAssignments.get(rec.id);
    if (!assignment || assignment.area !== area) {
      const links = window.NpcPathfinding?.areaLinksFrom?.(area, { warmBuildings: false }) || []; // Reuse authored door graph without eagerly generating cave interiors.
      const anchor = walkerArea === area && Number.isFinite(walker?.root?.position?.x)
        ? { c: walker.root.position.x - 0.5, r: walker.root.position.z - 0.5 }
        : { c: target.c, r: target.r }; // Choose the nearest real doorway to where this NPC actually is.
      if (!Number.isFinite(anchor.c) || !Number.isFinite(anchor.r)) return target;
      let closest = null, best = Infinity; // Single pass through the authored door graph; no sorting or intermediate array.
      for (const link of links) {
        if (!String(link.toArea || '').startsWith('map_i_') || !Number.isFinite(link.exit?.c) || !Number.isFinite(link.exit?.r)
            || !Number.isFinite(link.spawn?.c) || !Number.isFinite(link.spawn?.r)) continue;
        const dx = link.exit.c - anchor.c, dy = link.exit.r - anchor.r;
        const distance = dx * dx + dy * dy;
        if (distance < best) { best = distance; closest = link; }
      }
      if (!closest) return target;
      assignment = { area, link: closest };
      tothalShelterAssignments.set(rec.id, assignment);
    }
    const link = assignment.link; // NpcPathfinding owns transitions and routes to the indoor spawn.
    return { area: link.toArea, c: link.spawn.c, r: link.spawn.r, pose: 'stand',
      activity: 'Sheltering from Tothal blizzard', obligation: 'critical',
      plannerSource: 'tothal-blizzard', tothalBlizzardShelter: true,
      logicalShelter: !!options.logical && !(window.OffAreaNpcTick?.isMapObserved?.(area) ?? area===deps.getCurrentArea?.()) };
  }

  function resolveNpcScheduleTarget(rec, options = {}) {
    const tribalStation = window.TribalGreatCamps?.fixedTarget?.(rec); // Chiefs and their attendants hold stable interior stations through migration.
    if (tribalStation) return { ...tribalStation };
    let overrideTarget = resolveTargetOverride(rec);
    if (!options.logical && overrideTarget?.overrideOwner === 'romance-family') overrideTarget = window.NpcActivityPlanner?.childPlayTarget?.(rec,overrideTarget) || overrideTarget;
    if (overrideTarget) {
      // Preserve main's normal override precedence outside the Tothal event.
      if ((window.TothalBlizzard?.currentState?.()?.storm || 0) <= 0.01) return overrideTarget;
      return applyTothalWildernessShelter(rec, applyTownFloodShelter(rec, overrideTarget, options), options);
    }
    const visitor = getVisitorPresence(rec); // Used to make visitor absence override agenda/free-time fallbacks.
    if (visitor) {
      const hasWalker = hasExistingNpcWalker(rec); // Used to distinguish an arrival spawn from an existing visitor's departure walk.
      const entrance = {
        area: deps.normalizeNpcArea(visitor.entrance.mapId || visitor.entrance.area || 'town'),
        c: visitor.entrance.c, r: visitor.entrance.r,
        label: visitor.entrance.label || 'Visitor entrance',
      };
      if (!visitor.active) {
        const departureTarget = hasWalker ? { ...entrance, activity: 'departing town', visitorDeparture: true } : null; // Used as the normal visitor lifecycle target before flood sheltering gets a chance to suspend departure.
        return applyTothalWildernessShelter(rec, applyTownFloodShelter(rec, departureTarget, options), options);
      }
      if (!hasWalker) {
        const arrivalTarget = { ...entrance, activity: 'arriving in town', visitorArrival: true }; // Used as the normal visitor arrival target before a severe flood redirects them indoors.
        return applyTothalWildernessShelter(rec, applyTownFloodShelter(rec, arrivalTarget, options), options);
      }
    }
    const resolveOptions = { deferUnoccupied: !!(options.logical || options.deferUnoccupied) };
    const legacyResolve = record => resolveLegacyNpcScheduleTarget(record, resolveOptions);
    const normalTarget = !window.NpcActivityPlanner
      ? legacyResolve(rec)
      : window.NpcActivityPlanner.resolveNpcTarget(rec, {
          legacyResolve, deferUnoccupied: resolveOptions.deferUnoccupied,
          hasExistingWalker: !options.logical && hasExistingNpcWalker(rec), // Unobserved residents use authored destinations without live reactive free-time decisions.
        }) || null; // Used to preserve the NPC's intended schedule location as the anchor for choosing the nearest flood shelter.
    const socialTarget = !options.logical ? window.NpcActivityPlanner?.childPlayTarget?.(rec,normalTarget) || normalTarget : normalTarget;
    return applyTothalWildernessShelter(rec, applyTownFloodShelter(rec, socialTarget, options), options);
  }

  function resolveNpcScheduleTargetCached(walker, visibleArea = true) {
    if (!walker?.rec) return null;
    const nowMs = performance.now(); // Schedule decision lease; motion/pose uses the retained destination each frame.
    const day = deps?.calendar?.day; // Day changes invalidate a cached agenda immediately.
    const time01 = deps?.calendar?.time01; // Clock jumps from dev tools or scenes invalidate without waiting for the lease.
    const record = walker.rec;
    const floodEmergency = !!window.WaterSystem?.isTownFloodEmergency?.() || (window.TothalBlizzard?.currentState?.()?.storm || 0) > 0.01; // Shelter transitions invalidate decision leases immediately. // Emergencies should interrupt cached ordinary station routines immediately.
    const cache = walker._npcScheduleDecision; // Walker-local cache avoids a global traversal and repeated planner allocation.
    const timeJumped = cache && Number.isFinite(time01) && Number.isFinite(cache.time01) &&
      (time01 < cache.time01 - 0.01 || time01 - cache.time01 > 0.02);
    if (cache && nowMs < cache.nextAt && !timeJumped &&
        cache.area === walker.area && cache.record === record &&
        cache.hooks === record.scheduleHooks && cache.rules === record.scheduleHooks?.rules &&
        cache.day === day && cache.floodEmergency === floodEmergency &&
        cache.revision === targetRevision) return cache.target;
    const target = resolveNpcScheduleTarget(record, { deferUnoccupied: window.OffAreaNpcTick?.canPark?.(walker) === true });
    walker._npcScheduleDecision = {
      target, nextAt: nowMs + (visibleArea ? NEAR_DECISION_MS : FAR_DECISION_MS),
      area: walker.area, record, hooks: record.scheduleHooks,
      rules: record.scheduleHooks?.rules, day, time01, floodEmergency, revision: targetRevision,
    };
    return target;
  }

  // ── Dev/test-only scheduling hooks ────────────────────────────────────
  // Lets headless tests (and manual console poking) validate the NPC
  // station-arrival/perform pipeline — pathfind to a station, go idle, pick
  // up its toolKey mesh, register as on-duty for listInstrumentPerformers/
  // ambient audio — in seconds instead of waiting out a real day/night cycle
  // for a schedule window to arrive (this sandbox's clock has been measured
  // running ~65x slower than real time under software rendering, so "just
  // wait" isn't a realistic option here). Works on any existing NPC and any
  // station (test or authored), so the same handful of calls cover any
  // future "does the scheduling system actually work" question, not just
  // instrument performance. Always-on, matching window.__farmLog's existing
  // always-available debug surface — not gated behind a dev-mode flag.
  window.__farmDebugTools = {
    // Jumps the calendar directly rather than waiting real time out. A jump is a clock restore (the
    // world clock's non-progressing write), so it runs no hour/day effects; use CalendarSystem.advanceClock
    // or devAdvanceHours to have the skipped time actually pass.
    jumpTime(day, time01) {
      window.CalendarSystem.restoreClock({
        day: Number.isFinite(day) ? day : undefined,
        time01: Number.isFinite(time01) ? Math.max(0, Math.min(0.999, time01)) : undefined,
        source: 'debug-jump',
      });
      targetRevision++;
      return { day: deps.calendar.day, time01: deps.calendar.time01, hour: window.CalendarSystem?.getHour?.() };
    },
    // Registers an ad-hoc station and pins npcId to it via an always-active
    // rule prepended to their schedule, overriding whatever their real
    // schedule currently says. Station/rule ids are namespaced 'test_' so
    // they're easy to spot and never collide with authored content. Returns
    // false if the NPC doesn't exist.
    forceNpcToTestStation(npcId, { area, c, r, toolKey = '', toolIntervalSec = 2.4, toolAnimStyle = '', label = 'Test Station', rotY = 0, wanderMode, wanderRadiusTiles, wanderShapeTiles } = {}) {
      const walker = deps.npcWalkers.find(w => w.rec?.id === npcId);
      if (!walker) return false;
      const targetArea = area || walker.area;
      const stationId = `test_station_${npcId}`;
      registerNpcStations([{ id: stationId, label, area: targetArea, c, r, rotY, pose: 'stand', toolKey, toolIntervalSec, toolAnimStyle, wanderMode, wanderRadiusTiles, wanderShapeTiles }], targetArea);
      const hooks = walker.rec.scheduleHooks || (walker.rec.scheduleHooks = { rules: [] });
      hooks.rules = (hooks.rules || []).filter(r => r.id !== `test_rule_${npcId}`);
      hooks.rules.unshift({ id: `test_rule_${npcId}`, from: '00:00', to: '23:59', mapId: targetArea, stationId, activity: label });
      targetRevision++;
      return true;
    },
    // Undoes forceNpcToTestStation, letting the NPC's real schedule resume.
    clearNpcTestStation(npcId) {
      const walker = deps.npcWalkers.find(w => w.rec?.id === npcId);
      if (!walker?.rec?.scheduleHooks?.rules) return false;
      walker.rec.scheduleHooks.rules = walker.rec.scheduleHooks.rules.filter(r => r.id !== `test_rule_${npcId}`);
      npcStationsById.delete(`test_station_${npcId}`);
      targetRevision++;
      return true;
    },
    // Reproduces exactly what local-db-overrides.js's _applyPositionRedirect
    // does to a rule (registers a real station with metadata, then points a
    // rule at a raw c/r with sourceStationId set and stationId deleted)
    // without needing a real schedule-overrides.json entry or waiting for a
    // matching day/time — for testing resolveNpcScheduleTarget's handling of
    // that exact shape directly.
    forceNpcToRedirectedTestStation(npcId, { area, c, r, toolKey = '', toolIntervalSec = 2.4, toolAnimStyle = '', label = 'Redirected Test Station', rotY = 0 } = {}) {
      const walker = deps.npcWalkers.find(w => w.rec?.id === npcId);
      if (!walker) return false;
      const targetArea = area || walker.area;
      const sourceStationId = `test_source_station_${npcId}`;
      registerNpcStations([{ id: sourceStationId, label, area: targetArea, c: c + 25, r: r + 25, rotY, pose: 'stand', toolKey, toolIntervalSec, toolAnimStyle }], targetArea);
      const hooks = walker.rec.scheduleHooks || (walker.rec.scheduleHooks = { rules: [] });
      hooks.rules = (hooks.rules || []).filter(rule => rule.id !== `test_rule_${npcId}`);
      hooks.rules.unshift({ id: `test_rule_${npcId}`, from: '00:00', to: '23:59', mapId: targetArea, sourceStationId, c, r, activity: label });
      targetRevision++;
      return true;
    },
    listNpcIds() { return deps.npcWalkers.map(w => w.rec?.id).filter(Boolean); },
    npcSnapshot(npcId) {
      const walker = deps.npcWalkers.find(w => w.rec?.id === npcId);
      if (!walker) return null;
      return {
        area: walker.area, state: walker.state,
        x: walker.root?.position?.x, z: walker.root?.position?.z,
        stationToolKey: walker.stationToolKey || null,
        updateError: walker._npcUpdateError?.stack || null, // Read-only mobile diagnostic for an NPC isolated from the world loop until its next retry.
        currentScheduleTarget: walker.currentScheduleTarget ? { ...walker.currentScheduleTarget } : null,
        floodShelter: floodShelterAssignmentsByNpcId.get(npcId) ? { ...floodShelterAssignmentsByNpcId.get(npcId) } : null,
      };
    },
    floodShelterSnapshot,
    tothalShelterSnapshot: () => ({ storm: window.TothalBlizzard?.currentState?.()?.storm || 0,
      walkerIndexEntries: walkerIndexById.size, walkerIndexBuilds, // Mobile profile without devtools.
      wildernessAssignments: [...tothalShelterAssignments.entries()].map(([id, entry]) => ({ id, area: entry.area, inside: entry.link.toArea })) }),
    setTownFloodShelterDebug(value) {
      const normalized = value === null || value === undefined ? null : !!value; // Used to force/release flood shelter mode from the existing in-game debug surface.
      window.WaterSystem?.setTownFloodEmergencyDebugOverride?.(normalized);
      if (normalized === false) _townFloodEmergencyActive();
      return floodShelterSnapshot();
    },
  };

  window.NpcScheduling = {
    init,
    shouldDeferCavernLoad,
    normalizeStationLabel,
    isNpcOnDutyAtStation,
    listInstrumentPerformers,
    registerNpcStations,
    replaceMapNpcStations,
    resolveNpcStationTarget,
    resolveNpcRuleLocation, // Authored home-rule destinations independent of the adult clock.
    findStationsByRole,
    getVisitorPresence,
    registerPresenceProvider,
    hasPresenceSchedule,
    resolveNpcScheduleTarget,
    resolveNpcScheduleTargetCached,
    replaceLogicalMapStations, shouldDeferUnoccupiedLoad,
    getTargetRevision: () => targetRevision, // Shared dormant-roster schedule invalidation.
    invalidateTargetDecisions: () => { targetRevision++; }, // External story/agenda owners can invalidate immediately.
    registerTargetOverride,
    applyTownFloodShelter,
    floodShelterSnapshot,
    // The unwrapped original resolver, exposed for the Agenda/Activity
    // Planner's own "legacyScheduleActivity" activity and for tests —
    // everyone else should keep calling resolveNpcScheduleTarget above.
    resolveLegacyNpcScheduleTarget,
    // Exposed directly (not copied) so external code that only ever read/
    // wrote through this exact Map keeps doing so unchanged.
    stationsById: npcStationsById,
  };
})();
