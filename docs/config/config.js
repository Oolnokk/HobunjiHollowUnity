// Shared gameplay, HUD, and editor tuning. Loaded before dependent scripts.
(function (root) {
  'use strict';
  const plateauVerticalUnit = 2.5;
  root.HOBUNJI_CONFIG = Object.freeze({
    terrain: Object.freeze({
      plateauVerticalUnit,
      // visualHeights stores normalized values: 1 is the tallest subtle bump
      // (0.6 world units); building mounds use values above 1. The maximum
      // (2.4) stays strictly below one gameplay cliff tier.
      subtleHeightMaxDisplacement: plateauVerticalUnit * 0.24,
      subtleHeightMin: -1,
      subtleHeightMax: 4,
      subtleHeightDefault: 0,
      subtleHeightMaxNeighborDelta: 4 // A mound may drop straight to a stream bank.
    }),
    // Earthwork platform mounds under buildings. Floods top out 0.5 world units
    // above normal ground, so a mound summit always stays dry.
    buildingMounds: Object.freeze({
      value: 2,        // Normalized summit height (1.2 world units): keeps house roofs (about 3.5 tall) below the lowest boundary clifftops (about 4.8).
      maxStep: 2,      // Steepest normalized drop per tile of slope: the whole mound falls away within half a tile (about 67 degrees: see subtleBankStep in js/terrain-preview.js).
      floodproofHeight: 0.5, // World height above normal ground no flood reaches.
      bridgeClearance: 2 // Slopes stay off this many tiles around a bridge crossing.
    }),
    editor: Object.freeze({
      visualHeightBrushStrength: 0.1,
      visualHeightBrushRadius: 1,
      visualHeightBrushMode: 'literal',
      visualHeightColorStops: Object.freeze([
        Object.freeze({ value: -1, color: '#2563eb' }),
        Object.freeze({ value: 0, color: '#f8fafc' }),
        Object.freeze({ value: 1, color: '#ef4444' })
      ])
    }),
    resourceRings: Object.freeze({
      arcs: Object.freeze({
        health: Object.freeze({ start: 292, end: 186 }),
        stamina: Object.freeze({ start: 174, end: 68 }),
        footing: Object.freeze({ start: 56, end: -56 })
      }),
      colors: Object.freeze({
        health: '#55d76f',
        stamina: '#d9a441',
        footing: '#67b7ff',
        exhausted: '#050608',
        outline: '#000000',
        target: '#ff2020'
      }),
      afflictionColors: Object.freeze({
        woundedStamina: '#ff9b2f',
        bleedingHealth: '#d11832',
        woundedHealth: '#8b3f64',
        scentMarkedHealth: '#7dbb69',
        congealedHealth: '#344aa8',
        rentHealth: '#32b4e5', // Reserved maximum Health until sacred ground, distinct from temporary Congealed Health.
        infectedStamina: '#7ea12f',
        windedStamina: '#4f63d9',
        bruisedHealth: '#5840c8',
        corrodedHealth: '#c8cf2a',
        shatteredStamina: '#a66cff',
        poisonedHealth: '#17a44b',
        poisonedStamina: '#17a44b',
        poisonedFooting: '#17a44b',
        burningHealth: '#ff6a00',
        frostbittenStamina: '#89ecff',
        entrancedHealth: '#20c7d9',
        shamblingFooting: '#8d6e59',
        drunkenFooting: '#b66a2f',
        drunkenHealth: '#ff4f9a',
        kindlingHealth: '#ffb347',
        unshackledStamina: '#a9dff7', // Ohthic combo tempo reserve.
        weightlessStamina: '#b5f6db', // Bottom-anchored movement reserve.
        furiousStamina: '#ec2de8',
        moralizedStamina: '#ffe15a',
        resoluteFooting: '#f1d27a',
        resoluteHealth: '#8fd0ff',
        mirroredHealth: '#d9f0ff',
        windblownStamina: '#237fbd', // Tothal recovery debt.
        leadboundStamina: '#a29179',
        soulweightedHealth: '#705480',
        veilmarkedHealth: '#a1d8d5',
        currentStamina: '#48e4ef',
        temperedFooting: '#e59f48',
        pactHealth: '#aa63c9',
        guardianHealth: '#e0f7c7',
        dementedStamina: '#d977ff', // Purple vertigo segment: every spent Stamina point affects navigation.
        panickedStamina: '#ff557b', // Panic reserve segment: surged dodge draws this buildup as additional cost.
        hypedStamina: '#fa69b6' // Bright augmented Stamina that powers rapid echo attacks.
      }),
      neon: Object.freeze({
        minSourceSaturation: 0.12,
        minSourceLightness: 0.08,
        saturation: 1,
        minLightness: 0.42,
        maxLightness: 0.6,
        glowHaloPadFraction: 0.34,
        glowHaloOpacityMultiplier: 0.75
      }),
      afflictionPulse: Object.freeze({ durationSeconds: 1, scale: 0.22, shakeUnits: 0.035 })
    })
  });

  // Single owner of the mound shape, shared by the live map loader below, the
  // Map Editor and the farmhouse (js/building-subtle-elevation.js). Each stamp
  // is { cells: [{c,r}], value, radius }: a flat summit over the footprint plus
  // radius, then an even slope down to the surrounding ground. Low values need
  // no slope tiles, so an ordinary 0.5 bump is unchanged.
  root.HobunjiBuildingMounds = (function () {
    const WATER = new Set(['stream', 'river', 'waterfall']);
    const settings = root.HOBUNJI_CONFIG.buildingMounds;
    const slopeRings = value => value > 0 ? Math.max(0, Math.ceil(value / settings.maxStep - 1e-9) - 1) : 0;

    // Tiles a slope must not raise: open water and the landings of a bridge.
    function slopeBlockedKeys(map) {
      const blocked = new Set();
      const tiles = map?.tiles;
      const entries = Array.isArray(tiles)
        ? tiles.map(tile => [tile?.c, tile?.r, tile])
        : Object.entries(tiles || {}).map(([key, tile]) => [...key.split(',').map(Number), tile]);
      for (const [c, r, tile] of entries) {
        if (WATER.has(tile?.type)) blocked.add(`${c},${r}`);
        if (!tile?.bridgeCrossing) continue;
        const reach = settings.bridgeClearance;
        for (let dr = -reach; dr <= reach; dr++) for (let dc = -reach; dc <= reach; dc++) blocked.add(`${c + dc},${r + dr}`);
      }
      return blocked;
    }

    function stamp(heights, stamps, cols, rows, blocked) {
      const inBounds = (c, r) => c >= 0 && r >= 0 && c < cols && r < rows;
      const onMapEdge = key => { // Slopes end inside the map so its rim meets the surrounding far terrain.
        const [c, r] = key.split(',').map(Number);
        return c === 0 || r === 0 || c === cols - 1 || r === rows - 1;
      };
      const summit = new Set();
      const affected = new Set();
      const eachWithin = (cells, reach, visit) => {
        const seen = new Set();
        for (const cell of cells) for (let dr = -reach; dr <= reach; dr++) for (let dc = -reach; dc <= reach; dc++) {
          const c = cell.c + dc, r = cell.r + dr, key = `${c},${r}`;
          if (seen.has(key) || !inBounds(c, r)) continue;
          seen.add(key);
          visit(key);
        }
      };
      for (const { cells, value, radius } of stamps) eachWithin(cells, radius, key => {
        heights[key] = value; // Later buildings win an overlapping summit.
        summit.add(key); affected.add(key);
      });
      for (const { cells, value, radius } of stamps) {
        const rings = slopeRings(value);
        for (let ring = 1; ring <= rings; ring++) {
          const height = Math.round(value * (1 - ring / (rings + 1)) * 1000) / 1000;
          eachWithin(cells, radius + ring, key => {
            if (summit.has(key) || blocked?.has(key) || onMapEdge(key) || (Number(heights[key]) || 0) >= height) return;
            heights[key] = height; // Neighbouring slopes merge at the higher surface.
            affected.add(key);
          });
        }
      }
      return affected;
    }

    return Object.freeze({ slopeRings, slopeBlockedKeys, stamp });
  })();

  // Current authored-map preset: every building without an explicit override
  // starts at subtle elevation level 0.5 with a one-tile radius. Normalize map
  // JSON before terrain construction so gameplay gets the same raised surface
  // the Map Editor previews, rather than only lifting the rigid building mesh.
  // Explicit future per-building overrides still win, so this is a default/
  // migration behavior rather than a permanent forced setting.
  if (typeof document !== 'undefined' && typeof root.fetch === 'function' && !root.fetch.hobunjiBuildingElevationDefaults) {
    const priorFetch = root.fetch.bind(root); // Includes any earlier fetch wrappers (notably the authored Inn override).
    const configScriptUrl = document.currentScript?.src || location.href;
    const docsRootUrl = new URL('../', configScriptUrl);
    const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
    const { subtleHeightMin: minHeight, subtleHeightMax: maxHeight } = root.HOBUNJI_CONFIG.terrain;
    const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

    function requestUrl(input) {
      return String(typeof input === 'string' ? input : input?.url || '');
    }

    function isMapJsonRequest(input) {
      const url = requestUrl(input);
      return /(?:^|\/)config\/maps\/[^/?#]+\.json(?:[?#]|$)/i.test(url);
    }

    function normalizeOverride(raw) {
      const source = raw && typeof raw === 'object' ? raw : null;
      const value = Number(source?.value);
      const radius = Number(source?.radius);
      return {
        enabled: source && hasOwn(source, 'enabled') ? !!source.enabled : true,
        value: clamp(Number.isFinite(value) ? value : 0.5, minHeight, maxHeight),
        radius: clamp(Number.isFinite(radius) ? Math.round(radius) : 1, 0, 64),
      };
    }

    function fallbackShape(building) {
      const bboxW = Math.max(1, Math.round(Number(building?.footprintW) || 1));
      const bboxD = Math.max(1, Math.round(Number(building?.footprintD) || 1));
      const cells = [];
      for (let y = 0; y < bboxD; y++) for (let x = 0; x < bboxW; x++) cells.push({ x, y });
      return { bboxW, bboxD, cells };
    }

    function normalizeStoredShape(building) {
      const raw = building?.footprintShape;
      if (!Array.isArray(raw?.cells) || !raw.cells.length) return null;
      const bboxW = Math.max(1, Math.round(Number(raw.bboxW) || Number(building?.footprintW) || 1));
      const bboxD = Math.max(1, Math.round(Number(raw.bboxD) || Number(building?.footprintD) || 1));
      const seen = new Set();
      const cells = [];
      for (const cell of raw.cells) {
        const x = Math.round(Number(cell?.x));
        const y = Math.round(Number(cell?.y));
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        cells.push({ x, y });
      }
      return cells.length ? { bboxW, bboxD, cells } : null;
    }

    function shapeFromPiece(pieceData, building) {
      const cells = root.BuildingDoor?.footprintCells?.(pieceData) || [];
      const usable = cells.filter(cell => Number.isFinite(cell?.x) && Number.isFinite(cell?.y));
      if (!usable.length) return fallbackShape(building);
      const minX = Math.min(...usable.map(cell => cell.x));
      const minY = Math.min(...usable.map(cell => cell.y));
      const maxX = Math.max(...usable.map(cell => cell.x));
      const maxY = Math.max(...usable.map(cell => cell.y));
      const seen = new Set();
      const normalized = [];
      for (const cell of usable) {
        const x = cell.x - minX;
        const y = cell.y - minY;
        const key = `${x},${y}`;
        if (seen.has(key)) continue;
        seen.add(key);
        normalized.push({ x, y });
      }
      return { bboxW: maxX - minX + 1, bboxD: maxY - minY + 1, cells: normalized };
    }

    async function resolveShape(building) {
      const stored = normalizeStoredShape(building);
      if (stored) return stored;
      if (!building?.pieceFile) return fallbackShape(building);
      try {
        const pieceUrl = new URL(String(building.pieceFile).replace(/^\/+/, ''), docsRootUrl).href;
        const response = await priorFetch(pieceUrl, { cache: 'no-store' });
        if (!response.ok) return fallbackShape(building);
        return shapeFromPiece(await response.json(), building);
      } catch (_) {
        return fallbackShape(building);
      }
    }

    function rotateCell(localX, localY, width, depth, rotationDeg) {
      if (root.BuildingDoor?.rotateCell) return root.BuildingDoor.rotateCell(localX, localY, width, depth, rotationDeg);
      const rot = ((Math.round((Number(rotationDeg) || 0) / 90) * 90) % 360 + 360) % 360;
      if (rot === 90) return { x: localY, y: width - 1 - localX };
      if (rot === 180) return { x: width - 1 - localX, y: depth - 1 - localY };
      if (rot === 270) return { x: depth - 1 - localY, y: localX };
      return { x: localX, y: localY };
    }

    function cloneHeights(values) {
      const out = {};
      if (!values || typeof values !== 'object' || Array.isArray(values)) return out;
      for (const [key, raw] of Object.entries(values)) {
        const value = Number(raw);
        if (!/^-?\d+,-?\d+$/.test(key) || !Number.isFinite(value)) continue;
        out[key] = clamp(value, minHeight, maxHeight);
      }
      return out;
    }

    async function applyBuildingDefaults(mapData) {
      const buildings = Array.isArray(mapData?.buildings) ? mapData.buildings : [];
      if (!buildings.length) return mapData;
      const cols = Math.max(1, Number(mapData.cols) || 1);
      const rows = Math.max(1, Number(mapData.rows) || 1);
      const base = mapData.visualHeightBase && typeof mapData.visualHeightBase === 'object'
        ? cloneHeights(mapData.visualHeightBase)
        : cloneHeights(mapData.visualHeights);
      const effective = { ...base };

      const stamps = [];
      const shapes = await Promise.all(buildings.map(resolveShape));
      for (let i = 0; i < buildings.length; i++) {
        const building = buildings[i];
        const override = normalizeOverride(building.subtleElevationOverride);
        building.subtleElevationOverride = override;
        if (!override.enabled) continue;
        const shape = shapes[i] || fallbackShape(building);
        const gridX = Math.round(Number(building.gridX) || 0);
        const gridZ = Math.round(Number(building.gridZ) || 0);
        const rotationDeg = Number(building.rotationDeg ?? building.rotation) || 0;
        const footprint = [];
        const footprintSeen = new Set();
        for (const cell of shape.cells) {
          const rotated = rotateCell(cell.x, cell.y, shape.bboxW, shape.bboxD, rotationDeg);
          const c = gridX + rotated.x;
          const r = gridZ + rotated.y;
          const key = `${c},${r}`;
          if (footprintSeen.has(key)) continue;
          footprintSeen.add(key);
          footprint.push({ c, r });
        }
        stamps.push({ cells: footprint, value: override.value, radius: override.radius });
      }
      root.HobunjiBuildingMounds.stamp(effective, stamps, cols, rows, root.HobunjiBuildingMounds.slopeBlockedKeys(mapData));
      // Runtime-only: lets the ground dip just below building floors (deformTownFloor).
      Object.defineProperty(mapData, 'buildingFootprintKeys', { configurable: true, value: new Set(stamps.flatMap(stamp => stamp.cells.map(cell => `${cell.c},${cell.r}`))) });
      mapData.visualHeights = effective;
      delete mapData.visualHeightBase;
      return mapData;
    }

    const wrappedFetch = async function (input, init) {
      const response = await priorFetch(input, init);
      if (!response?.ok || !isMapJsonRequest(input)) return response;
      try {
        const data = await response.clone().json();
        if (!Array.isArray(data?.buildings) || !data.buildings.length) return response;
        await applyBuildingDefaults(data);
        // The live game's town loader predates visualHeights and can discard
        // that field while copying map data into its private _townZone record.
        // Keep the normalized source map available to the town-ground hook
        // below so the actual rendered floor still receives the same stamp.
        if (data.id === 'map_hobunji_town') root.__hobunjiTownElevationMap = data;
        const headers = new Headers(response.headers);
        headers.set('content-type', 'application/json; charset=utf-8');
        headers.delete('content-length');
        headers.delete('content-encoding');
        return new Response(JSON.stringify(data), { status: response.status, statusText: response.statusText, headers });
      } catch (error) {
        console.warn('Building elevation defaults: map migration failed; using source map unchanged.', error);
        return response;
      }
    };
    wrappedFetch.hobunjiBuildingElevationDefaults = true;
    wrappedFetch.originalFetch = priorFetch;
    wrappedFetch.applyBuildingDefaults = applyBuildingDefaults;
    root.fetch = wrappedFetch;
  }
})(typeof self !== 'undefined' ? self : globalThis);

// Town visualHeights compatibility hook.
//
// The original runtime visual-height pass only handled wilderness/zone terrain.
// Town's floor, player grounding, grass blades and WallBuilder road bricks use
// separate render paths. Keep them all on the same TerrainPreview height field
// without creating a second terrain surface or a competing road-elevation map.
(function installTownVisualHeightCompatibility(root) {
  'use strict';
  if (typeof document === 'undefined') return;

  let capturedDeps = null;
  let playerDeps = null;
  let lastPlayerTownLift = 0;
  let lastPlayerTownCorrectedY = null;
  let townHeightCorrectedThisFrame = false;
  const townGroundMeshes = new Set();
  let floorRaycast = null; // Optional exact-floor diagnostic is initialized only when a real Three.js module exists.
  function floorRaycastTools() {
    if (floorRaycast) return floorRaycast;
    const three = capturedDeps?.THREE || playerDeps?.THREE || root.THREE; // config.js loads before Three.js, so never construct it at module evaluation.
    if (!three?.Raycaster || !three?.Vector3) return null;
    floorRaycast = { caster: new three.Raycaster(), origin: new three.Vector3(), down: new three.Vector3(0, -1, 0) };
    return floorRaycast;
  }

  // Sampled once per grass instance on every town grass refilter and per actor
  // per frame by the town elevation bridges, so the "has any heights" check is
  // memoized by object identity instead of re-allocating Object.keys() over
  // every town tile on each call.
  let nonEmptyVisualHeights = null;
  function visualHeightMap() {
    const cached = root.__hobunjiTownElevationMap;
    const heights = cached?.visualHeights;
    if (heights && (heights === nonEmptyVisualHeights || Object.keys(heights).length)) {
      nonEmptyVisualHeights = heights;
      return cached;
    }
    return capturedDeps?.getTownZone?.();
  }

  function sampleHeight(map, x, z) {
    if (!map || !root.TerrainPreview?.sampleVisualHeight) return 0;
    const cols = Math.max(1, Number(map.cols) || 1);
    const rows = Math.max(1, Number(map.rows) || 1);
    return root.TerrainPreview.sampleVisualHeight(map.visualHeights || {}, x, z, cols, rows) || 0;
  }

  function isLikelyMergedTownFloor(mesh, map) {
    if (!mesh?.isMesh || mesh.isInstancedMesh || !mesh.visible) return false;
    if (mesh.userData?.hobunjiTownVisualHeightApplied) return false;
    const p = mesh.geometry?.getAttribute?.('position');
    if (!p || p.count < 12) return false;
    const materials = (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).filter(Boolean);
    if (!materials.length) return false;
    if (materials.some(mat => mat.isShaderMaterial || mat.transparent || mat.opacity < 1)) return false;
    if (!materials.every(mat => mat.isMeshBasicMaterial || mat.isMeshLambertMaterial)) return false;
    if (Math.abs(Number(mesh.position?.x) || 0) > 1e-4 || Math.abs(Number(mesh.position?.z) || 0) > 1e-4) return false;
    mesh.geometry.computeBoundingBox?.();
    const bb = mesh.geometry.boundingBox;
    if (!bb) return false;
    const spanX = bb.max.x - bb.min.x, spanZ = bb.max.z - bb.min.z;
    if (spanX < 4 && spanZ < 4) return false;
    const cols = Math.max(1, Number(map?.cols) || 1), rows = Math.max(1, Number(map?.rows) || 1);
    return !(bb.max.x < -1 || bb.min.x > cols + 1 || bb.max.z < -1 || bb.min.z > rows + 1);
  }

  function deformTownFloor() {
    const scene = capturedDeps?.getTownScene?.();
    const map = visualHeightMap();
    if (!scene || !map?.visualHeights || !root.TerrainPreview?.sampleVisualHeight) return 0;
    let changedMeshes = 0, changedVertices = 0;
    // Building floors rest level with the summit; soil strictly inside a footprint sits just below them so it cannot show through.
    const FLOOR_CLEARANCE = 0.08;
    const footprint = map.buildingFootprintKeys;
    const underFloor = (x, z) => {
      if (!footprint?.size) return false;
      const e = 1e-3;
      return footprint.has(`${Math.floor(x - e)},${Math.floor(z - e)}`) && footprint.has(`${Math.floor(x + e)},${Math.floor(z - e)}`)
        && footprint.has(`${Math.floor(x - e)},${Math.floor(z + e)}`) && footprint.has(`${Math.floor(x + e)},${Math.floor(z + e)}`);
    };
    townGroundMeshes.clear();
    for (const mesh of scene.children || []) {
      // Already-displaced meshes stay valid ground targets on subsequent calls.
      if (mesh?.userData?.hobunjiTownGroundSurface) {
        townGroundMeshes.add(mesh);
        continue;
      }
      if (!isLikelyMergedTownFloor(mesh, map)) continue;
      const p = mesh.geometry.getAttribute('position');
      let touched = 0;
      for (let i = 0; i < p.count; i++) {
        const lift = sampleHeight(map, p.getX(i), p.getZ(i));
        if (Math.abs(lift) < 1e-7) continue;
        p.setY(i, p.getY(i) + lift - (underFloor(p.getX(i), p.getZ(i)) ? FLOOR_CLEARANCE : 0));
        touched++;
      }
      if (touched) {
        p.needsUpdate = true;
        mesh.geometry.computeVertexNormals?.();
        mesh.geometry.computeBoundingBox?.();
        mesh.geometry.computeBoundingSphere?.();
        mesh.userData.hobunjiTownVisualHeightApplied = true;
        changedMeshes++;
        changedVertices += touched;
      }
      // Ground buckets with zero local lift still belong in the grounding set;
      // the player can cross through them while approaching/leaving a hill.
      mesh.userData.hobunjiTownGroundSurface = true;
      townGroundMeshes.add(mesh);
    }
    if (changedMeshes) capturedDeps?.debugLog?.(`Town subtle elevation: displaced ${changedVertices} vertices across ${changedMeshes} existing ground mesh(es)`);
    return changedMeshes;
  }

  function isGrassBillboardTileGroup(group) {
    if (!group?.isGroup || group.children.length < 8) return false;
    return group.children.every(cross => cross?.isGroup && cross.children.length === 2 && cross.children.every(mesh => mesh?.isMesh && mesh.material?.isShaderMaterial));
  }

  function elevateGrassGroup(group, map) {
    if (!isGrassBillboardTileGroup(group)) return 0;
    let count = 0;
    for (const cross of group.children) {
      if (!Number.isFinite(cross.userData.hobunjiTownGrassBaseY)) cross.userData.hobunjiTownGrassBaseY = Number(cross.position.y) || 0;
      cross.position.y = cross.userData.hobunjiTownGrassBaseY + sampleHeight(map, cross.position.x, cross.position.z);
      count++;
    }
    group.userData.hobunjiTownGrassElevated = true;
    return count;
  }

  function elevateTownGrass() {
    const scene = capturedDeps?.getTownScene?.(), map = visualHeightMap();
    if (!scene || !map) return 0;
    let count = 0;
    for (const obj of scene.children || []) count += elevateGrassGroup(obj, map);
    return count;
  }

  function isRoadChunk(group) {
    return !!(group?.isGroup && group.name === 'PathBrickSurfaceChunk' && group.userData?.cullSphere);
  }

  function elevateRoadChunk(group, map) {
    if (!isRoadChunk(group) || !map) return 0;
    let moved = 0;
    group.traverse(inst => {
      if (!inst?.isInstancedMesh || !inst.count) return;
      if (!inst.userData.hobunjiTownRoadBaseMatrices || inst.userData.hobunjiTownRoadBaseMatrices.length !== inst.instanceMatrix.array.length) {
        inst.userData.hobunjiTownRoadBaseMatrices = new Float32Array(inst.instanceMatrix.array);
      }
      const base = inst.userData.hobunjiTownRoadBaseMatrices;
      const target = inst.instanceMatrix.array; // Three.js column-major instance transforms; only translation-Y changes.
      target.set(base); // Restore original rotations/scales too, avoiding drift if the same chunk is refreshed repeatedly.
      for (let i = 0; i < inst.count; i++) {
        const offset = i * 16; // Translation occupies offsets 12..14 in a Matrix4; matches old decompose/compose exactly.
        target[offset + 13] = base[offset + 13] + sampleHeight(map, base[offset + 12], base[offset + 14]);
        moved++;
      }
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere?.();
    });
    group.userData.hobunjiTownRoadElevated = true;
    return moved;
  }

  function elevateTownRoads() {
    const scene = capturedDeps?.getTownScene?.(), map = visualHeightMap();
    if (!scene || !map) return 0;
    let count = 0;
    for (const obj of scene.children || []) count += elevateRoadChunk(obj, map);
    return count;
  }

  function patchTownSceneAdd() {
    const scene = capturedDeps?.getTownScene?.();
    if (!scene || scene.userData.hobunjiTownElevationAddPatched) return;
    const originalAdd = scene.add;
    scene.add = function (...objects) {
      const result = originalAdd.apply(this, objects);
      const map = visualHeightMap();
      if (map) {
        for (const obj of objects) {
          elevateRoadChunk(obj, map); // catches async path chunks as soon as WallBuilder adds them
          elevateGrassGroup(obj, map); // harmless fallback if grass is rebuilt later
        }
      }
      return result;
    };
    scene.userData.hobunjiTownElevationAddPatched = true;
  }

  function refreshTownVisuals() {
    deformTownFloor();
    // js/zone-grass-billboards.js owns grass and road lift when it is loaded; lifting here too would double it.
    if (root.TownZoneBuildings?.__hobunjiExactSubtleFollowersPatched) return;
    patchTownSceneAdd();
    const grass = elevateTownGrass();
    const road = elevateTownRoads();
    if (grass || road) capturedDeps?.debugLog?.(`Town subtle elevation: raised ${grass} grass crosses and ${road} road-brick instances`);
  }

  // Kept for debug/API callers that explicitly want the exact rendered floor.
  // This is intentionally no longer on the gameplay hot path: Three.js raycasts
  // a merged BufferGeometry by walking its triangles, which is far too costly
  // to repeat every display frame in town.
  function groundYAt(x, z) {
    if (!townGroundMeshes.size) deformTownFloor();
    const meshes = [...townGroundMeshes].filter(mesh => mesh?.parent && mesh.visible !== false);
    if (!meshes.length) return null;
    const tools = floorRaycastTools(); // Exact raycasting is diagnostic-only, not necessary for loading or player grounding.
    if (!tools) return null;
    tools.origin.set(x, 50, z);
    tools.caster.set(tools.origin, tools.down);
    const hits = tools.caster.intersectObjects(meshes, false);
    return hits.length ? hits[0].point.y : null;
  }

  function resetPlayerTownHeightCorrection() {
    lastPlayerTownLift = 0;
    lastPlayerTownCorrectedY = null;
  }

  function correctPlayerTownHeight() {
    if (!playerDeps || playerDeps.getCurrentArea?.() !== 'town') {
      resetPlayerTownHeightCorrection();
      return;
    }
    const playerMesh = playerDeps.playerMesh;
    if (!playerMesh?.position) return;
    const sit = playerDeps.getSitInteraction?.();
    if (sit && sit.phase !== 'out') {
      resetPlayerTownHeightCorrection();
      return; // seat anchors own vertical placement while seated
    }

    const currentY = Number(playerMesh.position.y) || 0;
    // The normal movement loop may rewrite the player's base/tier Y before the
    // render pass. If it did not, currentY is still our previous corrected Y;
    // subtract the previous subtle lift so repeated frames never accumulate it.
    const baseY = Number.isFinite(lastPlayerTownCorrectedY) && Math.abs(currentY - lastPlayerTownCorrectedY) < 1e-5
      ? currentY - lastPlayerTownLift
      : currentY;
    const lift = sampleHeight(visualHeightMap(), playerMesh.position.x, playerMesh.position.z);
    const targetY = baseY + lift;
    playerMesh.position.y = targetY;
    lastPlayerTownLift = lift;
    lastPlayerTownCorrectedY = targetY;
  }

  function patchPixelProbe(api) {
    if (!api || api.__hobunjiTownHeightPlayerHook || typeof api.init !== 'function') return api;
    const originalInit = api.init;
    api.init = function (injectedDeps) {
      playerDeps = injectedDeps;
      const result = originalInit.call(this, injectedDeps);
      const renderer = injectedDeps?.renderer;
      if (renderer && !renderer.__hobunjiTownHeightRenderHook) {
        const originalRender = renderer.render;
        renderer.render = function (...args) {
          // renderer.render is called once per post-process pass. Correct the
          // player only once per browser animation frame rather than once per
          // pass; the correction itself is now an O(1) height-field sample.
          if (!townHeightCorrectedThisFrame) {
            townHeightCorrectedThisFrame = true;
            correctPlayerTownHeight();
            const reset = () => { townHeightCorrectedThisFrame = false; };
            if (typeof root.requestAnimationFrame === 'function') root.requestAnimationFrame(reset);
            else setTimeout(reset, 0);
          }
          return originalRender.apply(this, args);
        };
        renderer.__hobunjiTownHeightRenderHook = true;
      }
      return result;
    };
    api.__hobunjiTownHeightPlayerHook = true;
    return api;
  }

  function patchTownZoneBuildings(api) {
    if (!api || api.__hobunjiTownVisualHeightCompatibility) return api;
    const originalInit = api.init;
    const originalSpawnTownBuildings = api.spawnTownBuildings;
    if (typeof originalInit !== 'function' || typeof originalSpawnTownBuildings !== 'function') return api;
    api.init = function (injectedDeps) {
      capturedDeps = injectedDeps;
      return originalInit.call(this, injectedDeps);
    };
    api.spawnTownBuildings = function (...args) {
      refreshTownVisuals();
      return originalSpawnTownBuildings.apply(this, args);
    };
    api.deformTownFloorForVisualHeights = deformTownFloor;
    api.refreshTownVisualHeightFollowers = refreshTownVisuals;
    api.__hobunjiTownVisualHeightCompatibility = true;
    return api;
  }

  root.HobunjiTownSubtleElevation = {
    sampleHeightAt(x, z) { return sampleHeight(visualHeightMap(), x, z); },
    groundYAt,
    refresh: refreshTownVisuals,
  };

  // config.js loads before both modules. Intercept their single global
  // assignments so the hooks are installed synchronously before game.js init.
  if (root.TownZoneBuildings) patchTownZoneBuildings(root.TownZoneBuildings);
  else {
    let assignedTownApi;
    Object.defineProperty(root, 'TownZoneBuildings', {
      configurable: true, enumerable: true,
      get() { return assignedTownApi; },
      set(value) { assignedTownApi = patchTownZoneBuildings(value); },
    });
  }

  if (root.PixelProbe) patchPixelProbe(root.PixelProbe);
  else {
    let assignedProbeApi;
    Object.defineProperty(root, 'PixelProbe', {
      configurable: true, enumerable: true,
      get() { return assignedProbeApi; },
      set(value) { assignedProbeApi = patchPixelProbe(value); },
    });
  }
})(typeof self !== 'undefined' ? self : globalThis);
