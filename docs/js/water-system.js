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
    _farmClockStats = newClockStats(null);
    _townOffscreen = null;
    townSaveGrid = null; townSaveSignature = null; pendingTownHydrology = null;
    _townWaterLevel = .5;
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
  // Tiles on a building mound stand above the highest flood (their owner sets
  // tile.floodproof): rain only dampens the soil, and no water flows onto them.
  const MOUND_SOIL_WATER = 0.6;
  function tileWaterCapacity(tile) {
    if (tile.floodproof) return MOUND_SOIL_WATER;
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

  // Local weather/drainage is shared between real tiles and offscreen representatives.
  // Returns true only when rain silts a trench into grass (farm geometry needs a refresh).
  function advanceLocalWater(tile, strength, raining, runoff, side, farLevel, town) {
    const types=deps.TileType;
    let silted=false; // Report terrain-type changes to the real-grid owner.
    if (raining) {
      const multiplier=tile.type===types.TRENCH?2:tile.type===types.PADDY?1.4:1;
      tile.water+=deps.RAIN_RATE*strength*multiplier;
      if(tile.type===types.TRENCH){
        tile.depth=Math.max(0,(tile.depth??1)-TRENCH_SILT_RATE*strength);
        if(tile.depth<=0){tile.type=types.GRASS;tile.depth=0;silted=true;}
      }
    }
    // Preserve the exact order of the original local water operations, including clamping.
    tile.water=Math.max(0,tile.water-(ABSORB_RATE[tile.type]??.012));
    tile.water=Math.max(0,tile.water-EVAP_RATE);
    if(runoff)tile.water=Math.max(0,tile.water-runoff);
    if(side){const target=farLevel*deps.MAX_WATER;if(tile.water<target)tile.water+=(target-tile.water)*SIDE_INFLOW_RATE;}
    if(town&&tile.type!==types.TRENCH&&tile.type!==types.PADDY)
      tile.water=Math.max(0,tile.water-deps.RAIN_RATE*TOWN_DRAIN_RAIN_EQUIVALENT);
    tile.water=Math.min(tileWaterCapacity(tile),tile.water);
    return silted;
  }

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
    if (isTown) materializeTownWater(); // Direct town-grid callers need the current logical state.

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

        const runoff = !targetGrid[row + 2]?.[col] ? (!targetGrid[row + 1]?.[col] ? .08 : .03) : 0;
        const side = !targetGrid[row][col - 1] || !targetGrid[row][col + 1];
        if (advanceLocalWater(t, str, isRaining, runoff, side, farLevel, isTown) && !isTown) deps.markTileDirty(col, row);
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
        if (!t || t.floodproof || deps.isSolid(t.type) || t.water <= 0 || t.type === TileType.RIVER || t.type === TileType.STREAM) continue;

        const sourceFloor = floorZ(t.type,t.depth); // A tile's floor cannot change inside this flow pass.
        let surfA = sourceFloor + t.water;

        for (const { dc, dr } of dirs) {
          const nc = col + dc, nr = row + dr;
          if (nc < minCol || nc >= cols || nr < 0 || nr >= rows) continue;
          const n = targetGrid[nr]?.[nc];
          if (!n || n.floodproof || deps.isSolid(n.type)) continue;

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
            if (!t.floodproof && t.water >= .003 && t.type !== TileType.RIVER && t.type !== TileType.STREAM) townWetCells++;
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
  function floodSampleClass(type, normal, floodproof) {
    if(floodproof)return 0; // A dry mound says nothing about the flood level around it.
    const types=deps.TileType;
    if(deps.isSolid(type)||type===types.RIVER||type===types.STREAM||type===types.TRENCH||type===types.PADDY||
      Math.abs(deps.tileSurfaceY(type)-normal)>=.001)return 0;
    return type===types.GRASS||type===types.WEEDS?1:2;
  }
  function newFloodThreshold() {
    const samples=()=>({total:0,below:0,equal:0,maxBelow:-Infinity,minAbove:Infinity});
    return {threshold:deps.MAX_WATER*(_townFloodEmergency?TOWN_FLOOD_SHELTER_EXIT_FRACTION:TOWN_FLOOD_SHELTER_ENTER_FRACTION),
      preferred:samples(),fallback:samples()};
  }
  function addFloodThresholdSample(state, sampleClass, water, count=1) {
    if(!sampleClass||!count)return;
    const sample=sampleClass===1?state.preferred:state.fallback;
    sample.total+=count;
    if(water<state.threshold){sample.below+=count;sample.maxBelow=Math.max(sample.maxBelow,water);}
    else if(water>state.threshold)sample.minAbove=Math.min(sample.minAbove,water);
    else sample.equal+=count;
  }
  function finishTownFloodThreshold(state) {
    const chosen=state.preferred.total?state.preferred:state.fallback;
    if(!chosen.total){_townFloodEmergency=false;return;}
    const low=Math.floor((chosen.total-1)/2),high=Math.floor(chosen.total/2),endEqual=chosen.below+chosen.equal;
    let comparison=0; // Exact median comparison, including the even-size split across the threshold.
    if(high<chosen.below)comparison=-1;
    else if(low>=endEqual)comparison=1;
    else if(low<chosen.below&&high>=endEqual)comparison=Math.sign((chosen.maxBelow+chosen.minAbove)*.5-state.threshold);
    else if(low<chosen.below)comparison=-1;
    else if(high>=endEqual)comparison=1;
    if(_townFloodEmergency?comparison<=0:comparison>=0)_townFloodEmergency=!_townFloodEmergency;
  }
  function _advanceTownFloodEmergency(grid, rows, cols, wetCells) {
    if(wetCells<Math.ceil(rows*cols*FLOOD_PLANE_MIN_WET_FRACTION)){_townFloodEmergency=false;return;}
    const state=newFloodThreshold(),normal=deps.getNormalTop();
    for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      const tile=grid[row]?.[col];
      if(tile)addFloodThresholdSample(state,floodSampleClass(tile.type,normal,tile.floodproof),tile.water);
    }
    finishTownFloodThreshold(state);
  }

  // Away from town, only believable weather, broad flooding, drainage and the
  // farm's upstream water level matter. A handful of terrain/edge pools replace
  // every individual flow calculation. The real grid is touched once on demand.
  const OFFSCREEN_WATER_BANDS=8; // Retain coarse wet/dry differences without tracking individual puddles.
  let _townOffscreen=null; // Cached statistical representation of this specific town grid.

  function summarizeTownWater(grid) {
    const types=deps.TileType,max=deps.MAX_WATER,rows=grid.length,cols=grid[0]?.length||0;
    const byKey=new Map(),permanent=[]; // Real tile references are reused only at materialization.
    const canFlood=typeof deps.getNormalTop==='function'&&typeof deps.tileSurfaceY==='function';
    const normal=canFlood?deps.getNormalTop():null;
    let count=0,total=0; // Weighted upstream water level, including permanent waterways.
    for(let row=0;row<rows;row++)for(let col=0;col<cols;col++){
      const tile=grid[row]?.[col];
      if(!tile||deps.isSolid(tile.type))continue;
      count++;
      if(tile.type===types.RIVER||tile.type===types.STREAM){permanent.push(tile);total+=max;continue;}
      const water=deps.clamp(Number(tile.water)||0,0,tileWaterCapacity(tile));
      const depth=tile.type===types.TRENCH?deps.clamp(tile.depth??1,0,1):0;
      const runoff=!grid[row+2]?.[col]?(!grid[row+1]?.[col] ? .08 : .03):0;
      const side=!grid[row][col-1]||!grid[row][col+1];
      const wetBand=Math.min(OFFSCREEN_WATER_BANDS-1,Math.floor(water/max*OFFSCREEN_WATER_BANDS));
      const key=[tile.type,runoff,side,wetBand,!!tile.floodproof].join('|');
      let pool=byKey.get(key);
      if(!pool){
        pool={type:tile.type,sourceType:tile.type,water:0,depth:0,runoff,side,floodproof:!!tile.floodproof,members:[],
          floodClass:canFlood?floodSampleClass(tile.type,normal,tile.floodproof):0,uniform:false};
        byKey.set(key,pool);
      }
      pool.members.push(tile);pool.water+=water;pool.depth+=depth;total+=water;
    }
    const pools=[...byKey.values()]; // Stable order; no sort in the offscreen tick.
    for(const pool of pools){
      pool.water/=pool.members.length;pool.depth/=pool.members.length;
      pool.startWater=pool.water;pool.startDepth=pool.depth;
    }
    _townWaterLevel=count?total/(count*max):0;
    _farmClockStats.townSummaries++;
    return {grid,pools,permanent,count,rows,cols,normal,canFlood,steps:0};
  }

  function advanceOffscreenTown(grid) {
    if(_townOffscreen?.grid!==grid)_townOffscreen=summarizeTownWater(grid);
    const state=_townOffscreen,max=deps.MAX_WATER,calendar=deps.calendar;
    let sum=state.permanent.length*max,wet=0; // Weighted summary; permanent river water is not flooding.
    const far=_townWaterLevel; // Same preceding-tick upstream level used by the full solver.
    for(const pool of state.pools){
      const oldType=pool.type;
      advanceLocalWater(pool,calendar.rainStrength||1,calendar.isRaining,pool.runoff,pool.side,far,true);
      if(pool.type!==oldType&&state.canFlood)pool.floodClass=floodSampleClass(pool.type,state.normal,pool.floodproof);
      if(pool.water===0||pool.water>=tileWaterCapacity(pool))pool.uniform=true;
      sum+=pool.water*pool.members.length;
      if(!pool.floodproof&&pool.water>=.003)wet+=pool.members.length;
    }
    _townWaterLevel=state.count?sum/(state.count*max):0;
    if(state.canFlood){
      if(wet<Math.ceil(state.rows*state.cols*FLOOD_PLANE_MIN_WET_FRACTION))_townFloodEmergency=false;
      else {
        const flood=newFloodThreshold();
        for(const pool of state.pools)addFloodThresholdSample(flood,pool.floodClass,pool.water,pool.members.length);
        finishTownFloodThreshold(flood);
      }
    }
    state.steps++;
    _farmClockStats.townCoarseSteps++;
    _farmClockStats.townPoolUpdates+=state.pools.length;
  }

  // Compact checkpoint, not a replay or a second simulation. Use the same
  // projected pool values as arrival, without mutating the grid or draining
  // the offscreen cache just because an autosave ran.
  const SAVE_WATER_PRECISION = 4095; // Three base-36 chars per cell; depth resolution is finer than the flood thresholds.
  let townSaveGrid = null, townSaveSignature = null, pendingTownHydrology = null;
  let townAuthoredTrenches = new Set(); // Authored cells that may silt to grass before a later save.
  const encodeWater = fraction => Math.round(deps.clamp(fraction,0,1)*SAVE_WATER_PRECISION).toString(36).padStart(3,'0');
  const decodeWater = (encoded, offset) => parseInt(encoded.slice(offset,offset+3),36)/SAVE_WATER_PRECISION;
  function townSignature(grid) {
    if (townSaveGrid === grid) return townSaveSignature;
    // Authored terrain identity captured before rain/siltation mutates it.
    let hash = 2166136261, index = 0;
    townAuthoredTrenches = new Set();
    for (const row of grid) for (const tile of row) {
      if (tile?.type === deps.TileType.TRENCH) townAuthoredTrenches.add(index);
      index++;
      for (const char of String(tile?.type ?? 'void')+'|') hash = Math.imul(hash ^ char.charCodeAt(0),16777619);
    }
    townSaveGrid = grid; townSaveSignature = grid.length+':'+(grid[0]?.length||0)+':'+(hash>>>0).toString(36);
    return townSaveSignature;
  }
  function projectedTownTile(tile, pool, projected) {
    if (!pool || tile.type!==pool.sourceType) return tile;
    projected.type=pool.type;projected.depth=tile.depth;projected.floodproof=tile.floodproof;projected.water=tile.water;
    if (pool.sourceType===deps.TileType.TRENCH) projected.depth=pool.type===deps.TileType.TRENCH
      ?deps.clamp((tile.depth??1)+pool.depth-pool.startDepth,0,1):0;
    if (projected.type===deps.TileType.TRENCH && projected.depth<=0) projected.type=deps.TileType.GRASS;
    projected.water=deps.clamp(pool.uniform?pool.water:(Number(tile.water)||0)+pool.water-pool.startWater,0,tileWaterCapacity(projected));
    return projected;
  }
  function snapshotTownHydrology() {
    const grid = deps?.getTownGrid?.();
    if (!grid?.length) return pendingTownHydrology; // Map fetch may still be in flight at the first clock checkpoint.
    const identity = townSignature(grid), max = deps.MAX_WATER;
    const poolByTile = new Map(); // Save-edge-only projection of the existing logical pools.
    const coarse = _townOffscreen?.grid === grid ? _townOffscreen : null;
    if(coarse?.steps)for(const pool of coarse.pools)for(const tile of pool.members)poolByTile.set(tile,pool);
    let packed = ''; const scratch = {}; const trenches = []; // Sparse depth records preserve silted authored trenches.
    let cell = 0;
    for (const row of grid) for (const tile of row) {
      const next = tile ? projectedTownTile(tile,poolByTile.get(tile),scratch) : null;
      const water = next && (next.type===deps.TileType.RIVER||next.type===deps.TileType.STREAM) ? max : Number(next?.water)||0;
      packed += encodeWater(water/max);
      if (townAuthoredTrenches.has(cell)) trenches.push([cell,next?.type===deps.TileType.TRENCH ? Math.round((next.depth??1)*SAVE_WATER_PRECISION) : 0]);
      cell++;
    }
    const south = deps.getTownSouthLevel?.();
    let edge = '';
    for(let col=0;col<(grid[0]?.length||0);col++){
      const tile=grid[grid.length-1]?.[col];
      const projected=tile?projectedTownTile(tile,poolByTile.get(tile),scratch):null;
      const fraction=deps.clamp((projected?.water||0)/max,0,1);
      edge+=encodeWater(coarse?.steps?fraction+((south?.[col]??.5)-fraction)*Math.pow(1-FAR_SOUTH_TRACK_RATE,coarse.steps):(south?.[col]??.5));
    }
    return { version:1, identity, packed, trenches, edge, level:_townWaterLevel, flood:_townFloodEmergency };
  }
  function applyTownHydrology(snapshot, grid) {
    if (!snapshot || snapshot.version!==1 || snapshot.identity!==townSignature(grid)) return false;
    const rows=grid.length,cols=grid[0]?.length||0;
    const valid = (value, count) => typeof value==='string' && value.length===count*3 && /^[0-9a-z]*$/.test(value);
    if(!valid(snapshot.packed,rows*cols) || !valid(snapshot.edge,cols) || !Number.isFinite(snapshot.level) || typeof snapshot.flood!=='boolean') return false;
    const depths = new Map(); // Validate all sparse records before touching live water.
    for(const record of Array.isArray(snapshot.trenches)?snapshot.trenches:[]){
      if(!Array.isArray(record)||!Number.isInteger(record[0])||record[0]<0||record[0]>=rows*cols||!Number.isInteger(record[1])||record[1]<0||record[1]>SAVE_WATER_PRECISION)return false;
      depths.set(record[0],record[1]);
    }
    for(let cell=0;cell<rows*cols;cell++) {
      const tile=grid[Math.floor(cell/cols)]?.[cell%cols];
      if(!tile)continue;
      if(tile.type===deps.TileType.TRENCH && depths.has(cell)){
        tile.depth=depths.get(cell)/SAVE_WATER_PRECISION;
        if(tile.depth<=0)tile.type=deps.TileType.GRASS;
      }
      tile.water=deps.clamp(decodeWater(snapshot.packed,cell*3)*deps.MAX_WATER,0,tileWaterCapacity(tile));
      tile.flow=false;
    }
    const south=deps.getTownSouthLevel?.();
    if(south)for(let col=0;col<Math.min(cols,south.length);col++)south[col]=deps.clamp(decodeWater(snapshot.edge,col*3),0,1);
    _townWaterLevel=deps.clamp(snapshot.level,0,1);
    _townFloodEmergency=snapshot.flood; // Preserve hysteresis, including the same-hour emergency state.
    _townWaterSimDirty=true;
    return true;
  }
  function restoreTownHydrology(snapshot) {
    _townOffscreen=null;
    _townWaterLevel=.5; _townFloodEmergency=false; _townWaterSimDirty=true;
    const grid=deps?.getTownGrid?.();
    pendingTownHydrology=grid?.length?null:snapshot||null;
    if(grid?.length && snapshot) return applyTownHydrology(snapshot,grid);
    return false;
  }

  // A replacement map starts from authored terrain. The only exception is a
  // not-yet-consumed world-load checkpoint matching that exact terrain identity.
  function invalidateTownHydrology() {
    _townOffscreen=null;
    _townWaterLevel=.5;
    _townFloodEmergency=false;
    _townWaterSimDirty=true;
    townSaveGrid=null; townSaveSignature=null;
    const grid=deps?.getTownGrid?.();
    if(grid?.length){
      townSignature(grid);
      if(pendingTownHydrology){const saved=pendingTownHydrology;pendingTownHydrology=null;applyTownHydrology(saved,grid);}
    }
  }

  function materializeTownWater() {
    const state=_townOffscreen;
    if(!state)return;
    _townOffscreen=null; // Idempotent even when rendering and entry request the same grid.
    if(state.grid!==deps.getTownGrid()||!state.steps)return; // Never write old-world water to a replacement grid.
    const max=deps.MAX_WATER,types=deps.TileType;
    let sum=0,count=0,wet=0; const scratch={}; // Restore exact grid-derived upstream level and flood eligibility at handoff.
    for(const pool of state.pools)for(const tile of pool.members){
      if(tile.type!==pool.sourceType){ // Respect terrain edits made by another owner.
        if(!deps.isSolid(tile.type)){
          count++;sum+=Number(tile.water)||0;
          if(!tile.floodproof&&tile.type!==types.RIVER&&tile.type!==types.STREAM&&tile.water>=.003)wet++;
        }
        continue;
      }
      const next=projectedTownTile(tile,pool,scratch); // Exactly the same projected values as a compact checkpoint.
      tile.type=next.type;tile.depth=next.depth;tile.water=next.water;
      tile.flow=false;
      count++;sum+=tile.water;if(!tile.floodproof&&tile.water>=.003)wet++;
    }
    for(const tile of state.permanent)if(tile.type===types.RIVER||tile.type===types.STREAM){tile.water=max;count++;sum+=max;}
    _townWaterLevel=count?sum/(count*max):0;
    if(state.canFlood)_advanceTownFloodEmergency(state.grid,state.rows,state.cols,wet);
    // No backlog replay. The previously visible apron catches up to the new shore in one pass.
    const south=deps.getTownSouthLevel?.(),factor=Math.pow(1-FAR_SOUTH_TRACK_RATE,state.steps);
    if(south)for(let col=0;col<Math.min(south.length,state.cols);col++){
      const edge=deps.clamp((state.grid[state.rows-1]?.[col]?.water??0)/max,0,1);
      south[col]=edge+(south[col]-edge)*factor;
    }
    _townWaterSimDirty=true;
    _farmClockStats.townMaterializations++;
  }

  // ── Simulation cadence (moved out of game.js's frame loop) ──
  // Water ticks every 1/8 game-hour (~9s real-time) on the game clock so rain
  // and drainage stay clock-consistent. Farm remains detailed; town uses its
  // inexpensive representative pools when no player is present.
  const SIM_TICK_GAME_HOURS = 0.125;
  let _simAccumulator = 0; // Game-hours banked toward the next farm/town tick.

  let _farmClockStep = null; // Last simulated eighth-hour, independent of the visible area.
  function newClockStats(hour) {
    return {steps:0,townSteps:0,townCoarseSteps:0,townPoolUpdates:0,townSummaries:0,townMaterializations:0,lastHour:hour};
  }
  let _farmClockStats=newClockStats(null);
  function resetFarmClock(hour) {
    materializeTownWater(); // A clock reset is not elapsed time; preserve the state already simulated.
    _simAccumulator=0; // A reset drops the old local presentation/tick fraction as well.
    _farmClockStep=Number.isFinite(hour)?Math.floor(hour/SIM_TICK_GAME_HOURS+1e-7):null;
    _farmClockStats=newClockStats(hour);
  }
  function isTownObserved(area) {
    return (area??deps.getCurrentArea?.())==='town'||window.ActorRegistry?.isAnyPlayerInArea?.('town')===true;
  }
  function advanceFarmClock(hour, area) {
    if(!Number.isFinite(hour)||!deps?.getGrid?.()?.length)return;
    const target=Math.floor(hour/SIM_TICK_GAME_HOURS+1e-7);
    if(_farmClockStep==null||target<_farmClockStep){resetFarmClock(hour);return;}
    if(target===_farmClockStep){
      if(_townOffscreen&&isTownObserved(area))materializeTownWater();
      _farmClockStats.lastHour=hour;
      return;
    }
    const observed=isTownObserved(area);
    if(observed)materializeTownWater(); // Also handles a guest arriving between clock ticks.
    const recompute=window.WaterSystem?.recomputeWater||recomputeWater;
    const townGrid=deps.getTownGrid?.();
    const townRows=townGrid?.length||0,townCols=townGrid?.[0]?.length||0;
    if(_townOffscreen&&_townOffscreen.grid!==townGrid)_townOffscreen=null;
    while(_farmClockStep<target){
      if(townRows&&townCols&&!window.DevTestingSwitchbox?.flags?.noWaterSim){
        if(observed){recompute(false,townGrid,townRows,townCols);_farmClockStats.townSteps++;}
        else advanceOffscreenTown(townGrid);
      }
      recompute(false);
      _farmClockStep++;
      _farmClockStats.steps++;
    }
    _farmClockStats.lastHour=hour;
  }

  function tickSimulation(dt, currentArea, hooks = {}) {
    const clockOwned = Number.isFinite(hooks.absoluteHour);
    if (clockOwned) advanceFarmClock(hooks.absoluteHour, currentArea); // Natural time and skipped hours share one cursor.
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
        if (tile.floodproof || deps.isSolid(tile.type) || tile.water < 0.003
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
        const sampleClass=floodSampleClass(tile.type,NORMAL_TOP,tile.floodproof);
        if(sampleClass===1)_addBaselineSample(preferredBaselineSamples,tile.water);
        else if(sampleClass===2)_addBaselineSample(fallbackBaselineSamples,tile.water);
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
    materializeTownWater(); // Rendering makes the local spatial water state relevant again.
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
    town.simulationMode=_townOffscreen?'coarse':'detailed';
    town.representativePools=_townOffscreen?.pools.length||0;
    town.logicalWaterLevel=_townWaterLevel;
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
    tickSimulation, advanceFarmClock, resetFarmClock, materializeTownWater, invalidateTownHydrology, snapshotTownHydrology, restoreTownHydrology,
    farmClockDebug: () => ({ ..._farmClockStats, step:_farmClockStep, townPools:_townOffscreen?.pools.length||0,
      townMode:_townOffscreen?'coarse':'detailed', townWaterLevel:_townWaterLevel }),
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
