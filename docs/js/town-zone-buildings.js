(() => {
  'use strict';

  // Spawns authored building meshes (Highland-house-style piece JSON, via
  // HousePieceGen) and decorative furniture/props into the town scene and
  // wilderness zone scenes. Extracted out of game.js following the same
  // window.<Namespace> + init(deps) pattern as its sibling systems.
  //
  // townScene/_townZone/worldTownTransitions/_townBuildingDefs/
  // _townBuildingGroups all stay in game.js on purpose — they're core town-
  // scene state read/written from many places well beyond building spawn
  // (camera, NPC placement, area-transition code) — and come in through
  // deps, several as getter/setter pairs since game.js reassigns them
  // wholesale elsewhere. HousePieceGen/WallBuilder/BuildingDoor are left as
  // direct globally-loaded references, same treatment THREE gets.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    // Start binding the parser-time structure preload to the actual gameplay
    // WallBuilder as soon as this subsystem receives its dependencies.
    _ensureStructureAssets().catch(() => {});
  }

  // Rigid buildings stay level, but their whole mesh follows one subtle-height
  // sample at its authored anchor. This is the same sampler used to displace
  // terrain geometry, so Map Editor visualHeights are real runtime height data
  // instead of a 3D-preview-only effect. A building-specific override wins
  // directly so sparse/L-shaped footprints never miss their own stamp merely
  // because the bbox corner used as gridX/gridZ is not itself occupied.
  function _buildingVisualHeight(mapData, bldg) {
    const terrain = window.TerrainPreview;
    if (!terrain || !bldg) return 0;
    const override = bldg.subtleElevationOverride;
    if (override?.enabled && Number.isFinite(Number(override.value))) {
      const lo = Number.isFinite(terrain.VISUAL_HEIGHT_MIN) ? terrain.VISUAL_HEIGHT_MIN : -2;
      const hi = Number.isFinite(terrain.VISUAL_HEIGHT_MAX) ? terrain.VISUAL_HEIGHT_MAX : 2;
      const displacement = Number.isFinite(terrain.VISUAL_HEIGHT_DISPLACEMENT) ? terrain.VISUAL_HEIGHT_DISPLACEMENT : 0;
      return Math.max(lo, Math.min(hi, Number(override.value))) * displacement;
    }
    if (typeof terrain.sampleVisualHeight !== 'function' || !mapData) return 0;
    const cols = Math.max(1, Number(mapData.cols) || 1);
    const rows = Math.max(1, Number(mapData.rows) || 1);
    const x = (Number(bldg.gridX) || 0) + 0.5;
    const z = (Number(bldg.gridZ) || 0) + 0.5;
    return terrain.sampleVisualHeight(mapData.visualHeights || {}, x, z, cols, rows) || 0;
  }

  function _tileVisualHeight(mapData, col, row) {
    const terrain = window.TerrainPreview;
    if (!terrain || typeof terrain.sampleVisualHeight !== 'function' || !mapData) return 0;
    const cols = Math.max(1, Number(mapData.cols) || 1);
    const rows = Math.max(1, Number(mapData.rows) || 1);
    return terrain.sampleVisualHeight(mapData.visualHeights || {}, Number(col) + 0.5, Number(row) + 0.5, cols, rows) || 0;
  }

  // Retints the shared wall-brick GLB (Roughbrick1.glb, via WallBuilder) and
  // the shared shingle GLB (HighlandLongshingle_boned.glb, via HousePieceGen)
  // from their baked textures to a repo PNG + shade-fill color, the same way
  // loadHousePieceFaceTexture already does for the boards/stone/canvas faces
  // above. The brick template is a shared singleton (WallBuilder.build's
  // InstancedMesh), so one retint covers every wall. Shingles use
  // HousePieceGen's 'town' variant, whose materials are separate from the
  // farm's, so this retint covers every town/zone roof but no farm roof. The material
  // APIs cache these requests themselves. Calling this after
  // every GLB-ready boundary is intentional: town and farmhouse rebuilds
  // cannot race and leave a newly loaded template on its baked material.
  function _applyBuildingGlbTints() {
    deps.houseWallBuilder.tintDefaultGlb('assets/textures/carved_smooth.png', '#4d4d4d');
    HousePieceGen.tintShingleMaterial('assets/textures/carved_smooth.png', TOWN_SHINGLE_FILL, 'town');
  }

  // Town and zone roofs use HousePieceGen's 'town' shingle variant: the same
  // six-sided PNG mapping as the farm, with their own material copies and a
  // fill chosen to keep the near-black colour town roofs had before that
  // mapping (measured in-game: the old vertex-coloured, fully metallic roofs
  // rendered ~RGB 0.2/255). Pure black would hide the shingle shapes, so this
  // retains the dark hue while reducing brightness after the PNG mapping fix.
  const TOWN_SHINGLE_FILL = '#0e0d06'; // Used by every town/zone roof tint request.

  // One shared readiness boundary for final brick + shingle geometry. The
  // parser-time StructurePreload starts the expensive immutable source work
  // before game.js; this function binds that work to the actual gameplay
  // WallBuilder. If that helper is unavailable, preserve the old direct-load
  // behavior. A false result means callers should keep the old placeholder +
  // later-upgrade fallback rather than hiding structures forever.
  function _ensureStructureAssets() {
    const preload = window.StructurePreload; // Used to reuse the decoupled parser-time structure preload when available.
    if (preload?.ensureReady) {
      return preload.ensureReady(deps.houseWallBuilder)
        .then(status => {
          if (status?.ready) _applyBuildingGlbTints();
          return !!status?.ready;
        })
        .catch(error => {
          deps.debugLog('Structure preload readiness error: ' + (error?.message || error), 'warn');
          return false;
        });
    }
    return Promise.all([
      deps.houseWallBuilder.loadDefaultGlb(),
      HousePieceGen.loadShingleGlb('assets/models/'),
    ]).then(() => {
      _applyBuildingGlbTints();
      return true;
    }).catch(error => {
      deps.debugLog('Structure asset readiness error: ' + (error?.message || error), 'warn');
      return false;
    });
  }

  // ── Town building detection ──────────────────────────────────────
  // Reads explicit building entries from the town layout (placed by map editor).
  function entranceLabel(transition, building) {
    if (transition?.roofAccess === true) return transition.label || 'Descend Ladder'; // Preserve rooftop route identity instead of renaming it to the regular front entrance.
    if (transition?.target !== 'building' && transition?.target !== 'interior') return transition?.label || '';
    const placed = building || (deps?.getTownZone?.()?.buildings || []).find(b => b.id === transition.buildingId || transition.id === 'bldg_entrance_' + b.id); // The placed building label is the Map Editor's name, independent of its house-piece template.
    const name = String(placed?.label || placed?.name || '').trim(); // Used by door prompts and auto-generated entrances.
    return name ? 'Enter ' + name : (transition.label || 'Enter');
  }

  function detectTownBuildings() {
    const buildings = deps.getTownZone()?.buildings || [];
    deps.debugLog('_detectTownBuildings: ' + buildings.length + ' placed buildings');
    return buildings;
  }

  // Loads a docs/assets/textures/*.png as a shared, tiling MeshLambertMaterial
  // for HousePieceGen.buildGroupFromPiece's tagged faces (BOARD_TAGS/STONE_TAGS/
  // 'canvas' — see HousePieceGen.js). Starts as a flat fallback color so meshes
  // render immediately; once the texture loads it replaces the color in place
  // on the same material object, so every mesh already built with it updates
  // automatically. tileSize is world units per texture repeat — HousePieceGen.js
  // reads it back off mat.userData.uvTileSize to scale each face's UVs so the
  // texture stretches proportionally to real face size instead of smearing a
  // whole image across every face regardless of size.
  //
  // fillColor, when given, recolors the PNG's visible pixels to that target
  // hex using the same adaptive luminance-preserving shade fill as portrait/
  // creature tinting (getShadeFillCanvas in portrait-utils.js, loaded before
  // this file) — the texture's own shading/grain is kept, just retinted,
  // instead of the raw PNG albedo showing through untouched.
  function loadHousePieceFaceTexture(path, fallbackColor, tileSize, fillColor) {
    const mat = new THREE.MeshLambertMaterial({ color: fallbackColor, side: THREE.DoubleSide });
    mat.userData.uvTileSize = tileSize;
    new THREE.TextureLoader().load(path, (tex) => {
      let finalTex = tex;
      const rgb = fillColor && parseHexColor(fillColor);
      if (rgb) {
        const canvas = getShadeFillCanvas(tex.image, path + '|' + fillColor, {
          mode: 'shadeFill', rgb: [rgb.r, rgb.g, rgb.b], options: getPortraitTintingConfig(),
        });
        finalTex = new THREE.CanvasTexture(canvas);
      }
      finalTex.wrapS = finalTex.wrapT = THREE.RepeatWrapping;
      mat.map = finalTex; mat.color.set(0xffffff); mat.needsUpdate = true;
    }, undefined, () => {});
    return mat;
  }

  // Spawns Highland house pieces for all placed town buildings.
  // Fetches each building's piece JSON in parallel with final shared structure
  // readiness. On the normal preload-success path the final GLBs are present
  // before the first geometry build, so the old placeholder->dispose->rebuild
  // cycle is skipped entirely. Failed preload keeps the previous fallback.
  let _townBuildingsGlbUpgradePending = false;
  // Each entry: { group, bldg, piece, wbOpts, wbGableOpts }
  let _townSpawnGeneration = 0; // Invalidates async piece loads when live reflection replaces the town scene.
  let _townDecorFurnitureGroups = []; // Meshes/groups from the town map's own decor+furniture arrays; disposed and rebuilt on every call, same as _townBuildingGroups.
  let _townDecorFurnitureGeneration = 0; // Cancels outdated authored bridge loads after a town-map refresh.

  // Mirrors spawnZoneDecorFurniture for the town map's own decor/furniture
  // arrays (map_hobunji_town's `decor`/`furniture`, authored via the Map
  // Editor's exterior Decor/Furniture palettes). Town has no zoneLayouts
  // entry of its own — it stays on getTownZone()/getTownScene() like
  // spawnTownBuildings — so this can't just call spawnZoneDecorFurniture(mapId).
  // Unlike the zone version, this always disposes and rebuilds (no "already
  // spawned" guard) so it's safe to call again after a live reflection.
  function spawnTownDecorFurniture() {
    const generation = ++_townDecorFurnitureGeneration; // Identifies the current town furniture render request.
    const townScene = deps.getTownScene();
    const townMap = deps.getTownZone();
    for (const mesh of _townDecorFurnitureGroups) {
      window.HobunjiWalkableElevation?.unregisterFurnitureRails?.(mesh); // Remove old indexed rails before the geometry is disposed.
      townScene?.remove(mesh);
      window.FestivalProps?.dispose?.(mesh);
      mesh.traverse(o => { if (o.geometry && !o.userData?.festivalSharedFoliage) o.geometry.dispose(); }); // Generated vase trees share cached foliage geometry across tables/festival rebuilds; only dispose their host furniture.
    }
    _townDecorFurnitureGroups = [];
    window.FurnitureTableSystem?.clearArea('town');
    // The town scene object is reused across layout rebuilds, so the cover
    // index keyed by scene identity must be retired once per rebuild or it
    // keeps phantom candidates for decor that no longer exists.
    window.NearbyVolumeCollision?.invalidate?.();
    if (!townScene || !townMap) return;
    // Dev Companion map-furniture overlay (js/dev-map-furniture.js) merges in
    // dev-placed/moved/removed pieces; the authored lists pass through otherwise.
    const merged = window.DevMapFurniture?.mergeTownLists?.(townMap) || null;
    const decorDefs = merged?.decor || townMap.decor || [];
    const furnitureDefs = merged?.furniture || townMap.furniture || [];
    if (!decorDefs.length && !furnitureDefs.length) return;
    if (typeof window.ProceduralFurniture === 'undefined') {
      deps.debugLog('ProceduralFurniture not loaded — skipping town decor/furniture', 'warn');
      return;
    }

    const applyPlacementTransform = (object, record, baseY) => {
      const uniform = record.postScale != null ? record.postScale : 1;
      object.position.x += record.postX || 0;
      object.position.y = baseY + (record.postY || 0);
      object.position.z += record.postZ || 0;
      object.rotation.y = (record.rotY || 0) * Math.PI / 180;
      object.scale.set(record.postSX ?? uniform, record.postSY ?? uniform, record.postSZ ?? uniform);
    };

    for (const d of decorDefs) {
      const result = deps.makeDecorativeFurnitureMesh(d.col, d.row, d.key, townScene, 'map_hobunji_town');
      if (!result) continue;
      // Walkable festival decks own their floor/rail collision precisely; their
      // aggregate cover circle (rail-height, oversized radius) must never block
      // movement or supply phantom support. Sight/projectile cover is retained.
      if (window.FurnitureTableSystem?.isFestivalDeckKey?.(d.key)) { // Deck keys are owned by FurnitureTableSystem; do not restate the list here.
        result.mesh.userData.townFestivalDeckId = 'festival-deck:town:' + (d.id || `${d.key}:${d.col},${d.row}`); // Independent of the base-map support scan; coordinate fallback keeps editor records without ids from sharing one deck id.
      }
      window.FestivalProps?.decorate(result.mesh, d);
      const y = deps.NORMAL_TOP + _tileVisualHeight(townMap, d.col, d.row);
      applyPlacementTransform(result.mesh, d, y);
      if (d.railingCollision === true) {
        result.mesh.userData.townAuthoredRailCollision = true; // Late authored upgrades repeat the same precise rail registration.
        window.FestivalProps?.onAuthoredFurnitureReady?.(result.mesh);
      }
      // Map Editor keeps the source wall contact in wallAttachment; normalOffset
      // moves the sign/banner BODY, while its authored support grows back to
      // that contact when the zone rebuilds after loading a save.
      if(d.wallAttachment && window.WallOrnamentPlacement?.loadAttachment){
        Promise.resolve(window.WallOrnamentPlacement.loadAttachment(d.key,
          deps.DECORATIVE_FURNITURE_DEFS?.[d.key] || {}))
          .then(meta=>{if(meta&&result.mesh.parent)
            window.WallOrnamentPlacement?.stretchWallSupport?.(
              result.mesh,meta,d.wallAttachment,d.key);})
          .catch(error=>deps.debugLog('Mounted wall support: '+String(error?.message||error),'warn'));
      }
      if (result.light) {
        result.light.position.x += d.postX || 0;
        result.light.position.y += y + (d.postY || 0);
        result.light.position.z += d.postZ || 0;
      }
      result.mesh.userData.mapEditorRef = { mapId: 'map_hobunji_town', kind: 'decor', id: d.id || null, key: d.key, col: d.col, row: d.row,
        postX: d.postX || 0, postY: d.postY || 0, postZ: d.postZ || 0, rotY: d.rotY || 0,
        postSX: d.postSX ?? d.postScale ?? 1, postSY: d.postSY ?? d.postScale ?? 1, postSZ: d.postSZ ?? d.postScale ?? 1 };
      result.mesh.userData.mapEditorAux = {
        light: result.light || null,
        lightOffset: result.light ? result.light.position.clone().sub(result.mesh.position) : null,
        sfxSource: result.sfxSource || null,
        sfxOffsetX: result.sfxSource ? result.sfxSource.x - result.mesh.position.x : 0,
        sfxOffsetZ: result.sfxSource ? result.sfxSource.z - result.mesh.position.z : 0,
      };
      window.FurnitureTableSystem?.registerPlacement('town', d, result.mesh, deps.DECORATIVE_FURNITURE_DEFS?.[d.key] || {});
      _townDecorFurnitureGroups.push(result.mesh);
    }
    for (const f of furnitureDefs) {
      if (f.authoredFurnitureKey) {
        // Static authored bridges are not processing stations or craftable furniture; load their exact authored geometry.
        const key = f.authoredFurnitureKey; // Maps this placement to docs/config/furniture-authored/<key>.json.
        if (!window.AuthoredFurniture?.load) {
          deps.debugLog('Town authored furniture runtime not loaded: ' + key, 'warn');
          continue;
        }
        window.AuthoredFurniture.load(key).then(data => {
          if (generation !== _townDecorFurnitureGeneration || townScene !== deps.getTownScene()) return;
          if (!data?.parts?.length) { deps.debugLog('Town authored furniture missing: ' + key, 'warn'); return; }
          const group = window.AuthoredFurniture.buildGroup(data, f.color || 0x96714b);
          if (f.tileSpanTiles != null) window.AuthoredFurniture.setTileSpan?.(group, f.tileSpanTiles);
          const y = deps.NORMAL_TOP + _tileVisualHeight(townMap, f.col, f.row);
          group.position.set(f.col + .5, y, f.row + .5);
          applyPlacementTransform(group, f, y);
          group.userData.mapEditorRef = { mapId: 'map_hobunji_town', kind: 'furniture', id: f.id || null,
            key: f.key || key, col: f.col, row: f.row, postX: f.postX || 0, postY: f.postY || 0,
            postZ: f.postZ || 0, rotY: f.rotY || 0, tileSpanTiles: f.tileSpanTiles || data.tileSpan?.totalTiles,
            authoredFurnitureKey: key };
          group.userData.townBridgeCrossing = !!f.bridgeCrossing; // Inspectable in the mobile Pixel Probe and dev furniture tools.
          deps.markOutline(group); deps.markFurnitureEdgeId(group);
          townScene.add(group);
          _townDecorFurnitureGroups.push(group);
          if (f.bridgeCrossing) window.HobunjiWalkableElevation?.registerFurnitureRails?.(group); // Final tile-span/yaw geometry supplies precise collision only once at spawn.
          window.HobunjiWalkableElevation?.refreshFurniture?.(); // Update the walkable bridge support after async authored geometry arrives.
          window.BuildingGrassSuppression?.refreshTown?.();
        }).catch(error => deps.debugLog('Town authored furniture ' + key + ': ' + String(error?.message || error), 'warn'));
        continue;
      }
      const def = deps.PROCESSING_FURNITURE_DEFS[f.key];
      if (!def) continue;
      const group = deps.buildFurnitureVisual(f.key, def.color || 0x888888);
      const y = deps.NORMAL_TOP + _tileVisualHeight(townMap, f.col, f.row);
      group.position.set(f.col + 0.5, y, f.row + 0.5);
      applyPlacementTransform(group, f, y);
      deps.markOutline(group);
      deps.markFurnitureEdgeId(group);
      group.userData.mapEditorRef = { mapId: 'map_hobunji_town', kind: 'furniture', id: f.id || null, key: f.key, col: f.col, row: f.row,
        postX: f.postX || 0, postY: f.postY || 0, postZ: f.postZ || 0, rotY: f.rotY || 0,
        postSX: f.postSX ?? f.postScale ?? 1, postSY: f.postSY ?? f.postScale ?? 1, postSZ: f.postSZ ?? f.postScale ?? 1 };
      townScene.add(group);
      window.FurnitureTableSystem?.registerPlacement('town',f,group,def); // Processing stations previously rendered without joining the exterior furniture registry.
      _townDecorFurnitureGroups.push(group);
      const sfxSource = window.Music?.registerFurnitureSfxSource('map_hobunji_town', f.col + 0.5 + (f.postX || 0), f.row + 0.5 + (f.postZ || 0), window.Music?.resolveFurnitureSfx(def));
      group.userData.mapEditorAux = { sfxSource: sfxSource || null, sfxOffsetX: sfxSource ? sfxSource.x - group.position.x : 0, sfxOffsetZ: sfxSource ? sfxSource.z - group.position.z : 0 };
    }
    window.BuildingGrassSuppression?.refreshTown?.(); // Registered furniture and locale roots now contribute their full clearing footprints.
    deps.debugLog(`spawnTownDecorFurniture: built ${decorDefs.length} decor + ${furnitureDefs.length} furniture props`);
  }

  // Root Y town decor/furniture is placed at before its postY offset.
  function townFurnitureBaseY(col, row) {
    return deps.NORMAL_TOP + _tileVisualHeight(deps.getTownZone(), col, row);
  }

  function spawnTownBuildings() {
    const townScene = deps.getTownScene();
    const townBuildingDefs = deps.getTownBuildingDefs();
    if (!townScene || !townBuildingDefs.length) return;
    if (typeof HousePieceGen === 'undefined') {
      deps.debugLog('HousePieceGen not loaded — skipping town buildings', 'warn');
      return;
    }
    const generation = ++_townSpawnGeneration;

    // Dispose previous groups
    for (const entry of deps.getTownBuildingGroups()) {
      townScene.remove(entry.group);
      entry.group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
    }
    deps.setTownBuildingGroups([]);

    const _wbDefaults = { unitMult: 0.4375, rockScale: 1.5,
                          preScale: [1, 1, 0.6],
                          brickJitter: { rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 } };

    // Preload tagged-face textures (shared across all buildings) — boards.png
    // for porch/stair/railing faces, carved_smooth.png for stone-tagged
    // (chimney) faces, canvas.png for canvas-tagged (tent) faces.
    const _boardsMat = loadHousePieceFaceTexture('assets/textures/boards.png', 0x8b6914, 1.2);
    const _stoneMat  = loadHousePieceFaceTexture('assets/textures/carved_smooth.png', 0x888888, 1.5, '#4d4d4d');
    const _canvasMat = loadHousePieceFaceTexture('assets/textures/canvas.png', 0xcbb489, 2);

    const pieceLoads = Promise.all(townBuildingDefs.map(bldg => { // Used alongside structure readiness so JSON/network work stays parallel.
      if (!bldg.pieceFile) return Promise.resolve({ bldg, piece: null });
      return fetch(bldg.pieceFile)
        .then(r => r.json())
        .then(piece => ({ bldg, piece }))
        .catch(e => { deps.debugLog('Piece load error (' + bldg.id + '): ' + e, 'warn'); return { bldg, piece: null }; });
    }));

    Promise.all([_ensureStructureAssets(), pieceLoads]).then(([structureReady, results]) => {
      if (generation !== _townSpawnGeneration) return;
      const townScene2 = deps.getTownScene();
      if (!townScene2) return;
      const townMap = deps.getTownZone();
      const TROWS_ENT = townMap?.rows || 50;
      const _entranceRingGeo = new THREE.RingGeometry(0.22, 0.36, 24);
      const _entranceMat = new THREE.MeshBasicMaterial({ color: 0x7c3008, transparent: true, opacity: 0.7, side: THREE.DoubleSide, depthWrite: false });

      const groups = deps.getTownBuildingGroups();
      for (const { bldg, piece } of results) {
        const wbOpts      = bldg.wbOpts      || _wbDefaults;
        const wbGableOpts = bldg.wbGableOpts || undefined;
        const elevationY = deps.NORMAL_TOP + _buildingVisualHeight(townMap, bldg);

        let g = new THREE.Group();
        if (piece) {
          g = HousePieceGen.buildGroupFromPiece(THREE, piece, bldg.gridX, bldg.gridZ, {
            shingleVariant: 'town',
            topCoat: window.BrickTopCoat?.kindFor('town'),
            wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: !structureReady,
            wbOpts, wbGableOpts, matBoards: _boardsMat, matStone: _stoneMat, matCanvas: _canvasMat,
            rotationDeg: bldg.rotationDeg || 0, elevationY,
          });
        }
        g.userData.mapEditorRef = { mapId: 'map_hobunji_town', kind: 'building', id: bldg.id, col: bldg.gridX, row: bldg.gridZ };
        townScene2.add(g);
        groups.push({ group: g, bldg, piece, wbOpts, wbGableOpts });

        // Entrance ring: single-source door geometry from js/building-door.js
        // (shared with the Map Editor's Building inspector, and with House
        // Piece Author for the door preview) — resolves the piece's
        // authored footprint.door point, or the old porch/south-edge
        // heuristic for pieces nobody has placed a door on yet.
        const rotDeg = bldg.rotationDeg || bldg.rotation || 0;
        const doorEnt = BuildingDoor.resolveDoorEntrance(piece);
        const hasBldgCells = !!doorEnt;
        let wBMinC, wBMaxC, wBMinR, wBMaxR, eCol, eRow;
        if (hasBldgCells) {
          const door = BuildingDoor.doorWorldFromBuilding(doorEnt, bldg.gridX, bldg.gridZ, rotDeg, TROWS_ENT - 1);
          eCol = door.col; eRow = door.row;
          wBMinC = door.bbox.minC; wBMaxC = door.bbox.maxC; wBMinR = door.bbox.minR; wBMaxR = door.bbox.maxR;
        } else {
          // Piece never loaded (fetch failure etc.) — fall back to the
          // building instance's own footprintW/footprintD hints so the
          // town still gets *a* door instead of erroring out.
          wBMinC = bldg.gridX; wBMaxC = bldg.gridX + (bldg.footprintW ?? 1) - 1;
          wBMinR = bldg.gridZ; wBMaxR = bldg.gridZ + (bldg.footprintD ?? 1) - 1;
          eCol = Math.floor((bldg.gridX * 2 + (bldg.footprintW ?? 1) + 1) / 2);
          eRow = Math.min(TROWS_ENT - 1, bldg.gridZ + (bldg.footprintD ?? 1));
        }
        const eid = 'bldg_entrance_' + bldg.id;
        const worldTownTransitions = deps.getWorldTownTransitions();
        // A linked transition can carry coordinates derived from an older
        // piece shape. Snap it to the freshly loaded authored door and move
        // its already-rendered marker too, eliminating both the dead doorway
        // and the detached live teleport without duplicating either one.
        const linkedEntry = worldTownTransitions.find(t =>
          t.target === 'building' && t.buildingId === bldg.id);
        if (linkedEntry && (linkedEntry.col !== eCol || linkedEntry.row !== eRow)) {
          const oldCol = linkedEntry.col;
          const oldRow = linkedEntry.row;
          linkedEntry.col = eCol;
          linkedEntry.row = eRow;
          const linkedRing = townScene2.children.find(o => o.userData?.transitionId === linkedEntry.id);
          if (linkedRing) {
            const entranceTile = deps.getTownGrid()?.[eRow]?.[eCol];
            linkedRing.position.set(eCol + 0.5, 0, eRow + 0.5);
            window.TransitionMarkers.drape(linkedRing, window.TransitionMarkers.townHeightAt(deps.tileSurfaceY(entranceTile?.type || deps.TileType.GRASS)));
          }
          deps.debugLog(`Building entrance ${bldg.id}: corrected (${oldCol},${oldRow}) -> (${eCol},${eRow})`);
        }
        if (linkedEntry) linkedEntry.label = entranceLabel(linkedEntry, bldg); // Refresh stale labels even if the authored door never moved.
        // Skip auto-entrance if workspace already defined a building transition within the rotated footprint
        const workspaceEntry = worldTownTransitions.find(t =>
          t.target === 'building' &&
          Number.isFinite(t.col) && Number.isFinite(t.row) &&
          t.col >= wBMinC && t.col <= wBMaxC &&
          t.row >= wBMinR && t.row <= wBMaxR);
        const doorEntry = worldTownTransitions.find(t => Number.isFinite(t.col) && Number.isFinite(t.row) && t.col === eCol && t.row === eRow); // Legacy maps may not have stored a buildingId on their entrance.
        const namedEntry = linkedEntry || workspaceEntry || doorEntry; // Bind a matched doorway to its placed building for future prompt refreshes.
        if (namedEntry && (namedEntry.target === 'building' || namedEntry.target === 'interior')) {
          namedEntry.buildingId = bldg.id;
          namedEntry.label = entranceLabel(namedEntry, bldg);
        }
        const hasAnyEntryAtDoor = !!doorEntry;
        if (!bldg.noEntrance && !workspaceEntry && !hasAnyEntryAtDoor && !worldTownTransitions.find(t => t.id === eid)) {
          worldTownTransitions.push({
            id: eid, area: 'town', col: eCol, row: eRow, buildingId: bldg.id,
            label: entranceLabel({ target: 'interior' }, bldg),
            target: 'interior',
            targetCol: Math.floor(deps.INTERIOR_COLS / 2), targetRow: deps.INTERIOR_ROWS - 2,
          });
          const ring = new THREE.Mesh(_entranceRingGeo, _entranceMat);
          window.EnvironmentSurfaceMicroPlateau?.bindGroundProjection(ring);
          ring.position.set(eCol + 0.5, 0, eRow + 0.5);
          window.TransitionMarkers.drape(ring, window.TransitionMarkers.townHeightAt(deps.tileSurfaceY(deps.TileType.GRASS)));
          townScene2.add(ring);
        }

        // Roof access reuses the same building-transition action as ordinary doors,
        // but its approach lives on an elevated authored deck, not the ground floor.
        const sourcePiece=piece?.currentPiece||piece; // Authored shell and balcony markers for this placed building.
        const roofCells=sourcePiece?.footprint?.cells||[]; // Structural shell cells establish the same full-footprint origin as HousePieceGen.
        const roofExt=sourcePiece?.footprint?.extensions||{}; // Exterior porch cells affect the building's rotated placement pivot.
        const allRoofCells=sourcePiece?.placementOrigin==='fullFootprint'
          ? roofCells.concat(roofExt.entryTunnels||[],roofExt.tallEntryTunnels||[],
            roofExt.chimneys||[],roofExt.porches||[],roofExt.porchStairs||[],roofExt.railings||[],
            (sourcePiece.balconies||[]).flatMap(entry=>entry.cells||[]))
          : roofCells; // Exactly mirror HousePieceGen's full-footprint/legacy anchor rule.
        if(allRoofCells.length){
          const minX=Math.min(...allRoofCells.map(c=>c.x)), minZ=Math.min(...allRoofCells.map(c=>c.y));
          const width=Math.max(...allRoofCells.map(c=>c.x))-minX+1;
          const depth=Math.max(...allRoofCells.map(c=>c.y))-minZ+1;
          for(const balcony of sourcePiece?.balconies||[]){
            const access=balcony.access, hatch=access?.openingTile; // Only explicitly linked interior ladders create roof entrances.
            if(access?.type!=='interiorFurniture'||!hatch||!access.mapId)continue;
            const local=BuildingDoor.rotateCell(hatch.x-minX,hatch.y-minZ,width,depth,rotDeg); // Same transform as porch deck supports.
            const col=bldg.gridX+local.x,row=bldg.gridZ+local.y;
            const roofId='bldg_roof_hatch_'+bldg.id+'_'+balcony.id;
            if(!worldTownTransitions.some(t=>t.id===roofId))worldTownTransitions.push({
              id:roofId,label:access.returnLabel||'Descend Ladder',col,row,area:'town',
              target:'building',targetMapId:access.mapId,targetSpotId:'', // enterBuilding, never the unrelated farm 'interior' scene.
              targetCol:access.interiorTile?.col??Math.floor(deps.INTERIOR_COLS/2),
              targetRow:access.interiorTile?.row??Math.floor(deps.INTERIOR_ROWS/2),
              buildingId:bldg.id,roofAccess:true,balconyId:balcony.id,
            });
            const roofY=elevationY+(balcony.heightMode==='wall'
              ? Number(sourcePiece.base?.groundY||0)+Number(sourcePiece.base?.height||1.4)
              : Number(balcony.height)||1.4); // Deck support height in the same world datum as the placed house.
            const ring=new THREE.Mesh(_entranceRingGeo,_entranceMat);
            ring.rotation.x=-Math.PI/2;
            ring.position.set(col+.5,roofY+.035,row+.5); // Unlike a door/porch marker, this must NOT project to ground.
            ring.userData.transitionId=roofId;
            ring.userData.roofAccess=true;
            townScene2.add(ring);
          }
        }
      }

      deps.debugLog('_spawnTownBuildings: built ' + groups.length + ' buildings from piece JSON'
        + (structureReady ? ' with final preloaded brick/shingle assets (no upgrade rebuild)' : ' with placeholder fallback'));

      // Only preserve the old upgrade pass if early/final readiness failed.
      // On the normal path rebuilding here would duplicate all wall/shingle
      // geometry for no visual benefit because the first build was already final.
      if (!structureReady && !_townBuildingsGlbUpgradePending) {
        _townBuildingsGlbUpgradePending = true;
        Promise.all([
          deps.houseWallBuilder.loadDefaultGlb(),
          HousePieceGen.loadShingleGlb('assets/models/'),
        ]).then(() => {
          _townBuildingsGlbUpgradePending = false;
          if (generation !== _townSpawnGeneration) return;
          _applyBuildingGlbTints();
          const townScene3 = deps.getTownScene();
          if (!townScene3) return;
          deps.debugLog('Town buildings: upgrading placeholder fallback to real bricks + shingle GLB');
          const prev = deps.getTownBuildingGroups().slice();
          const upgraded = [];
          deps.setTownBuildingGroups(upgraded);
          const townMap2 = deps.getTownZone();
          for (const { group, bldg, piece, wbOpts, wbGableOpts } of prev) {
            townScene3.remove(group);
            group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
            // A building whose piece never loaded still needs to stay in
            // the tracked group list (empty placeholder group) — dropping
            // it here previously meant isTownBuildingCollisionTile could
            // never bbox-fallback for it again for the rest of the session.
            if (!piece) { upgraded.push({ group: new THREE.Group(), bldg, piece: null, wbOpts, wbGableOpts }); continue; }
            const elevationY = deps.NORMAL_TOP + _buildingVisualHeight(townMap2, bldg);
            const g = HousePieceGen.buildGroupFromPiece(THREE, piece, bldg.gridX, bldg.gridZ, {
            shingleVariant: 'town',
              topCoat: window.BrickTopCoat?.kindFor('town'),
              wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: false,
              wbOpts, wbGableOpts, matBoards: _boardsMat, matStone: _stoneMat, matCanvas: _canvasMat,
              rotationDeg: bldg.rotationDeg || 0, elevationY,
            });
            g.userData.mapEditorRef = { mapId: 'map_hobunji_town', kind: 'building', id: bldg.id, col: bldg.gridX, row: bldg.gridZ };
            townScene3.add(g);
            upgraded.push({ group: g, bldg, piece, wbOpts, wbGableOpts });
          }
        }).catch(e => {
          _townBuildingsGlbUpgradePending = false;
          deps.debugLog('Town building GLB error: ' + e, 'warn');
        });
      }
    });
  }

  // Mirrors spawnTownBuildings for an exterior zone map (Northern Cliffs,
  // its plateau-tier sub-maps, etc.) — buildings placed there get the same
  // piece-JSON geometry, lifted to their anchor tile's discrete plateau tier
  // plus the same subtle visual-height sample used by terrain. Buildings stay
  // rigid/level: only the whole group's Y origin moves.
  const _zoneSpawnGeneration = new Map(); // Per-zone invalidation for async live-reflection rebuilds.
  function spawnZoneBuildings(mapId) {
    const zoneData = deps.zoneLayouts.get(mapId);
    const buildingDefs = zoneData?.buildings || [];
    if (!buildingDefs.length) return;
    if (typeof HousePieceGen === 'undefined') {
      deps.debugLog('HousePieceGen not loaded — skipping zone buildings', 'warn');
      return;
    }
    if (deps.zoneBuildingGroups.has(mapId)) return; // already spawned for this zone scene
    const generation = (_zoneSpawnGeneration.get(mapId) || 0) + 1;
    _zoneSpawnGeneration.set(mapId, generation);

    const groups = [];
    deps.zoneBuildingGroups.set(mapId, groups);

    const _wbDefaults = { unitMult: 0.4375, rockScale: 1.5,
                          preScale: [1, 1, 0.6],
                          brickJitter: { rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 } };
    const _boardsMat = loadHousePieceFaceTexture('assets/textures/boards.png', 0x8b6914, 1.2);
    const _stoneMat  = loadHousePieceFaceTexture('assets/textures/carved_smooth.png', 0x888888, 1.5, '#4d4d4d');
    const _canvasMat = loadHousePieceFaceTexture('assets/textures/canvas.png', 0xcbb489, 2);

    const pieceLoads = Promise.all(buildingDefs.map(bldg => { // Used alongside structure readiness so zone piece fetches remain parallel.
      if (!bldg.pieceFile) return Promise.resolve({ bldg, piece: null });
      return fetch(bldg.pieceFile)
        .then(r => r.json())
        .then(piece => ({ bldg, piece }))
        .catch(e => { deps.debugLog('Zone piece load error (' + bldg.id + '): ' + e, 'warn'); return { bldg, piece: null }; });
    }));

    Promise.all([_ensureStructureAssets(), pieceLoads]).then(([structureReady, results]) => {
      if (_zoneSpawnGeneration.get(mapId) !== generation) return;
      const scene = deps.zoneScenes.get(mapId)?.scene;
      if (!scene) return;

      for (const { bldg, piece } of results) {
        const wbOpts      = bldg.wbOpts      || _wbDefaults;
        const wbGableOpts = bldg.wbGableOpts || undefined;
        const elevationY  = deps.NORMAL_TOP + (bldg.elevTier || 0) * deps.PLATEAU_UNIT + _buildingVisualHeight(zoneData, bldg);

        let g = new THREE.Group();
        if (piece) {
          g = HousePieceGen.buildGroupFromPiece(THREE, piece, bldg.gridX, bldg.gridZ, {
            shingleVariant: 'town',
            topCoat: window.BrickTopCoat?.kindFor(mapId),
            wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: !structureReady,
            wbOpts, wbGableOpts, matBoards: _boardsMat, matStone: _stoneMat, matCanvas: _canvasMat,
            rotationDeg: bldg.rotationDeg || 0, elevationY,
          });
        }
        g.userData.mapEditorRef = { mapId, kind: 'building', id: bldg.id, col: bldg.gridX, row: bldg.gridZ };
        scene.add(g);
        groups.push({ group: g, bldg, piece, wbOpts, wbGableOpts });
      }

      deps.debugLog(`_spawnZoneBuildings(${mapId}): built ${groups.length} buildings from piece JSON`
        + (structureReady ? ' with final preloaded brick/shingle assets (no upgrade rebuild)' : ' with placeholder fallback'));

      if (!structureReady && !deps.zoneBuildingsGlbUpgradePending.has(mapId)) {
        deps.zoneBuildingsGlbUpgradePending.add(mapId);
        Promise.all([
          deps.houseWallBuilder.loadDefaultGlb(),
          HousePieceGen.loadShingleGlb('assets/models/'),
        ]).then(() => {
          deps.zoneBuildingsGlbUpgradePending.delete(mapId);
          if (_zoneSpawnGeneration.get(mapId) !== generation) return;
          _applyBuildingGlbTints();
          const scene2 = deps.zoneScenes.get(mapId)?.scene;
          if (!scene2) return;
          deps.debugLog(`Zone buildings (${mapId}): upgrading placeholder fallback to real bricks + shingle GLB`);
          const prev = groups.slice();
          groups.length = 0;
          for (const { group, bldg, piece, wbOpts, wbGableOpts } of prev) {
            scene2.remove(group);
            group.traverse(o => { if (o.geometry) o.geometry.dispose(); });
            // See spawnTownBuildings' matching upgrade loop: keep a
            // never-loaded building's entry (empty placeholder group)
            // instead of dropping it, so its collision bbox fallback
            // keeps working for the rest of the session.
            if (!piece) { groups.push({ group: new THREE.Group(), bldg, piece: null, wbOpts, wbGableOpts }); continue; }
            const elevationY = deps.NORMAL_TOP + (bldg.elevTier || 0) * deps.PLATEAU_UNIT + _buildingVisualHeight(zoneData, bldg);
            const g = HousePieceGen.buildGroupFromPiece(THREE, piece, bldg.gridX, bldg.gridZ, {
            shingleVariant: 'town',
              topCoat: window.BrickTopCoat?.kindFor(mapId),
              wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: false,
              wbOpts, wbGableOpts, matBoards: _boardsMat, matStone: _stoneMat, matCanvas: _canvasMat,
              rotationDeg: bldg.rotationDeg || 0, elevationY,
            });
            g.userData.mapEditorRef = { mapId, kind: 'building', id: bldg.id, col: bldg.gridX, row: bldg.gridZ };
            scene2.add(g);
            groups.push({ group: g, bldg, piece, wbOpts, wbGableOpts });
          }
        }).catch(e => {
          deps.zoneBuildingsGlbUpgradePending.delete(mapId);
          deps.debugLog('Zone building GLB error: ' + e, 'warn');
        });
      }
    });
  }

  function spawnZoneDecorFurniture(mapId) {
    const zoneData = deps.zoneLayouts.get(mapId);
    const decorDefs = zoneData?.decor || [];
    const furnitureDefs = zoneData?.furniture || [];
    if (!decorDefs.length && !furnitureDefs.length) return;
    if (typeof window.ProceduralFurniture === 'undefined') {
      deps.debugLog('ProceduralFurniture not loaded — skipping zone decor/furniture', 'warn');
      return;
    }
    if (deps.zoneDecorFurnitureGroups.has(mapId)) return; // already spawned for this zone scene
    const scene = deps.zoneScenes.get(mapId)?.scene;
    if (!scene) return;

    const meshes = [];
    deps.zoneDecorFurnitureGroups.set(mapId, meshes);

    const applyPlacementTransform = (object, record, baseY) => {
      const uniform = record.postScale != null ? record.postScale : 1;
      object.position.x += record.postX || 0;
      object.position.y = baseY + (record.postY || 0);
      object.position.z += record.postZ || 0;
      object.rotation.y = (record.rotY || 0) * Math.PI / 180;
      object.scale.set(record.postSX ?? uniform, record.postSY ?? uniform, record.postSZ ?? uniform);
    };

    for (const d of decorDefs) {
      const result = deps.makeDecorativeFurnitureMesh(d.col, d.row, d.key, scene, mapId);
      if (!result) continue;
      const y = deps.NORMAL_TOP + (d.elevTier || 0) * deps.PLATEAU_UNIT;
      applyPlacementTransform(result.mesh, d, y);
      // Map Editor keeps the source wall contact in wallAttachment; normalOffset
      // moves the sign/banner BODY, while its authored support grows back to
      // that contact when the zone rebuilds after loading a save.
      if(d.wallAttachment && window.WallOrnamentPlacement?.loadAttachment){
        Promise.resolve(window.WallOrnamentPlacement.loadAttachment(d.key,
          deps.DECORATIVE_FURNITURE_DEFS?.[d.key] || {}))
          .then(meta=>{if(meta&&result.mesh.parent)
            window.WallOrnamentPlacement?.stretchWallSupport?.(
              result.mesh,meta,d.wallAttachment,d.key);})
          .catch(error=>deps.debugLog('Mounted wall support: '+String(error?.message||error),'warn'));
      }
      if (result.light) {
        result.light.position.x += d.postX || 0;
        result.light.position.y += y + (d.postY || 0);
        result.light.position.z += d.postZ || 0;
      }
      window.FurnitureTableSystem?.registerPlacement(mapId, d, result.mesh, deps.DECORATIVE_FURNITURE_DEFS?.[d.key] || {});
      result.mesh.userData.mapEditorRef = { mapId, kind: 'decor', id: d.id || null, key: d.key, col: d.col, row: d.row,
        postX: d.postX || 0, postY: d.postY || 0, postZ: d.postZ || 0, rotY: d.rotY || 0,
        postSX: d.postSX ?? d.postScale ?? 1, postSY: d.postSY ?? d.postScale ?? 1, postSZ: d.postSZ ?? d.postScale ?? 1 };
      result.mesh.userData.mapEditorAux = {
        light: result.light || null,
        lightOffset: result.light ? result.light.position.clone().sub(result.mesh.position) : null,
        sfxSource: result.sfxSource || null,
        sfxOffsetX: result.sfxSource ? result.sfxSource.x - result.mesh.position.x : 0,
        sfxOffsetZ: result.sfxSource ? result.sfxSource.z - result.mesh.position.z : 0,
      };
      meshes.push(result.mesh);
      if (d.key === 'artifactPedestal' && Number.isInteger(d.artifactDisplaySlot)) window.ArtifactCollection?.attachDisplay?.(result.mesh, d.artifactDisplaySlot);
    }
    for (const f of furnitureDefs) {
      const def = deps.PROCESSING_FURNITURE_DEFS[f.key];
      if (!def) continue;
      const group = deps.buildFurnitureVisual(f.key, def.color || 0x888888);
      const y = deps.NORMAL_TOP + (f.elevTier || 0) * deps.PLATEAU_UNIT;
      group.position.set(f.col + 0.5, y, f.row + 0.5);
      applyPlacementTransform(group, f, y);
      deps.markOutline(group);
      deps.markFurnitureEdgeId(group);
      group.userData.mapEditorRef = { mapId, kind: 'furniture', id: f.id || null, key: f.key, col: f.col, row: f.row,
        postX: f.postX || 0, postY: f.postY || 0, postZ: f.postZ || 0, rotY: f.rotY || 0,
        postSX: f.postSX ?? f.postScale ?? 1, postSY: f.postSY ?? f.postScale ?? 1, postSZ: f.postSZ ?? f.postScale ?? 1 };
      scene.add(group);
      window.FurnitureTableSystem?.registerPlacement(mapId,f,group,def); // Same footprint/height authority as ordinary decorative furniture.
      meshes.push(group);
      const sfxSource = window.Music?.registerFurnitureSfxSource(mapId, f.col + 0.5 + (f.postX || 0), f.row + 0.5 + (f.postZ || 0), window.Music?.resolveFurnitureSfx(def));
      group.userData.mapEditorAux = { sfxSource: sfxSource || null, sfxOffsetX: sfxSource ? sfxSource.x - group.position.x : 0, sfxOffsetZ: sfxSource ? sfxSource.z - group.position.z : 0 };
    }
    window.BuildingGrassSuppression?.refreshArea?.(mapId, scene, zoneData);
    deps.debugLog(`_spawnZoneDecorFurniture(${mapId}): built ${decorDefs.length} decor + ${furnitureDefs.length} furniture props`);
  }

  // A rooftop hatch (roofAccess) also enters its building, so the remembered
  // doorway can be a spot on the roof. Walking out of a ground door from there
  // would put the player inside the shell; return the building's front door instead.
  function groundDoorReturn(mapId, x, y, tile) {
    const spots = deps?.getWorldTownTransitions?.() || [];
    const col = Math.floor(x / tile), row = Math.floor(y / tile); // Remembered return point, also checked for older saves.
    if (!spots.some(t => t.roofAccess && t.targetMapId === mapId && t.col === col && t.row === row)) return null;
    const door = spots.find(t => !t.roofAccess && t.targetMapId === mapId && t.area === 'town');
    return door ? { x: (door.col + 0.5) * tile, y: (door.row + 0.5) * tile, angle: -Math.PI / 2 } : null; // Exit flips this to face away from the door.
  }

  window.TownZoneBuildings = {
    groundDoorReturn,
    grassContext: () => deps, // Late-loaded grass suppression can recover the already-initialized scene/map adapters.
    init,
    detectTownBuildings,
    entranceLabel,
    loadHousePieceFaceTexture,
    spawnTownBuildings,
    spawnTownDecorFurniture,
    townFurnitureBaseY,
    spawnZoneBuildings,
    spawnZoneDecorFurniture,
  };
})();
