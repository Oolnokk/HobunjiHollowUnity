(() => {
  'use strict';

  // Procedural cavern generation for animal dens. generateCavernFloor grows
  // a branching maze of tunnels from a fixed entrance row and SDF-carves it
  // via CavernSculptor (see cavern-sculptor.js — the tunnel-carving engine
  // ported from docs/references/(HA)TunnelSculptorV1.html), then snaps the
  // carved shape onto the tile grid the rest of the game already expects —
  // the claimed tiles from that snap pass *are* the room's floor tile set.
  // pickDenMotherKind picks which native species' Den-Mother variant guards
  // the nest; pickOreRockTiles/pickCreatureSpawnTiles scatter a few
  // mineable ore rocks and regular (non-Den-Mother) wildlife through the
  // tunnels so there's a real crawl before the boss chamber.
  // synthesizeCavernMapData combines all of it into the same map-data shape
  // loadBuildingScene expects from a real config/maps/*.json file — see
  // game.js's "map_i_den_" handling.
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as its sibling systems. Pure data generation — no
  // THREE.js/scene-graph calls at all (cavern-sculptor.js keeps the same
  // discipline), deterministic per seed string — so this is an even
  // cleaner candidate than most of what's left in game.js for eventually
  // running standalone (e.g. server-side, for multiplayer).
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  // How many floor tiles a den's cavern should aim for — bumped up from the
  // old blob-growth generator's 40-80 range so there's room for a real
  // "bigger, tunnely" crawl (regular wildlife between the entrance and the
  // Den-Mother's nest) rather than one small room.
  const TARGET_TILES_MIN = 70, TARGET_TILES_MAX = 130;

  // Mirrors spawnPackAtDen's den population resolution. A zone-authored
  // denSpecies list overrides general pack/herd ecology; legacy zones without
  // one retain the deterministic predator-pack XOR herbivore-herd choice.
  function nativeSpeciesFor(mapId) {
    const zoneId = window.WildlifeSpawn.denCavernZoneOf(mapId) || caveBiomeForMapId(mapId); // Restored saves may enter a den before exterior transition records re-mint its zone lookup.
    const zoneDef = deps.EXTERIOR_ZONES[zoneId];
    const exactResident = window.WildlifeSpawn.denResidentSpeciesFor?.(zoneId, mapId); // Entrance-home species is authoritative even in legacy multi-species pools.
    if (exactResident) return { zoneId, nativeSpecies: [exactResident] };
    // Standalone editor/test fallback (and old saves before WildlifeSpawn.init):
    // choose one deterministic family, never a mixed-species cavern.
    const exactDenSpecies = window.WildlifeSpawn.denSpeciesFor(zoneId, mapId);
    if (exactDenSpecies) return { zoneId, nativeSpecies: [exactDenSpecies] };
    const packSpecies = zoneDef?.packSpecies || [];
    const herbivoreSpecies = zoneDef?.herbivoreSpecies || [];
    const rng = (typeof WildernessMapGenerator !== 'undefined' && WildernessMapGenerator.makeRng) ? WildernessMapGenerator.makeRng(mapId + '_denpop') : Math.random;
    const useHerd = herbivoreSpecies.length && (!packSpecies.length || rng() < 0.5);
    const pool = useHerd ? herbivoreSpecies : packSpecies;
    return { zoneId, nativeSpecies: pool.length ? [pool[Math.floor(rng() * pool.length)]] : [] };
  }

  // generateCavernFloor's SDF carve is real work (not the cheap blob-growth
  // it replaced) — and it's already called twice per den visit by design
  // (once by game.js's denTransitions setup, purely for exitCol/exitRow,
  // and again by synthesizeCavernMapData when the scene actually builds).
  // Cached per seed string so the second call is free; safe because the
  // result is deterministic per seed and no caller mutates the returned
  // floor/mesh data after receiving it.
  const _cavernFloorCache = new Map();
  const _asyncCavernFloors = new Map(); // Coalesces concurrent den loading requests for the same seed and cave height.
  const _cavernWorkerJobs = new Map(); // Pairs worker replies with the original promise without touching game state.
  const _cavernWorkerDebug = { started: 0, completed: 0, failures: 0, lastDurationMs: 0, lastError: null }; // Readable from mobile diagnostics.
  let _cavernWorker = null; // Lazy, reusable CPU-only worker for the expensive SDF floor carving.
  let _cavernWorkerUnavailable = false; // Prevents repeated attempts after a blocked or unsupported worker load.
  let _nextCavernWorkerJob = 0; // Unique ID for each worker request and reply.
  const CAVERN_SCULPT_SIZE_Y = 3.0, CAVERN_PATH_Y_SHIFT_FRAC = 0.3; // Mirrors CavernSculptor DEFAULT_OPTS sizeY/pathYShiftFrac; taller clearance carves scale from these.
  // Cave heights come from docs/config/cave-shape.js (window.
  // HobunjiCaveShapeConfig), read at carve time; these defaults apply when
  // it isn't loaded (tools, tests). fullHeightScale is the roof height at a
  // ruin door relative to the original shell; every other cave is carved at
  // minHeightFraction of it.
  function caveShape() {
    const config = window.HobunjiCaveShapeConfig || {};
    const full = Math.min(4, Math.max(1, Number(config.fullHeightScale) || 2.5));
    const minFraction = Math.min(1, Math.max(.3, Number(config.minHeightFraction) || .6));
    const radius = Array.isArray(config.tallRadiusTiles) ? config.tallRadiusTiles.map(Number) : [];
    const inner = Number.isFinite(radius[0]) && radius[0] >= 0 ? radius[0] : 6;
    const outer = Number.isFinite(radius[1]) && radius[1] > inner ? radius[1] : Math.max(inner + 1, 16);
    return { full, minFraction, base: Math.max(1, full * minFraction), radius: [inner, outer] };
  }
  // Shared sculpt options for the tall, roofed cave shell. Growing sizeY
  // extends the probe's vertical sweep upward so the walls are genuinely
  // carved at the new height; pathYShiftFrac is divided by the same factor so
  // the floor keeps its absolute offset from the volume bottom. vaultCeiling
  // closes the top with a faceted low-poly roof instead of an open shaft, and
  // exactBoundaryHeal keeps the coarse SDF lattice's walls on tile edges.
  function tallCaveSculptOptions(heightScale, seedText) {
    let vaultSeed = 7; // Per-cave roof facet layout, stable for the same cave.
    for (const ch of String(seedText || '')) vaultSeed = Math.imul(vaultSeed ^ ch.charCodeAt(0), 16777619);
    return { sizeY: CAVERN_SCULPT_SIZE_Y * heightScale, pathYShiftFrac: CAVERN_PATH_Y_SHIFT_FRAC / heightScale, vaultCeiling: true, vaultSeed, exactBoundaryHeal: true };
  }

  // Collision is per tile, but the dual-contoured shell is only as precise as
  // the SDF lattice, which is coarser than a tile. Any walkable tile whose
  // body-height band is mostly inside the rendered rock is made solid, so a
  // wall that bulges over the floor always collides. A sample is inside rock
  // when the nearest shell surface above it faces up (the shell's winding
  // faces the carved air, so a downward face above means open air below it);
  // unlike crossing parity this tolerates holes in the shell's own floor,
  // which the separate per-tile floor mesh covers anyway.
  const ROCK_PROBE_HEIGHTS = [0.6, 1.2]; // Above floor bumps, below where the roof facets begin.
  const ROCK_PROBE_GRID = 4; // 4x4 samples per tile.
  function rockCoveredFloorTiles(floor, mesh, protectedKeys = new Set(), requireCenterRoof = false) {
    const bins = new Map(); // Triangles grouped by the floor tiles their XZ bounds overlap.
    for (const [col, row] of floor || []) bins.set(`${col},${row}`, []);
    const P = mesh?.positions || [], I = mesh?.indices || [];
    for (let i = 0; i + 2 < I.length; i += 3) {
      const a = I[i] * 3, b = I[i + 1] * 3, c = I[i + 2] * 3;
      const denom = (P[b + 2] - P[c + 2]) * (P[a] - P[c]) + (P[c] - P[b]) * (P[a + 2] - P[c + 2]);
      if (!Number.isFinite(denom) || Math.abs(denom) < 1e-12) continue; // Vertical faces never cross a vertical ray.
      const up = (P[b + 2] - P[a + 2]) * (P[c] - P[a]) - (P[b] - P[a]) * (P[c + 2] - P[a + 2]) > 0; // Normal's Y sign.
      const tri = { a, b, c, denom, up };
      for (let row = Math.floor(Math.min(P[a + 2], P[b + 2], P[c + 2])); row <= Math.floor(Math.max(P[a + 2], P[b + 2], P[c + 2])); row++) {
        for (let col = Math.floor(Math.min(P[a], P[b], P[c])); col <= Math.floor(Math.max(P[a], P[b], P[c])); col++) bins.get(`${col},${row}`)?.push(tri);
      }
    }
    const covered = new Set();
    for (const [col, row] of floor || []) {
      const key = `${col},${row}`;
      if (protectedKeys.has(key)) continue;
      const tris = bins.get(key);
      let blocked = 0;
      const sampleCount = ROCK_PROBE_GRID * ROCK_PROBE_GRID;
      for (let i = 0; i < sampleCount + Number(requireCenterRoof); i++) {
        const center = i === sampleCount;
        const x = col + (center ? .5 : (Math.floor(i / ROCK_PROBE_GRID) + .5) / ROCK_PROBE_GRID);
        const z = row + (center ? .5 : (i % ROCK_PROBE_GRID + .5) / ROCK_PROBE_GRID);
        const hits = []; // every shell crossing above the lowest probe height
        for (const { a, b, c, denom, up } of tris) {
          const wa = ((P[b + 2] - P[c + 2]) * (x - P[c]) + (P[c] - P[b]) * (z - P[c + 2])) / denom;
          const wb = ((P[c + 2] - P[a + 2]) * (x - P[c]) + (P[a] - P[c]) * (z - P[c + 2])) / denom;
          const wc = 1 - wa - wb;
          if (wa < 0 || wb < 0 || wc < 0) continue;
          const y = wa * P[a + 1] + wb * P[b + 1] + wc * P[c + 1];
          if (y > ROCK_PROBE_HEIGHTS[0]) hits.push({ y, up });
        }
        hits.sort((p, q) => p.y - q.y || p.up - q.up); // on a tie the downward face comes first
        if (center) {
          // Expanded shell corners can pass the majority clearance test
          // but put the tile center directly under outside rock or a gap.
          const first = hits.findIndex(hit => hit.y > 1);
          if (first < 0 || (hits[first].up && !hits.slice(first + 1).some(hit => !hit.up && hit.y - hits[first].y < .3))) covered.add(key);
          continue;
        }
        const nearest = ROCK_PROBE_HEIGHTS.map(h => {
          const i = hits.findIndex(hit => hit.y > h);
          if (i < 0) return { up: false };
          // A folded face just under the roof (a downward face within 0.3
          // above it) is a snapping artefact the roof covers, not rock.
          if (hits[i].up && hits.slice(i + 1).some(hit => !hit.up && hit.y - hits[i].y < .3)) return { up: false };
          return hits[i];
        });
        if (nearest.some(hit => hit.up)) blocked++;
      }
      if (blocked * 2 >= ROCK_PROBE_GRID * ROCK_PROBE_GRID) covered.add(key);
    }
    return covered;
  }

  function entranceConnectedFloor(floor, exitCol, exitRow) {
    const floorSet = new Set(floor.map(([col, row]) => `${col},${row}`)); // Used to discard any isolated carved pocket that cannot be reached from the cave mouth.
    const startKey = `${exitCol},${exitRow}`;
    if (!floorSet.has(startKey)) return { floor: [...floor], removed: 0 };
    const reached = new Set([startKey]);
    const queue = [[exitCol, exitRow]];
    for (let index = 0; index < queue.length; index++) {
      const [col, row] = queue[index];
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const next = `${col + dc},${row + dr}`;
        if (!floorSet.has(next) || reached.has(next)) continue;
        reached.add(next);
        queue.push([col + dc, row + dr]);
      }
    }
    return { floor: floor.filter(([col, row]) => reached.has(`${col},${row}`)), removed: floor.length - reached.size };
  }

  // Optional headroom for generated maze caves (the town mine deepens its
  // ceilings by floor): heightScale multiplies the ordinary cave height;
  // vaultCount local vaults rise vaultBoost times above that baseline. The
  // sculptor carves the taller volume (sizeY), never stretches a finished wall.
  // A taller sculpt spreads the same marching-cubes resolution over more
  // height, so the iso-surface just above the protected floor plane lands
  // higher and rougher (median ~0.20 at 2.2x vs ~0.02 at 1x), and walkers
  // standing on tile height 0 sink into it. Compress the bottom band back to
  // baseline scale, blending to unchanged geometry above it. No-op at 1x.
  const FLOOR_FLATTEN_BAND = 0.5;
  function flattenTallFloor(positions, totalScale) {
    if (!(Number(totalScale) > 1.001)) return;
    const k = Number(totalScale) ** 2; // The lift grows with the lattice step and its offset; squared brings 2.2x back to ~1x levels.
    const a = FLOOR_FLATTEN_BAND, b = 2 * FLOOR_FLATTEN_BAND;
    for (let i = 1; i < positions.length; i += 3) {
      const y = positions[i];
      if (y <= 0 || y >= b) continue;
      positions[i] = y <= a ? y / k : a / k + (y - a) * (b - a / k) / (b - a); // Monotonic and continuous at both ends.
    }
  }
  function mazeHeightOptions(generationOptions = {}) {
    const scale = Math.min(4, Math.max(1, Number(generationOptions.heightScale) || 1));
    const vaults = Math.max(0, Math.min(6, Math.floor(Number(generationOptions.vaultCount) || 0)));
    const chamberVault = Array.isArray(generationOptions.chamberVaultSlot) && Array.isArray(generationOptions.chamberFootprint); // A vault over a reserved chamber tile.
    const boost = vaults || chamberVault ? Math.min(2.5, Math.max(1.05, Number(generationOptions.vaultBoost) || 1.35)) : 1;
    return { scale, vaults, boost, chamberVault };
  }
  function cavernFloorCacheKey(seedText, generationOptions = {}) {
    const shape = caveShape(); // Matches the synchronous generator's cache identity.
    const chamber = Array.isArray(generationOptions.chamberFootprint) && generationOptions.chamberFootprint.length ? ':chamber' + generationOptions.chamberFootprint.length : ''; // A reserved chamber changes the carve.
    const height = mazeHeightOptions(generationOptions); // Mine depth headroom and local vaults change the carve.
    const tall = height.scale !== 1 || height.boost !== 1 ? `:x${height.scale}:v${height.vaults}:b${height.boost}${height.chamberVault ? ':cv' : ''}` : '';
    return `${seedText}${generationOptions.fast ? ':fast' : ''}${generationOptions.singleRoom === true ? ':single-room' : ''}${chamber}${tall}${generationOptions.exteriorMouth === false ? ':closed-mouth' : ''}:h${shape.base}`;
  }

  function cavernFloorWorker() {
    if (_cavernWorkerUnavailable || typeof Worker !== 'function') return null;
    if (_cavernWorker) return _cavernWorker;
    try {
      const worker = new Worker('js/cavern-generator-worker.js?v=20261210he67d3c8'); // Owns long-running SDF work, never the scene graph.
      worker.onmessage = ({ data }) => {
        const job = _cavernWorkerJobs.get(data?.id);
        if (!job) return;
        _cavernWorkerJobs.delete(data.id);
        if (data.error) job.reject(new Error(data.error));
        else job.resolve(data.floorData);
      };
      worker.onerror = (event) => {
        const message = String(event?.message || 'Cavern worker failed to load or execute');
        _cavernWorkerUnavailable = true;
        _cavernWorker = null;
        worker.terminate();
        for (const job of _cavernWorkerJobs.values()) job.reject(new Error(message));
        _cavernWorkerJobs.clear();
      };
      _cavernWorker = worker;
      return worker;
    } catch (error) {
      _cavernWorkerUnavailable = true;
      _cavernWorkerDebug.lastError = String(error?.message || error);
      return null;
    }
  }

  function generateCavernFloorAsync(seedText, generationOptions = {}, runBlockingCarve) {
    const cacheKey = cavernFloorCacheKey(seedText, generationOptions); // Uses the same seed and shape as the synchronous compatibility path.
    const useCache = generationOptions.cache !== false; // An explicit cache:false request must perform its own fresh carve, not reuse an in-flight one.
    if (useCache && _cavernFloorCache.has(cacheKey)) return Promise.resolve(_cavernFloorCache.get(cacheKey));
    if (useCache && _asyncCavernFloors.has(cacheKey)) return _asyncCavernFloors.get(cacheKey);
    const worker = cavernFloorWorker();
    // The caller can paint its loading UI around the actual fallback, not a guess about worker readiness.
    const runFallback = carve => runBlockingCarve ? runBlockingCarve(carve) : carve();
    if (!worker) return Promise.resolve(runFallback(() => generateCavernFloor(seedText, generationOptions)));
    const startedAt = performance.now(); // Measures the wall-clock cost without a browser main-thread stall.
    _cavernWorkerDebug.started++;
    const job = new Promise((resolve, reject) => {
      const id = ++_nextCavernWorkerJob; // Workers respond asynchronously and can finish out of request order.
      _cavernWorkerJobs.set(id, { resolve, reject });
      try {
        const config = window.HobunjiCaveShapeConfig || {}; // A plain snapshot; do not structured-clone editor functions into a worker.
        worker.postMessage({
          id, seedText,
          generationOptions: { ...generationOptions, cache: false },
          caveShape: {
            fullHeightScale: config.fullHeightScale,
            minHeightFraction: config.minHeightFraction,
            tallRadiusTiles: Array.isArray(config.tallRadiusTiles) ? [...config.tallRadiusTiles] : undefined,
          },
        });
      } catch (error) {
        _cavernWorkerJobs.delete(id);
        reject(error);
      }
    }).then(floorData => {
      if (useCache && _asyncCavernFloors.get(cacheKey) === job) _cavernFloorCache.set(cacheKey, floorData); // A retired in-flight carve cannot repopulate the cache.
      _cavernWorkerDebug.completed++;
      _cavernWorkerDebug.lastDurationMs = Math.round(performance.now() - startedAt);
      return floorData;
    }).catch(error => {
      _cavernWorkerDebug.failures++;
      _cavernWorkerDebug.lastError = String(error?.message || error);
      window.__farmLog?.('[cavern-worker] ' + _cavernWorkerDebug.lastError + '; using synchronous fallback.', 'warn');
      return runFallback(() => {
        const stillOwned=useCache&&_asyncCavernFloors.get(cacheKey)===job; // Check after the UI paint: a retired job cannot recreate its cache entry.
        return generateCavernFloor(seedText, {...generationOptions,cache:stillOwned});
      });
    }).finally(() => {
      if (_asyncCavernFloors.get(cacheKey) === job) _asyncCavernFloors.delete(cacheKey);
    }); // Only the owner may remove an in-flight cache entry.
    if (useCache) _asyncCavernFloors.set(cacheKey, job);
    return job;
  }

  const MOUTH_SIDES = Object.freeze({ north:[0,-1], east:[1,0], south:[0,1], west:[-1,0] }); // Cardinal outward direction for the exterior recess.
  const MOUTH_NEIGHBORS = [[1,0],[-1,0],[0,1],[0,-1]]; // Edges of each visual-only vestibule cell.

  // The sculptor may put part of its nominal vestibule inside a neighboring
  // playable tunnel, and a clearance recarve may use a one-tile mouth instead
  // of the original multi-tile transition. Only the actual exterior-facing
  // opening may receive daylight. Close the non-walkable recess's other edges
  // with rock returns in the existing shell batch (not extra scene objects).
  function sealExteriorMouth(mesh, entranceTiles, vestibuleTiles, floor, side = 'south', primaryTile) {
    if (!Array.isArray(entranceTiles)) return mesh; // No sculpted mouth metadata; preserve the existing exit-footprint fallback.
    const [dx,dz] = MOUTH_SIDES[side] || MOUTH_SIDES.south; // Outward direction in world tile coordinates.
    const tangent = dx ? 1 : 0; // Coordinate along the entrance strip.
    const floorKeys = new Set(floor.map(tile => tile.join(','))); // Authoritative playable area, unchanged by this helper.
    const recess = new Set(vestibuleTiles.map(tile => tile.join(',')).filter(key => !floorKeys.has(key))); // Never add rock inside a playable tile.
    const candidates = entranceTiles.filter(([c,r]) => floorKeys.has(c+','+r) && recess.has((c+dx)+','+(r+dz)))
      .sort((a,b) => a[tangent] - b[tangent]); // Only tiles with a genuine exterior-facing recess.
    const runs = []; // A single light source must not bridge a playable gap between disjoint openings.
    for (const tile of candidates) {
      const last = runs[runs.length-1];
      if (last && tile[tangent] === last[last.length-1][tangent]+1 && tile[1-tangent] === last[0][1-tangent]) last.push(tile);
      else runs.push([tile]);
    }
    const primaryKey = primaryTile?.join(','); // Prefer the actual spawn/connector's run when possible.
    const mouth = runs.find(run => run.some(tile => tile.join(',') === primaryKey)) || runs.sort((a,b) => b.length-a.length)[0] || [];
    // Bind the authored exit locale to the actual non-walkable carve, never to a fixed world tile.
    const footprint = [], visited = new Set();
    const pending = mouth.map(([c,r]) => [c+dx,r+dz]);
    for (let i=0; i<pending.length; i++) {
      const [c,r] = pending[i], key = c+','+r;
      if (!recess.has(key) || visited.has(key)) continue;
      visited.add(key); footprint.push([c,r]);
      for (const [dc,dr] of MOUTH_NEIGHBORS) pending.push([c+dc,r+dr]);
    }
    const exteriorMouth = { tiles: mouth, side, rockReturns: 0, footprint, localeId: 'locale_cavern_exit' }; // Serializable geometry diagnostics and authoritative runtime aperture footprint.
    if (!mouth.length || !mesh?.positions?.length) return { ...mesh, exteriorMouth };

    // Use a local vertical rock envelope, not the height of a distant tall
    // ruin chamber. Roof/floor remain the original sculpted surfaces.
    const cells = footprint; // Only the connected recess belonging to the selected mouth.
    const x0 = Math.min(...cells.map(cell=>cell[0]))-1, x1 = Math.max(...cells.map(cell=>cell[0]))+2;
    const z0 = Math.min(...cells.map(cell=>cell[1]))-1, z1 = Math.max(...cells.map(cell=>cell[1]))+2;
    let bottom = Infinity, top = -Infinity;
    const source = mesh.positions; // Sample the untouched carved shell before appending any rock.
    for (let i=0;i+2<source.length;i+=3) {
      if (source[i]<x0 || source[i]>x1 || source[i+2]<z0 || source[i+2]>z1) continue;
      bottom = Math.min(bottom,source[i+1]); top = Math.max(top,source[i+1]);
    }
    if (!Number.isFinite(bottom) || !(top>bottom+.5)) { bottom=0; top=2.4; }
    bottom -= .05; top += .05; // Embed the return panels into the original floor and roof.
    const openEdges = new Set(mouth.map(([c,r]) => (c+dx)+','+(r+dz)+':'+(-dx)+','+(-dz))); // The only recess edges not closed with rock.
    const positions = Array.from(source), indices = Array.from(mesh.indices || []); // Never mutate a cached raw sculptor mesh.
    exteriorMouth.shellIndexCount = indices.length; // Daylight sizing ignores our added vertical rock returns.
    exteriorMouth.shellPositionCount = positions.length; // Legacy vertex fallback also ignores the returns.
    const inset = .012; // Seat the new returns just inside the recess to avoid coplanar fights with existing rock.
    const appendFace = (ax,az,bx,bz) => {
      // The carved shell renders FrontSide. Give each side its own vertices
      // so opposite normals do not cancel and either approach is occluded.
      const k=positions.length/3;
      positions.push(ax,bottom,az,bx,bottom,bz,bx,top,bz,ax,top,az,
        ax,bottom,az,bx,bottom,bz,bx,top,bz,ax,top,az);
      indices.push(k,k+1,k+2,k,k+2,k+3,k+4,k+6,k+5,k+4,k+7,k+6);
      exteriorMouth.rockReturns++;
    };
    for (const [c,r] of cells) for (const [dc,dr] of MOUTH_NEIGHBORS) {
      if (visited.has((c+dc)+','+(r+dr)) || openEdges.has(c+','+r+':'+dc+','+dr)) continue;
      if (dc) {
        const x=c+(dc>0?1:0)-dc*inset; // Vertical return stays on the non-walkable side of its tile boundary.
        appendFace(x,r-inset,x,r+1+inset);
      } else {
        const z=r+(dr>0?1:0)-dr*inset; // Same for a north/south boundary.
        appendFace(c-inset,z,c+1+inset,z);
      }
    }
    return { ...mesh, positions, indices, exteriorMouth };
  }

  function generateCavernFloor(seedText, generationOptions = {}) {
    const singleRoom = generationOptions.singleRoom === true; // Explicit callers may request a compact room; named story caves no longer leak into the generic generator through map-id special cases.
    const shape = caveShape(); // Height is part of the cache key so a config change re-carves.
    const cacheKey = cavernFloorCacheKey(seedText, generationOptions); // Used to prevent a normal den carve from poisoning the one-room cache.
    const useCache = generationOptions.cache !== false; // Regenerating roguelike floors opt out so one cache entry is not retained for every visit.
    if (useCache && _cavernFloorCache.has(cacheKey)) return _cavernFloorCache.get(cacheKey);
    const makeRng = (typeof WildernessMapGenerator !== 'undefined' && WildernessMapGenerator.makeRng) ? WildernessMapGenerator.makeRng : (s => { let a = 1; for (let i = 0; i < s.length; i++) a = (a * 33 + s.charCodeAt(i)) >>> 0; return () => (a = (a * 1664525 + 1013904223) >>> 0) / 4294967296; });
    const rng = makeRng(seedText + '_cavern');
    const targetTiles = TARGET_TILES_MIN + Math.floor(rng() * (TARGET_TILES_MAX - TARGET_TILES_MIN + 1));
    // branchCount is the main knob controlling how many tiles the maze
    // ends up claiming — scaled from the target so bigger dens actually
    // grow bigger networks instead of just denser/thicker corridors.
    const branchCount = singleRoom ? 0 : Math.max(6, Math.round(targetTiles / 7)); // Used to eliminate side tunnels in Banubu's private cavern while preserving ordinary den branching.
    // entranceLength (the root's point count, see carveMazeCavern) has to
    // scale right alongside branchCount — a short root with a lot of
    // branches all crowd the same small patch near the entrance and merge
    // into one open pit with no walls between corridors, instead of a real
    // branching network. Root points are spaced one branchLength apart, so
    // this gives every branch genuine room to land somewhere distinct.
    const entranceLength = singleRoom ? 4 : Math.max(6, Math.round(branchCount * 0.6)); // Used by the sculptor's entrance/root sizing for the compact home cavern.

    // Half the tool's own default tile size (1) — same physical cave, but
    // snapped to a twice-as-fine tile grid, so dens read as genuinely
    // bigger maps (roughly 4x the tile count for the same footprint)
    // without changing how large or branchy the actual carve is.
    const tileSize = 0.5;
    const sculptOptions = singleRoom
      ? { branchCount: 0, entranceLength, tileSize, pathPointCount: 4, pathWiggle: 0.08, turnChaos: 0, loopChance: 0, probeRadius: 1.05, brushRadius: 0.42, gridN: generationOptions.fast ? 32 : 48, splineSamples: 5, hitsPerStep: 2, probeDigBursts: 3, probeMaxPasses: 70, enforceWalkableClearance: 1 }
      : generationOptions.fast
        ? { branchCount, entranceLength, tileSize, gridN: 32, splineSamples: 5, hitsPerStep: 1, probeDigBursts: 2, probeMaxPasses: 45, enforceWalkableClearance: 1 }
        : { branchCount, entranceLength, tileSize };
    const chamberFootprint = !singleRoom && Array.isArray(generationOptions.chamberFootprint) ? generationOptions.chamberFootprint : null; // Authored room reserved before sculpting (mine keystone chambers).
    const height = singleRoom ? { scale: 1, vaults: 0, boost: 1, chamberVault: false } : mazeHeightOptions(generationOptions);
    const heightOptions = height.boost !== 1 ? { mazeVaultCount: height.vaults, vaultMinHeightFrac: 1 / height.boost, vaultTallRadius: [1.2, 3.6], // Sculpt units (tiles are 0.5).
      ...(height.chamberVault ? { vaultDeferredPoints: true, chamberVaultSlot: generationOptions.chamberVaultSlot } : {}) } : {};
    const result = window.CavernSculptor.carveMazeCavern({ ...sculptOptions, ...tallCaveSculptOptions(shape.base * height.scale * height.boost, seedText), solidOuterRim: true,
      exteriorMouth: generationOptions.exteriorMouth !== false, // Mines need an enclosed arrival, not an outdoor opening.
      ...heightOptions, ...(chamberFootprint ? { chamberFootprint } : {}) }, rng);

    // Shift every tile coordinate (and the mesh's X/Z) from the sculptor's
    // arbitrary centered local space into positive grid space, same +1
    // margin convention the old blob-growth generator used so nothing sits
    // flush against col/row 0.
    let minX = Infinity, minY = Infinity;
    for (const key of [...result.claimed, ...(result.solidRim || [])]) { const [x, y] = key.split(',').map(Number); if (x < minX) minX = x; if (y < minY) minY = y; }
    const shiftX = -minX + 1, shiftY = -minY + 1;

    const claimedFloor = [...result.claimed].map(key => { const [x, y] = key.split(',').map(Number); return [x + shiftX, y + shiftY]; });
    const outerRimTiles = [...(result.solidRim || [])].map(key => { const [x, y] = key.split(',').map(Number); return [x + shiftX, y + shiftY]; }); // Solid former edge tiles are never candidates for creatures, loot, or ore.
    const entranceTiles = result.entranceTiles.map(([x, y]) => [x + shiftX, y + shiftY]);
    const [nfx, nfy] = result.nestTile;

    const positions = result.mesh.positions;
    for (let i = 0; i < positions.length; i += 3) { positions[i] += shiftX; positions[i + 2] += shiftY; }
    flattenTallFloor(positions, height.scale * height.boost); // Taller sculpts use a coarser vertical lattice; keep the walkable floor at baseline height.
    const spawnTile = entranceTiles[Math.floor(entranceTiles.length / 2)]; // The guaranteed-walkable middle of the doorway.
    const rockCovered = rockCoveredFloorTiles(claimedFloor, result.mesh, new Set([spawnTile.join(',')])); // Walkable tiles the shell still bulges over collide like the rock they render as.
    const carvedFloor = claimedFloor.filter(tile => !rockCovered.has(tile.join(',')));
    for (const tile of claimedFloor) if (rockCovered.has(tile.join(','))) outerRimTiles.push(tile);
    const exitTiles = entranceTiles.filter(tile => !rockCovered.has(tile.join(','))); // A doorway end tile buried in the rock is not an exit.

    // exitCol/exitRow used to be hardcoded to local (0,0)+shift — a leftover
    // from before the entrance moved off the origin (see carveMazeCavern's
    // own entranceZ). That silently broke the "exact
    // guaranteed-walkable spawn tile" path game.js's loadBuildingScene uses
    // for cavern dens specifically (its _pendingEntrySpawnFromExit comment:
    // the generic buildingSpawnFromExit heuristic "can land outside the
    // organic floor blob") — exitCol/exitRow always being wrong (and, worse,
    // never even reaching mapData — see synthesizeCavernMapData below) meant
    // every den fell back to that generic heuristic, which could spawn the
    // player overlapping solid rock at the entrance. The middle exitTiles
    // entry is the same guaranteed-walkable tile carveMazeCavern itself
    // already treats as "the" entrance (see its own startKey).
    const [exitCol, exitRow] = spawnTile;
    const connected = entranceConnectedFloor(carvedFloor, exitCol, exitRow); // Used as the authoritative collision floor so an isolated SDF pocket can never become a spawnable room.
    const floor = connected.floor;
    const footprint = [...floor, ...outerRimTiles]; // Grid bounds include the protected rock around the walkable cave.
    const cols = Math.max(...footprint.map(f => f[0])) + 2, rows = Math.max(...footprint.map(f => f[1])) + 2;
    const floorKeys = new Set(floor.map(([col, row]) => `${col},${row}`));
    let nestCol = nfx + shiftX, nestRow = nfy + shiftY;
    if (![[nestCol, nestRow], [nestCol + 1, nestRow], [nestCol, nestRow + 1], [nestCol + 1, nestRow + 1]].every(tile => floorKeys.has(tile.join(',')))) {
      const nestCandidates = floor.filter(([col, row]) => floorKeys.has(`${col + 1},${row}`) && floorKeys.has(`${col},${row + 1}`) && floorKeys.has(`${col + 1},${row + 1}`)); // Used to preserve the Den-Mother's complete 2x2 objective footprint after pocket removal.
      [nestCol, nestRow] = (nestCandidates.length ? nestCandidates : floor).reduce((best, tile) => {
        const bestDistance = Math.abs(best[0] - exitCol) + Math.abs(best[1] - exitRow);
        const tileDistance = Math.abs(tile[0] - exitCol) + Math.abs(tile[1] - exitRow);
        return tileDistance > bestDistance ? tile : best;
      }, (nestCandidates.length ? nestCandidates : floor)[0]); // Used to keep the den objective in the retained entrance component if malformed sculpt output ever isolates its original nest.
    }

    const shell = { positions, indices: result.mesh.indices, vaultCeiling: result.vaultCeiling }; // Shared sculpted shell; only outdoor caves need appended mouth returns.
    const floorResult = {
      floor, cols, rows, outerRimTiles,
      exitCol, exitRow,
      exitTiles,
      nestCol, nestRow,
      disconnectedFloorTilesRemoved: connected.removed,
      rockCoveredFloorTiles: rockCovered.size,
      ceilingHeightScale: height.scale, // Diagnostics: baseline headroom multiplier this floor was carved with.
      vaultTiles: (result.vaultTallPoints || []).map(([x, y]) => [Math.floor(x + shiftX), Math.floor(y + shiftY)]),
      chamber: result.chamber ? { ...result.chamber, anchor: [result.chamber.anchor[0] + shiftX, result.chamber.anchor[1] + shiftY], tiles: result.chamber.tiles.map(([x, y]) => [x + shiftX, y + shiftY]) } : null, // Grid-space chamber frame; tiles follow chamberFootprint order.
      mesh: generationOptions.exteriorMouth === false ? shell : sealExteriorMouth(shell, exitTiles,
        (result.vestibuleTiles || []).map(([c,r]) => [c+shiftX,r+shiftY]), floor, 'south', spawnTile),
    };
    if (useCache) _cavernFloorCache.set(cacheKey, floorResult);
    return floorResult;
  }

  // Deterministic per den: a handful of sparse mineable ore rock tiles,
  // reusing the exact same rockKind:'diggableRockOre' mechanic and oreKind
  // flavors the wilderness zones already use (see
  // wilderness-map-generator.js's oreKinds and game.js's isMineableRockTile/
  // mine-reward code) — mining one grants the same Stone/Pebble reward as
  // any other ore rock; oreKind only changes the mound's look and rarity
  // weighting, not a distinct reward, so there's nothing new to invent here.
  const ORE_KINDS = ['stone', 'stone', 'stone', 'copper', 'tinCopper', 'mushistonite', 'tin', 'lead', 'silver']; // Rare mineral variants use the same ore material as town mines and wilderness.

  function pickOreRockTiles(rng, floor, excludeSet) {
    const candidates = floor.filter(([c, r]) => !excludeSet.has(`${c},${r}`));
    const count = Math.max(1, Math.min(4, Math.round(candidates.length / 18)));
    const picks = [];
    const used = new Set();
    let guard = 0;
    while (picks.length < count && guard++ < count * 20 && candidates.length) {
      const [c, r] = candidates[Math.floor(rng() * candidates.length)];
      const key = `${c},${r}`;
      if (used.has(key)) continue;
      used.add(key);
      picks.push({ col: c, row: r, oreKind: ORE_KINDS[Math.floor(rng() * ORE_KINDS.length)] });
    }
    return picks;
  }

  // A few regular (non-Den-Mother) creatures from the same native pool
  // pickDenMotherKind draws from, scattered between the entrance and the
  // nest — "bigger, tunnely" dens should read as a real crawl through the
  // Den-Mother's pack before the boss chamber, not an empty hallway.
  function pickCreatureSpawnTiles(rng, floor, excludeSet, nativeSpecies) {
    if (!nativeSpecies.length) return [];
    const candidates = floor.filter(([c, r]) => !excludeSet.has(`${c},${r}`));
    const count = Math.max(2, Math.min(6, Math.round(candidates.length / 14)));
    const picks = [];
    const used = new Set();
    let guard = 0;
    while (picks.length < count && guard++ < count * 20 && candidates.length) {
      const [c, r] = candidates[Math.floor(rng() * candidates.length)];
      const key = `${c},${r}`;
      if (used.has(key)) continue;
      used.add(key);
      picks.push({ col: c, row: r, kind: nativeSpecies[Math.floor(rng() * nativeSpecies.length)] });
    }
    return picks;
  }

  // Deterministic per den (same mapId -> same pick every time): choose a
  // Den-Mother only from the predator/herbivore species native to this
  // cavern's exterior zone. DEN_MOTHER_DEFS maps each base species to its
  // mother variant and nest reward, keeping Grehlr in the north and
  // Drenkirra in the southern cloud forest all the way through the den.
  function pickDenMotherKind(mapId) {
    const rng = (typeof WildernessMapGenerator !== 'undefined' && WildernessMapGenerator.makeRng) ? WildernessMapGenerator.makeRng(mapId + '_denmother') : Math.random;
    const { zoneId, nativeSpecies } = nativeSpeciesFor(mapId);
    const kinds = nativeSpecies.map(kind => deps.DEN_MOTHER_DEFS[kind]?.creatureKey).filter(Boolean);
    if (!kinds.length) {
      window.__farmLog?.(`[wildlife] ${mapId}: no native Den-Mother configured for zone "${zoneId || 'unknown'}".`, 'warn');
      return null;
    }
    return kinds[Math.floor(rng() * kinds.length)];
  }

  const _localeCavernDefsByMapId = new Map(); // Resolved cave-interior locales, keyed by their runtime map id.
  const _knownLocaleCavernMapIds = new Set(); // Index-only knowledge lets game.js classify a cave before its scene finishes loading.
  let _localeCavernIndexPromise = null; // One repo-index fetch per page; individual cave definitions are fetched lazily.

  function localOverrideCavern(mapId) {
    if (window.LocalDBOverrides?.getSourceMode?.() !== 'local') return null;
    const override = window.LocalDBOverrides.getOverride?.('locales');
    return (override?.locales || []).find(locale =>
      locale?.category === 'cave_interior' && String(locale?.cavern?.mapId || '') === String(mapId || '')) || null;
  }

  async function localeCavernIndex() {
    if (_localeCavernIndexPromise) return _localeCavernIndexPromise;
    _localeCavernIndexPromise = (async () => {
      try {
        const response = await fetch('config/locales/index.json', { cache: 'no-store' });
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const index = await response.json();
        for (const entry of (index.locales || [])) {
          if (entry?.category === 'cave_interior' && entry.mapId) _knownLocaleCavernMapIds.add(String(entry.mapId));
        }
        return index;
      } catch (error) {
        console.warn('[CavernGenerator] cave locale index failed to load:', error);
        return { locales: [] };
      }
    })();
    return _localeCavernIndexPromise;
  }

  async function loadLocaleCavernDefinition(mapId) {
    const id = String(mapId || '');
    if (!id) return null;
    const local = localOverrideCavern(id);
    if (local) {
      _knownLocaleCavernMapIds.add(id);
      return local;
    }
    if (_localeCavernDefsByMapId.has(id)) return _localeCavernDefsByMapId.get(id);
    const index = await localeCavernIndex();
    const entry = (index.locales || []).find(candidate =>
      candidate?.category === 'cave_interior' && String(candidate?.mapId || '') === id);
    if (!entry?.file) return null;
    try {
      const response = await fetch(entry.file, { cache: 'no-store' });
      if (!response.ok) throw new Error('HTTP ' + response.status);
      const locale = await response.json();
      if (locale?.category !== 'cave_interior' || String(locale?.cavern?.mapId || '') !== id) {
        throw new Error('locale cavern mapId/category mismatch');
      }
      _localeCavernDefsByMapId.set(id, locale);
      _knownLocaleCavernMapIds.add(id);
      return locale;
    } catch (error) {
      console.warn('[CavernGenerator] cave locale failed to load for ' + id + ':', error);
      return null;
    }
  }

  function isLocaleCavernMapId(mapId) {
    const id = String(mapId || '');
    if (!id) return false;
    if (localOverrideCavern(id)) return true;
    return _knownLocaleCavernMapIds.has(id) || _localeCavernDefsByMapId.has(id);
  }

  function facingRotation(side) {
    return ({ north: 0, east: 90, south: 180, west: 270 })[String(side || 'south').toLowerCase()] ?? 180;
  }

  function localeFootprint(locale) {
    return Object.keys(locale?.tiles || {}).map(key => key.split(',').map(Number))
      .filter(([col, row]) => Number.isFinite(col) && Number.isFinite(row));
  }

  function sampleMeshSurfaceAt(triangles, worldX, worldZ) {
    let bestY = Infinity; // Lowest upward-facing standable surface underneath this tile center.
    for (const triangle of triangles || []) { // Spatial bin contains only triangles whose bounds cover this center.
      const { ax, ay, az, bx, by, bz, cx, cy, cz, denom } = triangle;
      const wa = ((bz - cz) * (worldX - cx) + (cx - bx) * (worldZ - cz)) / denom; // Barycentric weights interpolate the carved surface.
      const wb = ((cz - az) * (worldX - cx) + (ax - cx) * (worldZ - cz)) / denom;
      const wc = 1 - wa - wb;
      if (wa < -1e-5 || wb < -1e-5 || wc < -1e-5) continue;
      const y = wa * ay + wb * by + wc * cy; // Sampled floor height, independent of triangle tessellation size.
      if (Number.isFinite(y) && y < bestY) bestY = y;
    }
    return Number.isFinite(bestY) ? bestY : null;
  }

  const FLOOR_INSET_OFFSETS = [[-0.3, -0.3], [0.3, -0.3], [-0.3, 0.3], [0.3, 0.3]]; // Fallback probes when a tile centre has no standable floor.
  const MAX_FLOOR_STEP_ABOVE_MEDIAN = 0.5; // Higher samples are wall curve or the rock block's top, never standing ground.

  function floorSurfaceMap(floor, mesh) {
    const bins = new Map(); // Index only requested tile centers so sampling no longer scans the full mesh for every floor tile.
    for (const [col, row] of floor || []) bins.set(`${col},${row}`, []);
    const positions = mesh?.positions || [], indices = mesh?.indices || []; // Read each mesh triangle once while building the temporary spatial index.
    for (let i = 0; i + 2 < indices.length; i += 3) {
      const ia = indices[i] * 3, ib = indices[i + 1] * 3, ic = indices[i + 2] * 3; // Vertex offsets for this triangle.
      const ax = positions[ia], ay = positions[ia + 1], az = positions[ia + 2];
      const bx = positions[ib], by = positions[ib + 1], bz = positions[ib + 2];
      const cx = positions[ic], cy = positions[ic + 1], cz = positions[ic + 2];
      if (![ax, ay, az, bx, by, bz, cx, cy, cz].every(Number.isFinite)) continue;
      const abx = bx - ax, aby = by - ay, abz = bz - az; // Edges used to measure slope independently of triangle area.
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const nx = aby * acz - abz * acy, ny = abz * acx - abx * acz, nz = abx * acy - aby * acx;
      const denom = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz); // Projected area used for barycentric interpolation.
      if (Math.abs(denom) < 1e-12 || ny < Math.hypot(nx, ny, nz) * 0.5) continue; // Exclude the downward-facing underside of the cave slab, one unit below its visible floor.
      const triangle = { ax, ay, az, bx, by, bz, cx, cy, cz, denom }; // Shared by all tile bins overlapped by this triangle.
      const minCol = Math.ceil(Math.min(ax, bx, cx) - 0.5 - 1e-5), maxCol = Math.floor(Math.max(ax, bx, cx) - 0.5 + 1e-5);
      const minRow = Math.ceil(Math.min(az, bz, cz) - 0.5 - 1e-5), maxRow = Math.floor(Math.max(az, bz, cz) - 0.5 + 1e-5);
      for (let row = minRow; row <= maxRow; row++) {
        for (let col = minCol; col <= maxCol; col++) bins.get(`${col},${row}`)?.push(triangle);
      }
    }
    const byTile = {}; // Serialized onto mapData for shared gameplay and rendering grounding.
    const sampleTile = (key, col, row, offsets) => { // Lowest upward-facing sample among the given tile-local probes.
      let y = null;
      for (const [ox, oz] of offsets) {
        const sampled = sampleMeshSurfaceAt(bins.get(key), Number(col) + 0.5 + ox, Number(row) + 0.5 + oz);
        if (sampled !== null && (y === null || sampled < y)) y = sampled;
      }
      return y;
    };
    const centre = new Map(); // Exact centre samples keep authored/tessellated floor heights unchanged.
    for (const [col, row] of floor || []) centre.set(`${col},${row}`, sampleTile(`${col},${row}`, col, row, [[0, 0]]));
    const valid = [...centre.values()].filter(y => y !== null).sort((a, b) => a - b);
    const median = valid.length ? valid[Math.floor(valid.length / 2)] : 0; // Stable fallback for missing/degenerate mesh coverage.
    // Edge tiles narrower than the SDF lattice can have no floor triangle at
    // their centre, leaving only wall curve or the rock block's top face
    // underneath. Anything more than a step above the cave's own floor is
    // never standing ground: try inset probes for a real floor patch, else
    // fall back to the median instead of lifting characters onto the wall.
    const cap = median + MAX_FLOOR_STEP_ABOVE_MEDIAN;
    for (const [col, row] of floor || []) {
      const key = `${col},${row}`;
      let y = centre.get(key);
      if (y === null || y > cap) y = sampleTile(key, col, row, FLOOR_INSET_OFFSETS);
      byTile[key] = y !== null && y <= cap ? y : median;
    }
    return { byTile, median };
  }

  function synthesizeLocaleCavernMapData(locale) {
    const cavern = locale?.cavern || {};
    const mapId = String(cavern.mapId || '');
    if (!mapId) throw new Error('cave_interior locale is missing cavern.mapId');
    const clearances = [cavern.clearanceFootprints, cavern.generation?.clearanceFootprints].filter(Array.isArray).flat(); // Both authored locale data and the editor's generation JSON use the same growth requests.
    const floor = window.CavernSculptor.expandFootprint(localeFootprint(locale), clearances);
    if (!floor.length) throw new Error(locale.id + ' has no painted cavern footprint');
    const connectors = Array.isArray(locale.connectors) ? locale.connectors : [];
    const primary = connectors.find(connector => connector.id === cavern.primaryEntranceConnectorId) || connectors[0];
    if (!primary) throw new Error(locale.id + ' has no cavern connector/entrance');
    const seedText = String(cavern.seed || locale.id || mapId);
    const makeRng = (typeof WildernessMapGenerator !== 'undefined' && WildernessMapGenerator.makeRng)
      ? WildernessMapGenerator.makeRng
      : (seed => { let a = 1; for (let i = 0; i < seed.length; i++) a = (a * 33 + seed.charCodeAt(i)) >>> 0; return () => (a = (a * 1664525 + 1013904223) >>> 0) / 4294967296; });
    const generated = window.CavernSculptor.carveFootprintCavern(
      floor,
      { ...(cavern.generation || {}), entrance: { col: primary.col, row: primary.row, side: primary.side } },
      makeRng(seedText + '_locale_cavern')
    );
    const floorSurface = floorSurfaceMap(floor, generated.mesh); // Couples logical standing height to the actual carved mesh instead of an invisible Y=0 plane.
    if (!primary.targetMap && !primary.requiresKeyItem && !primary.hiddenUntilKeyItem) {
      generated.mesh = sealExteriorMouth(generated.mesh, generated.entranceTiles, generated.vestibuleTiles || [], floor,
        String(primary.side || 'south').toLowerCase(), [Number(primary.col),Number(primary.row)]); // Only an outdoor connector gets the sealed daylight recess.
    }
    const surfaceMaterial = String(cavern.surfaceMaterial || ''); // Carried on the mesh so the shared interior renderer can opt only this authored locale into farm-cliff material/stretch parity.
    if (surfaceMaterial) generated.mesh.surfaceMaterial = surfaceMaterial;
    generated.mesh.caveBiome = String(cavern.biomeId || ''); // Authored caves use their originating zone, not their generic interior map name.
    generated.mesh.caveGrowthSeed = mapId; // Stable per-cave strand layouts across reloads.

    const exits = connectors.map(connector => ({
      id: connector.id,
      label: connector.label || connector.id,
      tiles: [[Number(connector.col), Number(connector.row)]],
      targetMap: String(connector.targetMap || ''),
      targetSpotId: String(connector.targetSpotId || ''),
      spawnCol: Number.isFinite(Number(connector.spawnCol)) ? Number(connector.spawnCol) : 0,
      spawnRow: Number.isFinite(Number(connector.spawnRow)) ? Number(connector.spawnRow) : 0,
      requiresKeyItem: String(connector.requiresKeyItem || ''),
      hiddenUntilKeyItem: connector.hiddenUntilKeyItem === true,
      doorFurnitureKey: String(connector.doorFurnitureKey || ''),
      side: String(connector.side || 'south'),
    }));
    const entrySpots = Object.fromEntries(connectors.map(connector => [
      connector.id,
      { col: Number(connector.col), row: Number(connector.row), side: String(connector.side || 'south') },
    ]));
    const keyGatedDoors = connectors.filter(connector => connector.requiresKeyItem).map(connector => ({
      id: connector.id,
      col: Number(connector.col),
      row: Number(connector.row),
      rotY: facingRotation(connector.side),
      side: String(connector.side || 'south'),
      requiresKeyItem: String(connector.requiresKeyItem),
      hiddenUntilKeyItem: connector.hiddenUntilKeyItem === true,
      furnitureKey: String(connector.doorFurnitureKey || 'door'),
    }));
    const npcStations = (locale.npcAnchors || []).map(anchor => ({
      id: anchor.id,
      label: anchor.name || anchor.id,
      npcId: anchor.npcId || '',
      col: Number(anchor.col),
      row: Number(anchor.row),
      rotY: facingRotation(anchor.facing),
      pose: anchor.pose || 'stand',
      toolKey: anchor.toolKey || '',
      toolIntervalSec: Number(anchor.toolIntervalSec) || 0,
      toolAnimStyle: anchor.toolAnimStyle || '',
    }));
    const furniture = (locale.objects || []).filter(object => object.itemKey).map(object => ({
      id: object.id,
      itemKey: object.itemKey,
      col: Number(object.col),
      row: Number(object.row),
      rotY: Number(object.rot ?? object.rotY) || 0,
      ...(object.groundContact === true ? { groundContact: true } : {}), // Opt-in floor seating survives locale synthesis.
    }));

    return {
      schema: 'hobunji_building_interior.v1',
      id: mapId,
      name: locale.name || mapId,
      cols: Math.max(Number(locale.cols) || 0, Math.max(...floor.map(tile => tile[0])) + 2),
      rows: Math.max(Number(locale.rows) || 0, Math.max(...floor.map(tile => tile[1])) + 2),
      floor,
      floorSurfaceByTile: floorSurface.byTile,
      floorSurfaceY: floorSurface.median,
      colliders: [],
      exits,
      entrySpots,
      keyGatedDoors,
      entranceLightTiles: [[Number(primary.col), Number(primary.row)]],
      furniture,
      npcStations,
      cinematicCameras: Array.isArray(locale.cinematicCameras)
        ? locale.cinematicCameras.map(camera => ({ ...camera })) // Passed through to the building runtime so authored cave shots survive synthesis.
        : [],
      wallStyle: 'cavern',
      exitCol: Number(primary.col),
      exitRow: Number(primary.row),
      disconnectedFloorTilesRemoved: 0,
      mesh: generated.mesh,
      oreRocks: [],
      creatureSpawns: [],
      denMotherKind: null,
      localeId: locale.id,
      cavernSeed: seedText,
      cavernCreatureKind: String(cavern.creatureKind || ''),
      cavernFeatures: cavern.features || {},
      isLocaleCavern: true,
    };
  }

  // Building interiors keep their authored furniture, collision, exits and
  // layout schema; adapt only the visual footprint to the same locale carver
  // that generates Banubu's home. No parallel copy of the building map.
  function synthesizeBuildingCavernMapData(mapData) {
    const cavern = mapData?.authoredCavern; // Explicit opt-in for authored underground buildings.
    if (!cavern || mapData.mesh) return mapData;
    const primary = (mapData.exits || []).find(exit => exit.id === cavern.primaryEntranceConnectorId);
    const tile = primary?.tiles?.[0]; // The existing building exit remains the gameplay transition.
    if (!tile || !(mapData.floor || []).some(([c,r]) => c === tile[0] && r === tile[1])) {
      throw new Error(mapData.id + ' authored cavern requires an entrance on its floor footprint');
    }
    const generated = synthesizeLocaleCavernMapData({
      id: mapData.id, name: mapData.name, cols: mapData.cols, rows: mapData.rows,
      tiles: Object.fromEntries(mapData.floor.map(tile => [tile.join(','), { type: 'grass' }])),
      connectors: [{ id: primary.id, col: tile[0], row: tile[1], side: cavern.entranceSide || 'south', targetMap: primary.targetMap }],
      cavern: { ...cavern, mapId: mapData.id },
    });
    // Match procedural cave collision safety: an SDF boundary bulge can
    // still cover a corner despite the walkable-clearance pass. Keep the
    // painted render footprint, but never let actors enter solid rock.
    const protectedKeys = new Set((mapData.exits || []).flatMap(exit => (exit.tiles || []).map(cell => cell.join(',')))); // Keep authored travel destinations reachable.
    const covered = rockCoveredFloorTiles(mapData.floor, generated.mesh, protectedKeys);
    const existing = new Set((mapData.colliders || []).map(cell => cell.join(','))); // Preserve authored collision and do not duplicate it.
    const extra = mapData.floor.filter(cell => covered.has(cell.join(',')) && !existing.has(cell.join(',')));
    const colliders = extra.length ? [...(mapData.colliders || []), ...extra] : mapData.colliders;
    return {
      ...mapData, // Keep all authored gameplay records, including the exit's actual spawn and door settings.
      colliders,
      // These are rock blockers, not the precise-player furniture exceptions.
      _interiorManualColliderKeys: extra.length && Array.isArray(mapData._interiorManualColliderKeys)
        ? [...new Set([...mapData._interiorManualColliderKeys, ...extra.map(cell => cell.join(','))])]
        : mapData._interiorManualColliderKeys,
      authoredCavernRockBlockers: extra,
      mesh: generated.mesh,
      floorSurfaceByTile: generated.floorSurfaceByTile,
      floorSurfaceY: generated.floorSurfaceY,
      cavernSeed: generated.cavernSeed,
    };
  }

  // Use the established pure-data cavern worker for costly authored footprints.
  // Scene construction and publication stay on the main thread.
  function synthesizeBuildingCavernMapDataAsync(mapData) {
    if (!mapData?.authoredCavern || mapData.mesh) return Promise.resolve(mapData);
    const worker = cavernFloorWorker(); // Reuse the den worker and its request/error routing.
    const fallback = () => synthesizeBuildingCavernMapData(mapData);
    if (!worker) return Promise.resolve().then(fallback);
    const startedAt = performance.now(); // Included in existing mobile cavern-worker diagnostics.
    _cavernWorkerDebug.started++;
    return new Promise((resolve, reject) => {
      const id = ++_nextCavernWorkerJob; // Shared job namespace prevents collisions with ordinary den requests.
      _cavernWorkerJobs.set(id, { resolve, reject });
      try { worker.postMessage({ id, authoredBuilding: mapData }); }
      catch (error) { _cavernWorkerJobs.delete(id); reject(error); }
    }).then(result => {
      _cavernWorkerDebug.completed++;
      _cavernWorkerDebug.lastDurationMs = Math.round(performance.now() - startedAt);
      // Only geometry/collision results are owned by the worker. Preserve
      // main-thread authored furniture and transition references.
      return { ...mapData, mesh: result.mesh, floorSurfaceByTile: result.floorSurfaceByTile,
        floorSurfaceY: result.floorSurfaceY, cavernSeed: result.cavernSeed,
        colliders: result.authoredCavernRockBlockers?.length ? result.colliders : mapData.colliders,
        _interiorManualColliderKeys: result._interiorManualColliderKeys,
        authoredCavernRockBlockers: result.authoredCavernRockBlockers };
    }).catch(error => {
      _cavernWorkerDebug.failures++;
      _cavernWorkerDebug.lastError = String(error?.message || error);
      window.__farmLog?.('[cavern-worker] authored building: ' + _cavernWorkerDebug.lastError + '; using synchronous fallback.', 'warn');
      return fallback();
    });
  }

  function expandCavernMapData(mapData, clearances, rng) {
    const expandedFloor = window.CavernSculptor.expandFootprint(mapData.floor, clearances); // Locale carver rebuilds visual rock and collision from the same expanded usable footprint.
    // The same roof-height points serve ruins and puzzle chambers. Puzzle chambers
    // may request a taller peak, while the surrounding corridors retain normal headroom.
    const tallTiles = (Array.isArray(mapData.cavernTallTiles) ? mapData.cavernTallTiles : []).filter(tile => Number.isFinite(tile?.[0]) && Number.isFinite(tile?.[1]));
    const shape = caveShape();
    const puzzlePeak = Number(mapData.cavernPuzzleCeilingScale); // The optional puzzle vault is taller than the nominal target to offset low faceted corners.
    const puzzleVault = tallTiles.length > 0 && Number.isFinite(puzzlePeak) && puzzlePeak > 0; // Other tall points, including ruin doors, keep their original roof treatment.
    const heightScale = tallTiles.length ? Math.max(shape.full, puzzleVault ? puzzlePeak : 0) : shape.base; // The SDF sculptor carves the added headroom, never stretches a finished wall.
    const minHeightFraction = shape.base / heightScale; // The roof descends to the unchanged ordinary tunnel height outside tall-point influence.
    const tallRadius = puzzleVault ? [Math.max(7, shape.radius[0]), Math.max(16, shape.radius[1])] : shape.radius; // Full headroom reaches even the corners of the 9x9 puzzle chamber.
    const minFacetRise = puzzleVault ? 0.5 : 0; // Keeps the lowest facets high enough for real, not merely nominal, double-height clearance.
    const cacheKey = `${mapData.id}:clearance`, signature = JSON.stringify([expandedFloor, mapData.exitCol, mapData.exitRow, heightScale, minHeightFraction, tallTiles, tallRadius, minFacetRise]); // Existing cave cache keeps one expanded shell per map, replacing it when its footprint, entrance, height, or tall points change.
    const cached = _cavernFloorCache.get(cacheKey); // Re-entry reuses the expensive SDF carve without caching runtime loot/inhabitant state.
    const generated = cached?.signature === signature ? cached.generated : window.CavernSculptor.carveFootprintCavern(expandedFloor,
      { tileSize: 0.5, gridN: 32, organicJitter: 0, hitsPerStep: 1, probeDigBursts: 2, probeMaxPasses: 45, enforceWalkableClearance: 1, refineFullColumn: true,
        ...tallCaveSculptOptions(heightScale, mapData.id),
        vaultTallTiles: tallTiles, vaultTallRadiusTiles: tallRadius, vaultMinHeightFrac: minHeightFraction,
        vaultTallMinFacetRise: minFacetRise,
        entrance: { col: mapData.exitCol, row: mapData.exitRow, side: 'south' } }, rng);
    if (cached?.signature !== signature) _cavernFloorCache.set(cacheKey, { signature, generated });
    const rockCovered = rockCoveredFloorTiles(expandedFloor, generated.mesh, new Set([`${mapData.exitCol},${mapData.exitRow}`]), true); // Same geometry/collision agreement as generateCavernFloor.
    const floor = entranceConnectedFloor(expandedFloor.filter(tile => !rockCovered.has(tile.join(','))), mapData.exitCol, mapData.exitRow).floor;
    const rim = new Map(), floorKeys = new Set(floor.map(tile => tile.join(','))); // The newly carved room moves the protected boundary outward rather than making old wall tiles both floor and collider.
    for (const [col, row] of floor) for (const [dc, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
      const cell = [col + dc, row + dr], key = cell.join(','); // Adjacent solid cells remain unavailable to every feature-placement pool.
      if (!floorKeys.has(key) && cell[0] >= 0 && cell[1] >= 0) rim.set(key, cell);
    }
    const surface = floorSurfaceMap(floor, generated.mesh); // Re-sample the new geometry so movement, props, and targeting agree with the expanded floor.
    mapData.floor = floor;
    mapData.outerRimTiles = [...rim.values()];
    mapData.colliders = mapData.outerRimTiles.slice();
    mapData.cols = Math.max(mapData.cols, ...mapData.outerRimTiles.map(tile => tile[0] + 2), ...floor.map(tile => tile[0] + 2));
    mapData.rows = Math.max(mapData.rows, ...mapData.outerRimTiles.map(tile => tile[1] + 2), ...floor.map(tile => tile[1] + 2));
    mapData.floorSurfaceByTile = surface.byTile;
    mapData.floorSurfaceY = surface.median;
    const exteriorExit = (mapData.exits || []).find(exit => !exit.targetMap && !exit.requiresKeyItem && !exit.hiddenUntilKeyItem &&
      (exit.tiles || []).some(([c,r]) => c === mapData.exitCol && r === mapData.exitRow)); // Clearance recarves keep the actual primary outdoor connector only.
    const recarvedMesh = exteriorExit ? sealExteriorMouth(generated.mesh, generated.entranceTiles, generated.vestibuleTiles || [], floor,
      String(exteriorExit.side || 'south').toLowerCase(), [mapData.exitCol,mapData.exitRow]) : generated.mesh; // Rebuild the visual mouth against the new carved shell, never the old transition span.
    mapData.mesh = { ...recarvedMesh, vaultCeiling: generated.vaultCeiling, surfaceMaterial: mapData.mesh?.surfaceMaterial,
      caveBiome: mapData.mesh?.caveBiome || caveBiomeForMapId(mapData.id), caveGrowthSeed: mapData.id }; // Persist biome through feature-driven shell recarves.
    mapData.cavernCarvedHeightScale = heightScale;
    mapData.cavernClearanceFootprints = clearances;
    return mapData;
  }

  function caveBiomeForMapId(mapId) {
    // A den's map id retains its exterior biome even if it is carved before the zone is loaded.
    const registered = window.WildlifeSpawn?.denCavernZoneOf?.(mapId);
    if (registered) return registered;
    if (!String(mapId).startsWith('map_i_den_')) return '';
    return ['map_southern_cloud_forest', 'map_eastern_mire', 'map_northern_cliffs', 'map_western_slope']
      .find(zone => String(mapId).startsWith('map_i_den_' + zone + '_')) || '';
  }

  function synthesizeCavernMapData(mapId, options = {}) {
    // Ordinary wildlife dens remain fully procedural. Named/story caverns are
    // authored as cave_interior locales and use synthesizeLocaleCavernMapData
    // instead, so this generic path no longer knows about Banubu or any other
    // individual cave by map id.
    const { floor, cols, rows, exitCol, exitRow, exitTiles, nestCol, nestRow, disconnectedFloorTilesRemoved, mesh, outerRimTiles } = options.floorData || generateCavernFloor(mapId, { fast: true }); // Worker-precomputed floor avoids the 25–40s blocking SDF carve.
    const floorSurface = floorSurfaceMap(floor, mesh); // Ordinary dens now share the same rendered-surface grounding contract as authored locale caverns.
    const makeRng = (typeof WildernessMapGenerator !== 'undefined' && WildernessMapGenerator.makeRng) ? WildernessMapGenerator.makeRng : (() => Math.random);
    const decorRng = makeRng(mapId + '_decor');
    const excludeSet = new Set([...exitTiles, [nestCol, nestRow], [nestCol + 1, nestRow], [nestCol, nestRow + 1], [nestCol + 1, nestRow + 1]].map(([c, r]) => c + ',' + r));
    const { nativeSpecies } = nativeSpeciesFor(mapId);
    const oreRocks = pickOreRockTiles(decorRng, floor, excludeSet);
    const turnover = window.WildlifeSpawn?.denTurnoverStateForCavern?.(mapId) || null; // A killed Den-Mother stays dead across reloads until this cave expires.
    const denCleared = !!turnover?.motherDefeated;
    const creatureSpawns = denCleared ? [] : pickCreatureSpawnTiles(decorRng, floor, excludeSet, nativeSpecies);

    return {
      schema: 'hobunji_building_interior.v1',
      id: mapId, name: 'A Dark Burrow',
      cols, rows,
      exits: [{ id: 'den_exit', label: 'Back outside', tiles: exitTiles, targetMap: '', spawnCol: 0, spawnRow: 0 }],
      colliders: outerRimTiles, outerRimTiles, floor,
      floorSurfaceByTile: floorSurface.byTile, floorSurfaceY: floorSurface.median,
      furniture: [],
      wallStyle: 'cavern',
      exitCol, exitRow,
      disconnectedFloorTilesRemoved,
      mesh: { ...mesh, caveBiome: caveBiomeForMapId(mapId), caveGrowthSeed: mapId }, // Town mine and Western Slope never request growth.
      oreRocks, creatureSpawns,
      denResidentSpecies: nativeSpecies[0] || null, // Mobile diagnostics and the scene builder can check the nest against the entrance identity.
      nestCol, nestRow,
      denMotherDefeated: denCleared, nestState: turnover?.clutch || null,
      denMotherKind: pickDenMotherKind(mapId),
    };
  }

  function forgetCavernFloor(mapId) {
    const prefix=String(mapId)+':'; // Cache keys include the map seed, shape and clearance suffixes.
    for(const key of _cavernFloorCache.keys()) if(key.startsWith(prefix)) _cavernFloorCache.delete(key);
    for(const key of _asyncCavernFloors.keys()) if(key.startsWith(prefix)) _asyncCavernFloors.delete(key);
  }

  // Lowest shell surface above minY on a vertical ray at world (x, z): the
  // carved roof over a floor point. Triangles are bucketed per tile once per
  // mesh (WeakMap), so many generation-time samples (icicle anchors, light
  // heights, headroom checks) stay cheap. Not for per-frame use.
  const _roofBuckets = new WeakMap();
  function roofBuckets(mesh) {
    let index = _roofBuckets.get(mesh);
    if (index) return index;
    index = new Map();
    const p = mesh.positions, ix = mesh.indices;
    for (let t = 0; t < ix.length; t += 3) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const x0 = Math.floor(Math.min(p[a], p[b], p[c])), x1 = Math.floor(Math.max(p[a], p[b], p[c]));
      const z0 = Math.floor(Math.min(p[a + 2], p[b + 2], p[c + 2])), z1 = Math.floor(Math.max(p[a + 2], p[b + 2], p[c + 2]));
      for (let z = z0; z <= z1; z++) for (let x = x0; x <= x1; x++) {
        const key = x + ',' + z;
        let list = index.get(key);
        if (!list) index.set(key, list = []);
        list.push(t);
      }
    }
    _roofBuckets.set(mesh, index);
    return index;
  }
  function roofHeightAt(mesh, x, z, minY = 1) {
    const p = mesh?.positions, ix = mesh?.indices;
    if (!p || !ix) return Infinity;
    let best = Infinity;
    for (const t of roofBuckets(mesh).get(Math.floor(x) + ',' + Math.floor(z)) || []) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const x1 = p[a], z1 = p[a + 2], x2 = p[b], z2 = p[b + 2], x3 = p[c], z3 = p[c + 2];
      const d = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
      if (Math.abs(d) < 1e-12) continue;
      const l1 = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / d, l2 = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / d, l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const y = l1 * p[a + 1] + l2 * p[b + 1] + l3 * p[c + 1];
      if (y > minY && y < best) best = y;
    }
    return best;
  }

  // Highest shell surface below maxY on a vertical ray: the carved floor's
  // actual height at (x, z) (0 when the ray misses).
  function floorHeightAt(mesh, x, z, maxY = .6) {
    const p = mesh?.positions, ix = mesh?.indices;
    if (!p || !ix) return 0;
    let best = -Infinity;
    for (const t of roofBuckets(mesh).get(Math.floor(x) + ',' + Math.floor(z)) || []) {
      const a = ix[t] * 3, b = ix[t + 1] * 3, c = ix[t + 2] * 3;
      const x1 = p[a], z1 = p[a + 2], x2 = p[b], z2 = p[b + 2], x3 = p[c], z3 = p[c + 2];
      const d = (z2 - z3) * (x1 - x3) + (x3 - x2) * (z1 - z3);
      if (Math.abs(d) < 1e-12) continue;
      const l1 = ((z2 - z3) * (x - x3) + (x3 - x2) * (z - z3)) / d, l2 = ((z3 - z1) * (x - x3) + (x1 - x3) * (z - z3)) / d, l3 = 1 - l1 - l2;
      if (l1 < 0 || l2 < 0 || l3 < 0) continue;
      const y = l1 * p[a + 1] + l2 * p[b + 1] + l3 * p[c + 1];
      if (y < maxY && y > best) best = y;
    }
    return Number.isFinite(best) ? best : 0;
  }

  window.CavernGenerator = {
    roofHeightAt,
    floorHeightAt,
    forgetCavernFloor,
    init,
    generateCavernFloor,
    generateCavernFloorAsync,
    workerDebug: () => ({ ..._cavernWorkerDebug, pending: _asyncCavernFloors.size }), // Mobile-accessible carved-den worker diagnostics.
    entranceConnectedFloor,
    expandCavernMapData,
    rockCoveredFloorTiles,
    caveShape,
    pickDenMotherKind,
    synthesizeCavernMapData,
    loadLocaleCavernDefinition,
    synthesizeLocaleCavernMapData,
    synthesizeBuildingCavernMapData,
    synthesizeBuildingCavernMapDataAsync,
    isLocaleCavernMapId,
    __test: Object.freeze({ sealExteriorMouth, cavernFloorCacheKey, mazeHeightOptions }), // Pure helpers for targeted regression coverage.
  };
})();
