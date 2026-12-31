(() => {
  'use strict';

  // NPC walkability/beeline checks and the area-graph search that resolves
  // how an NPC gets from one map to another — pulled out of game.js's ~25k-
  // line closure following the same window.<Namespace> + init(deps) pattern
  // as js/npc-scheduling.js (which owns "where should this NPC be" instead
  // of "can it actually walk there").
  //
  // Movement safety also lives here now: route/path planning, ordinary live
  // walkers, and authored-cutscene walkers all share the same footprint and
  // swept-segment collision checks. That closes the old split where planners
  // knew a tile was blocked but walker.moveToward() could still interpolate
  // straight through a wall/building between two otherwise-valid positions.
  let deps = null;
  const decoratedWalkers = new WeakSet(); // Prevents wrapping the same gameplay/cutscene walker more than once.
  const lastBlockLogAt = new WeakMap(); // Rate-limits mobile-visible collision diagnostics per walker.
  const debugStats = { decoratedWalkers: 0, blockedMoves: 0, pathReplans: 0, pathFailuresSkipped: 0, cutsceneMovesUpgraded: 0, lastBlock: null }; // Read by debugSnapshot() for mobile diagnostics.
  const PATH_FAILURE_RETRY_MS = 750; // How long a walker waits before repeating a grid search that just failed from the same tile.
  // A walker standing still with an unreachable target (an occupied exit, a
  // destination across a cliff) used to repeat the same failed search every
  // 750 ms forever. A failed search explores its whole bounded box: up to
  // ~33 ms for a town NPC, every 0.75 s, even while the player is elsewhere.
  // Each further failure from the same tile to the same target doubles the
  // wait, up to this cap; moving, a new target or a success resets it.
  const PATH_FAILURE_RETRY_MAX_MS = 12000;
  const FURNITURE_SAMPLE_OFFSETS = Object.freeze([0, 0, -1, 0, 1, 0, 0, -1, 0, 1, -1, -1, 1, -1, -1, 1, 1, 1]); // Flat dx,dz pairs: walking nested pairs allocated an iterator per sample, the largest garbage source in a crowd.

  function init(injectedDeps) { deps = injectedDeps; }

  function npcCollisionRadiusTiles() {
    const configured = Number(deps?.npcMovementConfig?.().collisionRadiusTiles);
    return Number.isFinite(configured) && configured > 0 ? configured : 0.22;
  }

  // Tile-level structural blockers. Furniture is intentionally separate:
  // sitting NPCs are allowed to enter their chair's occupied target tile,
  // while walls/building shells remain hard collision in every pose.
  function isNpcTileStructurallyWalkable(area, c, r) {
    if (!deps) return true;
    if (deps.isBuildingArea(area)) {
      const bg = deps.npcGridForArea(area);
      return !!bg?.[r]?.[c] && (!deps.isSolid(bg[r][c].type) || bg[r][c].npcFurnitureCollider === true);
    }
    // Every area (especially a wilderness zone) must validate against its own terrain grid, not the farm's.
    const g = typeof deps.npcGridForArea === 'function' ? deps.npcGridForArea(area) : (area === 'interior' ? deps.getInteriorGrid() : area === 'town' ? deps.getTownGrid() : deps.getGrid());
    const tile = g?.[r]?.[c];
    const isWater = tile && (tile.type === deps.TileType.RIVER || tile.type === deps.TileType.STREAM); // Town bridges leave actual water tiles underneath their walkable floor.
    const onTownBridge = area === 'town' && tile?.bridgeCrossing === true && isWater; // Only bridge-footprint water is walkable.
    if (!tile || (deps.isSolid(tile.type) && !onTownBridge) || tile.crop || tile.type === deps.TileType.TRENCH
      || (isWater && !onTownBridge)) return false;
    if (deps.isZoneArea?.(area) && tile.incline) return false; // Cliff faces may be crossed only by selected route-hops.
    if (area === 'farm') {
      const key = c + ',' + r; // Approach reservations protect placements, not walking.
      if (deps.isHouseFootprint(c, r) || (deps.worldObjects.has(key) && deps.worldObjects.get?.(key)?.type !== 'house_entrance_approach')) return false;
    }
    if (area === 'town' && deps.isTownBuildingCollisionTile(c, r)) return false;
    // skipFloor means the mesa's continuous lid owns the floor, NOT an absent walkable surface.
    if (deps.isZoneArea?.(area) && (tile.mapBoundary || deps.isTownBuildingCollisionTile(c, r, area))) return false; // Keep true escarpment walls blocked without stranding NPCs on plateau lids.
    return true;
  }

  function isNpcPositionStructurallyWalkable(area, x, z, radius = npcCollisionRadiusTiles(), tileCache = null) {
    if (!deps || !Number.isFinite(x) || !Number.isFinite(z)) return false;
    const minC = Math.floor(x - radius), maxC = Math.floor(x + radius - 1e-6);
    const minR = Math.floor(z - radius), maxR = Math.floor(z + radius - 1e-6);
    for (let r = minR; r <= maxR; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (tileCache) {
          const key = c * 65536 + r; // Numeric: building a string per probe cost more than the lookup. Scoped to one synchronous search in a single area.
          if (tileCache.has(key)) {
            debugStats.pathStructuralTileCacheHits = (debugStats.pathStructuralTileCacheHits || 0) + 1;
            if (!tileCache.get(key)) return false;
          } else {
            const clear = isNpcTileStructurallyWalkable(area, c, r); // Terrain and building-footprint collision are stable during one path search.
            tileCache.set(key, clear);
            if (!clear) return false;
          }
        } else if (!isNpcTileStructurallyWalkable(area, c, r)) return false;
      }
    }
    // Exact sub-tile providers include authored interior/ruin walls, closed
    // doors, pillars and similar solids that can sit between tile centers.
    if (window.AreaFootprintBlockers?.blocksBox?.(area, x, z, radius, null)) return false;
    return true;
  }

  function isNpcPositionWalkable(area, x, z, radius = npcCollisionRadiusTiles(), { ignoreFurniture = false, ignoreFurnitureTile = null, structuralTileCache = null } = {}) {
    if (!isNpcPositionStructurallyWalkable(area, x, z, radius, structuralTileCache)) return false;
    return ignoreFurniture || isNpcFurnitureClear(area, x, z, radius, ignoreFurnitureTile);
  }

  // Only called after the full box cleared the structural providers. Every
  // furniture sample lies inside that box, so gameplay can skip point probes
  // against those same providers. Standalone callers can inject the old check.
  function isNpcFurnitureClear(area, x, z, radius, ignoreFurnitureTile) {
    const d = radius * 0.82; // Sample spacing for walls of furniture surrounding the body.
    const buildingGrid = deps.isBuildingArea(area) ? deps.npcGridForArea(area) : null; // Shared by all nine samples rather than looking up the scene/grid each time.
    const blocksPoint = Number.isFinite(radius) && radius >= 0 && deps.furnitureOnlyBlocksMovementAt
      || deps.furnitureBlocksMovementAt; // The furniture-only probe assumes the samples are contained in the structural box.
    // Every sample lies inside the body box, so when no table, chair or stall
    // touches the box, the nine point probes need not ask about them again.
    const skipTables = blocksPoint === deps.furnitureOnlyBlocksMovementAt
      && window.FurnitureTableSystem?.blocksBox?.(area, x, z, radius) === false;
    for (let i = 0; i < FURNITURE_SAMPLE_OFFSETS.length; i += 2) {
      const sx = x + FURNITURE_SAMPLE_OFFSETS[i] * d, sz = z + FURNITURE_SAMPLE_OFFSETS[i + 1] * d;
      if (ignoreFurnitureTile && Math.floor(sx) === ignoreFurnitureTile.c && Math.floor(sz) === ignoreFurnitureTile.r) continue;
      if (buildingGrid?.[Math.floor(sz)]?.[Math.floor(sx)]?.npcFurnitureCollider) return false;
      if (skipTables ? blocksPoint(area, sx, sz, null, true) : blocksPoint(area, sx, sz)) return false;
    }
    return true;
  }

  // `area`'s own tile grid may live behind reassignable variables (grid/
  // townGrid get replaced wholesale on new-game/reset) — deps exposes those
  // as getters. A tile is considered walkable only when an NPC-sized body,
  // not merely its center point, can stand at that tile center.
  function isNpcTileWalkable(area, c, r) {
    return isNpcPositionWalkable(area, c + 0.5, r + 0.5);
  }

  // Arrival guard: a spawn that lands off the destination map's floor (outside the
  // walkable interior footprint) is moved to the closest tile an NPC can stand on.
  // Only a tile that is structurally blocked is moved, so seats and beds (furniture)
  // keep their authored arrival tile. Maps that are not loaded yet are left alone.
  function nearestWalkableTile(area, c, r, maxRadius = 6) {
    // Wilderness entries need the same safe-arrival search as building doors; unloaded areas cannot be probed yet.
    if (!deps || (!deps.isBuildingArea(area) && !deps.isZoneArea?.(area)) || !deps.npcGridForArea(area)) return { c, r };
    // Building seats intentionally preserve their furniture-overlapped station tile; wilderness spawns must not emerge inside a blocking prop.
    if (isNpcPositionStructurallyWalkable(area, c + 0.5, r + 0.5) && (!deps.isZoneArea?.(area) || isNpcTileWalkable(area, c, r))) return { c, r };
    let fallback = null; // Structurally clear but furniture-blocked tile, used only when no free tile is in range.
    for (let radius = 1; radius <= maxRadius; radius++) {
      let best = null, bestDist = Infinity;
      for (let dr = -radius; dr <= radius; dr++) {
        for (let dc = -radius; dc <= radius; dc++) {
          if (Math.max(Math.abs(dc), Math.abs(dr)) !== radius) continue;
          const tc = c + dc, tr = r + dr;
          if (!isNpcPositionStructurallyWalkable(area, tc + 0.5, tr + 0.5)) continue;
          if (!isNpcTileWalkable(area, tc, tr)) { fallback ||= { c: tc, r: tr }; continue; }
          const dist = Math.hypot(dc, dr);
          if (dist < bestDist) { best = { c: tc, r: tr }; bestDist = dist; }
        }
      }
      if (best) return best;
    }
    return fallback || { c, r };
  }

  // Explicit chore relocation uses the same safe tile and terrain height
  // as ordinary walkers, without carrying over the previous area's route.
  function teleportWalkerToTile(walker, area, target) {
    const root = walker?.root; // Existing live actor, never a duplicate avatar.
    if (!root?.position || !deps || !Number.isFinite(target?.c) || !Number.isFinite(target?.r)
      || !isNpcTileWalkable(area, target.c, target.r)) return false;
    const y = deps.npcSurfaceY?.(area, target.c, target.r); // Safe resting height for when the chore releases the rendered attachment.
    if (!Number.isFinite(y)) return false;
    if (walker.area !== area) {
      if (typeof walker.transferToArea !== 'function') return false;
      walker.transferToArea(area, target);
      if (walker.area !== area) return false;
    }
    walker.resetRouteState?.();
    walker._npcCliffClimb = null; walker._cliffNpcY = null; walker._npcCliffGoal = null; // Old airborne paths cannot move a relocated actor.
    if (walker._bedLieActive) {
      if (window.BedLiePose?.releaseNpc) window.BedLiePose.releaseNpc(walker);
      else {
        walker._npcCharacterRigRoot?.position?.set?.(0, 0, 0);
        walker._npcCharacterRigRoot?.quaternion?.identity?.();
        walker._bedLieActive = false;
      }
    }
    walker._bedLieSurface = null;
    window.FurnitureTableSystem?.setSeatTarget?.(walker.rec?.id, target);
    root.position.set(target.c + 0.5, y, target.r + 0.5);
    walker._legsPrevX = root.position.x; walker._legsPrevZ = root.position.z; walker._moveSpeedTiles = 0;
    walker.currentScheduleTarget = target;
    walker._npcScheduleDecision = null;
    root.updateMatrixWorld?.(true);
    return true;
  }

  // A sweep samples every ~0.16 tiles, so it asks about each tile it crosses
  // several times. Tiles cannot change during one synchronous sweep; searches
  // that already share a tile cache keep their own.
  // Direct-mapped and stamped, so starting a sweep allocates nothing (Map.clear()
  // drops the table and regrows it). Two tiles sharing a slot are just asked again.
  const SWEEP_SLOTS = 256;
  const sweepKeys = new Int32Array(SWEEP_SLOTS), sweepStamps = new Int32Array(SWEEP_SLOTS), sweepClear = new Uint8Array(SWEEP_SLOTS);
  let sweepStamp = 0;
  const sweepSlot = key => ((key >> 16) * 31 + key) & (SWEEP_SLOTS - 1);
  const sweepTileCache = {
    begin() { sweepStamp = (sweepStamp + 1) | 0; return this; },
    has(key) { const slot = sweepSlot(key); return sweepStamps[slot] === sweepStamp && sweepKeys[slot] === key; },
    get(key) { return sweepClear[sweepSlot(key)] === 1; },
    set(key, clear) { const slot = sweepSlot(key); sweepKeys[slot] = key; sweepStamps[slot] = sweepStamp; sweepClear[slot] = clear ? 1 : 0; },
  };

  function canNpcTraverse(area, fromX, fromZ, toX, toZ, {
    ignoreFurnitureAtEnd = false,
    ignoreFurnitureTile = null,
    structuralOnly = false,
    stepTiles = null,
    structuralTileCache = null,
  } = {}, knownClearCenters = false) {
    if (!deps || !Number.isFinite(fromX) || !Number.isFinite(fromZ) || !Number.isFinite(toX) || !Number.isFinite(toZ)) return false;
    if (!structuralTileCache) structuralTileCache = sweepTileCache.begin();
    const dist = Math.hypot(toX - fromX, toZ - fromZ);
    const configuredStep = Number(deps.npcMovementConfig().beelineSampleStepTiles);
    const collisionRadius = npcCollisionRadiusTiles(); // Reused by every sweep sample rather than rereading NPC settings per position.
    const step = Number.isFinite(stepTiles) && stepTiles > 0
      ? stepTiles
      : Math.min(Number.isFinite(configuredStep) && configuredStep > 0 ? configuredStep : 0.25, Math.max(0.08, collisionRadius * 0.75));
    const samples = Math.max(1, Math.ceil(dist / step));
    const ignoredEndTile = ignoreFurnitureTile || (ignoreFurnitureAtEnd ? { c: Math.floor(toX), r: Math.floor(toZ) } : null); // Explicit seat tiles stay stable across small per-frame steps; path edges may derive theirs from the edge endpoint.
    const firstProbeOptions = { ignoreFurniture: true, ignoreFurnitureTile: ignoredEndTile, structuralTileCache }; // Start-point furniture is ignored only for the first sweep sample.
    const nextProbeOptions = { ignoreFurnitureTile: ignoredEndTile, structuralTileCache }; // Shared immutable-in-sweep options avoid object allocation for every sub-step.
    const zoneGrid = deps.isZoneArea?.(area) ? deps.npcGridForArea(area) : null; // Used for same-elevation swept checks, not just horizontal occupancy.
    let lastTile = zoneGrid?.[Math.floor(fromZ)]?.[Math.floor(fromX)] || null;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const x = fromX + (toX - fromX) * t, z = fromZ + (toZ - fromZ) * t;
      const currentTile = zoneGrid?.[Math.floor(z)]?.[Math.floor(x)] || null;
      if (zoneGrid && i && lastTile && currentTile && currentTile !== lastTile &&
          lastTile.type !== deps.TileType.RAMP && currentTile.type !== deps.TileType.RAMP &&
          Math.abs((currentTile.elevTier || 0) - (lastTile.elevTier || 0)) > 0) return false;
      if (currentTile) lastTile = currentTile;
      if (knownClearCenters && (i === 0 || i === samples)) continue; // A* has already checked both centers with the same footprint; retain the elevation test above.
      const clear = structuralOnly
        ? isNpcPositionStructurallyWalkable(area, x, z, collisionRadius, structuralTileCache)
        : isNpcPositionWalkable(area, x, z, collisionRadius, i === 0 ? firstProbeOptions : nextProbeOptions);
      if (!clear) return false;
    }
    return true;
  }

  // Route-graph code receives this exact function object, so expose its
  // segment validator without adding another game.js dependency.
  isNpcTileWalkable.canTraverse = (area, fromX, fromZ, toX, toZ) => canNpcTraverse(area, fromX, fromZ, toX, toZ);

  function canNpcBeeline(area, fromX, fromZ, targetC, targetR, allowOccupiedTarget = false) {
    return canNpcTraverse(area, fromX, fromZ, targetC + 0.5, targetR + 0.5, { ignoreFurnitureAtEnd: allowOccupiedTarget });
  }

  // A saved/seated NPC may legitimately begin inside a blocker. Permit only
  // the contiguous prefix needed to leave that existing overlap; once the
  // body reaches clear space it may not enter another wall or furniture item.
  function canNpcEscapeExistingOverlap(area, fromX, fromZ, toX, toZ, {
    startStructuralClear = isNpcPositionStructurallyWalkable(area, fromX, fromZ),
    ignoreFurnitureAtEnd = false,
    ignoreFurnitureTile = null,
    stepTiles = null,
    structuralTileCache = null,
  } = {}) {
    if (!deps || ![fromX, fromZ, toX, toZ].every(Number.isFinite)) return false;
    const dist = Math.hypot(toX - fromX, toZ - fromZ);
    const configuredStep = Number(deps.npcMovementConfig().beelineSampleStepTiles);
    const collisionRadius = npcCollisionRadiusTiles(); // Shared by the sweep spacing and all footprint samples.
    const step = Number.isFinite(stepTiles) && stepTiles > 0
      ? stepTiles
      : Math.min(Number.isFinite(configuredStep) && configuredStep > 0 ? configuredStep : 0.25, Math.max(0.08, collisionRadius * 0.75));
    const samples = Math.max(1, Math.ceil(dist / step));
    const ignoredEndTile = ignoreFurnitureTile || (ignoreFurnitureAtEnd ? { c: Math.floor(toX), r: Math.floor(toZ) } : null); // Only the explicitly allowed final-seat tile may be ignored during an escape segment.
    let reachedClearSpace = false;
    for (let i = 1; i <= samples; i++) {
      const t = i / samples;
      const x = fromX + (toX - fromX) * t, z = fromZ + (toZ - fromZ) * t;
      const structuralClear = isNpcPositionStructurallyWalkable(area, x, z, collisionRadius, structuralTileCache);
      if (!startStructuralClear && !reachedClearSpace && !structuralClear) continue;
      if (!structuralClear) return false;
      const fullyClear = isNpcFurnitureClear(area, x, z, collisionRadius, ignoredEndTile);
      if (!reachedClearSpace) {
        if (!fullyClear) {
          if (startStructuralClear) continue; // Still leaving the same furniture footprint.
          return false; // Leaving old structural geometry directly into furniture is not a valid escape.
        }
        reachedClearSpace = true;
        continue;
      }
      if (!fullyClear) return false;
    }
    return true;
  }

  const PATH_DIRS = Object.freeze([
    [1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1],
    [1, 1, Math.SQRT2], [1, -1, Math.SQRT2], [-1, 1, Math.SQRT2], [-1, -1, Math.SQRT2],
  ]); // Used by findNpcPath() for collision-aware local A* including edge checks.

  function findNpcPath(area, fromX, fromZ, targetC, targetR, {
    padding = 6,
    allowOccupiedTarget = false,
    maxNodes = 1200,
  } = {}) {
    targetC = Math.floor(targetC); // Grid search must use integer cells even for post-translated furniture stations.
    targetR = Math.floor(targetR);
    const startC = Math.floor(fromX), startR = Math.floor(fromZ);
    if (startC === targetC && startR === targetR) return [];
    const minC = Math.min(startC, targetC) - padding, maxC = Math.max(startC, targetC) + padding;
    const minR = Math.min(startR, targetR) - padding, maxR = Math.max(startR, targetR) + padding;
    const key = (c, r) => c * 65536 + r; // Same packing as the shared tile cache; no string per neighbor.
    const heuristic = (c, r) => { const dx = Math.abs(targetC - c), dr = Math.abs(targetR - r); return dx + dr + (Math.SQRT2 - 2) * Math.min(dx, dr); }; // Exact octile lower bound for 8-direction movement.
    const targetKey = key(targetC, targetR);
    const startKey = key(startC, startR);
    const centerClearCache = new Map(); // Reuses footprint/furniture checks while A* revisits neighboring tiles.
    const structuralTileCache = new Map(); // Shares exact structural tile results across all centers and swept path edges within this one search.
    const normalCenterOptions = { structuralTileCache }; // Reused by normal tile-center probes without changing furniture rules.
    const collisionRadius = npcCollisionRadiusTiles(); // All center probes in this synchronous search use the same footprint.
    const centerClear = (c, r) => {
      const k = key(c, r);
      if (centerClearCache.has(k)) return centerClearCache.get(k);
      const clear = allowOccupiedTarget && c === targetC && r === targetR
        ? isNpcPositionStructurallyWalkable(area, c + 0.5, r + 0.5, collisionRadius, structuralTileCache)
        : isNpcPositionWalkable(area, c + 0.5, r + 0.5, collisionRadius, normalCenterOptions);
      centerClearCache.set(k, clear);
      return clear;
    };
    if (!centerClear(targetC, targetR)) return null;

    const heap = window.TilePathfinding?.MinHeap ? new window.TilePathfinding.MinHeap() : null; // Reuses the generic pathfinder's binary heap in game; the small-array fallback keeps isolated NPC tooling compatible.
    const open = heap ? null : []; // Used only by standalone consumers that did not load tile-pathfinding.js.
    const addOpen = node => { if (heap) heap.push(node, node.f); else open.push(node); }; // Enqueues new A* candidates in either environment.
    const nextOpen = () => { // Pops the best f-score; avoids an O(open-set-size) scan for every game search.
      if (heap) return heap.pop();
      let best = 0;
      for (let i = 1; i < open.length; i++) if (open[i].f < open[best].f) best = i;
      return open.splice(best, 1)[0];
    };
    const startStructuralClear = isNpcPositionStructurallyWalkable(area, fromX, fromZ, collisionRadius, structuralTileCache); // Checked once per search, not once per neighbor of the first node.
    const startFullyClear = startStructuralClear && isNpcFurnitureClear(area, fromX, fromZ, collisionRadius, null); // Chooses the seated/legacy-overlap escape rule for the first edge.
    addOpen({ c: startC, r: startR, key: startKey, f: heuristic(startC, startR), escaping:startStructuralClear&&!startFullyClear }); // Only a furniture-overlapping origin may keep walking through its contiguous blocked prefix.

    const gScore = new Map([[startKey, 0]]);
    const cameFrom = new Map();
    const closed = new Set();
    let expanded = 0;
    debugStats.pathSearches = (debugStats.pathSearches || 0) + 1;

    while ((heap ? heap.size : open.length) && expanded < maxNodes) {
      const cur = nextOpen();
      if (closed.has(cur.key)) continue;
      closed.add(cur.key);
      expanded++;
      debugStats.pathNodesExpanded = (debugStats.pathNodesExpanded || 0) + 1; // Cumulative node count exposed to the mobile diagnostics panel.
      if (cur.key === targetKey) {
        const path = [];
        let node = cur; // Settled nodes hold their predecessor, so no key has to be unpacked.
        while (node.key !== startKey) {
          path.push({ col: node.c, row: node.r });
          node = cameFrom.get(node.key);
          if (!node) return null;
        }
        return path.reverse();
      }

      const currentCost = gScore.get(cur.key); // Used for all outgoing edges from this settled node.
      for (const [dc, dr, cost] of PATH_DIRS) {
        const nc = cur.c + dc, nr = cur.r + dr;
        if (nc < minC || nc > maxC || nr < minR || nr > maxR) continue;
        const nk = key(nc, nr);
        if (closed.has(nk)) continue;
        const tentative = currentCost + cost; // A collision result cannot make an equal or longer route improve this neighbor.
        if (tentative >= (gScore.get(nk) ?? Infinity)) {
          debugStats.pathNonImprovingEdgesSkipped = (debugStats.pathNonImprovingEdgesSkipped || 0) + 1;
          continue;
        }
        const nextClear = centerClear(nc, nr); // Cached body-footprint probe reused when deciding whether the bed-exit prefix has ended.
        if (!nextClear && (!cur.escaping || Math.max(Math.abs(nc - startC), Math.abs(nr - startR)) > 3
            || !isNpcPositionStructurallyWalkable(area, nc + 0.5, nr + 0.5, collisionRadius, structuralTileCache))) continue; // Preserve the bounded exit from multi-tile beds.
        const targetStep = allowOccupiedTarget && nc === targetC && nr === targetR;
        const firstEdge = cur.key === startKey; // The first hop must originate at the NPC's real sub-tile position, not an assumed tile center.
        const edgeFromX = firstEdge ? fromX : cur.c + 0.5; // Used only for this edge's swept collision validation.
        const edgeFromZ = firstEdge ? fromZ : cur.r + 0.5; // Used only for this edge's swept collision validation.
        const escapingEdge = cur.escaping || (firstEdge && !startFullyClear); // Legacy structural-overlap saves retain their existing first-edge recovery.
        if (dc !== 0 && dr !== 0 && !escapingEdge) {
          // Prevent a diagonal body from squeezing between two blocked
          // orthogonal neighbors even when the diagonal center itself is open.
          if (!centerClear(cur.c + dc, cur.r) || !centerClear(cur.c, cur.r + dr)) continue;
        }
        // The reverse edge would hit the closed-set guard, so each candidate
        // needs at most one sweep. Special edges keep their own endpoint rules.
        const knownClearCenters = !firstEdge && !escapingEdge && !targetStep && nextClear; // Normal center-to-center edges can reuse the two cached center probes.
        const edgeClear = escapingEdge
          ? canNpcEscapeExistingOverlap(area, edgeFromX, edgeFromZ, nc + 0.5, nr + 0.5, { startStructuralClear, ignoreFurnitureAtEnd: targetStep, structuralTileCache })
          : canNpcTraverse(area, edgeFromX, edgeFromZ, nc + 0.5, nr + 0.5, { ignoreFurnitureAtEnd: targetStep, structuralTileCache }, knownClearCenters);
        debugStats.pathEdgeSweeps = (debugStats.pathEdgeSweeps || 0) + 1;
        if (!edgeClear) continue;
        gScore.set(nk, tentative);
        cameFrom.set(nk, cur);
        addOpen({ c: nc, r: nr, key: nk, f: tentative + heuristic(nc, nr), escaping:cur.escaping&&!nextClear });
      }
    }
    return null;
  }

  // Local box first (cheap, the common case); if that finds nothing, widen the
  // box and node budget so a detour around a long wall/fence is still found;
  // A blocked destination tile stays unreachable on purpose (see the occupied
  // chair case in test-npc-collision-aware-pathing.js).
  // `stage` 'local' runs only the local box and returns WIDEN_LATER when the
  // wide search is still needed; 'wide' skips straight to it.
  const WIDEN_LATER = Object.freeze({ widenLater: true });
  function findNpcPathWithFallbacks(area, fromX, fromZ, target, allowOccupiedTarget, stage = 'both') {
    const seat = allowOccupiedTarget ? deps.npcSeatTransformForTarget?.(target) : null; // Search toward the rendered seat cell rather than the furniture's origin.
    const c = seat ? Math.floor(seat.x) : target.c; // Final cell used by both bounded search attempts.
    const r = seat ? Math.floor(seat.z) : target.r;
    const attempt = opts => findNpcPath(area, fromX, fromZ, c, r, { allowOccupiedTarget, ...opts });
    let path = null;
    if (stage !== 'wide') {
      path = attempt({ padding: 6 });
      if (path?.length) return path;
      if (stage === 'local') return WIDEN_LATER;
    }
    path = attempt({ padding: 16, maxNodes: 4000 });
    if (path?.length) return path;
    return path;
  }

  // Path-search frame budget. Every walker in the current area may start a
  // grid search in the same frame, and a failed search followed by its wide
  // retry can take 100+ ms alone, so frames stalled as NPC counts grew. Once
  // searches this frame have used PATH_SEARCH_FRAME_BUDGET_MS, further walkers
  // wait a frame (they idle and retry, exactly as after a failed search, but
  // without the failure backoff), and a failed local search defers its wide
  // retry to a later frame. The first search of a frame always runs. Frames are
  // js/runtime-frame-scheduler.js frame ids (every game loop, rendered or
  // menu-throttled); without the scheduler nothing is deferred.
  const PATH_SEARCH_FRAME_BUDGET_MS = 4;
  let pathBudgetFrame = null, pathBudgetSpentMs = 0;
  const nowMs = () => globalThis.performance?.now?.() ?? Date.now();
  function pathBudgetRemainingMs() {
    const frame = window.RuntimeFrameScheduler?.frameId?.();
    if (!Number.isFinite(frame)) return Infinity;
    if (frame !== pathBudgetFrame) { pathBudgetFrame = frame; pathBudgetSpentMs = 0; }
    return PATH_SEARCH_FRAME_BUDGET_MS - pathBudgetSpentMs;
  }
  function spendPathBudget(ms) {
    pathBudgetSpentMs += ms;
    if (ms > (debugStats.pathSearchMaxMs || 0)) debugStats.pathSearchMaxMs = +ms.toFixed(1);
    if (pathBudgetSpentMs > (debugStats.pathSearchFrameMaxMs || 0)) debugStats.pathSearchFrameMaxMs = +pathBudgetSpentMs.toFixed(1);
  }

  // Seats and beds are furniture the NPC is meant to end up on, so their own
  // station tile is a legal destination even though it is a furniture collider.
  function targetOccupiesFurniture(target) { return target?.pose === 'sit' || target?.pose === 'lie'; }

  function _walkerAllowsFurnitureOverlap(walker, tx, tz) {
    const target = walker?.currentScheduleTarget;
    if (!targetOccupiesFurniture(target) || target.area && target.area !== walker.area) return false;
    const seat = deps.npcSeatTransformForTarget?.(target); // Uses the same transformed anchor as seated rendering, including bench seat index.
    const x = seat?.x ?? (target.c + 0.5); // Exact anchor and its grid waypoint are both legitimate final approaches.
    const z = seat?.z ?? (target.r + 0.5);
    return Number.isFinite(x) && Number.isFinite(z)
      && (Math.hypot(tx - x, tz - z) < 0.08
        || Math.hypot(tx - (Math.floor(x) + 0.5), tz - (Math.floor(z) + 0.5)) < 0.08);
  }

  function _recordBlockedMove(walker, tx, tz) {
    debugStats.blockedMoves++;
    debugStats.lastBlock = {
      npcId: walker?.rec?.id || walker?.rec?.name || 'unknown',
      area: walker?.area || '',
      x: Number(walker?.root?.position?.x?.toFixed?.(3) ?? walker?.root?.position?.x),
      z: Number(walker?.root?.position?.z?.toFixed?.(3) ?? walker?.root?.position?.z),
      targetX: Number(tx?.toFixed?.(3) ?? tx),
      targetZ: Number(tz?.toFixed?.(3) ?? tz),
    };
    const now = Date.now();
    if (now - (lastBlockLogAt.get(walker) || 0) < 1500) return;
    lastBlockLogAt.set(walker, now);
    window.__farmLog?.(`[npc collision] ${debugStats.lastBlock.npcId} blocked in ${debugStats.lastBlock.area} while moving toward ${debugStats.lastBlock.targetX},${debugStats.lastBlock.targetZ}`, 'npc');
  }

  function _resolveBlockedStep(walker, startX, startZ, desiredX, desiredZ, { ignoreFurnitureTile = null } = {}) {
    const dx = desiredX - startX, dz = desiredZ - startZ;
    const travel = Math.hypot(dx, dz);
    if (travel < 1e-6) return { x: startX, z: startZ };
    const fx = dx / travel, fz = dz / travel;
    const tx = -fz, tz = fx;
    const positionClear = (x, z) => isNpcPositionWalkable(walker.area, x, z, npcCollisionRadiusTiles(), { ignoreFurnitureTile });
    const segmentClear = (x, z) => canNpcTraverse(walker.area, startX, startZ, x, z, { ignoreFurnitureTile });
    const preferred = walker._npcCollisionAvoidSide === -1 ? -1 : 1;
    for (const side of [preferred, -preferred]) {
      for (const scale of [1.35, 1, 0.65]) {
        const sideTravel = Math.max(travel * scale, Math.min(0.08, travel));
        const x = startX + tx * side * sideTravel + fx * travel * 0.08;
        const z = startZ + tz * side * sideTravel + fz * travel * 0.08;
        if (!positionClear(x, z) || !segmentClear(x, z)) continue;
        walker._npcCollisionAvoidSide = side; // Reused on subsequent blocked frames so wall-following does not oscillate left/right.
        return { x, z };
      }
    }
    return { x: startX, z: startZ };
  }

  function _npcStepIsClear(walker, startX, startZ, desiredX, desiredZ, { ignoreFurnitureTile = null } = {}) {
    const travel = Math.hypot(desiredX - startX, desiredZ - startZ);
    const shortStep = Math.max(0.04, npcCollisionRadiusTiles() * 0.45);
    if (travel <= shortStep && !deps.isZoneArea?.(walker.area)) {
      return isNpcPositionWalkable(walker.area, desiredX, desiredZ, npcCollisionRadiusTiles(), { ignoreFurnitureTile });
    }
    return canNpcTraverse(walker.area, startX, startZ, desiredX, desiredZ, { ignoreFurnitureTile });
  }

  // A walker that keeps pressing into a blocker (furniture/building placed after
  // its route graph or grid path was computed) used to slide against it forever,
  // because route/grid paths were only ever recomputed when the *target* changed.
  // Track blocked-progress time; once it passes the threshold, drop the stale
  // route/grid path and search the live collision grid for a fresh detour.
  const STUCK_REPLAN_AFTER_S = 0.9;
  const STUCK_REPLAN_COOLDOWN_MS = 1500;

  function _noteWalkerProgress(walker, dt, blocked) {
    const now = Date.now();
    const s = walker._npcStuck || (walker._npcStuck = { t: 0, lastAt: 0, replanAt: 0, replans: 0 });
    const step = Math.max(0, Math.min(dt || 0, 0.25));
    if (now - s.lastAt > Math.max(600, (dt || 0) * 3000)) s.t = 0; // A gap in movement calls means it wasn't pressing a wall.
    s.lastAt = now;
    if (!blocked) { s.t = Math.max(0, s.t - step * 0.5); return; } // Decay rather than reset: a walker jittering blocked/clear against a corner is still stuck.
    s.t += step;
    if (s.t < STUCK_REPLAN_AFTER_S || now - s.replanAt < STUCK_REPLAN_COOLDOWN_MS) return;
    s.t = 0;
    s.replanAt = now;
    _forceReplan(walker);
  }

  function _forceReplan(walker) {
    const wandering = walker.state === 'station-wander' && walker._wanderTarget; // Recovery must preserve the active wander destination, not return to its station.
    const target = walker._exitSpot ? { ...walker._exitSpot, routeId: 'exit:' + walker._exitToArea } : wandering || walker.currentScheduleTarget; // Exit coordinates belong to the current map.
    if (!target || !Number.isFinite(target.c) || !Number.isFinite(target.r) || typeof walker._tryStartGridPath !== 'function') return false;
    window.GroundObstacleAvoidance?.resetNpc?.(walker); // A fresh global route invalidates its local detour.
    walker._npcPathFailKey = null; // The cached failure was for the world before this blocker mattered.
    walker.routePath = null; walker._routePathTargetKey = null;
    walker.routeNode = null; walker.routeTarget = null; walker._gridPath = null;
    walker._wanderGridPath = null;
    debugStats.stuckReplans = (debugStats.stuckReplans || 0) + 1;
    if (walker._tryStartGridPath(target)) {
      if (wandering && !walker._exitSpot) {
        walker._wanderGridPath = walker._gridPath;
        walker._npcCollisionWanderPathKey = target.c + ',' + target.r;
        walker._gridPath = null;
        walker.state = 'station-wander';
      } else walker.state = 'grid-path';
      return true;
    }
    if (wandering) walker._wanderTarget = null;
    walker.state = 'idle'; // No detour exists right now; the scheduler re-evaluates (and retries) next tick.
    return false;
  }

  const cliffDebug = { started: 0, completed: 0, intentionalDrops: 0, replanFailures: 0, retriesSkipped: 0 }; // On-device diagnostic for scheduled NPC cliff routes.
  function cliffNetwork(area) {
    const g = deps?.isZoneArea?.(area) && deps.npcGridForArea(area);
    return g && window.CliffRouteNetwork?.forGrid?.(g, {
      area,
      blocked: t => !t || t.incline || deps.isSolid(t.type) || t.type === deps.TileType.TRENCH || t.type === deps.TileType.STREAM || t.type === deps.TileType.RIVER,
      isBoundary: t => window.MapBoundaryGuard?.isBoundaryTile?.(t) || false,
      tileY: t => deps.tileSurfaceYInArea(t, area),
    });
  }

  function npcCliffEdge(walker, toC, toR) {
    const net = cliffNetwork(walker.area);
    if (!net || !walker.root?.position) return null;
    const fromC = Math.floor(walker.root.position.x), fromR = Math.floor(walker.root.position.z);
    const edge = window.CliffRouteNetwork?.toward?.(net, fromC, fromR, toC, toR);
    return edge ? { edge, net } : null;
  }

  function planNpcDrop(walker, toC, toR) {
    if (!walker?.root?.position || ![toC, toR].every(Number.isFinite) ||
        !deps?.isZoneArea?.(walker.area)) return null;
    const net = cliffNetwork(walker.area), g = deps.npcGridForArea(walker.area); // Same terrain and components as the climb graph.
    return window.CliffRouteNetwork?.findIntentionalDrop?.(net, g,
      walker.root.position.x, walker.root.position.z, toC + 0.5, toR + 0.5, {
        isBoundary: t => window.MapBoundaryGuard?.isBoundaryTile?.(t) || false,
        isSolid: deps.isSolid,
        canLand: (col, row) => isNpcTileWalkable(walker.area, col, row),
      }) || null;
  }

  function beginNpcDrop(walker, drop) {
    const startY = deps.tileSurfaceYInArea(drop.startTile, walker.area); // Existing terrain-height adapter matches normal cliff climbing.
    const endY = deps.tileSurfaceYInArea(drop.landTile, walker.area); // Landing height for the short jump-down animation.
    walker._npcCliffClimb = {
      drop: { startX: walker.root.position.x, startZ: walker.root.position.z, startY,
        endX: drop.landingX, endZ: drop.landingZ, endY }, elapsed: 0,
    }; // The scheduled walker tick owns the leap until its feet land.
    walker._npcCliffGoal = null;
    walker._npcCliffApproach = null; walker._npcCliffApproachKey = null; walker._npcCliffApproachFailure = null;
    walker._gridPath = null; walker.routePath = null; // Re-plan on the lower shelf, not toward a stale upper handhold.
    cliffDebug.started++;
    cliffDebug.intentionalDrops++;
  }

  // Retreat destinations across a nearby ledge are reachable without a long
  // climb: prove the landing and a real swept path onward before selecting cover.
  function canNpcReachByDrop(area, x, z, toC, toR) {
    const walker = { area, root: { position: { x, z } } }; // Read-only planning proxy for the same walker descent predicate.
    const drop = planNpcDrop(walker, toC, toR);
    if (!drop) return false;
    const continuation = findNpcPath(area, drop.landingX, drop.landingZ, toC, toR,
      { padding: 5, maxNodes: 650 }); // Lower-shelf footpath must exist (an empty path means already there).
    return continuation !== null;
  }

  function beginNpcCliff(walker, edge) {
    walker._npcCliffApproachFailure = null;
    walker._npcCliffClimb = {
      route: edge.route, entry: edge.entry,
      index: edge.entry, exit: edge.entry === 0 ? edge.route.upperNode : 0,
      elapsed: 0, start: null, end: null,
    };
    walker._npcCliffGoal = null;
    walker._gridPath = null; walker.routePath = null;
    cliffDebug.started++;
  }

  function updateCliffClimb(walker, dt) {
    const climb = walker?._npcCliffClimb;
    if (!climb) return false;
    const root = walker.root;
    if (!root?.position || !deps?.isZoneArea?.(walker.area)) { walker._npcCliffClimb = null; return false; }
    if (climb.drop) {
      const d = climb.drop; // One committed downhill leap; no further pathfinding occurs until it lands.
      climb.elapsed = Math.min(0.42, climb.elapsed + Math.max(0, dt || 0));
      const t = Math.min(1, climb.elapsed / 0.42);
      root.position.x = d.startX + (d.endX - d.startX) * t;
      root.position.z = d.startZ + (d.endZ - d.startZ) * t;
      root.position.y = d.startY + (d.endY - d.startY) * t * t + Math.sin(t * Math.PI) * 0.24;
      walker._cliffNpcY = root.position.y;
      if (climb.elapsed >= 0.42) {
        root.position.set(d.endX, d.endY, d.endZ);
        walker._npcCliffClimb = null; walker._cliffNpcY = null;
        walker.state = 'idle';
        if (Number.isFinite(walker.footing)) window.FallSystem?.land?.(walker, {
          dropWorld: Math.max(0, d.startY - d.endY), deliberate: true, source: 'intentional cliff descent',
        }); // NPCs with ResourceSystem Footing pay the same landing cost as creatures.
        cliffDebug.completed++;
      }
      return true;
    }
    if (climb.index === climb.exit && !climb.start) {
      walker._npcCliffClimb = null;
      walker._cliffNpcY = null;
      walker.state = 'idle';
      cliffDebug.completed++;
      return false;
    }
    if (!climb.start) {
      const from = climb.route.nodes[climb.index], to = climb.route.nodes[climb.index + Math.sign(climb.exit - climb.index)];
      if (!from || !to || !from.links.includes(to.id)) { walker._npcCliffClimb = null; return false; }
      climb.start = { x: root.position.x, z: root.position.z, y: Number.isFinite(walker._cliffNpcY) ? walker._cliffNpcY : from.y };
      climb.end = to;
      climb.elapsed = 0;
    }
    const cycle = 0.46, active = 0.32; // Matches the player's short hop and deliberate between-hop pause.
    climb.elapsed = Math.min(cycle, climb.elapsed + Math.max(0, dt || 0));
    const t = Math.min(1, climb.elapsed / active);
    const eased = 1 - (1 - t) * (1 - t);
    root.position.x = climb.start.x + (climb.end.x - climb.start.x) * eased;
    root.position.z = climb.start.z + (climb.end.z - climb.start.z) * eased;
    walker._cliffNpcY = climb.start.y + (climb.end.y - climb.start.y) * eased + (t < 1 ? Math.sin(t * Math.PI) * 0.3 : 0);
    root.position.y = walker._cliffNpcY;
    if (climb.elapsed >= cycle) {
      climb.index = climb.end.id;
      root.position.set(climb.end.x, climb.end.y, climb.end.z);
      walker._cliffNpcY = climb.end.y;
      climb.start = null; climb.end = null;
    }
    return true;
  }

  function decorateWalkerCollision(walker) {
    if (!walker || decoratedWalkers.has(walker) || typeof walker.moveToward !== 'function') return walker;
    decoratedWalkers.add(walker);
    debugStats.decoratedWalkers++;

    const originalMoveToward = walker.moveToward;
    walker.moveToward = function collisionAwareNpcMoveToward(tx, tz, dt) {
      if (!deps || !this.root?.position) return originalMoveToward.call(this, tx, tz, dt);
      if (this._npcCliffClimb) { window.GroundObstacleAvoidance?.resetNpc?.(this); return false; } // Cliff traversal has its own movement owner.
      const goal = this._npcCliffGoal || { c: Math.floor(tx), r: Math.floor(tz) };
      const directDrop = planNpcDrop(this, goal.c, goal.r); // Only a lower reachable shelf triggers a deliberate leap.
      if (directDrop) { beginNpcDrop(this, directDrop); return false; }
      const crossing = npcCliffEdge(this, goal.c, goal.r);
      if (crossing) {
        const { edge } = crossing, node = edge.route.nodes[edge.entry];
        const near = Math.hypot(this.root.position.x - node.x, this.root.position.z - node.z);
        if (near < 0.33) { beginNpcCliff(this, edge); return false; }
        // Follow normal footpath waypoints, not a straight line through an
        // inconvenient mountain. The collision wrapper still validates it.
        const key = this.area + ':' + edge.route.id + ':' + edge.entry;
        if (this._npcCliffApproachKey !== key || !this._npcCliffApproach?.length) {
          const col = Math.floor(this.root.position.x), row = Math.floor(this.root.position.z); // Start tile for the retry check.
          const failure = this._npcCliffApproachFailure; // A rebuilt route object permits a fresh search immediately.
          const now = Date.now(); // Uses the same clock as normal NPC path retries.
          if (failure?.key === key && failure.route === edge.route &&
              failure.col === col && failure.row === row && now < failure.retryAt) {
            cliffDebug.retriesSkipped++;
            return false;
          }
          const path = findNpcPath(this.area, this.root.position.x, this.root.position.z,
            Math.floor(node.x), Math.floor(node.z), { padding: 12, maxNodes: 7500 }); // Reuse the collision-aware walker planner.
          this._npcCliffApproachKey = key;
          this._npcCliffApproach = path || [];
          this._npcCliffApproachFailure = path ? null : { key, route: edge.route, col, row, retryAt: now + PATH_FAILURE_RETRY_MS };
        }
        const wp = this._npcCliffApproach[0];
        if (!wp) { cliffDebug.replanFailures++; return false; }
        tx = wp.col + 0.5; tz = wp.row + 0.5;
        if (Math.hypot(this.root.position.x - tx, this.root.position.z - tz) < 0.23) this._npcCliffApproach.shift();
      } else {
        this._npcCliffApproach = null; this._npcCliffApproachKey = null;
      }
      const startX = this.root.position.x, startZ = this.root.position.z;
      const arrived = originalMoveToward.call(this, tx, tz, dt);
      const desiredX = this.root.position.x, desiredZ = this.root.position.z;
      if (arrived && Math.abs(desiredX - startX) + Math.abs(desiredZ - startZ) < 1e-8) return arrived; // Only genuinely completed stationary movement skips collision probes; failed/stuck moves still enter recovery.
      const startStructuralClear = isNpcPositionStructurallyWalkable(this.area, startX, startZ); // Checked only for actual movement to distinguish legacy overlap escapes.
      const startFullyClear = startStructuralClear && isNpcFurnitureClear(this.area, startX, startZ, npcCollisionRadiusTiles(), null); // Preserves the existing chair/blocked-save escape guard.

      const seatOverlap = _walkerAllowsFurnitureOverlap(this, tx, tz);
      const seatFurnitureTile = seatOverlap ? { c: Math.floor(tx), r: Math.floor(tz) } : null; // Used by every per-frame check so only the actual chair tile is exempted.
      // Old saves can place a walker inside a wall, and seated walkers begin
      // inside their chair by design. Only the contiguous blocked prefix may
      // be escaped; a second wall/table encountered after clear space is hard.
      if (!startFullyClear) {
        if (canNpcEscapeExistingOverlap(this.area, startX, startZ, desiredX, desiredZ, { startStructuralClear, ignoreFurnitureTile: seatFurnitureTile })) return arrived;
        this.root.position.x = startX;
        this.root.position.z = startZ;
        _recordBlockedMove(this, tx, tz);
        _noteWalkerProgress(this, dt, true);
        return false;
      }

      const directClear = _npcStepIsClear(this, startX, startZ, desiredX, desiredZ, { ignoreFurnitureTile: seatFurnitureTile });
      const avoidance = window.GroundObstacleAvoidance, activeRoute = avoidance?.hasNpcRoute?.(this); // A single weak lookup in ordinary movement.
      if ((!directClear || activeRoute) && avoidance) {
        const rendered = !seatOverlap && !crossing && this.area === deps.getCurrentArea?.() && this.root.parent && this.root.visible !== false && !this._npcLodFar && !window.NpcViewFrustumCull?.wasOffscreen?.(this);
        if (rendered) {
          const travel = Math.hypot(desiredX - startX, desiredZ - startZ);
          const route = avoidance.steerNpc(this, this.area, startX, startZ, tx, tz, 1,
            (x,z) => isNpcPositionWalkable(this.area,x,z), dt, !directClear,
            (ax,az,bx,bz) => canNpcTraverse(this.area,ax,az,bx,bz));
          if (route && travel > 1e-6) {
            const step = Math.min(travel, route.waypointDistance), x = startX + route.x * step, z = startZ + route.y * step;
            if (_npcStepIsClear(this, startX, startZ, x, z)) {
              this.root.position.x = x; this.root.position.z = z;
              this.applyFacingDeadzone?.(-Math.atan2(route.y,route.x)+Math.PI/2,.15);
              _noteWalkerProgress(this,dt,false); return false; // The original schedule target alone determines arrival.
            }
          }
        } else if (activeRoute) avoidance.resetNpc(this);
      }
      if (directClear) { _noteWalkerProgress(this,dt,false); return arrived; }

      const resolved = _resolveBlockedStep(this, startX, startZ, desiredX, desiredZ, { ignoreFurnitureTile: seatFurnitureTile });
      this.root.position.x = resolved.x;
      this.root.position.z = resolved.z;
      const actualDx = resolved.x - startX, actualDz = resolved.z - startZ;
      if (Math.hypot(actualDx, actualDz) > 1e-6) this.applyFacingDeadzone?.(-Math.atan2(actualDz, actualDx) + Math.PI / 2, 0.15);
      _recordBlockedMove(this, tx, tz);
      _noteWalkerProgress(this, dt, true); // Every frame whose intended step was blocked counts, including sideways wall-slides that never get past the blocker.
      return arrived && Math.hypot(resolved.x - tx, resolved.z - tz) < 0.001;
    };

    if (typeof walker._tryStartGridPath === 'function') {
      walker._tryStartGridPath = function collisionAwareNpcGridPath(target) {
        if (!target || !this.root?.position || this._npcCliffClimb) return false; // A scheduled replan must not restart a committed midair descent.
        // The scheduler retries this every frame while a target is unreachable
        // (occupied seat, walled-off tile), and a failed swept A* explores its
        // whole bounded box. Remember the failure briefly; a new target, area or
        // start tile searches again immediately.
        const failKey = this.area + '|' + target.c + ',' + target.r + '|' + Math.floor(this.root.position.x) + ',' + Math.floor(this.root.position.z) + '|' + targetOccupiesFurniture(target);
        const now = Date.now();
        if (this._npcPathFailKey === failKey && now < this._npcPathFailUntil) { debugStats.pathFailuresSkipped++; return false; }
        const directDrop = planNpcDrop(this, target.c, target.r); // A nearby downhill shortcut beats a distant handhold.
        if (directDrop) { beginNpcDrop(this, directDrop); return true; }
        const edge = npcCliffEdge(this, target.c, target.r);
        const foot = edge?.edge.route.nodes[edge.edge.entry];
        const waypointTarget = foot ? { c: Math.floor(foot.x), r: Math.floor(foot.z) } : target;
        const budgetLeft = pathBudgetRemainingMs();
        if (budgetLeft <= 0) { debugStats.pathSearchesDeferred = (debugStats.pathSearchesDeferred || 0) + 1; return false; }
        const searchKey = failKey + '|' + waypointTarget.c + ',' + waypointTarget.r;
        const stage = budgetLeft === Infinity ? 'both' : this._npcPathWidenKey === searchKey ? 'wide' : 'local';
        const searchStart = nowMs();
        let path = findNpcPathWithFallbacks(this.area, this.root.position.x, this.root.position.z, waypointTarget, foot ? false : targetOccupiesFurniture(target), stage);
        if (budgetLeft !== Infinity) spendPathBudget(nowMs() - searchStart);
        this._npcPathWidenKey = null;
        if (path === WIDEN_LATER) {
          if (pathBudgetRemainingMs() <= 0) { // Wide retry next frame, from the same tile toward the same target.
            this._npcPathWidenKey = searchKey;
            debugStats.pathWideSearchesDeferred = (debugStats.pathWideSearchesDeferred || 0) + 1;
            return false;
          }
          const wideStart = nowMs();
          path = findNpcPathWithFallbacks(this.area, this.root.position.x, this.root.position.z, waypointTarget, foot ? false : targetOccupiesFurniture(target), 'wide');
          spendPathBudget(nowMs() - wideStart);
        }
        if (foot) this._npcCliffGoal = { c: target.c, r: target.r }; // Used by moveToward even when the next grid waypoint is on the lower tier.
        if (!path?.length && !foot) {
          this._npcPathFailStreak = this._npcPathFailKey === failKey ? (this._npcPathFailStreak || 0) + 1 : 0;
          this._npcPathFailKey = failKey;
          this._npcPathFailUntil = now + Math.min(PATH_FAILURE_RETRY_MAX_MS, PATH_FAILURE_RETRY_MS * 2 ** Math.min(this._npcPathFailStreak, 8));
          debugStats.pathFailureBackoffs = (debugStats.pathFailureBackoffs || 0) + (this._npcPathFailStreak ? 1 : 0);
          return false;
        }
        this._npcPathFailKey = null;
        this._npcPathFailStreak = 0;
        this._gridPath = path?.length ? path : [waypointTarget]; // One final entry check if already standing at the climb foot.
        this._gridPathTargetKey = target.routeId + '|' + target.c + ',' + target.r;
        debugStats.pathReplans++;
        return true;
      };
    }
    if (typeof walker._updateStationWander === 'function') {
      const originalStationWander = walker._updateStationWander;
      walker._updateStationWander = function collisionAwareNpcStationWander(target, dt) {
        const result = originalStationWander.call(this, target, dt);
        if (!this._wanderTarget) { this._npcCollisionWanderPathKey = null; return result; }
        const targetKey = this._wanderTarget.c + ',' + this._wanderTarget.r;
        if (this._wanderGridPath?.length && this._npcCollisionWanderPathKey !== targetKey) {
          const path = findNpcPath(this.area, this.root.position.x, this.root.position.z, this._wanderTarget.c, this._wanderTarget.r, { padding: 4 });
          if (path?.length) {
            this._wanderGridPath = path;
            debugStats.pathReplans++;
          } else {
            this._wanderGridPath = null;
            this._wanderTarget = null;
          }
          this._npcCollisionWanderPathKey = targetKey; // Prevents rebuilding the same wander path every frame.
        }
        return result;
      };
    }
    return walker;
  }

  // game.js hands its live walker array here once (where it is created);
  // every walker pushed afterwards gets the collision-aware movement wrappers.
  function trackWalkerArray(array) {
    if (!Array.isArray(array) || array.__npcCollisionAwarePush) return array;
    for (const walker of array) decorateWalkerCollision(walker);
    const originalPush = array.push;
    Object.defineProperty(array, '__npcCollisionAwarePush', { value: true, configurable: true });
    array.push = function npcCollisionAwareWalkerPush(...walkers) {
      for (const walker of walkers) decorateWalkerCollision(walker);
      const length = originalPush.apply(this, walkers);
      for (const walker of walkers) window.NpcHeldEquipment?.registerWalker?.(walker); // Adopt after collision decoration and insertion.
      return length;
    };
    const originalSplice = array.splice; // Preserve native insertion/removal semantics.
    array.splice = function npcHeldRosterSplice(...args) {
      const removed = originalSplice.apply(this, args);
      for (const walker of removed) if (!this.includes(walker)) window.NpcHeldEquipment?.unregisterWalker?.(walker);
      for (let i = 2; i < args.length; i++) window.NpcHeldEquipment?.registerWalker?.(args[i]);
      return removed;
    };
    return array;
  }

  // game.js's runCutscenePreview (live cutscenes and Director previews) runs
  // every payload through this before playing it.
  function upgradeCutscenePayload(payload) {
    if (!payload || !Array.isArray(payload.stages)) return payload;
    let changed = false;
    const stages = payload.stages.map(stage => {
      // Collision-aware navigation is the default for movement now. An
      // intentionally impossible/ghostlike shot can explicitly opt out with
      // collisionAware:false without making every ordinary scene remember a flag.
      if (stage?.type !== 'move' || stage.collisionAware === false || stage.navigate === true) return stage;
      changed = true;
      debugStats.cutsceneMovesUpgraded++;
      return { ...stage, navigate: true };
    });
    return changed ? { ...payload, stages } : payload;
  }

  // One-hop links reachable directly from `area`, in the shape
  // { toArea, exit:{c,r}, spawn:{c,r} } — the raw edges of the area graph
  // findNpcAreaLink() searches below.
  function areaLinksFrom(area, { warmBuildings = true } = {}) {
    const pool = deps.npcTransitionPool(area);
    const links = [];
    for (const t of pool) {
      // Generated animal-den interiors belong to player entry and wildlife, not the ambient NPC travel graph. Visiting these links during an NPC's route search otherwise synchronously carves every distant den and flashes the global "Generating den" label.
      if (t.puzzleCaveOnly || String(t.targetMapId || '').includes('_puzzle_rock_') || String(t.targetMapId || '').startsWith('map_i_den_')) continue;
      if (t.target === 'building' && t.targetMapId) {
        if (warmBuildings && !deps.buildingScenes.has(t.targetMapId)) deps.loadBuildingScene(t.targetMapId);
        const bi = deps.buildingScenes.get(t.targetMapId);
        // Interior-to-interior doors (inn hallway <-> rooms) carry an authored
        // spawn, same as the player's enterBuilding. The exit heuristic is only
        // for maps with a town door; a room has none, so it used to send NPCs
        // to its fallback tile far outside the room's floor.
        const authoredSpawn = deps.isBuildingArea?.(area) && Number.isFinite(t.targetCol) && Number.isFinite(t.targetRow)
          && (t.targetCol !== 0 || t.targetRow !== 0) // Exits without spawnCol/spawnRow are loaded as 0,0.
          && !window.TownMine?.floorFromMapId?.(t.targetMapId); // Generated mine floors pick their own walkable entrance.
        const spawn = authoredSpawn ? { col: t.targetCol, row: t.targetRow }
          : bi ? deps.buildingSpawnFromExit(bi, bi.cols, bi.rows)
          : { col: t.targetCol ?? 0, row: t.targetRow ?? 0 };
        links.push({ toArea: t.targetMapId, exit: { c: t.col, r: t.row }, spawn: { c: spawn.col, r: spawn.row } });
      } else if (t.target === 'exit_building') {
        // A wilderness home, tent, or den must exit into its actual exterior,
        // not town's nonexistent (0,0) fallback. This also preserves the
        // existing town-facing exits for ordinary shops and family rooms.
        let entrance = null; // First matching exterior door identifies the area and physical spawn position.
        for (const outside of deps.npcExteriorAreas?.() || ['town', 'farm']) {
          const spot = deps.npcTransitionPool(outside).find(x => x.target === 'building' && x.targetMapId === area);
          if (spot) { entrance = { area: outside, spot }; break; }
        }
        const spawn = entrance ? { c: entrance.spot.col, r: entrance.spot.row }
          : { c: t.targetCol ?? 0, r: t.targetRow ?? 0 };
        links.push({ toArea: entrance?.area || 'town', exit: { c: t.col, r: t.row }, spawn });
      } else if (t.target === 'zone' && t.targetMapId) {
        const entry = deps.npcZoneEntryPoint?.(t.targetMapId); // Town-to-wilderness trips use the same landing tile as the player.
        if (entry && Number.isFinite(entry.c) && Number.isFinite(entry.r)) {
          links.push({ toArea: t.targetMapId, exit: { c: t.col, r: t.row }, spawn: { c: entry.c, r: entry.r } });
        }
      } else if (t.target && Number.isFinite(t.targetCol) && Number.isFinite(t.targetRow)) {
        links.push({ toArea: t.target, exit: { c: t.col, r: t.row }, spawn: { c: t.targetCol, r: t.targetRow }, ...(Object.hasOwn(t, 'homeId') ? { homeId: t.homeId } : {}) });
      }
    }
    return links;
  }

  // Resolves the door an NPC should walk to in order to leave `fromArea`
  // toward `toArea`, plus the spot they should appear at once they arrive.
  // Authored door metadata is enough to route through interiors that were never
  // built. Warming every door the search passed used to build all of town's
  // interiors at once (0.3-1.5 s each) for one NPC's trip, wherever the player
  // was; now only the room they are about to enter is built. A search that
  // finds nothing falls back to warming, in case metadata is still missing.
  function findNpcAreaLink(fromArea, toArea, { warmBuildings = true, fromHomeId = null, toHomeId = null } = {}) {
    const route = searchAreaLink(fromArea, toArea, false, fromHomeId, toHomeId);
    if (!warmBuildings) return route;
    if (!route) return searchAreaLink(fromArea, toArea, true, fromHomeId, toHomeId);
    if (deps.isBuildingArea?.(route.toArea) && !deps.buildingScenes.has(route.toArea)) deps.loadBuildingScene(route.toArea);
    return route;
  }

  // Where someone leaving by `exit` appears. A room still being built when the
  // trip was planned had only a placeholder; null when there is nothing better.
  function arrivalSpot(fromArea, toArea, exit) {
    if (!deps?.isBuildingArea?.(toArea) || !deps.buildingScenes.get(toArea)) return null;
    const link = areaLinksFrom(fromArea, { warmBuildings: false })
      .find(l => l.toArea === toArea && l.exit.c === exit?.c && l.exit.r === exit?.r);
    return link ? link.spawn : null;
  }

  function searchAreaLink(fromArea, toArea, warmBuildings, fromHomeId, toHomeId) {
    // Two detached homes share the old interior area ID. The first leg must
    // exit its actual door; it cannot path across the intervening void.
    if (fromArea === toArea) {
      if (fromArea !== 'interior' || fromHomeId === toHomeId) return null;
      return areaLinksFrom('interior', { warmBuildings }).find(link => link.toArea === 'farm' && (link.homeId || null) === fromHomeId) || null;
    }
    const visited = new Set([fromArea]);
    const queue = [{ area: fromArea, firstHop: null }]; // Breadth-first traversal queue for a one-hop map-transition route.
    for (let cursor = 0; cursor < queue.length; cursor++) {
      const { area, firstHop } = queue[cursor]; // O(1) dequeue avoids repeated array shifting when many maps are reachable.
      for (const link of areaLinksFrom(area, { warmBuildings })) {
        if (area === 'interior' && link.toArea === 'farm' && (link.homeId || null) !== fromHomeId) continue;
        if (link.toArea === 'interior' && (link.homeId || null) !== toHomeId) continue;
        const hop = firstHop || link;
        if (link.toArea === toArea) return hop;
        if (!visited.has(link.toArea)) {
          visited.add(link.toArea);
          queue.push({ area: link.toArea, firstHop: hop });
        }
      }
    }
    return null;
  }

  function debugSnapshot() {
    return {
      ...debugStats,
      cliffRoutes: { ...cliffDebug },
      collisionRadiusTiles: npcCollisionRadiusTiles(),
      latestChange: 'NPCs can choose safe direct downhill cliff jumps with swept lower-shelf routing; generated animal-den prewarm stays disabled during NPC route searches.',
    };
  }

  window.NpcPathfinding = {
    init,
    isNpcTileWalkable,
    nearestWalkableTile,
    teleportWalkerToTile,
    isNpcPositionWalkable,
    canNpcTraverse,
    canNpcBeeline,
    canNpcReachByDrop, // Fleeing followers can select proven cover across a lower ledge.
    canNpcEscapeExistingOverlap,
    findNpcPath,
    decorateWalkerCollision,
    trackWalkerArray,
    upgradeCutscenePayload,
    areaLinksFrom,
    findNpcAreaLink,
    arrivalSpot,
    debugSnapshot,
    updateCliffClimb,
  };
})();
