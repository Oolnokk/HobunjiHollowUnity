// CoopIndoors: caves, mines, forts and ruins as one place for every co-op window in them (see MULTIPLAYER.md).
//
// Each window builds these places itself. Most come out the same because they are made from the site's own seed; a mine floor is
// made anew on every visit, so whoever comes later takes the seed of those already inside (seedFor). instanceOf() says which
// build we stand in: js/coop-session.js adds it to the area's name on the wire, so two players in different builds of one map
// never see or touch each other. Inhabitants: js/coop-creatures.js. Here: what gets opened, dug and solved.
//
//   i:seed    the seed a window is about to build a mine floor from
//   i:rock    a rock was broken            i:hole   a hole to the next mine floor opened
//   i:ruin    solved rooms and lit wing braziers of a ruin; each side takes over what is further along
//   i:solved  the stone puzzle in a cave   i:lever  a fort lever            i:gate  a fort's boarded gate burns or is gone
//   i:door    a cave's or ruin's outer stone door
// Chests, caches, shrines and quest relics stay each player's own.
(() => {
  'use strict';

  const RUIN = 'map_i_dev_random_ruin', RUIN_MS = 500, SEED_MS = 15000, MAX_LIST = 3000;
  let deps = null;               // See init() in game.js.
  let link = null, applying = false, lastRuin = '', ruinAt = -Infinity;
  const seeds = new Map();       // mine floor -> { seed, by, at }
  const places = new Map();      // area on the wire -> { rocks: Set("c,r"), hole, solved }: what happened there since we entered
  const levers = new Map();      // "mapId:index" -> true, pulled while this session ran
  const ruins = new Map();       // scene owner -> { seed, read, merge }; one at a time in practice
  let present = new Set(), greetedArea = null;
  let waiting = [];             // [author, message] about the place we are entering, while it is still being built
  const stats = { sent: 0, taken: 0 };
  const now = () => performance.now();
  const here = () => deps?.getCurrentArea() ?? null;
  const isInt = Number.isInteger;

  function instanceOf(area) {
    if (area === RUIN) return window.DevRandomRuin?.getSeed?.() ?? null;
    return window.TownMine?.floorFromMapId?.(area) ? window.TownMine.floorSeed?.(area) ?? null : null;
  }
  const wire = area => link?.netArea?.(area) ?? area;
  function placeOf(area) { const key = wire(area); let place = places.get(key); if (!place) places.set(key, place = { rocks: new Set(), hole: null, solved: false }); return place; }
  const indoors = area => deps?.isIndoors?.(area) === true;
  function tell(k, body, area) { if (!link || applying) return; link.send({ k, ...(area ? { area } : {}), ...body }); stats.sent++; }

  // ── Mines ─────────────────────────────────────────────────────────────
  function seedFor(mapId) { // Somebody is in this floor, or on the way: build the same one.
    if (!link) return null;
    let best = null;
    for (const id of link.peers()) if (link.areaNameOf(id)?.startsWith(mapId + '#') && (!best || link.rank(id) < link.rank(best))) best = id;
    if (best) return link.areaNameOf(best).slice(mapId.length + 1);
    const known = seeds.get(mapId);
    return known && known.by !== link.selfId && now() - known.at < SEED_MS ? known.seed : null;
  }
  function noteSeed(mapId, seed) { if (link && seed && seeds.get(mapId)?.seed !== seed) { seeds.set(mapId, { seed, by: link.selfId, at: now() }); tell('i:seed', { map: mapId, seed }); } }

  function noteRock(area, col, row) {
    if (!link || applying || !indoors(area)) return;
    placeOf(area).rocks.add(col + ',' + row);
    tell('i:rock', { list: [[col, row]] }, area);
  }
  function noteHole(area, col, row) { if (!link || applying) return; placeOf(area).hole = [col, row]; tell('i:hole', { at: [col, row] }, area); }

  // ── Caves and forts ───────────────────────────────────────────────────
  function noteSolved(area) { if (!link || applying) return; placeOf(area).solved = true; tell('i:solved', {}, area); }
  function noteLever(mapId, index) { if (!link || applying) return; levers.set(mapId + ':' + index, true); tell('i:lever', { map: mapId, n: index }); }
  const noteGate = (key, how) => tell('i:gate', { key, how });
  const noteDoor = (kind, id, tier) => tell('i:door', { kind, id, tier });

  // ── Ruins ─────────────────────────────────────────────────────────────
  // js/ruin-shaft-connector.js: read() -> { part: { wing: { solved, lit } } }, merge(the same shape, only what is further along).
  function shareRuin(entry) { ruins.set(entry, entry); lastRuin = ''; return () => ruins.delete(entry); }
  function ruinHere() { if (here() !== RUIN) return null; for (const entry of ruins.values()) if (entry.seed === window.DevRandomRuin?.getSeed?.()) return entry; return null; }
  function ahead(own, theirs) { // What of theirs is further along than ours.
    let out = null;
    for (const part of Object.keys(own)) for (const wing of Object.keys(own[part] || {})) {
      const mine = own[part][wing], other = Object.hasOwn(theirs || {}, part) && Object.hasOwn(theirs[part] || {}, wing) ? theirs[part][wing] : null;
      if (!other || !isInt(other.solved)) continue;
      if (other.solved > mine.solved || (other.lit === true && !mine.lit && other.solved >= mine.solved)) ((out ||= {})[part] ||= {})[wing] = { solved: other.solved, lit: other.lit === true || mine.lit };
    }
    return out;
  }
  function watchRuin(at) {
    if (at - ruinAt < RUIN_MS) return;
    ruinAt = at;
    const ruin = ruinHere();
    if (!ruin) { lastRuin = ''; return; }
    const json = JSON.stringify(ruin.read());
    if (json === lastRuin) return;
    lastRuin = json;
    tell('i:ruin', { state: JSON.parse(json) }, RUIN);
  }

  // ── Received ──────────────────────────────────────────────────────────
  const isCell = at => Array.isArray(at) && at.length === 2 && at.every(isInt);
  function removeRocks(area, list) { // Broken in another window: gone here too, without the loot.
    const grid = deps.gridOf(area);
    if (!grid) return;
    let gone = 0;
    const cut = () => { for (const [c, r] of list) {
      const tile = grid[r]?.[c];
      if (!tile || (tile.type !== deps.TileType.ROCK && !tile.caveSeparator) || (tile.rockKind && tile.rockKind !== 'diggableRockOre' && !tile.caveSeparator)) continue;
      tile.type = deps.TileType.GRASS;
      window.CavernOreRocks?.removeVisual?.(area, c, r); deps.removeRockVisual(area, c, r);
      window.GroundObstacleAvoidance?.invalidate?.(area, c, r);
      gone++;
    } };
    if (window.CavernOreRocks?.withBatchedCuts) window.CavernOreRocks.withBatchedCuts(cut); else cut();
    if (!gone) return;
    window.NearbyVolumeCollision?.invalidate?.();
    window.TownMineDescent?.countOthers?.(area, gone, 0);
  }
  const handlers = {
    'i:seed': (author, m) => { if (typeof m.seed === 'string' && window.TownMine?.floorFromMapId?.(m.map) && here() !== m.map) seeds.set(m.map, { seed: m.seed.slice(0, 200), by: author, at: now() }); },
    'i:rock': (author, m) => {
      if (m.area !== here() || !Array.isArray(m.list)) return;
      const place = placeOf(m.area), list = m.list.slice(0, MAX_LIST).filter(isCell);
      for (const [c, r] of list) place.rocks.add(c + ',' + r);
      removeRocks(m.area, list);
    },
    'i:hole': (author, m) => { if (m.area === here() && isCell(m.at)) { placeOf(m.area).hole = m.at; window.TownMineDescent?.takeHole?.(m.area, m.at[0], m.at[1]); } },
    'i:ruin': (author, m) => {
      const ruin = m.area === here() && ruinHere(), found = ruin && ahead(ruin.read(), m.state);
      if (found) ruin.merge(found); // Then told on as ours, until nobody is ahead of anybody.
    },
    'i:solved': (author, m) => { if (m.area === here()) { placeOf(m.area).solved = true; window.CaveSiteSystem?.takePuzzleSolved?.(m.area); } },
    'i:lever': (author, m) => { if (typeof m.map === 'string' && isInt(m.n)) { levers.set(m.map + ':' + m.n, true); window.RuinedForts?.takeLever?.(m.map, m.n); } },
    'i:gate': (author, m) => { if (typeof m.key === 'string') window.RuinedForts?.takeGate?.(m.key, m.how); },
    'i:door': (author, m) => {
      if (typeof m.id !== 'string') return;
      if (m.kind === 'ruin') window.RuinSites?.takeEntranceOpen?.(m.id); else window.PuzzleCaveEntrances?.takeSolved?.(m.id, m.tier);
    },
  };
  function receive(author, m) {
    if (!deps || !link || !link.entityOf(author) || !Object.hasOwn(handlers, m.k)) return;
    if (m.area && m.area === here() && !deps.gridOf(m.area)) { if (waiting.length < MAX_LIST) waiting.push([author, m]); return; } // The player stands there before the place does.
    const was = applying;
    applying = true;
    try { handlers[m.k](author, m); stats.taken++; } finally { applying = was; }
  }

  function greet(area) { // Somebody came in after us: what has happened here.
    const arrived = [];
    const inside = new Set();
    for (const id of link.peers()) if (link.areaOf(id) === area) { inside.add(id); if (!present.has(id)) arrived.push(id); }
    present = inside;
    const place = arrived.length && places.get(wire(area));
    for (const id of arrived) {
      if (place?.rocks.size) link.send({ k: 'i:rock', area, list: Array.from(place.rocks, key => key.split(',').map(Number)) }, id);
      if (place?.hole) link.send({ k: 'i:hole', area, at: place.hole }, id);
      if (place?.solved) link.send({ k: 'i:solved', area }, id);
      const ruin = ruinHere(); if (ruin) link.send({ k: 'i:ruin', area, state: ruin.read() }, id);
      for (const key of levers.keys()) { const at = key.lastIndexOf(':'); if (key.slice(0, at) === area) link.send({ k: 'i:lever', map: area, n: Number(key.slice(at + 1)) }, id); }
    }
  }

  function frame() {
    if (!deps || !link) return;
    const area = here();
    if (area !== greetedArea) { greetedArea = area; present = new Set(); places.clear(); waiting = waiting.filter(([, m]) => m.area === area); }
    if (!indoors(area)) return;
    if (waiting.length && deps.gridOf(area)) for (const [author, m] of waiting.splice(0)) receive(author, m);
    greet(area);
    if (area === RUIN && present.size) watchRuin(now());
  }

  window.CoopIndoors = Object.freeze({
    init(injected) { deps = injected; }, begin(nextLink) { link = nextLink; }, receive, frame,
    end() { link = null; seeds.clear(); places.clear(); levers.clear(); waiting = []; present = new Set(); lastRuin = ''; },
    instanceOf, seedFor, noteSeed, noteRock, noteHole, noteSolved, noteLever, noteGate, noteDoor, shareRuin,
    debug: () => ({ area: here(), wire: wire(here()), seeds: Object.fromEntries(seeds), places: Object.fromEntries(Array.from(places, ([k, p]) => [k, { rocks: p.rocks.size, hole: p.hole, solved: p.solved }])), ruins: ruins.size, ...stats }),
  });
})();
