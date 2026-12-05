// Shared generated-wilderness entrance/causeway repair.
//
// The literal border entry and the Great Basin high-entry causeway are two
// different things. In particular, Cloud Forest has a deliberately narrow
// border gate, then several tiles farther inward the Great Basin preset paints
// a much wider radius-brushed path toward its high plateau. The Map Editor
// export keeps those cells as ordinary `type: path` tiles, but does not retain
// the Great Basin designRole that created them. Detect the surviving geometry
// instead: an abnormally wide path run near the entry axis, even when it begins
// well after a narrow entrance. Trim only that thick run; ordinary roads stay
// untouched.
(function (root) {
  'use strict';

  const PATH_HALF_WIDTH = 1;          // 3 final-world road tiles.
  const SHOULDER_HALF_WIDTH = 2;      // +1 ordinary grass tile each side.
  const WIDE_PATH_THRESHOLD = 6;      // Ordinary road trunks are narrower.
  const MAX_SCAN_DEPTH = 96;          // Final exported tiles from the entry edge.
  const PRESTART_CENTER_RADIUS = 14;  // Causeway may begin after a short bend.
  const FOLLOW_CENTER_RADIUS = 9;     // Maximum lateral step while following it.
  const END_MISS_LIMIT = 3;
  const CLOUD_ID = 'map_southern_cloud_forest';

  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const rootMap = workspace => workspace?.maps?.find(m => m && !m.isSubmap) || workspace?.maps?.[0] || null;
  const entryTransition = map => (map?.transitions || []).find(t => t?.id === 'sp_generated_entry')
    || (map?.transitions || []).find(t => /^Entry\s/i.test(String(t?.label || ''))) || null;

  function transitionSide(transition, map) {
    const label = String(transition?.label || '').toLowerCase();
    for (const side of ['north', 'south', 'west', 'east']) if (label.includes(side)) return side;
    const c = Number(transition?.col), r = Number(transition?.row);
    if (!Number.isFinite(c) || !Number.isFinite(r) || !map) return null;
    const choices = [
      ['north', r],
      ['south', Math.max(0, map.rows - 1 - r)],
      ['west', c],
      ['east', Math.max(0, map.cols - 1 - c)],
    ];
    choices.sort((a, b) => a[1] - b[1]);
    return choices[0]?.[0] || null;
  }

  function coordsAt(side, axis, inward, map) {
    if (side === 'north') return [axis, inward];
    if (side === 'south') return [axis, map.rows - 1 - inward];
    if (side === 'west') return [inward, axis];
    return [map.cols - 1 - inward, axis];
  }

  function inferZoneId(workspace, explicitZoneId) {
    if (explicitZoneId) return explicitZoneId;
    if (workspace?.wildernessLabLiveRecipe?.zoneId) return workspace.wildernessLabLiveRecipe.zoneId;
    if (workspace?.zoneId) return workspace.zoneId;
    const map = rootMap(workspace);
    return map?.generatedFrom?.zoneMapId || map?.generatedFrom?.sourceMapId || workspace?.generatorPreset?.zoneMapId || null;
  }

  function tileAtExport(map, c, r) {
    if (!map || c < 0 || r < 0 || c >= map.cols || r >= map.rows) return null;
    const key = `${c},${r}`;
    return (map.tiles instanceof Map ? map.tiles.get(key) : map.tiles?.[key]) || null;
  }

  function isPath(tile) {
    return String(tile?.type || '').toLowerCase() === 'path';
  }

  function clearGeneratedOverlay(tile) {
    delete tile.generatedObjectId;
    delete tile.generatedObjectType;
  }

  // Return every contiguous path run across one row/column slice. Doing this
  // instead of seeding from the transition axis matters because the high-entry
  // causeway is allowed to bend toward its chosen plateau.
  function pathRunsAtSlice(map, side, inward) {
    const axisLimit = side === 'north' || side === 'south' ? map.cols : map.rows;
    const runs = [];
    let start = null;
    for (let axis = 0; axis <= axisLimit; axis++) {
      let path = false;
      if (axis < axisLimit) {
        const [c, r] = coordsAt(side, axis, inward, map);
        path = isPath(tileAtExport(map, c, r));
      }
      if (path && start == null) start = axis;
      if (!path && start != null) {
        const lo = start;
        const hi = axis - 1;
        runs.push({ inward, lo, hi, width: hi - lo + 1, center: (lo + hi) / 2 });
        start = null;
      }
    }
    return runs;
  }

  function nearestWideRun(map, side, inward, expectedAxis, radius) {
    const candidates = pathRunsAtSlice(map, side, inward)
      .filter(run => run.width >= WIDE_PATH_THRESHOLD)
      .map(run => ({ ...run, centerDistance: Math.abs(run.center - expectedAxis) }))
      .filter(run => run.centerDistance <= radius)
      .sort((a, b) => a.centerDistance - b.centerDistance || b.width - a.width);
    return candidates[0] || null;
  }

  // Important: do NOT stop while the literal entrance is narrow. Cloud Forest
  // intentionally starts with a narrow border gate and only later enters the
  // Great Basin radius-brushed high-entry road. Search the whole bounded entry
  // region until the first thick slice appears. Once found, follow its moving
  // center and stop only after several consecutive misses.
  function detectWidePathSlab(map, side, entryAxis) {
    const slices = [];
    const depthLimit = Math.min(
      MAX_SCAN_DEPTH,
      side === 'north' || side === 'south' ? map.rows : map.cols
    );
    let started = false;
    let expectedAxis = entryAxis;
    let misses = 0;

    for (let inward = 0; inward < depthLimit; inward++) {
      const radius = started ? FOLLOW_CENTER_RADIUS : PRESTART_CENTER_RADIUS;
      const run = nearestWideRun(map, side, inward, expectedAxis, radius);
      if (run) {
        started = true;
        misses = 0;
        expectedAxis = Math.round(run.center);
        slices.push({ ...run, centerAxis: expectedAxis });
        continue;
      }
      if (!started) continue;
      if (++misses >= END_MISS_LIMIT) break;
    }
    return slices;
  }

  function shouldCloudTree(axis, inward, centerAxis) {
    if (Math.abs(axis - centerAxis) <= SHOULDER_HALF_WIDTH) return false;
    // Dense checkerboard starts the forest immediately outside the shoulder
    // without planting trunks in adjacent cardinal cells.
    return ((axis + inward) & 1) === 0;
  }

  function edgeAxisLimit(map, side) {
    return side === 'north' || side === 'south' ? map.cols : map.rows;
  }

  function mapTile(map, c, r) {
    return map?.tiles?.[`${c},${r}`] || null;
  }

  function isPathTile(map, c, r) {
    return String(mapTile(map, c, r)?.type || '').toLowerCase() === 'path';
  }

  function edgePathRuns(map, side) {
    if (!map || !side) return [];
    const limit = edgeAxisLimit(map, side);
    const out = [];
    let start = -1;
    for (let axis = 0; axis <= limit; axis++) {
      let hit = false;
      if (axis < limit) {
        const [c, r] = coordsAt(side, axis, 0, map);
        hit = isPathTile(map, c, r);
      }
      if (hit && start < 0) start = axis;
      if (!hit && start >= 0) {
        out.push({ start, end: axis - 1, width: axis - start, center: (start + axis - 1) * 0.5 });
        start = -1;
      }
    }
    return out;
  }

  function findEntryRun(map, side, transition) {
    const runs = edgePathRuns(map, side);
    if (!runs.length) return null;
    const axis = side === 'north' || side === 'south' ? Number(transition?.col) : Number(transition?.row);
    if (Number.isFinite(axis)) {
      const containing = runs.find(run => axis >= run.start && axis <= run.end);
      if (containing) return containing;
      runs.sort((a, b) => Math.abs(a.center - axis) - Math.abs(b.center - axis) || b.width - a.width);
      return runs[0];
    }
    runs.sort((a, b) => b.width - a.width);
    return runs[0];
  }

  function setTransitionOnEdge(transition, side, axis, map) {
    if (!transition || !map) return;
    if (side === 'north') { transition.col = axis; transition.row = 0; }
    else if (side === 'south') { transition.col = axis; transition.row = map.rows - 1; }
    else if (side === 'west') { transition.col = 0; transition.row = axis; }
    else { transition.col = map.cols - 1; transition.row = axis; }
  }

  // Stage 1 of the entrance repair (moved from js/cloud-forest-runtime.js, where it
  // ran for every zone). The old entry gate used the same wide rectangle both to flatten a safe
  // opening through boundary cliffs and to paint the visible road. Keep the
  // wide, walkable clearance but turn only a narrow center strip back into
  // visible path. This is a post-export repair so all generated wilderness
  // maps benefit without duplicating the 400 KB generator.
  function repairEntryGate(workspace) {
    const map = rootMap(workspace);
    if (!map?.tiles || !map.cols || !map.rows) return { repaired: false, reason: 'no-root-map' };
    const transition = (map.transitions || []).find(t => t?.id === 'sp_generated_entry')
      || (map.transitions || []).find(t => /^Entry\s/i.test(String(t?.label || '')));
    if (!transition) return { repaired: false, reason: 'no-entry-transition' };
    const side = transitionSide(transition, map);
    if (!side) return { repaired: false, reason: 'no-entry-side' };
    const run = findEntryRun(map, side, transition);
    if (!run) return { repaired: false, reason: 'no-edge-path', side };

    const centerAxis = clamp(Math.round(run.center), 0, edgeAxisLimit(map, side) - 1);
    const corridorHalf = 1; // three final tiles wide after the generator's 2x density scale.
    const narrowStart = centerAxis - corridorHalf;
    const narrowEnd = centerAxis + corridorHalf;
    let trimmed = 0;
    let repairedSlices = 0;

    // Only trim a genuinely over-wide gate. Once the broad rectangle stops and
    // the ordinary generated route takes over, two consecutive low-fill slices
    // end the repair so downstream path bends/branches are untouched.
    if (run.width > 4) {
      const inwardLimit = Math.min(side === 'north' || side === 'south' ? map.rows : map.cols, 48);
      const minimumBroadCount = Math.max(4, Math.ceil(run.width * 0.55));
      let misses = 0;
      for (let inward = 0; inward < inwardLimit; inward++) {
        let pathCount = 0;
        for (let axis = run.start; axis <= run.end; axis++) {
          const [c, r] = coordsAt(side, axis, inward, map);
          if (isPathTile(map, c, r)) pathCount++;
        }
        if (pathCount < minimumBroadCount) {
          misses++;
          if (misses >= 2) break;
          continue;
        }
        misses = 0;
        repairedSlices++;
        for (let axis = run.start; axis <= run.end; axis++) {
          if (axis >= narrowStart && axis <= narrowEnd) continue;
          const [c, r] = coordsAt(side, axis, inward, map);
          const tile = mapTile(map, c, r);
          if (!tile || String(tile.type || '').toLowerCase() !== 'path') continue;
          tile.type = 'grass';
          trimmed++;
        }
      }
    }

    setTransitionOnEdge(transition, side, centerAxis, map);
    const marker = (map.routes || []).find(route => route?.id === 'route_map_entry_marker');
    if (marker) {
      const [c, r] = coordsAt(side, centerAxis, 0, map);
      marker.nodes = [[c, r]];
    }
    map.generatedFrom = {
      ...(map.generatedFrom || {}),
      entryPathSwatheTrimmed: trimmed,
      entryPathRepairSlices: repairedSlices,
      entryTransferAligned: true,
      entryTransferSide: side,
      entryTransferAxis: centerAxis,
    };
    return { repaired: true, side, centerAxis, trimmed, repairedSlices, originalWidth: run.width };
  }

  function applyWorkspace(workspace, options = {}) {
    const map = rootMap(workspace);
    if (!map?.tiles || !map.cols || !map.rows) return { applied:false, reason:'no-root-map' };
    if (!options.force && map.generatedFrom?.narrowEntryCorridorV4) {
      return { applied:false, reason:'already-applied', ...map.generatedFrom.narrowEntryCorridorV4 };
    }

    const transition = entryTransition(map);
    const side = transitionSide(transition, map);
    if (!transition || !side) return { applied:false, reason:'no-entry' };
    const entryAxisRaw = side === 'north' || side === 'south' ? Number(transition.col) : Number(transition.row);
    if (!Number.isFinite(entryAxisRaw)) return { applied:false, reason:'no-entry-axis' };
    const axisLimit = side === 'north' || side === 'south' ? map.cols : map.rows;
    const entryAxis = clamp(Math.round(entryAxisRaw), 0, axisLimit - 1);
    const zoneId = inferZoneId(workspace, options.zoneId);
    const slices = detectWidePathSlab(map, side, entryAxis);
    if (!slices.length) return { applied:false, reason:'no-wide-entry-causeway', side, entryAxis };

    let roadTiles = 0;
    let shoulderTiles = 0;
    let reclaimedTiles = 0;
    let blockersCleared = 0;
    let cloudTrees = 0;
    let widestSlice = 0;

    for (const slice of slices) {
      widestSlice = Math.max(widestSlice, slice.width);
      for (let axis = slice.lo; axis <= slice.hi; axis++) {
        const [c, r] = coordsAt(side, axis, slice.inward, map);
        const tile = tileAtExport(map, c, r);
        if (!tile || !isPath(tile)) continue;
        const lateral = Math.abs(axis - slice.centerAxis);

        if (lateral <= PATH_HALF_WIDTH) {
          if (tile.generatedObjectType || tile.generatedObjectId) blockersCleared++;
          clearGeneratedOverlay(tile);
          tile.type = 'path';
          tile.entryCorridorProtected = true;
          tile.entryCorridorShoulder = false;
          tile.entryCausewayCenterline = true;
          delete tile.entryCorridorReclaimed;
          delete tile.entryCorridorReclaimedForest;
          roadTiles++;
          continue;
        }

        if (lateral <= SHOULDER_HALF_WIDTH) {
          if (tile.generatedObjectType || tile.generatedObjectId) blockersCleared++;
          clearGeneratedOverlay(tile);
          tile.type = 'grass';
          tile.entryCorridorProtected = true;
          tile.entryCorridorShoulder = true;
          delete tile.entryCausewayCenterline;
          delete tile.entryCorridorReclaimed;
          delete tile.entryCorridorReclaimedForest;
          shoulderTiles++;
          continue;
        }

        tile.type = 'grass';
        tile.entryCorridorProtected = false;
        tile.entryCorridorShoulder = false;
        tile.entryCorridorReclaimed = true;
        delete tile.entryCausewayCenterline;
        reclaimedTiles++;

        if (zoneId === CLOUD_ID && !tile.generatedObjectType && shouldCloudTree(axis, slice.inward, slice.centerAxis)) {
          tile.type = 'shrub';
          tile.generatedObjectType = 'copse';
          tile.generatedObjectId = `entry_copse_${c}_${r}`;
          tile.entryCorridorReclaimedForest = true;
          cloudTrees++;
        }
      }
    }

    // Remove stale diagnostics from older attempts so the probe reports which
    // geometry-driven pass actually ran on this workspace.
    map.generatedFrom = { ...(map.generatedFrom || {}) };
    delete map.generatedFrom.narrowEntryCorridorV1;
    delete map.generatedFrom.narrowEntryCorridorV2;
    delete map.generatedFrom.narrowEntryCorridorV3;

    const report = {
      version: 4,
      detector: 'delayed-following-wide-path-causeway',
      side,
      entryAxis,
      firstWideSlice: slices[0].inward,
      lastWideSlice: slices[slices.length - 1].inward,
      widePathThresholdTiles: WIDE_PATH_THRESHOLD,
      wideSlices: slices.length,
      widestDetectedPathTiles: widestSlice,
      roadWidthTiles: 3,
      protectedWidthTiles: 5,
      roadTiles,
      shoulderTiles,
      reclaimedTiles,
      blockersCleared,
      cloudForestBackfillTrees: cloudTrees,
      zoneId: zoneId || null,
    };
    map.generatedFrom.narrowEntryCorridorV4 = report;
    workspace.wildernessEntryCorridor = report;
    try {
      (root.__farmLog || console.log)(
        `[wilderness-entry] v4 ${side} firstWide=${report.firstWideSlice} ` +
        `lastWide=${report.lastWideSlice} widest=${widestSlice} ` +
        `reclaimed=${reclaimedTiles} cloudTrees=${cloudTrees}`
      );
    } catch {}
    return { applied:true, ...report };
  }

  // The same trim on the merged zone grid the game builds the zone from
  // (TerrainPreview.buildMergedZoneGrid). The causeway is painted into the
  // plateau submaps too, and the fold lays their path cells back over the
  // trimmed root map, so applyWorkspace alone left an 8-34 tile road slab at
  // every entrance. Merged tiles carry no object overlays: reclaimed cells turn
  // back into the terrain the zone's vegetation pass populates. Idempotent;
  // also run on zones restored from TothalZoneCache.
  // Reclaimed causeway ground copies the vegetation of the ground beside it:
  // sample the flanks of each slab slice for shrub tiles (density + kind mix),
  // then plant the same density on reclaimed tiles, deterministically, keeping
  // a clear verge beside the kept centerline so the road stays walkable.
  const FLANK_SAMPLE = 8, VERGE = PATH_HALF_WIDTH + 2;
  const PLANTABLE_KINDS = new Set(['copse', 'bush', 'fruitBush', 'mushroomPatch']);
  function hash2(a, b) {
    let h = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263)) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
  }
  function backfillReclaimedFlora(view, side, slices) {
    let sampled = 0, shrubs = 0; const kinds = [];
    const axisLimit = side === 'north' || side === 'south' ? view.cols : view.rows;
    for (const slice of slices) {
      for (const axis of [...Array(FLANK_SAMPLE).keys()].flatMap(i => [slice.lo - 1 - i, slice.hi + 1 + i])) {
        if (axis < 0 || axis >= axisLimit) continue;
        const [c, r] = coordsAt(side, axis, slice.inward, view);
        const tile = tileAtExport(view, c, r);
        if (!tile || tile.type === 'rock' || tile.type === 'water' || isPath(tile)) continue;
        sampled++;
        if (tile.type === 'shrub') { shrubs++; if (PLANTABLE_KINDS.has(tile.floraKind)) kinds.push(tile.floraKind); }
      }
    }
    // The ground right beside an entrance is often bare too (the generator
    // clears around its approach), so never plant thinner than half the zone's
    // overall shrub density on open ground.
    let zoneGround = 0, zoneShrubs = 0;
    for (const tile of view.tiles.values()) {
      if (!tile || tile.mapBoundary || tile.entryCorridorReclaimed) continue;
      if (tile.type === 'grass' || tile.type === 'weeds') zoneGround++;
      else if (tile.type === 'shrub') {
        zoneGround++; zoneShrubs++;
        if (kinds.length < 64 && PLANTABLE_KINDS.has(tile.floraKind)) kinds.push(tile.floraKind);
      }
    }
    const flankDensity = sampled >= 8 ? shrubs / sampled : 0;
    const zoneDensity = zoneGround ? zoneShrubs / zoneGround : 0;
    const density = Math.min(0.6, Math.max(flankDensity, zoneDensity * 0.5));
    if (density <= 0) return 0;
    let planted = 0;
    for (const slice of slices) {
      for (let axis = slice.lo; axis <= slice.hi; axis++) {
        if (Math.abs(axis - slice.centerAxis) < VERGE) continue;
        const [c, r] = coordsAt(side, axis, slice.inward, view);
        const tile = tileAtExport(view, c, r);
        if (!tile?.entryCorridorReclaimed || hash2(c, r) >= density) continue;
        tile.type = 'shrub';
        tile.floraKind = kinds.length ? kinds[Math.floor(hash2(r, c) * kinds.length)] : 'bush';
        planted++;
      }
    }
    return planted;
  }

  function applyMergedTiles(merged, workspace, zoneId = null) {
    const map = rootMap(workspace);
    if (!merged?.tiles?.size || !map) return { applied:false, reason:'no-merged-grid' };
    // Once only: a second pass would find the next (ordinary junction) wide run
    // farther in. Cached grids keep the tile flags but not merged.entryCorridor.
    if (merged.entryCorridor) return { applied:false, reason:'already-applied', ...merged.entryCorridor };
    for (const tile of merged.tiles.values()) {
      if (tile?.entryCorridorReclaimed || tile?.entryCausewayCenterline) {
        merged.entryCorridor = { version: 1, restored: true };
        return { applied:false, reason:'already-applied' };
      }
    }
    const transition = entryTransition(map);
    const view = { cols: merged.cols || map.cols, rows: merged.rows || map.rows, tiles: merged.tiles };
    const side = transitionSide(transition, view);
    if (!transition || !side) return { applied:false, reason:'no-entry' };
    const entryAxisRaw = side === 'north' || side === 'south' ? Number(transition.col) : Number(transition.row);
    if (!Number.isFinite(entryAxisRaw)) return { applied:false, reason:'no-entry-axis' };
    const axisLimit = side === 'north' || side === 'south' ? view.cols : view.rows;
    const entryAxis = clamp(Math.round(entryAxisRaw), 0, axisLimit - 1);
    const slices = detectWidePathSlab(view, side, entryAxis);
    if (!slices.length) return { applied:false, reason:'no-wide-entry-causeway', side, entryAxis };
    let roadTiles = 0, reclaimedTiles = 0, widestSlice = 0;
    for (const slice of slices) {
      widestSlice = Math.max(widestSlice, slice.width);
      for (let axis = slice.lo; axis <= slice.hi; axis++) {
        const [c, r] = coordsAt(side, axis, slice.inward, view);
        const tile = tileAtExport(view, c, r);
        if (!tile || !isPath(tile)) continue;
        if (Math.abs(axis - slice.centerAxis) <= PATH_HALF_WIDTH) { tile.entryCausewayCenterline = true; roadTiles++; continue; }
        tile.type = 'grass';
        tile.entryCorridorReclaimed = true;
        reclaimedTiles++;
      }
    }
    const plantedTiles = backfillReclaimedFlora(view, side, slices);
    const report = { version: 1, side, entryAxis, firstWideSlice: slices[0].inward, lastWideSlice: slices[slices.length - 1].inward,
      wideSlices: slices.length, widestDetectedPathTiles: widestSlice, roadTiles, reclaimedTiles, plantedTiles, zoneId: inferZoneId(workspace, zoneId) };
    merged.entryCorridor = report;
    try {
      (root.__farmLog || console.log)(`[wilderness-entry] merged ${report.zoneId || '?'} ${side} widest=${widestSlice} reclaimed=${reclaimedTiles} planted=${plantedTiles}`);
    } catch {}
    return { applied:true, ...report };
  }

  function installGeneratorAdapter() {
    const Generator = root.WildernessMapGenerator;
    if (!Generator || Generator.__narrowEntryCorridorV4Installed) return false;
    Generator.__narrowEntryCorridorV4Installed = true;

    if (typeof Generator.generateWorkspace === 'function') {
      const original = Generator.generateWorkspace.bind(Generator);
      Generator.generateWorkspace = (seed, overrides) => {
        const workspace = original(seed, overrides);
        applyWorkspace(workspace, {});
        return workspace;
      };
    }
    if (typeof Generator.generateZoneWorkspace === 'function') {
      const originalZone = Generator.generateZoneWorkspace.bind(Generator);
      Generator.generateZoneWorkspace = (zoneMapId, seed, locales) => {
        const workspace = originalZone(zoneMapId, seed, locales);
        repairEntryGate(workspace); // Stage 1: narrow the gate at the map edge and align the transfer.
        applyWorkspace(workspace, { zoneId: zoneMapId }); // Stage 2: trim the wide causeway farther in.
        return workspace;
      };
    }
    return true;
  }

  root.WildernessEntryCorridor = {
    PATH_HALF_WIDTH,
    SHOULDER_HALF_WIDTH,
    WIDE_PATH_THRESHOLD,
    CLOUD_ID,
    applyWorkspace,
    applyMergedTiles,
    repairEntryGate,
    edgePathRuns,
    findEntryRun,
    installGeneratorAdapter,
    detectWidePathSlab,
  };
  installGeneratorAdapter();
})(typeof window !== 'undefined' ? window : globalThis);
