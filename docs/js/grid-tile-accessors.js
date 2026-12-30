(() => {
  'use strict';

  // Active-area grid/scene/dimension accessors (getActiveCols/Rows/Grid/
  // Scene/TileAt) and building/den footprint collision checks
  // (isHouseFootprint/isFarmBuildingCollisionTile/isTownBuildingCollisionTile/
  // isAnimalDenCollisionTile + their shared rotateBuildingCollisionCell/
  // _buildingFootprintBbox/_buildingFootprintBlocks helpers), extracted out
  // of game.js following the same window.<Namespace> + init(deps) pattern
  // as its siblings. Pure read-only lookups (getActiveGrid/getActiveScene
  // can trigger deps.buildZoneScene as a lazy-build side effect, same as
  // before extraction, but never reassign outer state themselves) — the
  // wide dependency list below is entirely getters/consts, no setters.
  let deps = null;
  const buildingFootprintCache = new WeakMap(); // Reused by collision queries so authored footprint arrays are rotated/indexed only when a building definition changes.
  const EMPTY_FOOTPRINT_CELLS = Object.freeze([]); // Stable fallback reference keeps absent optional extension lists from invalidating the collision cache.
  let buildingFootprintCacheBuilds = 0; // Reported through debugSnapshot for the mobile Pixel Probe/performance diagnostics.
  let buildingFootprintCacheHits = 0; // Reported through debugSnapshot to verify repeated movement queries stay allocation-free.
  function init(injectedDeps) { deps = injectedDeps; }

  function getCurrentArea() {
    return deps?.getCurrentArea?.() ?? null;
  }

  function isBuildingArea(area = getCurrentArea()) {
    return !!deps?._isBuildingArea?.(area);
  }

  function getActiveMinCol(area = getCurrentArea()) {
    return area === 'farm' ? (window.FarmExpansion?.bounds.minCol ?? 0) : 0;
  }
  function getActiveCols() {
    const currentArea = deps.getCurrentArea();
    return currentArea === 'interior' ? deps.INTERIOR_COLS
      : currentArea === 'town' ? (deps.getTownZone()?.cols || 60)
      : deps._isBuildingArea(currentArea) ? (deps._buildingScenes.get(currentArea)?.cols || 20)
      : deps._isZoneArea(currentArea) ? (deps._zoneScenes.get(currentArea)?.cols || deps.EXTERIOR_ZONES[currentArea]?.cols || deps._zoneLayouts.get(currentArea)?.cols)
      : (window.FarmExpansion?.bounds.cols ?? deps.COLS);
  }
  function getActiveRows() {
    const currentArea = deps.getCurrentArea();
    return currentArea === 'interior' ? deps.INTERIOR_ROWS
      : currentArea === 'town' ? (deps.getTownZone()?.rows || 50)
      : deps._isBuildingArea(currentArea) ? (deps._buildingScenes.get(currentArea)?.rows || 20)
      : deps._isZoneArea(currentArea) ? (deps._zoneScenes.get(currentArea)?.rows || deps.EXTERIOR_ZONES[currentArea]?.rows || deps._zoneLayouts.get(currentArea)?.rows)
      : (window.FarmExpansion?.bounds.rows ?? deps.ROWS);
  }
  function getActiveGrid() {
    const currentArea = deps.getCurrentArea();
    return currentArea === 'interior' ? deps.getInteriorGrid()
      : currentArea === 'town' ? deps.getTownGrid()
      : deps._isBuildingArea(currentArea) ? (deps._buildingScenes.get(currentArea)?.grid || deps.getGrid())
      : deps._isZoneArea(currentArea) ? (deps._zoneScenes.get(currentArea)?.grid || deps.buildZoneScene(currentArea).grid)
      : deps.getGrid();
  }
  function getActiveScene() {
    const currentArea = deps.getCurrentArea();
    return deps._isBuildingArea(currentArea) ? (deps._buildingScenes.get(currentArea)?.scene || deps.getScene())
      : deps._isZoneArea(currentArea) ? (deps._zoneScenes.get(currentArea)?.scene || deps.buildZoneScene(currentArea).scene)
      : currentArea === 'interior' ? deps.getInteriorScene()
      : currentArea === 'town' ? (deps.getTownScene() || deps.getScene())
      : deps.getScene();
  }
  function getActiveTileAt(col, row) {
    const g = getActiveGrid();
    return g[row]?.[col] || { type: deps.TileType.ROCK, water: 0, crop: deps.CropType.NONE, cropAge: 0, cropReady: false, stress: '', variation: 0 };
  }

  // Whether a farm-grid tile falls inside the house footprint
  function isHouseFootprint(col, row) {
    return deps.getHousePieces().some(p => col >= p.col && col < p.col + p.w && row >= p.row && row < p.row + p.h);
  }
  // Barns retain their existing whole-footprint blocker, including
  // foundations. Specialty buildings and incubator attachments live in
  // the farm occupancy map instead of the barn array; reuse that map.
  function isFarmBuildingCollisionTile(col, row) {
    return window.FarmBuildings?.isRegisteredCollisionTile?.(col, row) === true
      || deps.getFarmBuildings().some(b => _buildingFootprintBlocks(b, null, col, row));
  }
  // Rotation math lives once in js/building-door.js (shared with the Map
  // Editor and House Piece Author's door tooling) — this is just the
  // local name collision detection already used before that file existed.
  function rotateBuildingCollisionCell(localX, localY, width, depth, rotationDeg) {
    return window.BuildingDoor.rotateCell(localX, localY, width, depth, rotationDeg);
  }
  // Axis-aligned bbox check using the building's own footprintW/D (or
  // legacy w/h) — used both when no piece is loaded yet at all, and as
  // a defensive fallback if a piece IS loaded but its footprint.cells
  // came back empty (e.g. exported before the House Piece Author's
  // footprint tool was used). Either way, a real placed/rendered
  // building should never end up with silently zero collision.
  function _buildingFootprintBbox(bldg, originX, originZ, col, row) {
    const fbRot = ((Math.round((bldg.rotationDeg || bldg.rotation || 0) / 90) * 90) % 360 + 360) % 360;
    const fbSwap = fbRot === 90 || fbRot === 270;
    const width = fbSwap ? (bldg.footprintD ?? bldg.h ?? 1) : (bldg.footprintW ?? bldg.w ?? 1);
    const depth = fbSwap ? (bldg.footprintW ?? bldg.w ?? 1) : (bldg.footprintD ?? bldg.h ?? 1);
    return col >= originX && row >= originZ && col < originX + width && row < originZ + depth;
  }
  function _buildingFootprintBlocks(bldg, piece, col, row) {
    const originX = bldg.gridX ?? bldg.col ?? 0;
    const originZ = bldg.gridZ ?? bldg.row ?? 0;

    // Nearly every query is nowhere near this building. Only its bounds have to
    // be current to say so; a tile inside them still goes through the full
    // freshness check below.
    const known = buildingFootprintCache.get(bldg);
    if (known && (col < known.minCol || col > known.maxCol || row < known.minRow || row > known.maxRow)
      && known.piece === piece && known.footprint === piece?.footprint && known.originX === originX && known.originZ === originZ
      && known.rotation === (bldg.rotationDeg || bldg.rotation || 0)
      && known.structuralLength === known.structuralCells.length && known.structuralCells === piece.footprint.cells) {
      buildingFootprintCacheHits++;
      return false;
    }

    if (!piece?.footprint) return _buildingFootprintBbox(bldg, originX, originZ, col, row);

    const structuralCells = piece.footprint.cells || EMPTY_FOOTPRINT_CELLS;
    const fencePostCells = piece.footprint.extensions?.railings || EMPTY_FOOTPRINT_CELLS;
    if (!structuralCells.length && !fencePostCells.length) return _buildingFootprintBbox(bldg, originX, originZ, col, row);

    const extensions = piece.footprint.extensions || {};
    const entryTunnelCells = extensions.entryTunnels || EMPTY_FOOTPRINT_CELLS; // Included in authored bounds but intentionally excluded from collision.
    const chimneyCells = extensions.chimneys || EMPTY_FOOTPRINT_CELLS; // Included in authored bounds so rotation retains the authoring origin.
    const porchCells = extensions.porches || EMPTY_FOOTPRINT_CELLS; // Included in authored bounds so structural cells rotate around the full piece.
    const porchStairCells = extensions.porchStairs || EMPTY_FOOTPRINT_CELLS; // Included in authored bounds while remaining walkable.
    const rotation = bldg.rotationDeg || bldg.rotation || 0;
    const previous = known;
    const cacheValid = previous
      && previous.piece === piece
      && previous.originX === originX
      && previous.originZ === originZ
      && previous.rotation === rotation
      && previous.structuralCells === structuralCells && previous.structuralLength === structuralCells.length
      && previous.entryTunnelCells === entryTunnelCells && previous.entryTunnelLength === entryTunnelCells.length
      && previous.chimneyCells === chimneyCells && previous.chimneyLength === chimneyCells.length
      && previous.porchCells === porchCells && previous.porchLength === porchCells.length
      && previous.porchStairCells === porchStairCells && previous.porchStairLength === porchStairCells.length
      && previous.fencePostCells === fencePostCells && previous.fencePostLength === fencePostCells.length;
    if (cacheValid) {
      buildingFootprintCacheHits++;
      return previous.blocked.has(col * 65536 + row);
    }

    const walkableDeckKeys = new Set(porchCells.concat(porchStairCells).map(cell => cell.x + ',' + cell.y)); // A rail mounted on a deck must not claim the entire walking tile.
    const collisionCells = structuralCells.concat(fencePostCells.filter(cell =>
      !walkableDeckKeys.has(cell.x + ',' + cell.y))); // Rail geometry on deck cells is handled by the precise AreaFootprintBlockers railing provider.
    const balconies = piece.placementOrigin==='fullFootprint' ? (piece.balconies||[]).flatMap(b=>b.cells||[]) : []; // Roof footprints may extend beyond the shell while retaining the author's full-envelope pivot.
    const allBuildingCells = structuralCells.concat(entryTunnelCells, chimneyCells, porchCells, porchStairCells, fencePostCells, balconies);
    if (!allBuildingCells.length) return _buildingFootprintBbox(bldg, originX, originZ, col, row);
    const minX = Math.min(...allBuildingCells.map(cell => cell.x));
    const minY = Math.min(...allBuildingCells.map(cell => cell.y));
    const maxX = Math.max(...allBuildingCells.map(cell => cell.x));
    const maxY = Math.max(...allBuildingCells.map(cell => cell.y));
    const width = maxX - minX + 1;
    const depth = maxY - minY + 1;
    let minCol = Infinity, minRow = Infinity, maxCol = -Infinity, maxRow = -Infinity; // Bounds of the blocked tiles, for the early rejection above.
    const blocked = new Set(); // Queried by every subsequent collision check for this unchanged building footprint.
    for (const cell of collisionCells) {
      const rotated = rotateBuildingCollisionCell(cell.x - minX, cell.y - minY, width, depth, rotation);
      const blockedCol = originX + rotated.x, blockedRow = originZ + rotated.y;
      minCol = Math.min(minCol, blockedCol); maxCol = Math.max(maxCol, blockedCol);
      minRow = Math.min(minRow, blockedRow); maxRow = Math.max(maxRow, blockedRow);
      blocked.add(blockedCol * 65536 + blockedRow);
    }
    buildingFootprintCache.set(bldg, {
      piece,
      footprint: piece.footprint,
      minCol, minRow, maxCol, maxRow,
      originX,
      originZ,
      rotation,
      structuralCells,
      structuralLength: structuralCells.length,
      entryTunnelCells,
      entryTunnelLength: entryTunnelCells.length,
      chimneyCells,
      chimneyLength: chimneyCells.length,
      porchCells,
      porchLength: porchCells.length,
      porchStairCells,
      porchStairLength: porchStairCells.length,
      fencePostCells,
      fencePostLength: fencePostCells.length,
      blocked,
    });
    buildingFootprintCacheBuilds++;
    return blocked.has(col * 65536 + row);
  }
  // `area` defaults to 'town'; any zone mapId with its own merged buildings
  // (see _spawnZoneBuildings / _zoneBuildingGroups) is also accepted, so the
  // same collision rules apply to a building placed on a plateau zone map.
  // Building-entrance tiles as a set. NPC path searches ask this for every
  // node they expand, and scanning the transition list each time was the
  // single largest self cost inside updateNpcWalkers. Transitions are
  // replaced as a list on town load but door coordinates are also snapped in
  // place when a piece loads (town-zone-buildings.js), so the set is rebuilt
  // when the list changes and at most every ENTRANCE_TILES_TTL_MS otherwise.
  const ENTRANCE_TILES_TTL_MS = 500;
  let entranceTilesSource = null, entranceTilesLength = -1, entranceTilesAt = -Infinity;
  const entranceTiles = new Set();
  function townEntranceTiles() {
    const list = deps.getWorldTownTransitions() || [];
    const now = Date.now();
    if (list !== entranceTilesSource || list.length !== entranceTilesLength || now - entranceTilesAt > ENTRANCE_TILES_TTL_MS) {
      entranceTiles.clear();
      for (const t of list) if (t.target === 'building') entranceTiles.add(t.col * 65536 + t.row);
      entranceTilesSource = list; entranceTilesLength = list.length; entranceTilesAt = now;
    }
    return entranceTiles;
  }
  function isTownBuildingCollisionTile(col, row, area, worldY = null) {
    area = area || 'town';
    if (Number.isFinite(worldY) && window.HobunjiWalkableElevation?.isAboveBalconyAt?.(col+.5,row+.5,worldY,area))
      return false; // Movement at or above a walkable deck never collides with its building shell.
    if (area === 'town') {
      // Building-entrance transition tiles are always walkable (they ARE the door approach)
      if (townEntranceTiles().has(col * 65536 + row)) return false;
      // Every building must be checked regardless of whether ITS OWN piece
      // has finished loading — _buildingFootprintBlocks already falls back
      // to a bbox check per-entry when `piece` is null. Previously this
      // filtered down to only piece-loaded entries once ANY building had
      // loaded, which silently dropped collision entirely (not even the
      // bbox fallback) for any building still fetching, whose fetch
      // failed, or that the GLB-upgrade pass (town-zone-buildings.js)
      // dropped for not having a piece — see that file's own upgrade loop.
      const townBuildingGroups = deps.getTownBuildingGroups();
      const buildingSources = townBuildingGroups.length
        ? townBuildingGroups
        : deps.getTownBuildingDefs().map(bldg => ({ bldg, piece: null }));
      return buildingSources.some(({ bldg, piece }) => _buildingFootprintBlocks(bldg, piece, col, row));
    }

    const zoneGroups = deps._zoneBuildingGroups.get(area) || [];
    const zoneBuildingSources = zoneGroups.length
      ? zoneGroups
      : (deps._zoneLayouts.get(area)?.buildings || []).map(bldg => ({ bldg, piece: null }));
    if (zoneBuildingSources.some(({ bldg, piece }) => _buildingFootprintBlocks(bldg, piece, col, row))) return true;
    if (isLocaleObjectCollisionTile(col, row, area)) return true;
    return isAnimalDenCollisionTile(col, row, area);
  }

  // Locale object collision is authored independently from visuals. Objects
  // without an explicit collision field retain their old runtime behavior.
  function isLocaleObjectCollisionTile(col, row, area) {
    const instances = deps._zoneLayouts.get(area)?.localeInstances || [];
    for (const instance of instances) {
      for (const object of (instance?.objects || [])) {
        const collision = object?.collision;
        if (!collision || collision.mode === 'auto' || collision.mode === 'none') continue;
        const x = collision.mode === 'custom' && Number.isFinite(Number(collision.x)) ? Number(collision.x) : Number(object.x);
        const y = collision.mode === 'custom' && Number.isFinite(Number(collision.y)) ? Number(collision.y) : Number(object.y);
        const w = collision.mode === 'custom' ? Math.max(.1, Number(collision.w) || Number(object.w) || 1) : Math.max(.1, Number(object.w) || 1);
        const h = collision.mode === 'custom' ? Math.max(.1, Number(collision.h) || Number(object.h) || 1) : Math.max(.1, Number(object.h) || 1);
        if (col >= x && col < x + w && row >= y && row < y + h) return true;
      }
    }
    return false;
  }

  // Den collision states for the current task. Creature pathfinding asks isAnimalDenCollisionTile for
  // every tile it expands, and each call walked every den through ZoneDenTotemFeatures.denEntranceCollisionState,
  // which resolves the den's entrance locale (local editor overrides included) before its own cache check:
  // ~2 ms a frame in the user's wilderness trace. A den's state is now looked up once per task: the memo is
  // dropped when the current task ends (edits arrive in their own task), whenever the den module recomputes any
  // state (denCollisionGeneration), and per den when its position, size, template or mouth changed.
  // The whole game loop runs in one task, so in practice a den is looked up once per game-loop tick.
  // setDenStateMemoEnabled(false) (Settings → Render optimizations → "Reuse den collision within a game-loop tick") is the A/B.
  let denStateMemo = null; // den -> { state, x, y, w, h, templateId, mouthX, mouthY } for the current task.
  let denStateMemoGeneration = -1;
  let denStateMemoEnabled = true;
  const denMemoStats = { lookups: 0, computed: 0 };
  const afterTask = typeof queueMicrotask === 'function' ? queueMicrotask : fn => Promise.resolve().then(fn);
  function denCollisionState(den) {
    const api = window.ZoneDenTotemFeatures;
    if (typeof api?.denEntranceCollisionState !== 'function') return null;
    if (!denStateMemoEnabled) return api.denEntranceCollisionState(den) || null;
    const generation = api.denCollisionGeneration?.() ?? 0;
    if (!denStateMemo || denStateMemoGeneration !== generation) {
      if (!denStateMemo) afterTask(() => { denStateMemo = null; });
      denStateMemo = new Map();
      denStateMemoGeneration = generation;
    }
    denMemoStats.lookups++;
    const memo = denStateMemo.get(den);
    if (memo && memo.x === den.x && memo.y === den.y && memo.w === den.w && memo.h === den.h
      && memo.templateId === den.entranceTemplateId && memo.mouthX === den.mouthAnchor?.x && memo.mouthY === den.mouthAnchor?.y) return memo.state;
    const state = api.denEntranceCollisionState(den) || null;
    denMemoStats.computed++;
    denStateMemoGeneration = api.denCollisionGeneration?.() ?? 0; // This lookup's own recompute must not discard the memo.
    denStateMemo.set(den, { state, x: den.x, y: den.y, w: den.w, h: den.h, templateId: den.entranceTemplateId, mouthX: den.mouthAnchor?.x, mouthY: den.mouthAnchor?.y });
    return state;
  }

  // Animal dens are a solid rock volume (see buildAnimalDenMeshes) except
  // their south-facing mouth tile, which stays walkable — it's both the
  // doorway gap in the mesh and the cavern-entrance transition tile.
  // Spatial index of dens. A large save's Cloud Forest trace spent ~10 ms of every moving frame inside
  // ONE isAnimalDenCollisionTile call (the player's tile-speed lookup), walking every den in the zone; a
  // fresh world answers the same query in 0.5 µs. Dens are bucketed by DEN_INDEX_CELL-tile cells over the
  // union of their footprint, authored collision bounds and rects, so a query only runs the unchanged
  // per-den test below on dens that could contain the tile. The index is rebuilt when the den list (or
  // CaveSiteSystem's filtered view of it) changes identity or length, when the den module's collision
  // generation changes, and at most DEN_INDEX_TTL_MS apart otherwise (den relocation edits fields in place).
  // setDenIndexEnabled(false) restores the full scan (Settings → Render optimizations).
  const DEN_INDEX_CELL = 16;
  const DEN_INDEX_TTL_MS = 1000;
  const DEN_INDEX_MAX_CELLS = 64; // A den wider than this many cells is checked on every query instead.
  let denIndexEnabled = true;
  const denIndexes = new WeakMap(); // dens array -> { length, generation, builtAt, cells: Map, always: [] }
  const denIndexStats = { builds: 0, queries: 0, candidates: 0, lastDenCount: 0 };
  const NO_DENS = [];
  function buildDenIndex(dens) {
    const cells = new Map(), always = [];
    for (const den of dens) {
      const w = den.w || 1, h = den.h || 1;
      let x0 = den.x, y0 = den.y, x1 = den.x + w, y1 = den.y + h; // Exclusive max, like the tests below.
      if (!den.collapsed) {
        const state = denCollisionState(den);
        const b = state?.bounds;
        if (b) { x0 = Math.min(x0, b.x); y0 = Math.min(y0, b.y); x1 = Math.max(x1, b.x + b.w); y1 = Math.max(y1, b.y + b.h); }
        for (const r of (state?.rects || [])) { x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h); }
      }
      if (![x0, y0, x1, y1].every(Number.isFinite)) { always.push(den); continue; }
      const cx0 = Math.floor(x0 / DEN_INDEX_CELL), cy0 = Math.floor(y0 / DEN_INDEX_CELL);
      const cx1 = Math.floor((x1 - 1e-9) / DEN_INDEX_CELL), cy1 = Math.floor((y1 - 1e-9) / DEN_INDEX_CELL);
      if ((cx1 - cx0 + 1) * (cy1 - cy0 + 1) > DEN_INDEX_MAX_CELLS) { always.push(den); continue; }
      for (let cy = cy0; cy <= cy1; cy++) for (let cx = cx0; cx <= cx1; cx++) {
        const key = cx * 65536 + cy;
        let list = cells.get(key);
        if (!list) cells.set(key, list = []);
        list.push(den);
      }
    }
    denIndexStats.builds++;
    denIndexStats.lastDenCount = dens.length;
    return { cells, always };
  }
  function denCandidates(dens, col, row) {
    if (!denIndexEnabled || dens.length < 8) return dens; // A handful of dens is cheaper to scan directly.
    const api = window.ZoneDenTotemFeatures;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let index = denIndexes.get(dens);
    if (!index || index.length !== dens.length || index.generation !== (api?.denCollisionGeneration?.() ?? 0)
      || now - index.builtAt > DEN_INDEX_TTL_MS) {
      index = buildDenIndex(dens);
      index.length = dens.length;
      index.generation = api?.denCollisionGeneration?.() ?? 0; // Read after the build: its own state lookups may advance it.
      index.builtAt = now;
      denIndexes.set(dens, index);
    }
    denIndexStats.queries++;
    const cell = index.cells.get(Math.floor(col / DEN_INDEX_CELL) * 65536 + Math.floor(row / DEN_INDEX_CELL)) || NO_DENS;
    if (!index.always.length) { denIndexStats.candidates += cell.length; return cell; }
    const both = cell.length ? cell.concat(index.always) : index.always;
    denIndexStats.candidates += both.length;
    return both;
  }

  function isAnimalDenCollisionTile(col, row, area) {
    for (const den of denCandidates(deps._zoneLayouts.get(area)?.dens || NO_DENS, col, row)) {
      const w = den.w || 1, h = den.h || 1;
      if (den.collapsed) {
        // A cleared den loses its usable entrance after the player leaves:
        // the shrunken cave facade remains visible, but the former doorway
        // gap is no longer a walkable/enterable seam until relocation.
        if (col >= den.x && col < den.x + w && row >= den.y && row < den.y + h) return true;
        continue;
      }
      const authoredState = denCollisionState(den); // Cached world-space den colliders and outer bounds; never rebuild locale geometry per A* tile.
      const bounds = authoredState?.bounds; // Conservative union includes furniture colliders extending beyond the den footprint.
      if (bounds && (col < bounds.x || col >= bounds.x + bounds.w || row < bounds.y || row >= bounds.y + bounds.h)) continue;
      if (!authoredState && (col < den.x || col >= den.x + w || row < den.y || row >= den.y + h)) continue; // No authored rectangles: legacy shell cannot block outside its footprint.
      if (authoredState) {
        for (const rect of (authoredState.rects || [])) {
          if (col >= rect.x && col < rect.x + rect.w && row >= rect.y && row < rect.y + rect.h) return true;
        }
        if (!authoredState.useLegacyCave) continue;
      }
      if (den.mouthAnchor && den.mouthAnchor.x === col && den.mouthAnchor.y === row) continue; // Mouth exception applies only to the legacy cave shell, never to an explicitly authored furniture/custom collider.
      // Cliff dens leave exactly the center entrance column and its immediate
      // neighbors open, matching the generated terrain overlay and template fit.
      if (den.cliffBacked && den.mouthAnchor && row >= den.mouthAnchor.y && row < den.y + h
        && col >= Math.max(den.x, den.mouthAnchor.x - 1) && col <= Math.min(den.x + w - 1, den.mouthAnchor.x + 1)) continue;
      if (col < den.x || col >= den.x + w || row < den.y || row >= den.y + h) continue;
      // Doorway gap carved into the south wall (30%-70% of the footprint's
      // width, on its last row) so the footprint box isn't fully solid with
      // no way through it at all — mouthAnchor alone never punched a hole
      // here since it's defined as the tile just OUTSIDE the footprint, not
      // a tile inside it.
      const mouthColStart = den.x + Math.floor(w * 0.3);
      const mouthColEnd = den.x + Math.ceil(w * 0.7) - 1;
      if (row === den.y + h - 1 && col >= mouthColStart && col <= mouthColEnd) continue;
      return true;
    }
    return false;
  }

  window.GridTileAccessors = {
    init,
    getCurrentArea,
    isBuildingArea,
    isZoneArea(area = getCurrentArea()) { return !!deps?._isZoneArea?.(area); }, // Classifies a zone without constructing its scene.
    getBuildingWallStyle(area = getCurrentArea()) { return deps?._buildingScenes?.get?.(area)?.wallStyle ?? null; }, // Read-only interior danger/lighting metadata.
    getActiveMinCol, getActiveCols,
    getActiveRows,
    getActiveGrid,
    getActiveScene,
    getZoneSceneInfo(areaId) { return deps?._zoneScenes?.get?.(areaId) || null; }, // Exposes the canonical cullables owner without forcing a zone rebuild.
    getActiveTileAt,
    isHouseFootprint,
    isFarmBuildingCollisionTile,
    rotateBuildingCollisionCell,
    isTownBuildingCollisionTile,
    isLocaleObjectCollisionTile,
    isAnimalDenCollisionTile,
    debugSnapshot() {
      return {
        buildingFootprintCacheBuilds,
        buildingFootprintCacheHits,
        denStateMemo: { enabled: denStateMemoEnabled, ...denMemoStats },
        denIndex: { enabled: denIndexEnabled, cellTiles: DEN_INDEX_CELL, ...denIndexStats },
      };
    },
    denStateMemoEnabled: () => denStateMemoEnabled,
    setDenStateMemoEnabled(value) { denStateMemoEnabled = value !== false; denStateMemo = null; return denStateMemoEnabled; },
    denIndexEnabled: () => denIndexEnabled,
    setDenIndexEnabled(value) { denIndexEnabled = value !== false; return denIndexEnabled; },
  };
})();