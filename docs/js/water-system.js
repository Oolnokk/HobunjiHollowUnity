(() => {
  'use strict';

  // The per-tile grid water simulation (rain/absorption/evaporation/cross-tile
  // flow, trench siltation, far-terrain edge tracking) plus the merged-mesh
  // renderer that turns that simulation into batched draw calls for the farm,
  // town, and wilderness zones. Extracted out of game.js following the same
  // window.<Namespace> + init(deps) pattern as its sibling systems (see
  // js/weather-fx.js).
  //
  // Ordering note: unlike WeatherFX (whose init() runs late, since
  // createInitialGrid() deliberately never rolls weather), game.js's very
  // first grid build calls recomputeWater() synchronously to settle day-one
  // water levels — so window.WaterSystem.init(deps) must run before that
  // call, earlier than this module's sibling inits. Every game.js binding
  // this module reads is therefore threaded through as a getter (or, for
  // values already assigned by that point — ROWS/COLS/TileType/calendar/
  // MAX_WATER/RAIN_RATE/clamp/debugLog/isSolid/tileSurfaceY/markTileDirty/
  // _markTerrainEdgeId, all consts or hoisted function declarations from
  // earlier in the file — passed directly) rather than read once at init
  // time, so it doesn't matter that some of them (scene, SLAB_H, WATER_UNIT,
  // townScene, grid, townGrid, _townZone, _zoneWaterMeshes) aren't actually
  // assigned yet when init() runs.
  let deps = null;
  function init(injectedDeps) {
    // Startup runs thousands of lines before game.js initializes NORMAL_TOP,
    // SLAB_H, WATER_UNIT, and other late world constants. Store their getter
    // closures here, but do not invoke them until simulation/render work runs.
    deps = injectedDeps;
    _simAccumulator = 0;
    _farmClockStep = null;
    _farmClockStats = { steps: 0, townSteps: 0, lastHour: null };
    _townFloodEmergency = false;
  }

  // ── Water simulation constants ──
  // Water is a float depth (0..MAX_WATER) sitting above the tile floor.
  // Floor Z: RAISED=+1, GRASS/TILLED/PADDY/WEEDS=0, TRENCH=-1, ROCK/SHRUB=solid(no water)
  // Water surface = floorZ + water depth.
  // MAX_WATER/RAIN_RATE stay in game.js (deps.MAX_WATER/deps.RAIN_RATE) —
  // both are also read by unrelated game.js code (HUD precip readout, day-one
  // pond init, crop water-fitness, AudioSystem's splash threshold).
  const ABSORB_RATE  = {     // depth drained per tick by soil absorption
    grass:  0.012,  // doubled — grass roots drink efficiently
    weeds:  0.008,
    tilled: 0.018,  // broken soil drains fastest (no root binding)
    raised: 0.025,  // elevated — gravity-drains quickly
    paddy:  0.003,  // sealed low bowl, retains water
    trench: 0.000,  // sealed clay — no absorption, only flow
    rock:   0,
    shrub:  0,
    path:   0.006, // hard-packed surface drains slowly
  };
  const EVAP_RATE    = 0.002;  // evapotranspiration — drains all tiles slowly even when dry
  const FLOW_RATE         = 0.45;  // fraction of head difference transferred per tick
  const TRENCH_FLOW_BONUS = 3.0;   // trenches pull water from neighbours faster (scaled by tile.depth)
  // West/east edges seep water in from the surrounding far terrain (instead of
  // only the south edge draining out) so a player can't starve the whole
  // irrigation system just by damming the north-south channel — the far
  // terrain still gets in from the sides. Fraction of the gap to the far
  // terrain's level closed per tick.
  const SIDE_INFLOW_RATE  = 0.06;
  // How fast the far terrain immediately south of the map (the decorative
  // border terrain) tracks the south-edge tile's water level, per column.
  // Low = the gap a player digs at the south edge visibly continues into
  // the far terrain rather than snapping dry/wet instantly.
  const FAR_SOUTH_TRACK_RATE = 0.2;
  // Rain gradually silts trenches back in — depth drains while raining and the
  // trench reverts to grass once fully filled. Redigging (single tap) restores depth to 1.
  const TRENCH_SILT_RATE  = 0.0006;  // depth lost per sim tick, per unit rain strength
  const TOWN_DRAIN_RAIN_EQUIVALENT = 1.65; // Used by Hobunji's passive storm drains: cancels ordinary strength-2 rain on normal town ground while leaving strength-3 storms able to accumulate.
  const TOWN_FLOOD_SHELTER_ENTER_FRACTION = 0.88; // Used to start the NPC shelter emergency only when the town-wide flood sheet reaches 88% of MAX_WATER.
  const TOWN_FLOOD_SHELTER_EXIT_FRACTION = 0.70; // Used as hysteresis so NPC schedules do not flicker on/off until the flood falls below 70% of MAX_WATER.

  // ── Merged water mesh apron constants ──
  const FAR_APRON_ROWS = 2;      // how many tile-rows of apron beyond the seam
  const FAR_APRON_FALLOFF = 0.55; // depth multiplier per extra apron row out
  const FLOOD_PLANE_MIN_WET_FRACTION = 0.25; // Used to require genuinely map-wide wetness before promoting local water into the global flood sheet.
  const FLOOD_SURFACE_HIDE_EPSILON = 0.001; // Used when deciding whether the flood sheet is visibly above a local/permanent water surface.
  const FLOOD_VISUAL_DEPTH = 0.8; // Used by the flood plane's shader attributes to match the authored deep stable-river/waterway shading profile.
  const FLOOD_VISUAL_COVERAGE = 1; // Used by the flood plane's shader attributes to match stable water's full coverage (0.65 shared material-opacity ceiling) instead of fading with rain depth.
  const FLOOD_VISUAL_FLOW_MAGNITUDE = 1; // Used only for shared shader sheen; the shader reads flow length, so this matches ordinary stable-water sheen without imposing directional flood physics.

  // Helper: floor Z for a tile type. Trenches shallow out toward 0 as they silt up.
  function floorZ(type, depth = 1) {
    const TileType = deps.TileType;
    if (type === TileType.RAISED) return  1;
    if (type === TileType.TRENCH) return -deps.clamp(depth, 0, 1);
    return 0;  // ROCK, SHRUB, and all normal tiles sit at Z=0
  }
  // Max water a tile can hold — trenches scale down with depth as they silt in.
  function tileWaterCapacity(tile) {
    return tile.type === deps.TileType.TRENCH ? deps.MAX_WATER * deps.clamp(tile.depth ?? 1, 0, 1) : deps.MAX_WATER;
  }

  // Per-column water level (0..1) of the far terrain immediately south of
  // the farm's playable grid — tracks each column's south-edge tile so a
  // player-made gap in the water reaching the bottom row continues into
  // the far terrain beyond the map instead of stopping dead at the seam.
  let farSouthLevel = null; // Sized to the currently purchased farm width.
  // The town's average water level (0..1), refreshed every time the town's
  // water sim ticks. The farm's far terrain (and its west/east edge inflow)
  // tracks this, so the town's own water state shows up out past the farm's
  // playable edges. Town itself has no "upstream" grid to draw from, so its
  // own far terrain/edge inflow tracks its own average instead (see
  // recomputeWater's farLevel computation).
  let _townWaterLevel = 0.5;
  let _townFloodEmergency = false; // Used by NPC scheduling to suspend ordinary town routines while flood depth is near maximum.
  let _townFloodEmergencyDebugOverride = null; // Used by in-game/mobile diagnostics to force shelter behavior without waiting for a natural flood.

  function _farSouthLevel() {
    const bounds = window.FarmExpansion?.bounds; // Compact array indexed from the farm's current west edge.
    const width = bounds ? bounds.cols - bounds.minCol : deps.COLS;
    if (farSouthLevel?.length !== width) farSouthLevel = new Float32Array(width).fill(0.5);
    return farSouthLevel;
  }

  // Average water fraction (0..1) across a grid's non-solid tiles — used
  // as the "how wet is this place overall" reading the far terrain and
  // edge inflow track. Rivers/streams are included at their pinned
  // MAX_WATER, same as any other tile, since they're real wet ground.
  function avgGridWaterLevel(targetGrid, rows, cols) {
    let sum = 0, n = 0;
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const t = targetGrid[row][col];
        if (deps.isSolid(t.type)) continue;
        sum += t.water / deps.MAX_WATER;
        n++;
      }
    }
    return n ? sum / n : 0;
  }

  // ═══════════════════════════════════════════════════════════════
  //  WATER SIMULATION
  //  Model: each tile has a float `water` = depth above its floor.
  //  Floor Z: RAISED=+1, normal=0, TRENCH=-1, ROCK/SHRUB=solid (no flow).
  //  Water surface = floorZ(type) + water.
  //  Each sim tick (called from gameLoop ~every 0.7s):
  //    1. Rain adds depth to every non-solid tile.
  //    2. Soil absorption drains a small amount.
  //    3. Cross-tile flow: water moves from high-surface to low-surface
  //       neighbours, south-biased, half-difference per tick.
  //       Trenches pull with TRENCH_FLOW_BONUS multiplier.
  //    4. Overflow: any water above MAX_WATER is shed to neighbours.
  //  Edges: south is a runoff outlet (always was); west/east instead seep
  //  water IN from the surrounding far terrain, so damming the north-south
  //  channel alone can't cut off the whole map (see SIDE_INFLOW_RATE).
  //  The farm's far terrain tracks the town's overall water level; the
  //  town (having no upstream grid of its own) tracks its own average.
  //  Whatever water actually reaches each south-edge column also drives
  //  that column's far-terrain level just past the map's south edge, so a
  //  player-made dry gap at the bottom row continues out into the far
  //  terrain instead of stopping dead at the seam (farSouthLevel/townSouthLevel).
  // ═══════════════════════════════════════════════════════════════
  let _waterSimDirty = true;
  let _townWaterSimDirty = true;

  function recomputeWater(decayOnly, targetGrid = deps.getGrid(), rows, cols) {
    const bounds = rows == null && cols == null ? window.FarmExpansion?.bounds : null; // Other grids use their explicitly supplied dimensions.
    const minCol = bounds?.minCol ?? 0;
    rows ??= bounds?.rows ?? deps.ROWS;
    cols ??= bounds?.cols ?? deps.COLS;
    const TileType = deps.TileType, clamp = deps.clamp;
    const calendar = deps.calendar;
    const str = calendar.rainStrength || 1;
    const isRaining = calendar.isRaining && !decayOnly;
    const isTown = targetGrid === deps.getTownGrid();

    // The far terrain's level for this grid's edges: the town tracks its
    // own average (it has nothing upstream of it); the farm tracks the
    // town's last-known average, so the town's water shows up beyond the
    // farm's edges too. Read before Pass 1 mutates anything, one tick of
    // lag is imperceptible at this sim's ~0.7s cadence.
    const farLevel = isTown ? avgGridWaterLevel(targetGrid, rows, cols) : _townWaterLevel;
    if (isTown) _townWaterLevel = farLevel;

    // Pass 1: rain + absorption + evaporation + edge exchange
    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const t = targetGrid[row]?.[col];
        if (!t || deps.isSolid(t.type)) continue;
        t.flow = false;

        // Rivers/streams are a permanent water body, not part of the
        // irrigation sim — always full, never absorbed/evaporated/drained.
        if (t.type === TileType.RIVER || t.type === TileType.STREAM) {
          t.water = deps.MAX_WATER;
          continue;
        }

        if (isRaining) {
          const rainMul = t.type === TileType.TRENCH ? 2.0
                        : t.type === TileType.PADDY  ? 1.4 : 1.0;
          t.water += deps.RAIN_RATE * str * rainMul;

          // Rain gradually silts trenches back in; once fully silted the
          // trench reverts to plain grass (single-tap dig restores depth to 1).
          if (t.type === TileType.TRENCH) {
            t.depth = Math.max(0, (t.depth ?? 1) - TRENCH_SILT_RATE * str);
            if (t.depth <= 0) {
              t.type = TileType.GRASS; t.depth = 0;
              // This mutates tile.type outside any of the normal
              // dig/fill/action paths, which are the only places that
              // otherwise call markTileDirty — without it, the trench's
              // dirt-pit mesh and grass billboards for this tile never
              // get rebuilt to match the new type, leaving a stale pit
              // mesh sitting under (or grass tufts sprouting through) a
              // tile the data now says is plain grass.
              if (!isTown) deps.markTileDirty(col, row);
            }
          }
        }

        // Soil absorption
        const absorb = ABSORB_RATE[t.type] ?? 0.012;
        t.water = Math.max(0, t.water - absorb);

        // Evapotranspiration — slow background loss on all tiles
        t.water = Math.max(0, t.water - EVAP_RATE);

        // South-edge runoff — bottom 2 rows drain aggressively (gravity outlet)
        if (!targetGrid[row + 2]?.[col]) {
          const runoffRate = !targetGrid[row + 1]?.[col] ? 0.08 : 0.03;
          t.water = Math.max(0, t.water - runoffRate);
        }

        // West/east edge inflow — the far terrain seeps water into the
        // side columns toward its own level, entering the map from the
        // sides instead of only ever draining out the south.
        if (!targetGrid[row][col - 1] || !targetGrid[row][col + 1]) {
          const target = farLevel * deps.MAX_WATER;
          if (t.water < target) t.water += (target - t.water) * SIDE_INFLOW_RATE;
        }

        // Hobunji's streets have passive storm drainage in addition to the
        // terrain's normal absorption/evaporation. Keep it rain-rate-relative:
        // at the authored RAIN_RATE this is only just stronger than the
        // remainder of ordinary strength-2 rain on hard-packed paths, while a
        // strength-3 storm still has positive accumulation and can eventually
        // overwhelm the system. Trenches/paddies deliberately retain their
        // authored water so drainage does not erase irrigation/ditch behavior.
        if (isTown && t.type !== TileType.TRENCH && t.type !== TileType.PADDY) {
          const townDrainPerTick = deps.RAIN_RATE * TOWN_DRAIN_RAIN_EQUIVALENT; // Used here so the drain stays calibrated if global rain tuning changes later.
          t.water = Math.max(0, t.water - townDrainPerTick);
        }

        t.water = Math.min(tileWaterCapacity(t), t.water);
      }
    }

    if (!decayOnly) window.FarmProduction?.irrigate(targetGrid, calendar, deps.RAIN_RATE); // Production owns the farm-grid gate; initial terrain generation must not read the still-uninitialized live grid.

    // Pass 2: cross-tile flow — process south→north for southward bias
    const dirs = [
      { dc:  0, dr:  1 },  // south
      { dc:  1, dr:  0 },  // east
      { dc: -1, dr:  0 },  // west
      { dc:  0, dr: -1 },  // north
    ];

    for (let row = rows - 1; row >= 0; row--) {
      for (let col = minCol; col < cols; col++) {
        const t = targetGrid[row]?.[col];
        // Rivers/streams donate no water to neighbours — contained body, no spillover.
        if (!t || deps.isSolid(t.type) || t.water <= 0 || t.type === TileType.RIVER || t.type === TileType.STREAM) continue;

        const sourceFloor = floorZ(t.type,t.depth); // A tile's floor cannot change inside this flow pass.
        let surfA = sourceFloor + t.water;

        for (const { dc, dr } of dirs) {
          const nc = col + dc, nr = row + dr;
          if (nc < minCol || nc >= cols || nr < 0 || nr >= rows) continue;
          const n = targetGrid[nr]?.[nc];
          if (!n || deps.isSolid(n.type)) continue;

          const surfB = floorZ(n.type, n.depth) + n.water;
          const head  = surfA - surfB;
          if (head <= 0.001) continue;

          // A silted-in (shallow) trench pulls water less eagerly than a fresh one.
          const bonus = (n.type === TileType.TRENCH) ? TRENCH_FLOW_BONUS * Math.max(0.15, n.depth ?? 1) : 1.0;
          let transfer = Math.min(head * FLOW_RATE * bonus * 0.5, t.water);
          transfer = Math.min(transfer, tileWaterCapacity(n) - n.water);
          if (transfer <= 0) continue;

          t.water -= transfer;
          n.water += transfer;
          surfA = sourceFloor + t.water; // update after transfer
          if (n.type === TileType.TRENCH) n.flow = true;
          if (t.type === TileType.TRENCH) t.flow = true;
          // Don't break — allow multiple transfers per tick for faster spread
        }
      }
    }

    // Pass 3: clamp and count wet town tiles for the logical flood decision.
    let townWetCells = 0, townWaterSum = 0, townWaterSamples = 0; // Reuses the mandatory grid traversal; no render work.
    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const t = targetGrid[row]?.[col];
        if (t) {
          t.water = clamp(t.water, 0, tileWaterCapacity(t));
          if (isTown && !deps.isSolid(t.type)) {
            townWaterSum += t.water / deps.MAX_WATER;
            townWaterSamples++;
            if (t.water >= .003 && t.type !== TileType.RIVER && t.type !== TileType.STREAM) townWetCells++;
          }
        }
      }
    }

    // Pass 4: far-terrain gap continuation — each column's south-edge
    // tile (post-flow, so it reflects any upstream damming) eases the
    // matching far-terrain column level toward it. A player who blocks
    // water from reaching that column's bottom row drives its far-terrain
    // level toward 0 too, so the dry gap keeps going past the map edge.
    {
      const southLevel = isTown ? deps.getTownSouthLevel() : _farSouthLevel();
      for (let col = minCol; col < cols; col++) {
        const southTile = targetGrid[rows - 1]?.[col] ?? targetGrid[deps.ROWS - 1]?.[col]; // Follow stepped farm edges.
        const edgeFrac = clamp((southTile?.water ?? 0) / deps.MAX_WATER, 0, 1);
        const slot = col - minCol;
        southLevel[slot] += (edgeFrac - southLevel[slot]) * FAR_SOUTH_TRACK_RATE;
      }
    }

    // Signal the matching mesh updater to do a full refresh this frame.
    if (isTown) {
      _townWaterSimDirty = true;
      _townWaterLevel = townWaterSamples ? townWaterSum / townWaterSamples : 0; // Farm sees the completed town tick.
      if (deps.getNormalTop && deps.getWaterUnit) {
        _advanceTownFloodEmergency(targetGrid, rows, cols, townWetCells);
      }
    }
    else _waterSimDirty = true;
  }

  // ── Merged water mesh rendering ─────────────────────────────────
  // The PNG tiles across world X/Z and scrolls as one continuous surface.
  // Farm/town flooding is rendered as one literal map-wide quad at the common
  // weather level. Local puddles/trenches remain a separate merged mesh and are
  // suppressed while the global flood sheet sits above them, so rocks/objects
  // cannot punch visual holes in the flood and lower native water does not
  // double-render through it.
  let mergedWaterMaterial = null;
  function _material() {
    if (!mergedWaterMaterial) {
      mergedWaterMaterial = window.MergedWaterRenderer.createMaterial(THREE, {
        textureUrl: 'assets/textures/wibbly_surface.png',
        opacity: 0.65,
        log: deps.debugLog,
      });
    }
    return mergedWaterMaterial;
  }

  function _disposeMergedWaterMesh(sceneObj, mesh, statKey) {
    if (!mesh) return null;
    if (sceneObj?.remove) sceneObj.remove(mesh);
    mesh.geometry.dispose();
    window.MergedWaterRenderer.clearStats(statKey);
    return null;
  }

  function buildMergedWaterMesh(sceneObj, cells, options) {
    if (!sceneObj?.add) {
      deps.debugLog(`[water-render] deferred ${options?.name || options?.statKey || 'merged water'} until its scene exists`, 'warn');
      return null;
    }
    const mesh = window.MergedWaterRenderer.createMesh(THREE, _material(), cells, {
      joinThreshold: deps.getSlabH() * 0.55,
      yOffset: 0.015,
      log: deps.debugLog,
      ...options,
    });
    if (!mesh) return null;

    const identity = `${options?.name || ''} ${options?.statKey || ''}`.toLowerCase(); // Used to classify flood/local/permanent water without adding another caller-side registry.
    let surfaceMinY = Infinity; // Used to cache this mesh's lowest authored water elevation without allocating a temporary sample array.
    let surfaceMaxY = -Infinity; // Used to cache this mesh's highest authored water elevation for flood occlusion.
    for (const cell of cells || []) {
      const surfaceY = Number(cell?.surfaceY); // Used to fold this cell into the mesh-level elevation bounds.
      if (!Number.isFinite(surfaceY)) continue;
      if (surfaceY < surfaceMinY) surfaceMinY = surfaceY;
      if (surfaceY > surfaceMaxY) surfaceMaxY = surfaceY;
    }
    const isPermanentSurface = !options?.mapWidePlane
      && !/dynamic|apron|flood/.test(identity)
      && /river|stream|waterway/.test(identity); // Used to hide native river/stream surfaces only while a higher flood sheet covers them.
    mesh.userData.waterSurfaceRole = options?.mapWidePlane ? 'flood' : (isPermanentSurface ? 'permanent' : 'local');
    mesh.userData.waterSurfaceMinY = Number.isFinite(surfaceMinY) ? surfaceMinY : null;
    mesh.userData.waterSurfaceMaxY = Number.isFinite(surfaceMaxY) ? surfaceMaxY : null;
    mesh.renderOrder = options?.mapWidePlane ? -10 : mesh.renderOrder; // Used to draw the broad flood sheet behind any surviving higher local-water geometry.
    if (isPermanentSurface && /town/.test(identity) && Number.isFinite(mesh.userData.waterSurfaceMaxY)) {
      mesh.visible = !_floodCoversSurface(_townFloodBaseline, mesh.userData.waterSurfaceMaxY);
    } else if (isPermanentSurface && /farm/.test(identity) && Number.isFinite(mesh.userData.waterSurfaceMaxY)) {
      mesh.visible = !_floodCoversSurface(_farmFloodBaseline, mesh.userData.waterSurfaceMaxY);
    }

    sceneObj.add(mesh);
    deps._markTerrainEdgeId(mesh, 'water');
    return mesh;
  }

  // Global water time — updated in gameLoop
  let waterTime = 0;
  let farmWaterMesh = null;        // Rebuilt by updateWaterMeshes() as the farm's local puddle/trench water layer.
  let townWaterMesh = null;        // Rebuilt by updateTownWaterMeshes() as the town's local puddle/trench water layer.
  let farmFloodMesh = null;        // Used as the farm's one-quad map-wide flood sheet while the common flood baseline is active.
  let townFloodMesh = null;        // Used as the town's one-quad map-wide flood sheet while the common flood baseline is active.
  let farmFarAquiferMesh = null;   // Used by the farm's south-edge continuation renderer.
  let townFarAquiferMesh = null;   // Used by the town's south-edge continuation renderer.
  let _farmFloodBaseline = _dryRenderBaseline(); // Used by local/permanent visibility gating and mobile-visible flood diagnostics.
  let _townFloodBaseline = _dryRenderBaseline(); // Used by town river visibility gating and mobile-visible flood diagnostics.
  let _flowingTrenchTiles = [];        // Used by WeatherFX's trench particle emitter.
  let _townFlowingTrenchTiles = [];    // Same, town-side.

  function _newBaselineSamples() {
    return {
      wet: [], // Used to retain only visible-level samples that may participate in a wet median.
      dryCount: 0, // Used to place the wet sample array at the correct sorted-index offset without storing dry values.
      total: 0, // Used to choose the median indices and to decide whether preferred terrain samples exist.
      maxDry: 0, // Used only for the even-sized boundary median where the lower center sample is dry.
      minWet: Infinity, // Used to skip sorting when every retained wet sample has the same value.
      maxWet: -Infinity, // Used with minWet to detect a uniform wet sample set.
    };
  }

  function _addBaselineSample(samples, water) {
    samples.total++;
    if (water < 0.003) {
      samples.dryCount++;
      if (water > samples.maxDry) samples.maxDry = water;
      return;
    }
    samples.wet.push(water);
    if (water < samples.minWet) samples.minWet = water;
    if (water > samples.maxWet) samples.maxWet = water;
  }

  function _baselineMedian(samples) {
    if (!samples.total) return 0;
    const highIndex = Math.floor(samples.total / 2); // Used as the upper center index in sorted sample order.
    const lowIndex = Math.floor((samples.total - 1) / 2); // Used as the lower center index for even sample counts.
    if (highIndex < samples.dryCount) return samples.maxDry; // The whole median lies below visibility; exact sub-threshold rank is visually irrelevant.

    const sampleAt = index => index < samples.dryCount
      ? samples.maxDry
      : samples.wet[index - samples.dryCount]; // Used after wet-only sorting to address the logical combined dry+wet order.
    if (samples.minWet !== samples.maxWet) samples.wet.sort((a, b) => a - b);
    return samples.total % 2
      ? sampleAt(highIndex)
      : (sampleAt(lowIndex) + sampleAt(highIndex)) * 0.5;
  }

  function _dryRenderBaseline() {
    return { // Used to route sparse states through the classic renderer without any baseline-analysis pass.
      visible: false,
      surfaceY: null, // A dry baseline has no rendered surface; keeping this dependency-free makes both module load and init safe before NORMAL_TOP exists.
      depth: 0,
      coverage: 0,
      flowX: 0,
      flowZ: 0,
    };
  }

  function _syncTownFloodEmergency(baseline) {
    const depthFraction = baseline?.visible && Number.isFinite(baseline.depth)
      ? deps.clamp(baseline.depth, 0, 1)
      : 0; // Used to drive hysteretic shelter state from the rendered flood baseline, whose depth is already normalized to MAX_WATER.
    if (!_townFloodEmergency && depthFraction >= TOWN_FLOOD_SHELTER_ENTER_FRACTION) _townFloodEmergency = true;
    else if (_townFloodEmergency && depthFraction <= TOWN_FLOOD_SHELTER_EXIT_FRACTION) _townFloodEmergency = false;
    return _townFloodEmergency;
  }

  // Shelter needs only the relation of the median to one hysteresis threshold.
  // Count samples on either side and retain the two closest values; no sorted
  // depth arrays are allocated in logical-only town simulation.
  function _advanceTownFloodEmergency(grid, rows, cols, wetCells) {
    if(wetCells < Math.ceil(rows*cols*FLOOD_PLANE_MIN_WET_FRACTION)) {
      _townFloodEmergency=false;
      return;
    }
    const types=deps.TileType,normal=deps.getNormalTop();
    const threshold=deps.MAX_WATER*(_townFloodEmergency?TOWN_FLOOD_SHELTER_EXIT_FRACTION:TOWN_FLOOD_SHELTER_ENTER_FRACTION);
    const samples=()=>({total:0,below:0,equal:0,maxBelow:-Infinity,minAbove:Infinity});
    const preferred=samples(),fallback=samples(); // Same surface eligibility and priority as the visual median.
    for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      const tile=grid[row]?.[col];
      if(!tile||deps.isSolid(tile.type)||tile.type===types.RIVER||tile.type===types.STREAM||
        tile.type===types.TRENCH||tile.type===types.PADDY||Math.abs(deps.tileSurfaceY(tile.type)-normal)>=.001)continue;
      const sample=tile.type===types.GRASS||tile.type===types.WEEDS?preferred:fallback;
      const water=tile.water;sample.total++;
      if(water<threshold){sample.below++;sample.maxBelow=Math.max(sample.maxBelow,water);}
      else if(water>threshold)sample.minAbove=Math.min(sample.minAbove,water);
      else sample.equal++;
    }
    const chosen=preferred.total?preferred:fallback;
    if(!chosen.total){_townFloodEmergency=false;return;}
    const low=Math.floor((chosen.total-1)/2),high=Math.floor(chosen.total/2),endEqual=chosen.below+chosen.equal;
    let comparison=0; // Exact median comparison, including the even-size split across the threshold.
    if(high<chosen.below)comparison=-1;
    else if(low>=endEqual)comparison=1;
    else if(low<chosen.below&&high>=endEqual)comparison=Math.sign((chosen.maxBelow+chosen.minAbove)*.5-threshold);
    else if(low<chosen.below)comparison=-1;
    else if(high>=endEqual)comparison=1;
    if(_townFloodEmergency?comparison<=0:comparison>=0)_townFloodEmergency=!_townFloodEmergency;
  }

  // ── Simulation cadence (moved out of game.js's frame loop) ──
  // Water ticks every 1/8 game-hour (~9s real-time) on the game clock so rain
  // and drainage stay clock-consistent. Both logical grids advance together;
  // only the active area's presentation hooks run.
  const SIM_TICK_GAME_HOURS = 0.125;
  let _simAccumulator = 0; // Game-hours banked toward the next farm/town tick.

  let _farmClockStep = null; // Last simulated eighth-hour, independent of the visible area.
  let _farmClockStats = { steps: 0, townSteps: 0, lastHour: null };
  function resetFarmClock(hour) {
    _farmClockStep = Number.isFinite(hour) ? Math.floor(hour / SIM_TICK_GAME_HOURS + 1e-7) : null;
    _farmClockStats = { steps: 0, townSteps: 0, lastHour: hour };
  }
  function advanceFarmClock(hour) {
    if (!Number.isFinite(hour) || !deps?.getGrid?.()?.length) return;
    const target = Math.floor(hour / SIM_TICK_GAME_HOURS + 1e-7);
    if (_farmClockStep == null || target < _farmClockStep) { resetFarmClock(hour); return; }
    const recompute = window.WaterSystem?.recomputeWater || recomputeWater;
    const townGrid = deps.getTownGrid?.(); // Logical town grid already created by map initialization, not scene streaming.
    const townRows = townGrid?.length || 0, townCols = townGrid?.[0]?.length || 0;
    while (_farmClockStep < target) {
      if (townRows && townCols) {
        recompute(false, townGrid, townRows, townCols);
        _farmClockStats.townSteps++;
      }
      recompute(false);
      _farmClockStep++;
      _farmClockStats.steps++;
    }
    _farmClockStats.lastHour = hour;
  }

  function tickSimulation(dt, currentArea, hooks = {}) {
    const clockOwned = Number.isFinite(hooks.absoluteHour);
    if (clockOwned) advanceFarmClock(hooks.absoluteHour); // Natural time and skipped hours share one cursor.
    if (currentArea !== 'farm' && currentArea !== 'town') return;
    _simAccumulator += dt * (Number(hooks.gameHoursPerSecond) || 0);
    if (_simAccumulator < SIM_TICK_GAME_HOURS) return;
    _simAccumulator -= SIM_TICK_GAME_HOURS;
    const recompute = window.WaterSystem?.recomputeWater || recomputeWater; // Public lookup so dev-testing-switchbox's noWaterSim stub still takes effect.
    if (currentArea === 'farm') {
      if (!clockOwned) recompute(false);
      hooks.onFarmTick?.();
    } else if (!clockOwned) {
      const townZone = deps.getTownZone();
      recompute(false, deps.getTownGrid(), townZone?.rows || 50, townZone?.cols || 60);
    }
    hooks.onTick?.();
  }

  function debugTownFloodEmergencyStep(depthFraction) {
    const normalized = deps.clamp(Number(depthFraction) || 0, 0, 1); // Used by mobile/manual diagnostics and regression tests to exercise the real hysteresis transition without manufacturing a whole flooded town grid.
    return _syncTownFloodEmergency({ visible: normalized > 0, depth: normalized });
  }

  function isTownFloodEmergency() {
    return _townFloodEmergencyDebugOverride === null ? _townFloodEmergency : _townFloodEmergencyDebugOverride;
  }

  function setTownFloodEmergencyDebugOverride(value) {
    _townFloodEmergencyDebugOverride = value === null || value === undefined ? null : !!value;
    return isTownFloodEmergency();
  }

  // Pass 1 deliberately mirrors the old sparse collector: only actually visible
  // dynamic-water cells are allocated, and all per-cell flow/cache work is the
  // same work the classic merged renderer already required. If less than 25%
  // of the map is wet, we return immediately and never analyze a global baseline.
  // Dense wet states get a second, lightweight baseline-analysis pass because
  // those are the states where large rectangle compression can pay for itself.
  function _collectDynamicWaterCells(targetGrid, rows, cols, skipPermanentWater, minCol = 0, tileCount = rows * (cols - minCol)) {
    const TileType = deps.TileType;
    const WATER_UNIT = deps.getWaterUnit();
    const cells = []; // Used by buildMergedWaterMesh; contains only visible dynamic-water cells.
    const flowingTrenches = []; // Used by WeatherFX's trench particle emitter.

    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const tile = targetGrid[row]?.[col];
        if (!tile) continue;
        if (deps.isSolid(tile.type) || tile.water < 0.003
            || (skipPermanentWater && (tile.type === TileType.RIVER || tile.type === TileType.STREAM))) {
          tile._wCached = false;
          continue;
        }

        if (tile.type === TileType.TRENCH && tile.flow) flowingTrenches.push({ col, row });
        const depthFrac = tile.water / deps.MAX_WATER;
        const surfaceA = deps.tileSurfaceY(tile.type) + tile.water * WATER_UNIT;
        let fx = 0, fz = 0;
        for (const { dc, dr, ax, az } of [
          { dc: 0, dr: 1, ax: 0, az: 1 },
          { dc: 0, dr: -1, ax: 0, az: -1 },
          { dc: 1, dr: 0, ax: 1, az: 0 },
          { dc: -1, dr: 0, ax: -1, az: 0 },
        ]) {
          const nc = col + dc, nr = row + dr;
          if (nc < minCol || nc >= cols || nr < 0 || nr >= rows) continue;
          const neighbor = targetGrid[nr]?.[nc];
          if (!neighbor || deps.isSolid(neighbor.type)) continue;
          const surfaceB = deps.tileSurfaceY(neighbor.type) + neighbor.water * WATER_UNIT;
          const head = surfaceA - surfaceB;
          if (head > 0.01) { fx += ax * head; fz += az * head; }
        }
        const flowLength = Math.hypot(fx, fz);
        const flowX = flowLength > 0.001 ? fx / flowLength : 0;
        const flowZ = flowLength > 0.001 ? fz / flowLength : 0;
        tile._wCached = true;
        tile._wSurfA = surfaceA;
        tile._wDepth = depthFrac;
        tile._wFlowNX = flowX;
        tile._wFlowNZ = flowZ;
        cells.push({ col, row, surfaceY: surfaceA, depth: depthFrac, coverage: depthFrac, flowX, flowZ, visible: true });
      }
    }

    return { cells, flowingTrenches, baseline: _computeFloodBaseline(targetGrid, rows, cols, minCol, tileCount, cells.length) };
  }

  // Shared by logic and rendering; the shelter decision never requires a scene.
  function _computeFloodBaseline(targetGrid, rows, cols, minCol, tileCount, wetCells) {
    const TileType = deps.TileType, WATER_UNIT = deps.getWaterUnit();
    const minimumFloodWetCells = Math.ceil(tileCount * FLOOD_PLANE_MIN_WET_FRACTION); // Used to avoid map-wide flood analysis while water is still sparse/local.
    if (wetCells < minimumFloodWetCells) return _dryRenderBaseline();

    const NORMAL_TOP = deps.getNormalTop();
    const preferredBaselineSamples = _newBaselineSamples(); // Grass/weeds: used first for the weather-driven global plane.
    const fallbackBaselineSamples = _newBaselineSamples(); // Non-grass ordinary ground used only if no grass/weeds samples exist.
    for (let row = 0; row < rows; row++) {
      for (let col = minCol; col < cols; col++) {
        const tile = targetGrid[row]?.[col];
        if (!tile) continue;
        const isSolid = deps.isSolid(tile.type);
        const isPermanent = tile.type === TileType.RIVER || tile.type === TileType.STREAM;
        if (isSolid || isPermanent || tile.type === TileType.TRENCH || tile.type === TileType.PADDY) continue;
        const baseSurfaceY = deps.tileSurfaceY(tile.type);
        if (Math.abs(baseSurfaceY - NORMAL_TOP) >= 0.001) continue;
        if (tile.type === TileType.GRASS || tile.type === TileType.WEEDS) {
          _addBaselineSample(preferredBaselineSamples, tile.water);
        } else {
          _addBaselineSample(fallbackBaselineSamples, tile.water);
        }
      }
    }

    const baselineSamples = preferredBaselineSamples.total
      ? preferredBaselineSamples
      : fallbackBaselineSamples; // Used once to derive the common weather-level visual baseline.
    const baselineWater = _baselineMedian(baselineSamples); // Used as the map-wide baseline water amount for this simulation snapshot.
    const baselineDepth = deps.clamp(baselineWater / deps.MAX_WATER, 0, 1); // Used by the water shader for baseline color/coverage.
    const baseline = { // Used by the map-wide renderer as the weather-driven flood sheet.
      visible: baselineWater >= 0.003,
      surfaceY: NORMAL_TOP + baselineWater * WATER_UNIT,
      depth: baselineDepth,
      coverage: baselineDepth,
      flowX: 0,
      flowZ: 0,
      renderDepth: FLOOD_VISUAL_DEPTH,
      renderCoverage: FLOOD_VISUAL_COVERAGE,
      renderFlowX: 0,
      renderFlowZ: FLOOD_VISUAL_FLOW_MAGNITUDE,
    };
    return baseline;
  }

  function _floodCoversSurface(baseline, surfaceY) {
    return !!baseline?.visible
      && Number.isFinite(baseline.surfaceY)
      && Number.isFinite(surfaceY)
      && baseline.surfaceY > surfaceY + FLOOD_SURFACE_HIDE_EPSILON;
  }

  function _filterLocalWaterCellsForFlood(cells, baseline) {
    // Once the global flood sheet is active it is the one authoritative
    // dynamic-water surface for the whole map. Do not preserve slightly
    // higher puddle/trench cells: doing so creates almost-coplanar local
    // quads over the flood plane and violates the single-plane flood model.
    if (baseline?.visible && Number.isFinite(baseline.surfaceY)) return [];
    return cells;
  }

  function _buildFloodPlane(sceneObj, baseline, cols, rows, statKey, rectangles) {
    if (!baseline?.visible) return null;
    return buildMergedWaterMesh(sceneObj, [], {
      name: statKey.replace(/\s+/g, '_') + '_mesh',
      statKey,
      mapWidePlane: true,
      cols,
      rows,
      rectangles,
      baseline,
    });
  }

  function _syncPermanentWaterVisibility(sceneObj, baseline) {
    if (!sceneObj?.traverse) return;
    sceneObj.traverse(object => {
      if (object?.userData?.waterSurfaceRole !== 'permanent') return;
      const surfaceY = object.userData.waterSurfaceMaxY; // Used to restore the permanent surface as soon as flood level is no longer above it.
      if (!Number.isFinite(surfaceY)) return;
      object.visible = !_floodCoversSurface(baseline, surfaceY);
    });
  }

  // The shallow decorative puddle apron is also one merged draw call. Its
  // World-space UVs keep the tiled PNG continuous across the playable-grid
  // seam without making a separate texture instance for the apron.
  function _buildFarAquiferApron(cols, seamRow, southLevel, sceneObj, statKey, minCol = 0, grid = null) {
    const WATER_UNIT = deps.getWaterUnit(), NORMAL_TOP = deps.getNormalTop();
    const cells = []; // Used by the shared merged-water geometry builder below.
    for (let col = minCol; col < cols; col++) {
      const level = southLevel[col - minCol];
      const apronRow = grid && !grid[seamRow - 1]?.[col] ? deps.ROWS : seamRow;
      for (let d = 0; d < FAR_APRON_ROWS; d++) {
        const depthFrac = level * Math.pow(FAR_APRON_FALLOFF, d);
        if (depthFrac < 0.02) continue;
        const surfaceA = NORMAL_TOP + depthFrac * WATER_UNIT;
        cells.push({ col, row: apronRow + d, surfaceY: surfaceA, depth: depthFrac, flowX: 0, flowZ: 1 });
      }
    }
    return buildMergedWaterMesh(sceneObj, cells, {
      name: statKey.replace(/\s+/g, '_') + '_mesh', statKey,
    });
  }

  // Disposes the farm's dynamic water mesh and marks the sim dirty so it
  // rebuilds from scratch — called whenever the underlying tile meshes are
  // torn down and rebuilt wholesale (buildTileMeshes).
  function resetFarmWaterMesh() {
    farmWaterMesh = _disposeMergedWaterMesh(deps.getScene(), farmWaterMesh, 'farm dynamic');
    farmFloodMesh = _disposeMergedWaterMesh(deps.getScene(), farmFloodMesh, 'farm flood');
    _waterSimDirty = true;
  }

  function updateWaterMeshes() {
    waterTime += 0.016; // ~60fps accumulation; matches visual speed regardless of frame rate
    const scene = deps.getScene();

    if (_waterSimDirty) {
      _waterSimDirty = false;
      const bounds = window.FarmExpansion?.bounds;
      const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = bounds || {};
      const grid = deps.getGrid();
      const snapshot = _collectDynamicWaterCells(grid, rows, cols, false, minCol, bounds?.tileCount);
      _flowingTrenchTiles = snapshot.flowingTrenches;
      _farmFloodBaseline = snapshot.baseline;
      const localCells = _filterLocalWaterCellsForFlood(snapshot.cells, snapshot.baseline); // Global flood owns all dynamic water rendering; local puddle/trench quads return only after the flood sheet disappears.
      farmWaterMesh = _disposeMergedWaterMesh(scene, farmWaterMesh, 'farm dynamic');
      farmWaterMesh = buildMergedWaterMesh(scene, localCells, {
        name: 'farm_merged_dynamic_water', statKey: 'farm dynamic',
      });
      farmFloodMesh = _disposeMergedWaterMesh(scene, farmFloodMesh, 'farm flood');
      const rectangles = snapshot.baseline.visible && bounds?.sections.length > 1
        ? bounds.sections.map(section => ({ col: section.col, row: section.row, width: deps.COLS, height: deps.ROWS }))
        : undefined; // One shared flood surface across all open ground.
      farmFloodMesh = _buildFloodPlane(scene, snapshot.baseline, cols - minCol, rows, 'farm flood', rectangles);
      _syncPermanentWaterVisibility(scene, snapshot.baseline);
      farmFarAquiferMesh = _disposeMergedWaterMesh(scene, farmFarAquiferMesh, 'farm south apron');
      farmFarAquiferMesh = _buildFarAquiferApron(cols, rows, _farSouthLevel(), scene, 'farm south apron', minCol, grid);
    }
    _material().uniforms.uTime.value = waterTime;
  }

  // Same as updateWaterMeshes() but for the town's ditch (TRENCH) tiles,
  // so town weather can fill them with water exactly like farm trenches.
  function updateTownWaterMeshes() {
    waterTime += 0.016;
    const townScene = deps.getTownScene();
    if (!townScene) return;
    const townZone = deps.getTownZone();
    const TCOLS = townZone?.cols || 60, TROWS = townZone?.rows || 50;

    if (_townWaterSimDirty) {
      _townWaterSimDirty = false;
      const snapshot = _collectDynamicWaterCells(deps.getTownGrid(), TROWS, TCOLS, true);
      _townFlowingTrenchTiles = snapshot.flowingTrenches;
      _townFloodBaseline = snapshot.baseline;
      const localCells = _filterLocalWaterCellsForFlood(snapshot.cells, snapshot.baseline); // Used to keep town ditches hidden while a higher map-wide flood sheet covers them.
      townWaterMesh = _disposeMergedWaterMesh(townScene, townWaterMesh, 'town dynamic');
      townWaterMesh = buildMergedWaterMesh(townScene, localCells, {
        name: 'town_merged_dynamic_water', statKey: 'town dynamic',
      });
      townFloodMesh = _disposeMergedWaterMesh(townScene, townFloodMesh, 'town flood');
      townFloodMesh = _buildFloodPlane(townScene, snapshot.baseline, TCOLS, TROWS, 'town flood');
      _syncPermanentWaterVisibility(townScene, snapshot.baseline);
      townFarAquiferMesh = _disposeMergedWaterMesh(townScene, townFarAquiferMesh, 'town south apron');
      townFarAquiferMesh = _buildFarAquiferApron(TCOLS, TROWS, deps.getTownSouthLevel(), townScene, 'town south apron');
    }
    _material().uniforms.uTime.value = waterTime;
  }

  function refreshTownWaterRender() {
    _townWaterSimDirty = true; // Used to invalidate cached flood/permanent-river visibility whenever the town scene is built or revisited.
    updateTownWaterMeshes(); // Rebuilds only the rendered snapshot from the current town grid; it does not advance water simulation.
  }

  function debugFloodSnapshot() {
    const summarize = (baseline, floodMesh, localMesh) => ({ // Used by the in-game/mobile debug console without requiring DevTools.
      active: !!baseline?.visible,
      surfaceY: Number.isFinite(baseline?.surfaceY) ? baseline.surfaceY : null,
      depth: Number.isFinite(baseline?.depth) ? baseline.depth : 0,
      coverage: Number.isFinite(baseline?.coverage) ? baseline.coverage : 0,
      visualDepth: Number.isFinite(baseline?.renderDepth) ? baseline.renderDepth : (Number.isFinite(baseline?.depth) ? baseline.depth : 0),
      visualCoverage: Number.isFinite(baseline?.renderCoverage) ? baseline.renderCoverage : (Number.isFinite(baseline?.coverage) ? baseline.coverage : 0),
      visualSheen: Math.hypot(
        Number.isFinite(baseline?.renderFlowX) ? baseline.renderFlowX : (Number.isFinite(baseline?.flowX) ? baseline.flowX : 0),
        Number.isFinite(baseline?.renderFlowZ) ? baseline.renderFlowZ : (Number.isFinite(baseline?.flowZ) ? baseline.flowZ : 0),
      ),
      floodPlaneVisible: !!floodMesh?.visible,
      localWaterVisible: !!localMesh?.visible,
    });
    const town = summarize(_townFloodBaseline, townFloodMesh, townWaterMesh); // Used to append town-only drainage/shelter diagnostics without changing the farm snapshot shape.
    town.stormDrainPerTick = deps ? deps.RAIN_RATE * TOWN_DRAIN_RAIN_EQUIVALENT : 0;
    town.stormDrainRainEquivalent = TOWN_DRAIN_RAIN_EQUIVALENT;
    town.floodEmergency = isTownFloodEmergency();
    town.simulatedFloodEmergency = _townFloodEmergency;
    town.floodEmergencyDebugOverride = _townFloodEmergencyDebugOverride;
    town.floodEmergencyEnterFraction = TOWN_FLOOD_SHELTER_ENTER_FRACTION;
    town.floodEmergencyExitFraction = TOWN_FLOOD_SHELTER_EXIT_FRACTION;
    town.floodEmergencyEnterDepth = deps ? deps.MAX_WATER * TOWN_FLOOD_SHELTER_ENTER_FRACTION : 0;
    town.floodEmergencyExitDepth = deps ? deps.MAX_WATER * TOWN_FLOOD_SHELTER_EXIT_FRACTION : 0;
    return {
      farm: summarize(_farmFloodBaseline, farmFloodMesh, farmWaterMesh),
      town,
    };
  }

  // Animates a zone's waterfall curtain mesh(es) (see
  // buildWaterfallCurtainMeshes) — there's no per-tile dynamic water sim
  // here like updateTownWaterMeshes/updateWaterMeshes, just the uTime
  // uniform driving the shader's scroll/ripple, so this is a thin loop.
  function updateZoneWaterMeshes(mapId) {
    waterTime += 0.016;
    const meshes = deps.getZoneWaterMeshes().get(mapId);
    const material = _material();
    if (!meshes) return;
    for (const wm of meshes) {
      if (wm.material === material) continue;
      if (wm.material.uniforms?.uTime) wm.material.uniforms.uTime.value = waterTime;
    }
    material.uniforms.uTime.value = waterTime;
  }

  window.WaterSystem = {
    init,
    recomputeWater,
    tickSimulation, advanceFarmClock, resetFarmClock, farmClockDebug: () => ({ ..._farmClockStats, step: _farmClockStep }),
    updateWaterMeshes,
    updateTownWaterMeshes,
    refreshTownWaterRender,
    updateZoneWaterMeshes,
    buildMergedWaterMesh,
    resetFarmWaterMesh, invalidateFarmWaterVisuals: () => { _waterSimDirty = true; },
    debugFloodSnapshot,
    isTownFloodEmergency,
    setTownFloodEmergencyDebugOverride,
    debugTownFloodEmergencyStep,
    getFlowingTrenchTiles: () => _flowingTrenchTiles,
    getTownFlowingTrenchTiles: () => _townFlowingTrenchTiles,
  };
})();
