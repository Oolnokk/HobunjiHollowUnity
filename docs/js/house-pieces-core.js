(() => {
  'use strict';

  // Modular player house: a growing cluster of live-generated Highland
  // rectangles (HousePieceGen.buildGroup — the exact same generator/renderer
  // already used for barns, js/farm-buildings.js) — replacing the old
  // singular Highland House GLB.
  //
  // The farm always starts with a free 4x3 main room plus a 3x3 annex
  // touching it (see seedStarter), both built immediately, no foundation
  // step. Additional pieces are bought as deeds from the Carpenter (see
  // HOUSE_PIECE_CATALOG in game.js), placed touching the existing cluster,
  // then built via an in-world interact-to-build step — the same
  // foundation->built staging farm-buildings.js uses for barns, which this
  // module closely mirrors.
  //
  // Unlike barns, every house piece is rendered together as one pass
  // (_rebuildAllStructureMeshes) rather than independently: touching pieces
  // vote on a shared roof ridge axis and same-axis full-edge neighbors
  // visually penetrate one tile into each other, exactly like the reference
  // hobunji_modular_farmhouse_join_demo's roofAxisDecision/
  // sameDirectionExtensions — so a cluster's gables actually point at each
  // other and read as one continuous roof instead of independent boxes.
  // Entrances and chimneys are "architectural features" (ported from that
  // same reference demo's manual entrance/chimney system) — each built
  // piece carries its own entry.features list, and the player places/
  // removes them directly in the House Layout editor by tapping an exposed
  // exterior tile. A removed or wall-swallowed manual feature is recovered
  // into a small architectural-fixture inventory rather than deleted
  // outright, and consumed first the next time that type is placed. If a
  // house has zero VALID manual entrances, exactly one gets auto-derived
  // (south-biased with a same-side-blocked fallback) so the house is never
  // unenterable — placing any manual entrance makes that auto one disappear.
  // See _refreshArchitecturalFeatures/placeFeature/removeFeatureAt below.
  //
  // Each built piece keeps its complete 2x interior floor footprint. The
  // farmhouse planner offsets only indoor origins to create one-cell gaps
  // between connected rooms; the exterior remains physically joined.
  // Single floorless exit markers and generated join corridors use the same
  // authored wooden doors as other building interiors.
  //
  // Interior furniture records the room piece and piece-local cell offset,
  // so moving or rotating a room carries its contents with it. demolish()
  // still locates furniture in that piece's doubled interior block and hands
  // it to deps.recoverFurnitureInInteriorRect(), which refunds it to farm
  // storage rather than deleting it.
  //
  // Pieces are always placed unrotated (rotationDeg 0) in this pass — no
  // in-world rotate-before-place control — keeping canPlaceAt/footprint math
  // simple. Nothing here stops a future pass from adding it.
  let deps = null;
  let blockedTileTypes;
  function init(injectedDeps) {
    deps = injectedDeps;
    blockedTileTypes = new Set([
      deps.TileType.TRENCH, deps.TileType.TILLED, deps.TileType.RAISED, deps.TileType.PADDY,
      deps.TileType.RIVER, deps.TileType.STREAM, deps.TileType.WATERFALL, deps.TileType.RAMP,
    ]);
    // The shingle GLB is a shared singleton (see game.js's own early
    // kickoff) that may still be loading the first time any piece builds —
    // HousePieceGen falls back to tube-mesh roofs until then. Rebuild once
    // it's actually ready so roofs don't stay stuck on the fallback.
    if (typeof HousePieceGen !== 'undefined' && !HousePieceGen.shingleReady()) {
      HousePieceGen.loadShingleGlb('assets/models/').then(() => {
        if (deps.getHousePieces().some(p => p.stage === 'built')) _rebuildAllStructureMeshes();
      }).catch(() => {});
    }
  }

  // Cabins occupy integral farm cells; the authored mesh and indoor room
  // use twice the exterior dimensions on each horizontal axis.
  const CABIN_SIZE = Object.freeze({ w: 3, h: 2 }); // 6×4 authored room, compressed to 3×2 farm cells: the door has the middle one to itself.
  const OLD_CABIN_W = 2; // Cabins placed before that. widenOldCabins() brings them up to size where there is room.
  const isCabin = entry => !!entry?.homeId;
  const isCabinStarter = entry => isCabin(entry) && entry.id === 'cabin:' + entry.homeId;
  const homeRooms = homeId => deps.getHousePieces().filter(entry => entry.homeId === homeId);
  // Compatibility guards when a room transaction adapter has not loaded.
  const cabinHasChimney = homeId => homeRooms(homeId).some(room => room.features?.some(f => f.type === 'chimney'));
  const cabinHasWindow = homeId => !!window.HouseWindowLinkage?.hasWindowForHome?.(homeId); // Legacy adapter fallback.
  // The role/grant and room namespace must both authorize construction, even for direct world-object interaction.
  function canEditRoom(entry) {
    return !!entry && deps.hasFarmPermission('alterFarm') && (window.FarmAccess?.ownsHome
      ? window.FarmAccess.ownsHome(entry.homeId || null) : !isCabin(entry));
  }
  function deedDimensions(def, homeId) {
    return homeId ? { w: Math.ceil(def.w / 2), h: Math.ceil(def.h / 2), authoredW: def.w, authoredH: def.h }
      : { w: def.w, h: def.h };
  }
  // Weeds cover most of an untended farm. Like barns and farmhouse rooms, a
  // cabin may be built over them; every other obstruction still refuses it.
  // Rain puddles don't count: channels and streams are their own tile types.
  function cabinGround(tile) {
    return !!tile && [deps.TileType.GRASS, deps.TileType.PATH, deps.TileType.WEEDS].includes(tile.type);
  }
  // Weeds under a committed cabin are cut as part of the same layout save.
  // Returns the undo for a rejected edit.
  function cutCabinWeeds(rects) {
    const grid = deps.getGrid(), cut = [];
    for (const { col, row, w, h } of rects) for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) {
      const tile = grid[r]?.[c];
      if (!tile || tile.type !== deps.TileType.WEEDS) continue;
      cut.push({ tile, c, r });
      tile.type = deps.TileType.GRASS;
      deps.markTileDirty(c, r);
    }
    return () => cut.splice(0).forEach(({ tile, c, r }) => { tile.type = deps.TileType.WEEDS; deps.markTileDirty(c, r); });
  }
  function cabinRoomGroundClear(col, row, w, h) {
    if (![col, row, w, h].every(Number.isInteger) || !_footprintClearOfHazardsAndBarns(col, row, w, h)) return false;
    const grid = deps.getGrid();
    for (let r = row; r < row + h; r++) for (let c = col; c < col + w; c++) {
      if (!cabinGround(grid[r]?.[c])) return false;
    }
    return true;
  }
  function canPlaceCabinRoom(homeId, candidate) {
    const starter = cabinForHome(homeId); // A grant alone must not create a new or foreign residence.
    if (!starter || starter.stage !== 'built' || !cabinRoomGroundClear(candidate.col, candidate.row, candidate.w, candidate.h)) return false;
    const rooms = homeRooms(homeId);
    if (!rooms.some(b => b.stage === 'built' && rectsAdjacent(candidate.col, candidate.row, candidate.w, candidate.h, b.col, b.row, b.w, b.h))) return false;
    return window.FarmhouseRoomPlanner.cabinLayoutFits([...rooms, candidate]);
  }
  function cabinClusterValid(rooms, homeId) {
    const starter = rooms.find(isCabinStarter); // All rooms (including foundations) must stay attached, and built rooms must be walkable without a foundation.
    if (!starter || starter.homeId !== homeId || !window.FarmhouseRoomPlanner.cabinLayoutFits(rooms)) return false;
    const built = rooms.filter(room => room.stage === 'built');
    return _connectedRoomIds(rooms, starter.id).size === rooms.length
      && _connectedRoomIds(built, starter.id).size === built.length
      && rooms.filter(room => room.stage === 'foundation').every(room => built.some(other =>
        rectsAdjacent(room.col, room.row, room.w, room.h, other.col, other.row, other.w, other.h)));
  }
  function canRearrangeCabinRoom(entry, candidate) {
    if (!isCabin(entry) || isCabinStarter(entry) || !canEditRoom(entry) || deps.canChangeCabinGeometry?.() === false) return false;
    const rooms = homeRooms(entry.homeId).map(room => room.id === entry.id ? candidate : room);
    if (!cabinClusterValid(rooms, entry.homeId)) return false;
    _unregisterFootprint(entry); // A dragged room may overlap its own previous footprint.
    try { return cabinRoomGroundClear(candidate.col, candidate.row, candidate.w, candidate.h); }
    finally { _registerFootprint(entry); }
  }

  // Capture existing exposed manual fixtures across every household. Cabin
  // edits may neither swallow another household's chimney nor trigger the
  // farmhouse's automatic fixture recovery between a tentative edit and save.
  function captureExteriorFixtures() {
    return deps.getHousePieces().filter(p => p.stage === 'built').flatMap(piece =>
      (piece.features || []).filter(f => !f.autoGenerated
        && !_tileOccupiedByAnyPiece(_featureExteriorTile(piece,f).col,_featureExteriorTile(piece,f).row))
        .map(f => ({piece,id:f.id})));
  }
  function exteriorFixturesStillExposed(fixtures) {
    return fixtures.every(({piece,id}) => {
      const f = piece.features?.find(feature => feature.id === id);
      if (!f || !deps.getHousePieces().includes(piece)) return false;
      const tile = _featureGlobalTile(piece,f);
      return _exposedSidesAt(tile.col,tile.row).includes(f.side);
    });
  }
  function beginRoomFurnishingEdit(entry, removing, rotating) {
    if (deps.beginCabinRoomEdit) return deps.beginCabinRoomEdit(entry,removing,rotating);
    if (cabinHasWindow(entry.homeId)) return {ok:false,message:'Remove mounted cabin windows before editing.'};
    if (deps.hasMountedCabinDecor?.(entry.homeId)) return {ok:false,message:'Remove mounted cabin decorations before editing.'};
    if (cabinHasChimney(entry.homeId)) return {ok:false,message:'Cabin chimneys could not be checked before editing.'};
    return {ok:false,message:'Cabin furnishings could not be checked.'}; // Fail closed rather than moving a bed with an unavailable adapter.
  }
  function stageCabinRoomEdit(entry, fixtures, furnishing) {
    if (!exteriorFixturesStillExposed(fixtures)) return {ok:false,message:'That position would cover an existing entrance or chimney.'};
    const planner = window.FarmhouseRoomPlanner;
    const priorWalls = new Set(planner.debug().segments.filter(segment=>!segment.builtIn).map(segment=>segment.id)); // A successful remodel cannot silently make an existing authored wall disappear.
    const savedWalls = new Set(planner.serialize().walls.map(wall=>wall.id));
    const layout = computeInteriorLayout(); // Resolve the new indoor origins before staging both window cuts and generic mounts.
    const nextWalls = new Set(layout.partitions.filter(segment=>!segment.builtIn).map(segment=>segment.id));
    if ([...priorWalls].some(id=>savedWalls.has(id)&&!nextWalls.has(id))) return {ok:false,message:'That edit would obstruct an existing interior partition.'};
    if (!window.FarmhouseRoomPlanner.cabinRoomsConnected(entry.homeId)) return {ok:false,message:'The edit would disconnect an indoor passage.'};
    return furnishing?.stage?.(layout) || {ok:true};
  }
  function rotateCabinFeatures(entry, previous) {
    const room = window.FarmhouseRoomPlanner.roomRect(entry.id);
    const sides = {north:'east',east:'south',south:'west',west:'north'};
    return previous.features.map(f => {
      const next = {...f,lx:previous.h-1-f.ly,ly:f.lx,side:sides[f.side]};
      if (f.type === 'chimney' && room) {
        // Preserve the exact two-cell hearth even when rounding a compact
        // cell's center of an odd-sized authored room would drift one tile.
        const before = cabinHearthAlong(previous,f,room);
        const reverse = f.side === 'east' || f.side === 'west';
        const target = reverse ? room.h-before : before;
        const base = cabinHearthAlong(entry,{...next,interiorShift:0},{w:room.h,h:room.w});
        next.interiorShift = (target-base) * (next.side === 'north' || next.side === 'east' ? 1 : -1);
      }
      return next;
    });
  }

  // One transaction for cabin translations and quarter-turns. Never run furniture recovery
  // on tentative geometry: a rejected edit must not dispose of or transfer furniture.
  function rearrangeCabinRoom(entry, next, rotate) {
    if (!canRearrangeCabinRoom(entry, { ...entry, ...next })) return { ok: false, message: 'Choose clear ground outside, keeping every cabin room and its entrance connected.' };
    const old = { col: entry.col, row: entry.row, w: entry.w, h: entry.h, authoredW: entry.authoredW, authoredH: entry.authoredH, features:entry.features || [] };
    const planner = window.FarmhouseRoomPlanner;
    const built = entry.stage === 'built';
    const furnishing = built ? beginRoomFurnishingEdit(entry, false, rotate) : null; // Snapshot the affected household only.
    if (built && !furnishing?.ok) return furnishing || { ok: false, message: 'Cabin furniture could not be checked.' };
    const partitions = built ? planner.serialize() : null;
    const fixtures = built ? captureExteriorFixtures() : []; // Protect neighboring fixtures too.
    const rebuild = () => {
      if (built) _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
      else { _disposeMesh(entry._mesh); entry._mesh = _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h); }
    };
    let error = '', restoreWeeds = null;
    try {
      _unregisterFootprint(entry);
      Object.assign(entry, next);
      restoreWeeds = cutCabinWeeds([entry]);
      if (built && rotate) entry.features = rotateCabinFeatures(entry,old);
      if (built) deps.transformFurnitureWithHousePiece?.(entry.id, old, next, rotate);
      _registerFootprint(entry);
      const staged = built ? stageCabinRoomEdit(entry,fixtures,furnishing) : {ok:true};
      if (!staged.ok) error = staged.message;
      else {
        rebuild();
        if (built && (!planner.cabinRoomsConnected(entry.homeId) || furnishing?.validate?.() === false)) error = 'Wait for affected residents to leave and move any obstructing furniture or hearth before changing this room.';
        else if (deps.saveFarmLayout() === false) error = 'Could not save the cabin edit.';
      }
    } catch (e) { error = 'Cabin edit failed: ' + (e?.message || e); }
    if (error) {
      restoreWeeds?.();
      _unregisterFootprint(entry);
      Object.assign(entry, old);
      furnishing?.restore?.();
      if (partitions) planner.restore(partitions);
      _registerFootprint(entry);
      rebuild();
      return { ok: false, message: error + ' Original room restored.' };
    }
    furnishing?.commit?.();
    return { ok: true, message: (rotate ? 'Rotated ' : 'Moved ') + label(entry) + '.' };
  }

  function removeCabinRoom(entry) {
    if (isCabinStarter(entry)) return { ok: false, message: 'The starter cabin cannot be demolished.' };
    if (entry.stage === 'built' && entry.features?.some(f=>f.type==='chimney')) return {ok:false,message:'Remove this room’s chimney before demolishing it.'};
    if (deps.canChangeCabinGeometry?.() === false) return { ok: false, message: 'Step outside before removing a cabin room.' };
    if (!cabinClusterValid(homeRooms(entry.homeId).filter(room => room !== entry), entry.homeId))
      return { ok: false, message: 'Removing this room would disconnect another room.' };
    const planner = window.FarmhouseRoomPlanner, built = entry.stage === 'built';
    const furnishing = built ? beginRoomFurnishingEdit(entry, true, false) : null;
    if (built && !furnishing?.ok) return furnishing || { ok: false, message: 'Cabin furniture could not be checked.' };
    const partitions = built ? planner.serialize() : null;
    const fixtures = built ? captureExteriorFixtures() : []; // Refusing demolition of a furnished room avoids implicit recovery.
    const pieces = deps.getHousePieces(), index = pieces.indexOf(entry);
    const deed = !built && deps.getPieceCatalog()[entry.pieceKey]?.deedItem; // Cancelled foundations refund the original deed, not a new room.
    if (!built && !deed) return { ok: false, message: 'Original deed is unavailable.' };
    const previousCount = deed ? deps.inventory[deed] || 0 : 0;
    if (deed) {
      deps.inventory[deed] = previousCount + 1;
      deps.clampInventoryStack(deed);
      if (deps.inventory[deed] !== previousCount + 1) {
        deps.inventory[deed] = previousCount;
        return { ok: false, message: 'Make room in your bag for the returned deed.' };
      }
    }
    const rebuild = () => { if (built) _rebuildAllStructureMeshes({ skipFurnitureRecovery: true }); };
    const restore = () => {
      pieces.splice(index, 0, entry);
      if (deed) deps.inventory[deed] = previousCount;
      furnishing?.restore?.();
      if (partitions) planner.restore(partitions);
      _registerFootprint(entry);
      if (!built) entry._mesh = _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h);
      rebuild();
    };
    let layoutSaved = false, error = '';
    try {
      _unregisterFootprint(entry); _disposeMesh(entry._mesh); entry._mesh = null;
      pieces.splice(index, 1);
      planner.onPieceRemoved(entry.id);
      const staged = built ? stageCabinRoomEdit(entry,fixtures,furnishing) : {ok:true};
      if (!staged.ok) error = staged.message;
      else {
        rebuild();
        if (built && (!planner.cabinRoomsConnected(entry.homeId) || furnishing?.validate?.() === false)) error = 'The remaining cabin needs clear passages, furnishings, hearths and safe resident positions.';
        else {
          layoutSaved = deps.saveFarmLayout({ removeCabinRoomId: entry.id }) !== false;
          if (!layoutSaved) error = 'Could not save removal.';
          else if (deed && deps.saveMemberWorldData() === false) error = 'Could not save the returned deed.';
        }
      }
    } catch (e) { error = 'Cabin removal failed: ' + (e?.message || e); }
    if (error) {
      restore();
      if (layoutSaved && deps.saveFarmLayout() === false) {
        // The saved layout still lacks the foundation. Align live state with that layout and keep the refund pending.
        _unregisterFootprint(entry); _disposeMesh(entry._mesh); entry._mesh = null;
        pieces.splice(index, 1); if (deed) deps.inventory[deed] = previousCount + 1;
        deps.debugLog?.('Cabin foundation removal compensation failed. Save again before switching characters.', 'error');
        return { ok: false, message: 'Removal was saved but the deed refund needs another save before switching characters.' };
      }
      return { ok: false, message: error + ' Original room restored.' };
    }
    furnishing?.commit?.();
    return { ok: true, message: built ? 'Empty cabin room demolished.' : 'Foundation cancelled; deed returned.' };
  }

  const farmhousePieces = () => deps.getHousePieces().filter(entry => !isCabin(entry));
  function cabinForHome(homeId) {
    return homeId ? deps?.getHousePieces?.().find(entry => entry.homeId === homeId && isCabinStarter(entry)) || null : null;
  }
  function cabinDoor(entry) {
    return { id: 'cabin_entry:' + entry.homeId, type: 'entrance', lx: 1, ly: 1, side: 'south', edgeSlot: 1, invalid: false };
  }
  function cabinApproachClear(size, col, row) { // The tile in front of the door, for a cabin of this size standing there.
    const approach = deps.getGrid()[row + size.h]?.[col + 1];
    return cabinGround(approach) && !approach.crop && _footprintClearOfHazardsAndBarns(col + 1, row + size.h, 1, 1);
  }
  function canPlaceCabinAt(col, row) {
    if (![col, row].every(Number.isInteger)) return false;
    if (!_footprintClearOfHazardsAndBarns(col, row, CABIN_SIZE.w, CABIN_SIZE.h)) return false;
    // The south-facing tunnel/approach must remain usable; do not reserve
    // an obstructed or cropped entrance.
    const grid = deps.getGrid();
    for (let r = row; r < row + CABIN_SIZE.h; r++) for (let c = col; c < col + CABIN_SIZE.w; c++) {
      if (!cabinGround(grid[r]?.[c])) return false;
    }
    return cabinApproachClear(CABIN_SIZE, col, row);
  }
  function placeCabin(characterId, col, row) {
    const entitlement = window.FarmAccess?.cabinEntitlement?.(characterId);
    if (!entitlement) return { ok: false, message: 'Only the farm owner can place an accepted farmhand’s cabin.' };
    if (cabinForHome(entitlement.id)) return { ok: false, message: 'This farmhand already has a cabin.' };
    if (!canPlaceCabinAt(col, row)) return { ok: false, message: 'Choose clear ground with a free south-facing approach.' };
    const pieces = deps.getHousePieces();
    const used = new Set(pieces.filter(isCabin).map(entry => entry.cabinSlot));
    const slot = Array.from({ length: window.FarmMembership.MAX_FARMHANDS }, (_, i) => i).find(i => !used.has(i));
    if (slot == null) return { ok: false, message: 'All cabin positions are in use.' };
    const entry = { id: 'cabin:' + entitlement.id, homeId: entitlement.id, cabinSlot: slot,
      pieceKey: 'starter', stage: 'built', col, row, w: CABIN_SIZE.w, h: CABIN_SIZE.h, features: [] };
    entry.features.push(cabinDoor(entry));
    const fixtures = captureExteriorFixtures();
    const windows = window.HouseWindowLinkage?.beginCabinRelocation?.(entry.homeId,0,0); // Existing homes' windows must remain exposed even on initial cabin placement.
    if (windows?.ok === false) return windows;
    pieces.push(entry);
    let staged;
    try { staged = exteriorFixturesStillExposed(fixtures) ? windows?.stage?.() : {ok:false,message:'That position would cover an existing entrance or chimney.'}; }
    catch (error) { staged = {ok:false,message:'Could not check cabin fixtures: '+(error?.message || error)}; }
    if (staged?.ok === false) {
      pieces.splice(pieces.indexOf(entry),1);
      windows?.rollback?.();
      return staged;
    }
    let committed = false; // Placement and starter furniture commit as one farm layout.
    const restoreWeeds = cutCabinWeeds([entry]);
    try {
      spawnEntry(entry);
      if (entry.features[0]._doorObj && deps.seedCabinBed?.(entry) !== false) committed = deps.saveFarmLayout() !== false;
    } catch (error) { deps.debugLog?.('Cabin placement failed: ' + error.message, 'error'); }
    if (!committed) {
      restoreWeeds();
      windows?.rollback?.();
      deps.removeCabinBed?.(entry);
      _unregisterFeatureDoors(entry);
      _unregisterFootprint(entry);
      _disposeMesh(entry._mesh);
      pieces.splice(pieces.indexOf(entry), 1);
      _rebuildAllStructureMeshes();
      return { ok: false, message: 'Could not save the cabin. No cabin was placed.' };
    }
    windows?.commit?.();
    // Placement is authoritative in the world layout, never a second
    // independently saved copy of its position in member metadata.
    window.FarmAccess?.invalidateOtherHouseholds?.(); // A previously pending residence can now appear in family/social rosters.
    return { ok: true, message: 'Starter cabin placed.', addition: entry };
  }
  // After a farm has loaded completely. A 2×2 cabin grows one cell to the east: its door, and everything indoors, stay where
  // they are and the room gets longer. Without free ground there it stays 2×2. blocked(entry, east): the caller's own reasons.
  function widenOldCabins(blocked) {
    const widened = [];
    for (const entry of deps.getHousePieces().filter(isCabinStarter)) {
      if (entry.w !== OLD_CABIN_W || entry.h !== CABIN_SIZE.h || homeRooms(entry.homeId).length > 1) continue; // Additions would be pushed along indoors.
      if (entry.features?.some(f => f.type === 'chimney' && f.side === 'east')) continue;
      const east = { col: entry.col + entry.w, row: entry.row, w: CABIN_SIZE.w - entry.w, h: entry.h };
      if (!cabinRoomGroundClear(east.col, east.row, east.w, east.h) || blocked(entry, east)) continue;
      const fixtures = captureExteriorFixtures(); // Nobody else's chimney or entrance may end up behind the new wall.
      entry.w = CABIN_SIZE.w;
      if (!exteriorFixturesStillExposed(fixtures)) { entry.w = OLD_CABIN_W; continue; }
      _registerFootprint(entry);
      cutCabinWeeds([east]);
      widened.push(entry.id);
    }
    if (widened.length) _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
    return widened;
  }
  function moveCabin(id, col, row) {
    if (!window.FarmAccess?.isFarmOwner?.()) return { ok: false, message: 'Only the farm owner can move a cabin.' };
    if (deps.canChangeCabinGeometry?.() === false) return { ok: false, message: 'Step outside before moving a cabin.' };
    const entry = deps.getHousePieces().find(piece => piece.id === id && isCabinStarter(piece));
    if (!entry || ![col, row].every(Number.isInteger)) return { ok: false, message: 'Cabin not found or invalid position.' };
    const dc = col - entry.col, dr = row - entry.row; // All built rooms and foundations retain their offsets.
    if (!dc && !dr) return { ok: false, message: 'Already there.' };
    const mounts = window.HouseWindowLinkage?.beginCabinRelocation?.(entry.homeId, dc, dr);
    if (mounts?.ok === false) return mounts;
    if (!mounts && cabinHasWindow(entry.homeId)) return { ok: false, message: 'Cabin windows could not be checked before relocation.' };
    const fixtures = captureExteriorFixtures(); // A successful relocation may not cover another home’s wall fixtures.
    const rooms = homeRooms(entry.homeId), original = rooms.map(piece => ({ piece, col:piece.col, row:piece.row }));
    const unregister = () => rooms.forEach(piece => { _unregisterFeatureDoors(piece); _unregisterFootprint(piece); });
    unregister();
    if (!cabinApproachClear(entry, col, row) || !rooms.every(p => cabinRoomGroundClear(p.col + dc, p.row + dr, p.w, p.h))) {
      rooms.forEach(_registerFootprint); rooms.forEach(_registerFeatureDoors);
      return { ok: false, message: 'Choose clear ground for every cabin room and its entrance.' };
    }
    function relocate(dx, dz) {
      for (const prior of original) {
        const p = prior.piece;
        p.col = prior.col + dx; p.row = prior.row + dz;
        if (p.stage === 'foundation' && p._mesh) p._mesh.position.set(p.col + p.w / 2, 0.07, p.row + p.h / 2);
      }
      rooms.forEach(_registerFootprint);
    }
    let error = '', restoreWeeds = null;
    try {
      relocate(dc, dr);
      restoreWeeds = cutCabinWeeds(rooms);
      const staged = exteriorFixturesStillExposed(fixtures) ? mounts?.stage?.() : {ok:false,message:'That position would cover an existing entrance or chimney.'}; // Stage wall records before geometry and save.
      if (staged?.ok === false) error = staged.message;
      else {
        _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
        if (deps.saveFarmLayout() === false) error = 'Could not save the move.';
      }
    } catch (e) { error = 'Cabin move failed: ' + (e?.message || e); }
    if (error) {
      restoreWeeds?.();
      unregister();
      mounts?.rollback?.();
      relocate(0, 0);
      _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
      return { ok: false, message: error + ' The cabin was restored.' };
    }
    mounts?.commit?.(); // Primary farm layout has already committed. Publish matching wall sidecar and mesh transforms.
    return { ok: true, message: 'Moved the cabin.' };
  }

  function rectsOverlap(aCol, aRow, aW, aH, bCol, bRow, bW, bH) {
    return aCol < bCol + bW && aCol + aW > bCol && aRow < bRow + bH && aRow + aH > bRow;
  }
  // Shares a horizontal or vertical edge with a nonzero overlap run — a bare
  // corner touch doesn't count (the two rooms would still be sealed off from
  // each other in the merged interior, since floor-cell adjacency is what
  // actually determines whether InteriorSceneBuilder omits a wall).
  function rectsAdjacent(aCol, aRow, aW, aH, bCol, bRow, bW, bH) {
    const vertical   = (aCol + aW === bCol || bCol + bW === aCol) && aRow < bRow + bH && aRow + aH > bRow;
    const horizontal = (aRow + aH === bRow || bRow + bH === aRow) && aCol < bCol + bW && aCol + aW > bCol;
    return vertical || horizontal;
  }

  function _connectedRoomIds(pieces, startId) {
    const connected = new Set([startId]); // Room IDs reachable through real shared edges, including foundations.
    const pending = pieces.filter(piece => piece.id === startId); // Small edit-time traversal; never runs in the frame loop.
    for (let index = 0; index < pending.length; index++) {
      const room = pending[index]; // Expand this room's component using the same adjacency rule as placement.
      for (const candidate of pieces) {
        if (room.homeId !== candidate.homeId || connected.has(candidate.id) || !rectsAdjacent(room.col, room.row, room.w, room.h,
          candidate.col, candidate.row, candidate.w, candidate.h)) continue;
        connected.add(candidate.id);
        pending.push(candidate);
      }
    }
    return connected;
  }

  function _preservesHouseConnections(nextPieces) {
    const previousPieces = deps.getHousePieces(); // Keep existing components intact while allowing old disconnected saves to be repaired.
    const unchecked = new Set(nextPieces.map(piece => piece.id)); // Removed rooms themselves do not need to stay reachable.
    while (unchecked.size) {
      const startId = unchecked.values().next().value; // Test one surviving representative of each previous component.
      const previous = _connectedRoomIds(previousPieces, startId); // Includes a removed bridge so its surviving neighbors must still connect.
      const next = _connectedRoomIds(nextPieces, startId); // Moving, turning or removing a room must not split that component.
      for (const id of previous) {
        if (unchecked.has(id) && !next.has(id)) return false;
        unchecked.delete(id);
      }
    }
    return true;
  }

  // In bounds, no trench/tilled/raised/paddy/water tile or crop, no other
  // world object in the footprint, no overlap with a barn — shared by both
  // a brand-new piece placement and a whole-house move (moveHouse below),
  // which additionally needs to skip the piece-vs-piece/adjacency checks
  // since every piece moves together and their relative arrangement (already
  // valid) doesn't change.
  function _footprintClearOfHazardsAndBarns(col, row, w, h) {
    if (!Number.isFinite(col) || !Number.isFinite(row)) return false;
    if (col < 0 || row < 0 || col + w > deps.COLS || row + h > deps.ROWS) return false;
    const grid = deps.getGrid();
    for (let r = row; r < row + h; r++) {
      for (let c = col; c < col + w; c++) {
        const tile = grid[r]?.[c];
        if (!tile || blockedTileTypes.has(tile.type) || tile.crop) return false;
        if (deps.worldObjects.get(c + ',' + r)) return false;
      }
    }
    for (const b of deps.getFarmBuildings()) {
      if (rectsOverlap(col, row, w, h, b.col, b.row, b.w, b.h)) return false;
    }
    return true;
  }

  // In bounds, no trench/tilled/raised/paddy/water tile or crop, no other
  // world object in the footprint, no overlap with another house piece or a
  // barn, and — unless this is the very first piece ever placed — must touch
  // an already-placed piece along a real edge.
  function canPlaceAt(col, row, w, h) {
    if (!_footprintClearOfHazardsAndBarns(col, row, w, h)) return false;
    const pieces = deps.getHousePieces();
    for (const b of pieces) {
      if (rectsOverlap(col, row, w, h, b.col, b.row, b.w, b.h)) return false;
    }
    if (farmhousePieces().length && !farmhousePieces().some(b => rectsAdjacent(col, row, w, h, b.col, b.row, b.w, b.h))) return false;
    return true;
  }

  function clearFootprint(col, row, w, h) {
    const grid = deps.getGrid();
    for (let r = row; r < row + h; r++) {
      for (let c = col; c < col + w; c++) {
        const tile = grid[r]?.[c];
        if (tile && (tile.type === deps.TileType.ROCK || tile.type === deps.TileType.SHRUB || tile.type === deps.TileType.WEEDS)) {
          tile.type = deps.TileType.GRASS;
          deps.markTileDirty(c, r);
        }
      }
    }
    deps.recomputeWater(false);
  }

  let _boardsMat = null, _stoneMat = null, _canvasMat = null;
  function _faceMats() {
    if (!_boardsMat) {
      _boardsMat = deps.loadHousePieceFaceTexture('assets/textures/boards.png', 0x8b6914, 1.2);
      _stoneMat  = deps.loadHousePieceFaceTexture('assets/textures/carved_smooth.png', 0x888888, 1.5, '#4d4d4d');
      _canvasMat = deps.loadHousePieceFaceTexture('assets/textures/canvas.png', 0xcbb489, 2);
    }
    return { matBoards: _boardsMat, matStone: _stoneMat, matCanvas: _canvasMat };
  }
  const _wbDefaults = { unitMult: 0.4375, rockScale: 1.5, preScale: [1, 1, 0.6],
                         brickJitter: { rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 } };

  function _buildFoundationMesh(col, row, w, h) {
    const mat  = new THREE.MeshLambertMaterial({ color: 0x8a7a63 });
    const geo  = new THREE.BoxGeometry(w * 0.94, 0.14, h * 0.94);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(col + w / 2, 0.07, row + h / 2);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    deps.scene.add(mesh);
    return mesh;
  }
  function _disposeMesh(mesh) {
    if (!mesh) return;
    deps.scene.remove(mesh);
    mesh.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
  }

  // ── Architectural features (entrances + chimneys) ──────────────────────
  // Ported from the reference demo's manual entrance/chimney placement
  // system. Each built piece owns an entry.features array of
  // { id, type:'entrance'|'chimney', lx, ly, side, edgeSlot (entrance
  // only), autoGenerated, invalid } — lx/ly are LOCAL to the piece's own
  // footprint (the wall tile the feature stands on), side is which of the
  // piece's four faces it opens/backs onto. A separate, small
  // architectural-fixture inventory (_fixtureInventory) holds manually
  // placed features that got removed or displaced by a new piece's wall,
  // consumed first the next time that type is placed — so relocating a
  // feature is just "remove, then place elsewhere" rather than a special
  // drag operation, matching how the demo itself works.
  let _fixtureInventory = [];

  function _tileOccupiedByAnyPiece(col, row) {
    return deps.getHousePieces().some(p => p.stage === 'built' && col >= p.col && col < p.col + p.w && row >= p.row && row < p.row + p.h);
  }
  const FEATURE_DIRS = [
    { name: 'north', dc: 0, dr: -1 }, { name: 'east', dc: 1, dr: 0 },
    { name: 'south', dc: 0, dr: 1 },  { name: 'west', dc: -1, dr: 0 },
  ];
  // Which of a tile's four sides face open ground (not another built piece)
  // — a tile with no exposed sides at all (fully interior to the combined
  // footprint) can't hold a feature; empty array if the tile isn't part of
  // any piece at all.
  function _exposedSidesAt(col, row) {
    if (!_tileOccupiedByAnyPiece(col, row)) return [];
    return FEATURE_DIRS.filter(d => !_tileOccupiedByAnyPiece(col + d.dc, row + d.dr)).map(d => d.name);
  }
  function _featureGlobalTile(entry, f) { return { col: entry.col + f.lx, row: entry.row + f.ly }; }
  function _featureExteriorTile(entry, f) {
    const dir = FEATURE_DIRS.find(d => d.name === f.side) || FEATURE_DIRS[2];
    return { col: entry.col + f.lx + dir.dc, row: entry.row + f.ly + dir.dr };
  }
  function _featureOnLocalTile(entry, lx, ly) { return (entry.features || []).find(f => f.lx === lx && f.ly === ly) || null; }
  // Whether an entrance's exterior approach tile (one step past the wall, in
  // whichever direction it faces) is clear enough for its door to register.
  // The interaction itself lives on the wall/entry-tunnel tile so the player
  // can stand on this approach tile and aim into the doorway, matching town
  // buildings. The approach remains reserved for house-layout validation so
  // a decoration or another manually placed room cannot silently seal it.
  function _entranceExteriorClear(entry, f) {
    const { col, row } = _featureExteriorTile(entry, f);
    if (col < 0 || row < 0 || col >= deps.COLS || row >= deps.ROWS) return false;
    if (_tileOccupiedByAnyPiece(col, row)) return false;
    return !deps.worldObjects.get(col + ',' + row);
  }

  function _recoverFixture(f, pieceId, homeId = null) {
    if (!f || f.autoGenerated) return;
    if (_fixtureInventory.some(x => x.id === f.id)) return;
    _fixtureInventory.push({ id: f.id, type: f.type, ...(homeId ? { homeId } : {}), recoveredFrom: { pieceId, lx: f.lx, ly: f.ly, side: f.side, edgeSlot: f.edgeSlot } });
  }
  function _takeFixtureFromInventory(type, homeId = null) {
    const i = _fixtureInventory.findIndex(x => x.type === type && (x.homeId || null) === homeId);
    if (i < 0) return null;
    return _fixtureInventory.splice(i, 1)[0];
  }

  // Where a piece's own local (lx,ly) tile sits for an auto-entrance
  // candidate on a given side — the center of that edge, one tile in from
  // the piece's own boundary (no rotation — house pieces are always placed
  // unrotated in this pass).
  const DOOR_SIDE_ORDER = ['south', 'east', 'west', 'north'];
  function _autoEntranceLocalTile(entry, side) {
    switch (side) {
      case 'south': return { lx: Math.floor(entry.w / 2), ly: entry.h - 1 };
      case 'north': return { lx: Math.floor(entry.w / 2), ly: 0 };
      case 'east':  return { lx: entry.w - 1, ly: Math.floor(entry.h / 2) };
      case 'west':  return { lx: 0, ly: Math.floor(entry.h / 2) };
      default: return null;
    }
  }
  // Every built piece shares ONE continuous merged interior (see
  // computeInteriorLayout/game.js's rebuildInteriorGeometry), so an
  // auto-derived entrance only ever needs to exist once for the WHOLE
  // house, not once per piece — this is purely the fallback used when there
  // isn't (yet) a single valid manual entrance anywhere (see
  // _refreshArchitecturalFeatures).
  //
  // The main starter room is tried first (it's the house's original front
  // door and the one piece every other piece is ultimately placed relative
  // to, so keeping the fallback door there is the most stable choice);
  // every other built piece is tried next, in whatever order they appear in
  // `built`. Each candidate tries south/east/west/north in turn (typically
  // blocked by a neighboring piece placed against that edge). If literally
  // no piece has any clear side (every one is boxed in on all four sides by
  // neighbors), fall back to forcing a south door on the first candidate
  // anyway — a wrong-looking door is still better than a house nobody can enter.
  function _deriveAutoEntranceCandidate(built) {
    const ordered = [...built].sort((a, b) => (a.id === 'house_starter' ? -1 : b.id === 'house_starter' ? 1 : 0));
    for (const entry of ordered) {
      for (const side of DOOR_SIDE_ORDER) {
        const tile = _autoEntranceLocalTile(entry, side);
        if (tile && _exposedSidesAt(entry.col + tile.lx, entry.row + tile.ly).includes(side) && _entranceExteriorClear(entry, { ...tile, side })) {
          return { entryId: entry.id, lx: tile.lx, ly: tile.ly, side };
        }
      }
    }
    const first = ordered[0];
    if (!first) return null;
    const tile = _autoEntranceLocalTile(first, 'south');
    return tile ? { entryId: first.id, lx: tile.lx, ly: tile.ly, side: 'south' } : null;
  }
  // Reconciliation pass, run at the top of every _rebuildAllStructureMeshes:
  // 1. Auto entrances are derived fresh every pass, so discard the old one(s).
  // 2. Any MANUAL feature whose authored wall got swallowed by a piece newly
  //    built/moved directly against it is recovered into the fixture
  //    inventory instead of silently vanishing.
  // 3. If the house ends up with zero valid manual entrances, derive exactly
  //    one auto one so it's never unenterable.
  function _refreshArchitecturalFeatures(built) {
    built.forEach(entry => {
      if (!Array.isArray(entry.features)) entry.features = [];
      entry.features = entry.features.filter(f => !f.autoGenerated);
    });
    built.forEach(entry => {
      entry.features = entry.features.filter(f => {
        const ext = _featureExteriorTile(entry, f);
        if (ext.col < 0 || ext.row < 0 || ext.col >= deps.COLS || ext.row >= deps.ROWS || _tileOccupiedByAnyPiece(ext.col, ext.row)) {
          _recoverFixture(f, entry.id);
          return false;
        }
        const { col, row } = _featureGlobalTile(entry, f);
        f.invalid = !_exposedSidesAt(col, row).includes(f.side) || (f.type === 'entrance' && !_entranceExteriorClear(entry, f));
        return true;
      });
    });
    const hasValidManualEntrance = built.some(entry => entry.features.some(f => f.type === 'entrance' && !f.invalid));
    if (!hasValidManualEntrance) {
      const candidate = _deriveAutoEntranceCandidate(built);
      if (candidate) {
        const owner = built.find(p => p.id === candidate.entryId);
        owner.features.push({ id: 'auto_entry', type: 'entrance', lx: candidate.lx, ly: candidate.ly, side: candidate.side, edgeSlot: 1, autoGenerated: true, invalid: false });
      }
    }
  }

  // ── Roof-axis voting + same-direction extension ────────────────────────
  // Ported from the reference hobunji_modular_farmhouse_join_demo. A
  // disconnected piece defaults to HousePieceGen's own long-axis roof rule
  // (w>=h -> x-ridge, else z-ridge). Once two pieces' footprints touch,
  // though, their shared edge votes for whichever ridge axis actually points
  // INTO the neighbor — so a cluster's gables actively point at each other
  // instead of resolving independently and (often) reading as visually
  // disconnected boxes. When two adjacent pieces settle on the SAME axis,
  // the smaller one's RENDERED footprint (never its actual gameplay
  // footprint/save data) also penetrates 1 tile into the larger one so
  // there's no seam down the middle of one continuous roof; equal-area
  // pieces penetrate into each other by 1 tile each. A partial (not
  // full-length) shared edge can't be represented that way without
  // spilling outside the neighbor, so it gets its own small 1-tile-deep
  // bridging piece instead (see _rebuildExtensionProxies).
  function _rectAdjacency(a, b) {
    if (a.col + a.w === b.col || b.col + b.w === a.col) {
      const start = Math.max(a.row, b.row), end = Math.min(a.row + a.h, b.row + b.h);
      if (end > start) return { orientation: 'vertical', start, end };
    }
    if (a.row + a.h === b.row || b.row + b.h === a.row) {
      const start = Math.max(a.col, b.col), end = Math.min(a.col + a.w, b.col + b.w);
      if (end > start) return { orientation: 'horizontal', start, end };
    }
    return null;
  }
  function _naturalRoofAxis(m) { return m.w >= m.h ? 'x' : 'z'; }
  // A piece with an explicit roofAxis (set via rotateRoofAxis, e.g. the
  // player's own "Rotate Roof" button) is PINNED — its axis is authoritative
  // and never gets overridden by neighbor voting, so moving/rotating some
  // OTHER piece around it can never silently flip its roof. Pieces without
  // a pin keep resolving via the vote below, which naturally leans toward
  // matching whichever pinned (or also-auto) neighbor it touches — so a
  // pinned piece still influences its neighbors' own auto choices, just
  // never the reverse. The main starter room is pinned to its natural axis
  // by default the moment it's created (see seedStarter), so it's stable
  // from the very first frame, not just after the player explicitly rotates it.
  function _roofAxisDecision(m, all) {
    if (m.roofAxis === 'x' || m.roofAxis === 'z') return m.roofAxis;
    let xScore = 0, zScore = 0;
    for (const other of all) {
      if (other === m) continue;
      const ad = _rectAdjacency(m, other);
      if (!ad) continue;
      const shared = ad.end - ad.start;
      const desired = ad.orientation === 'vertical' ? 'x' : 'z';
      const ridgeCenterAlongEdge = ad.orientation === 'vertical' ? m.row + m.h / 2 : m.col + m.w / 2;
      const centerHitsShared = ridgeCenterAlongEdge >= ad.start && ridgeCenterAlongEdge <= ad.end;
      const weight = shared * (centerHitsShared ? 2 : 1);
      if (desired === 'x') xScore += weight; else zScore += weight;
    }
    const natural = _naturalRoofAxis(m);
    return xScore === zScore ? natural : (xScore > zScore ? 'x' : 'z');
  }
  function _sameDirectionExtensions(all) {
    const out = [];
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j];
        const ad = _rectAdjacency(a, b);
        if (!ad) continue;
        const axisA = _roofAxisDecision(a, all), axisB = _roofAxisDecision(b, all);
        if (axisA !== axisB) continue;
        const aa = a.w * a.h, ba = b.w * b.h;
        const sources = aa === ba ? [[a, b], [b, a]] : (aa < ba ? [[a, b]] : [[b, a]]);
        for (const [source, host] of sources) {
          let side, fullSourceSide;
          if (ad.orientation === 'vertical') {
            side = (source.col + source.w === host.col) ? 'east' : 'west';
            fullSourceSide = ad.start === source.row && ad.end === source.row + source.h;
          } else {
            side = (source.row + source.h === host.row) ? 'south' : 'north';
            fullSourceSide = ad.start === source.col && ad.end === source.col + source.w;
          }
          out.push({ sourceId: source.id, hostId: host.id, axis: axisA, orientation: ad.orientation, side, start: ad.start, end: ad.end, fullSourceSide });
        }
      }
    }
    return out;
  }
  // Roof-only render rectangle for a piece — expanded 1 tile into a same-axis
  // full-shared-edge neighbor per _sameDirectionExtensions. Never use this
  // for body walls, doors or windows: only the roof is allowed to overlap.
  function _renderRectFor(entry, exts) {
    let col = entry.col, row = entry.row, w = entry.w, h = entry.h;
    for (const e of exts) {
      if (e.sourceId !== entry.id || !e.fullSourceSide) continue;
      if (e.side === 'east') w += 1;
      else if (e.side === 'west') { col -= 1; w += 1; }
      else if (e.side === 'south') h += 1;
      else if (e.side === 'north') { row -= 1; h += 1; }
    }
    return { col, row, w, h };
  }
  function getExteriorRenderRect(pieceId) {
    const entry = deps.getHousePieces().find(piece => piece.id === pieceId && piece.stage === 'built'); // Window linkage follows the real exterior wall, never the roof-only overhang.
    if (!entry) return null;
    const cached = entry._exteriorRenderRect; // A tentative edit may have updated the logical footprint before the mesh is rebuilt.
    return cached && cached.col===entry.col && cached.row===entry.row && cached.w===entry.w && cached.h===entry.h
      ? cached : {col:entry.col,row:entry.row,w:entry.w,h:entry.h};
  }
  // A partial (not full-length) same-axis shared edge can't expand the whole
  // source rectangle without spilling past the neighbor — just the 1-tile-
  // deep shared run gets its own small bridging piece instead.
  // Remove the wall segment where this room meets any adjacent room. The
  // same normalized apertures cut the body wall AND its gable end, so
  // shared interior boundaries cannot show through as exterior brickwork.
  function _sharedWallCutsFor(entry, all) {
    const cuts = [];
    for (const other of all) {
      if (other === entry) continue;
      const ad = _rectAdjacency(entry, other);
      if (!ad) continue;
      let side;
      if (ad.orientation === 'vertical') {
        side = entry.col + entry.w === other.col ? 'east' : 'west';
      } else {
        side = entry.row + entry.h === other.row ? 'south' : 'north';
      }
      // Store the actual shared interval in world tile coordinates. The
      // gable edge is inset from the floor/body edge, so a normalized cut
      // would leave a thin uncovered sliver on partial-length connections.
      cuts.push({
        side,
        worldStart: ad.start,
        worldEnd: ad.end,
        vCenter: 0.5,
        vHeight: 1,
        kind: 'internal',
      });
    }
    return cuts;
  }

  function _partialExtensionRect(e, all) {
    const host = all.find(p => p.id === e.hostId);
    if (!host) return null;
    if (e.orientation === 'vertical') {
      const col = e.side === 'east' ? host.col : host.col + host.w - 1;
      return { col, row: e.start, w: 1, h: e.end - e.start };
    }
    const row = e.side === 'south' ? host.row : host.row + host.h - 1;
    return { col: e.start, row, w: e.end - e.start, h: 1 };
  }

  // Perpendicular ridges need a different join from the one-tile rectangle
  // penetration above. When a smaller roof's gable points into the eave of a
  // crossing host roof, continue that gable all the way to the host ridge.
  // The returned records are render-only and never alter room footprints.
  function _crossGableConnections(all) {
    const out = [];
    const roofSpan = (piece, axis) => axis === 'x' ? piece.h : piece.w;
    for (let i = 0; i < all.length; i++) {
      for (let j = i + 1; j < all.length; j++) {
        const a = all[i], b = all[j];
        const ad = _rectAdjacency(a, b);
        if (!ad) continue;
        const axisA = _roofAxisDecision(a, all), axisB = _roofAxisDecision(b, all);
        if (axisA === axisB) continue;
        const spanA = roofSpan(a, axisA), spanB = roofSpan(b, axisB);
        let source = a, host = b, sourceAxis = axisA, hostAxis = axisB;
        if (spanA > spanB || (spanA === spanB && a.w * a.h > b.w * b.h)) {
          source = b; host = a; sourceAxis = axisB; hostAxis = axisA;
        }
        const desiredAxis = ad.orientation === 'vertical' ? 'x' : 'z';
        const hostCrosses = ad.orientation === 'vertical' ? hostAxis === 'z' : hostAxis === 'x';
        const sourceCenter = ad.orientation === 'vertical'
          ? source.row + source.h / 2
          : source.col + source.w / 2;
        const hostStart = ad.orientation === 'vertical' ? host.row : host.col;
        const hostEnd = ad.orientation === 'vertical' ? host.row + host.h : host.col + host.w;
        if (sourceAxis !== desiredAxis || !hostCrosses) continue;
        if (sourceCenter < ad.start || sourceCenter > ad.end || sourceCenter < hostStart || sourceCenter > hostEnd) continue;
        const boundary = ad.orientation === 'vertical'
          ? (source.col + source.w === host.col ? host.col : source.col)
          : (source.row + source.h === host.row ? host.row : source.row);
        const target = ad.orientation === 'vertical'
          ? host.col + host.w / 2
          : host.row + host.h / 2;
        if (Math.abs(target - boundary) < 1e-6) continue;
        out.push({ sourceId: source.id, hostId: host.id, orientation: ad.orientation,
          start: ad.start, end: ad.end, boundary, target });
      }
    }
    return out;
  }

  // Builds the roof-only authored-piece payload used by HousePieceGen's real
  // shingle renderer. Its two slopes begin at the shared eave and terminate
  // at the crossing roof's spine, matching the reference demo geometry.
  function _crossGablePiece(join, all, options = {}) {
    const source = all.find(p => p.id === join.sourceId);
    if (!source) return null;
    const BODY_TOP_SCALE = options.topScale || 0.85;
    const Y_EAVE = options.bodyHeight || 1.4;
    const Y_RIDGE = Y_EAVE + (options.roofHeight || 1.19);
    const EPSILON = 0.04;
    const cx = source.col + source.w / 2, cz = source.row + source.h / 2;
    const e = {
      minX: cx - source.w * BODY_TOP_SCALE / 2, maxX: cx + source.w * BODY_TOP_SCALE / 2,
      minZ: cz - source.h * BODY_TOP_SCALE / 2, maxZ: cz + source.h * BODY_TOP_SCALE / 2,
    };
    const faces = [];
    const face = (v, tag, extra = {}) => faces.push({
      id: faces.length + 1, tag, v, ...extra,
    });
    if (join.orientation === 'vertical') {
      const dir = cx < join.target ? 1 : -1;
      const longShrink = (e.maxX - e.minX) * (1 - BODY_TOP_SCALE) / 2;
      const ridgeStart = dir > 0 ? e.maxX - longShrink : e.minX + longShrink;
      const lowMin = dir > 0 ? join.boundary : join.target;
      const lowMax = dir > 0 ? join.target : join.boundary;
      const ridgeMin = dir > 0 ? ridgeStart : join.target;
      const ridgeMax = dir > 0 ? join.target : ridgeStart;
      const z0 = Math.max(join.start, e.minZ), z1 = Math.min(join.end, e.maxZ);
      face([[lowMin,Y_EAVE,z0],[ridgeMin,Y_RIDGE,cz-EPSILON],[ridgeMax,Y_RIDGE,cz-EPSILON],[lowMax,Y_EAVE,z0]], 'roof', { roofAcrossOffset: -0.25, roofOffsetRole: 'cross_gable_edgeward' });
      face([[lowMax,Y_EAVE,z1],[ridgeMax,Y_RIDGE,cz+EPSILON],[ridgeMin,Y_RIDGE,cz+EPSILON],[lowMin,Y_EAVE,z1]], 'roof', { roofAcrossOffset: 0, roofOffsetRole: 'cross_gable_reference' });
      face([[ridgeMin,Y_RIDGE,cz+EPSILON],[ridgeMax,Y_RIDGE,cz+EPSILON],[ridgeMax,Y_RIDGE,cz-EPSILON],[ridgeMin,Y_RIDGE,cz-EPSILON]], 'ceiling', { roofRidgeCap: true });
    } else {
      const dir = cz < join.target ? 1 : -1;
      const longShrink = (e.maxZ - e.minZ) * (1 - BODY_TOP_SCALE) / 2;
      const ridgeStart = dir > 0 ? e.maxZ - longShrink : e.minZ + longShrink;
      const lowMin = dir > 0 ? join.boundary : join.target;
      const lowMax = dir > 0 ? join.target : join.boundary;
      const ridgeMin = dir > 0 ? ridgeStart : join.target;
      const ridgeMax = dir > 0 ? join.target : ridgeStart;
      const x0 = Math.max(join.start, e.minX), x1 = Math.min(join.end, e.maxX);
      face([[x1,Y_EAVE,lowMin],[cx+EPSILON,Y_RIDGE,ridgeMin],[cx+EPSILON,Y_RIDGE,ridgeMax],[x1,Y_EAVE,lowMax]], 'roof', { roofAcrossOffset: -0.25, roofOffsetRole: 'cross_gable_edgeward' });
      face([[x0,Y_EAVE,lowMax],[cx-EPSILON,Y_RIDGE,ridgeMax],[cx-EPSILON,Y_RIDGE,ridgeMin],[x0,Y_EAVE,lowMin]], 'roof', { roofAcrossOffset: 0, roofOffsetRole: 'cross_gable_reference' });
      face([[cx-EPSILON,Y_RIDGE,ridgeMax],[cx+EPSILON,Y_RIDGE,ridgeMax],[cx+EPSILON,Y_RIDGE,ridgeMin],[cx-EPSILON,Y_RIDGE,ridgeMin]], 'ceiling', { roofRidgeCap: true });
    }
    return { schema: 'modular-house-piece-author/cross-gable-runtime', id: 'cross_gable_' + join.sourceId,
      gridSize: 1, tileSize: 1, footprint: { cells: [{ x: 0, y: 0 }], connectors: [], extensions: {} },
      base: { height: Y_EAVE, wallThickness: 0, groundY: 0, faces }, assets: [] };
  }

  // Rebuilds every BUILT piece's mesh together in one pass — roof-axis
  // decisions and same-direction extensions are inherently global (a single
  // piece's roof can depend on every neighbor it touches), so an individual
  // build/move/demolish always recomputes the whole cluster rather than
  // patching just the one piece that changed.
  let _extensionProxyMeshes = [];
  // One roof plan per household. Cabin geometry is generated in a common
  // authored lattice (two tiles per compact farm cell), then scaled only in
  // X/Z. Odd deeds round their EXTERIOR up to this lattice; the planner still
  // uses their exact authored interior dimensions.
  function _rebuildHouseholdMeshes(entries) {
    if (!entries.length) return;
    const cabin = isCabin(entries[0]); // This group contains exactly one home.
    const scale = cabin ? window.FarmMembership.CABIN_SCALE : { x: 1, y: 1, z: 1 };
    const origin = cabin ? { col: Math.min(...entries.map(p => p.col)), row: Math.min(...entries.map(p => p.row)) } : { col: 0, row: 0 };
    const rooms = entries.map(entry => ({
      id: entry.id, col: (entry.col - origin.col) / scale.x, row: (entry.row - origin.row) / scale.z,
      w: entry.w / scale.x, h: entry.h / scale.z, roofAxis: entry.roofAxis,
    })); // Render-only rooms; never store them as gameplay footprints.
    const plan = roofPlan(rooms);
    const actual = new Map(entries.map(entry => [entry.id, entry]));
    const opts = { farmNaturalColors: window.FarmWorldSettings?.current(),
      topCoat: window.BrickTopCoat?.kindFor('farm'), ..._faceMats() };
    const walls = { ...opts, wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: true, wbOpts: _wbDefaults };
    const addRoot = mesh => {
      if (cabin) {
        mesh.scale.set(scale.x, scale.y, scale.z);
        mesh.position.x = origin.col;
        mesh.position.z = origin.row;
      }
      deps.scene.add(mesh);
    };
    for (const { room, axis, roofRect, wallCuts } of plan.rooms) {
      const entry = actual.get(room.id);
      _disposeMesh(entry._mesh);
      entry._exteriorRenderRect = { col: entry.col, row: entry.row, w: entry.w, h: entry.h };
      // Fixture metadata stays in farm cells; farmhouse indices map one to one.
      const visualTile = f => ({ col: room.col + f.lx / scale.x, row: room.row + f.ly / scale.z });
      const entrances = (entry.features || []).filter(f => f.type === 'entrance' && !f.invalid);
      const doorCuts = entrances.map(f => {
        const horizontal = f.side === 'south' || f.side === 'north'; // One whole farm cell of wall, in a cabin two authored tiles.
        return { side: f.side, idx: horizontal ? f.lx : f.ly, len: horizontal ? entry.w : entry.h };
      });
      // The tunnel starts on the outside edge of the authored rectangle,
      // not halfway into the last compact tile.
      const tunnelTile = f => {
        const tile = visualTile(f);
        if (f.side === 'south') tile.row = room.row + room.h - 1;
        if (f.side === 'east') tile.col = room.col + room.w - 1;
        return tile;
      };
      entry._mesh = HousePieceGen.buildGroup(THREE, room.col, room.col + room.w - 1, room.row, room.row + room.h - 1, {
        ...walls, bodyOnly: true, axisOverride: axis, wallCuts, doorCuts,
        // Physical cuts use compact farm coordinates, then map onto the same authored lattice as this room.
        windowCuts: window.HouseWindowLinkage?.getExteriorWindowCuts?.(entry._exteriorRenderRect, entry.id) || [],
      });
      const roofMesh = HousePieceGen.buildGroup(THREE, roofRect.col, roofRect.col + roofRect.w - 1, roofRect.row, roofRect.row + roofRect.h - 1, {
        ...opts, roofOnly: true, axisOverride: axis,
      });
      roofMesh.userData.housePieceRoofOnly = true;
      roofMesh.userData.housePieceRoofExtension = roofRect.col !== room.col || roofRect.row !== room.row || roofRect.w !== room.w || roofRect.h !== room.h;
      entry._mesh.add(roofMesh);
      for (const f of entry.features || []) {
        if (f.invalid) continue;
        const { col, row } = tunnelTile(f);
        if (f.type === 'entrance') {
          // A door has one size. The cabin's compression is undone for it, so it fills its farm cell as on the farmhouse.
          const tunnel = HousePieceGen.buildEntryTunnelGroup(THREE, entry.col - origin.col + f.lx, entry.row - origin.row + f.ly, f.side, walls);
          if (!cabin) { entry._mesh.add(tunnel); continue; }
          const fullSize = new THREE.Group();
          fullSize.name = 'fullSizeEntrance';
          fullSize.scale.set(1 / scale.x, 1 / scale.y, 1 / scale.z);
          fullSize.add(tunnel);
          entry._mesh.add(fullSize);
        }
        else if (f.type === 'chimney') {
          // Centre the narrow authored stack along the compact exterior
          // cell; its back touches the real wall rather than an indoor pad.
          const along = cabin ? 0.5 : 0;
          const horizontal = f.side === 'north' || f.side === 'south';
          entry._mesh.add(HousePieceGen.buildChimneyGroup(THREE, col + (horizontal ? along : 0), row + (horizontal ? 0 : along), walls));
        }
      }
      entry._mesh.userData.housePieceId = entry.id; // Reticle hits identify the actual household mesh, not a nearby tapered surface.
      entry._mesh.userData.householdHomeId = entry.homeId || null;
      addRoot(entry._mesh);
      _registerFeatureDoors(entry);
    }
    for (const { rect, axis } of plan.bridges) {
      const mesh = HousePieceGen.buildGroup(THREE, rect.col, rect.col + rect.w - 1, rect.row, rect.row + rect.h - 1, {
        ...opts, roofOnly: true, axisOverride: axis,
      });
      addRoot(mesh);
      _extensionProxyMeshes.push(mesh);
    }
    for (const { piece } of plan.crossGables) {
      const mesh = HousePieceGen.buildGroupFromPiece(THREE, piece, 0, 0, { ...opts, wallBuilder: null });
      mesh.userData.generatedCrossGable = true;
      addRoot(mesh);
      _extensionProxyMeshes.push(mesh);
    }
  }

  function _rebuildAllStructureMeshes(options) {
    if (typeof HousePieceGen === 'undefined') { deps.debugLog('HousePieceGen not loaded — house pieces shown as foundation slabs', 'warn'); return; }
    const allBuilt = deps.getHousePieces().filter(p => p.stage === 'built');
    allBuilt.forEach(_unregisterFeatureDoors); // Remove stale reservations before resolving any door.
    _extensionProxyMeshes.forEach(_disposeMesh);
    _extensionProxyMeshes = [];
    const homes = new Map(); // Build each cabin independently, even where two household footprints touch.
    for (const entry of allBuilt.filter(isCabin)) {
      if (!homes.has(entry.homeId)) homes.set(entry.homeId, []);
      homes.get(entry.homeId).push(entry);
    }
    for (const entries of homes.values()) _rebuildHouseholdMeshes(entries);
    const built = allBuilt.filter(p => !isCabin(p));
    _refreshArchitecturalFeatures(built); // Cabin approaches are reserved before farmhouse auto-entrances resolve.
    _rebuildHouseholdMeshes(built);
    deps.onPieceGeometryChanged(options);
    window.HouseWindowLinkage?.onHouseGeometryRebuilt?.();
  }

  function label(entry) {
    if (isCabinStarter(entry)) return 'Cabin';
    if (isCabin(entry)) return (deps.getPieceCatalog()[entry.pieceKey]?.label || 'Cabin Room').replace(/ Deed$/, '');
    return entry.pieceKey === 'starter' ? 'House' : (deps.getPieceCatalog()[entry.pieceKey]?.label || 'House Wing');
  }

  function _registerFootprint(entry) {
    for (let r = entry.row; r < entry.row + entry.h; r++) {
      for (let c = entry.col; c < entry.col + entry.w; c++) deps.worldObjects.set(c + ',' + r, entry._worldObj);
    }
  }
  function _unregisterFootprint(entry) {
    for (let r = entry.row; r < entry.row + entry.h; r++) {
      for (let c = entry.col; c < entry.col + entry.w; c++) {
        if (deps.worldObjects.get(c + ',' + r) === entry._worldObj) deps.worldObjects.delete(c + ',' + r);
      }
    }
  }

  // Each entrance gets an "Enter" interaction on its wall/entry-tunnel tile,
  // matching town buildings: the player stands on the exterior approach and
  // aims inward. A separate non-interactable reservation stays on the exterior
  // tile so house-layout validation still protects manual entrances and can
  // intentionally swallow auto entrances via house-pieces-elevation-bootstrap.
  // A piece with two manual entrances gets two independent doors, both leading
  // into the same merged interior via enterInterior(entry.id).
  function _registerFeatureDoors(entry) {
    (entry.features || []).forEach(f => {
      if (f.type !== 'entrance' || f.invalid) return;
      const approach = _featureExteriorTile(entry, f); // Reserved stand/approach tile immediately outside this doorway.
      if (approach.col < 0 || approach.row < 0 || approach.col >= deps.COLS || approach.row >= deps.ROWS) return;
      if (_tileOccupiedByAnyPiece(approach.col, approach.row)) return;
      const approachKey = approach.col + ',' + approach.row; // worldObjects key used by house-layout occupancy checks.
      if (deps.worldObjects.get(approachKey)) return;
      const door = _featureGlobalTile(entry, f); // Wall/entry-tunnel tile the reticle must target to enter.
      const doorKey = door.col + ',' + door.row; // worldObjects key replacing the ordinary footprint object while registered.
      const doorOccupant = deps.worldObjects.get(doorKey); // Only this piece's own footprint object may be replaced by the door.
      if (doorOccupant && doorOccupant !== entry._worldObj) return;
      const doorObj = {
        id: 'house_entrance_' + f.id, type: 'house_entrance', col: door.col, row: door.row,
        getButtons() { return [{ icon: '🚪', label: 'Enter', action: 'obj_enter_house', style: 'primary', allowed: !isCabin(entry) || deps.canEnterCabin?.(entry.homeId) === true }]; },
        onAction(action) {
          if (action === 'obj_enter_house') {
            if (isCabin(entry) && !deps.canEnterCabin?.(entry.homeId)) return { ok: false, message: 'Cabins are available to accepted farm residents.' };
            recordEnteredEntrance(entry.id, f.id);
            deps.startSceneTransition(() => deps.enterInterior(entry.id, f.id)); // Each attached doorway enters through its own interior landing, even when multiple doors share a room.
            return { ok: true, message: 'Entering the house…' };
          }
          return { ok: false, message: 'Unknown house action.' };
        },
      };
      const approachObj = {
        id: 'house_entrance_approach_' + f.id,
        type: 'house_entrance_approach',
        col: approach.col,
        row: approach.row,
        getButtons() { return []; },
        onAction() { return { ok: false, message: 'Aim into the doorway to enter.' }; },
      };
      f._doorObj = doorObj;
      f._doorKey = doorKey;
      f._approachObj = approachObj;
      f._approachKey = approachKey;
      deps.worldObjects.set(f._doorKey, doorObj);
      deps.worldObjects.set(f._approachKey, approachObj);
    });
  }
  function _unregisterFeatureDoors(entry) {
    (entry.features || []).forEach(f => {
      if (f._doorObj && deps.worldObjects.get(f._doorKey) === f._doorObj) {
        deps.worldObjects.delete(f._doorKey);
        // The interaction temporarily replaced this piece's ordinary footprint
        // object. Restore it so a mesh-only door rebuild leaves the structural
        // tile registered; callers removing/moving the piece unregister doors
        // before unregistering the footprint and therefore remove it normally.
        if (entry._worldObj) deps.worldObjects.set(f._doorKey, entry._worldObj);
      }
      if (f._approachObj && deps.worldObjects.get(f._approachKey) === f._approachObj) deps.worldObjects.delete(f._approachKey);
      f._doorObj = null; f._doorKey = null;
      f._approachObj = null; f._approachKey = null;
    });
  }

  function _makeWorldObject(entry) {
    return {
      id: entry.id, type: 'house_piece', kind: 'house_piece',
      get col() { return entry.col; }, get row() { return entry.row; },
      get label() { return '🏠 ' + label(entry); },
      getButtons() {
        // An interaction prompt must never destroy a house section with a stray Action 2 press.
        return entry.stage === 'foundation'
          ? [{ icon: '🔨', label: 'Build ' + label(entry), action: 'obj_house_build_' + entry.id, style: 'primary', allowed: canEditRoom(entry) }]
          : [];
      },
      onAction(action) {
        if (action === 'obj_house_build_' + entry.id) return build(entry.id);
        return { ok: false, message: 'Unknown house action.' };
      },
      reset() { _disposeMesh(entry._mesh); entry._mesh = null; },
    };
  }

  // Completes a foundation's construction — shared by the in-world "Build"
  // interaction and the House Layout editor's own Build button, so building
  // doesn't require walking up to the foundation slab first.
  function build(id) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can do that." };
    const entry = deps.getHousePieces().find(p => p.id === id);
    if (!entry || !canEditRoom(entry) || isCabinStarter(entry)) return { ok: false, message: 'This room is not yours to build.' };
    if (entry.stage !== 'foundation') return { ok: false, message: 'Already built.' };
    if (isCabin(entry) && deps.canChangeCabinGeometry?.() === false) return { ok: false, message: 'Step outside before building a cabin room.' };
    if (isCabin(entry) && !homeRooms(entry.homeId).some(p => p.stage === 'built'
      && rectsAdjacent(entry.col, entry.row, entry.w, entry.h, p.col, p.row, p.w, p.h))) return { ok: false, message: 'Build the connecting cabin room first.' };
    if (isCabin(entry)) {
      const furnishing = beginRoomFurnishingEdit(entry,false,false);
      if (!furnishing?.ok) return furnishing || {ok:false,message:'Cabin furnishings could not be checked.'};
      const fixtures = captureExteriorFixtures(), planner = window.FarmhouseRoomPlanner;
      const partitions = planner.serialize();
      let error = '';
      try {
        entry.stage = 'built';
        const staged = stageCabinRoomEdit(entry,fixtures,furnishing);
        if (!staged.ok) error = staged.message;
        else {
          _rebuildAllStructureMeshes({skipFurnitureRecovery:true});
          if (!planner.cabinRoomsConnected(entry.homeId) || furnishing.validate?.() === false) error = 'The new room would obstruct a household furnishing, hearth or resident.';
          else if (deps.saveFarmLayout() === false) error = 'Could not save construction.';
        }
      } catch (e) {error = 'Cabin construction failed: '+(e?.message || e);}
      if (error) {
        furnishing.restore?.();
        planner.restore(partitions);
        _disposeMesh(entry._mesh);
        entry.stage = 'foundation';
        entry._mesh = _buildFoundationMesh(entry.col,entry.row,entry.w,entry.h);
        _rebuildAllStructureMeshes({skipFurnitureRecovery:true});
        return {ok:false,message:error+' The foundation was restored.'};
      }
      furnishing.commit?.();
    } else {
      entry.stage = 'built';
      _rebuildAllStructureMeshes();
      deps.saveFarmLayout();
    }
    return { ok: true, message: `🔨 ${label(entry)} construction complete!` };
  }

  function spawnEntry(entry) {
    if (isCabin(entry)) {
      const chimneys = (entry.features || []).filter(f => f.type === 'chimney').map(f => ({ ...f, invalid: false }));
      entry.features = [...(isCabinStarter(entry) ? [cabinDoor(entry)] : []), ...chimneys];
    } // Only the starter's stable entrance is derived; manually placed chimneys persist.
    entry._worldObj = _makeWorldObject(entry);
    entry._mesh = entry.stage === 'built' ? null : _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h);
    _registerFootprint(entry);
    if (entry.stage === 'built') _rebuildAllStructureMeshes();
  }

  // Seeds the always-present starter house — free, built immediately, no
  // foundation step (it's given, not bought). Called once per fresh farm.
  // Two pieces rather than one: a 4x3 main room plus a 3x3 annex touching
  // its full-height east edge, so a fresh farm already has two pieces for
  // the roof-axis vote / same-direction extension system above to resolve,
  // instead of needing a purchased deed before any of that is ever visible.
  function seedStarter(col, row) {
    const pieces = deps.getHousePieces();
    const mainW = 4, mainH = 3;
    // The main room is pinned to its own natural roof axis from creation —
    // see _roofAxisDecision's comment — so it's never at the mercy of the
    // annex's (or any later piece's) position, only the reverse. It also
    // starts with a chimney on its north (back) wall, opposite the
    // south-biased auto-entrance, which derives a hearth against that same
    // wall once the interior rebuilds — see computeInteriorLayout's hearths.
    const main = {
      id: 'house_starter', pieceKey: 'starter', col, row, w: mainW, h: mainH, stage: 'built',
      roofAxis: _naturalRoofAxis({ w: mainW, h: mainH }),
      features: [{ id: 'starter_chimney', type: 'chimney', lx: Math.floor(mainW / 2), ly: 0, side: 'north', autoGenerated: false, invalid: false }],
    };
    const annex = { id: 'house_starter_annex', pieceKey: 'starter', col: col + main.w, row, w: 3, h: 3, stage: 'built' };
    pieces.push(main, annex);
    [main, annex].forEach(entry => { entry._worldObj = _makeWorldObject(entry); _registerFootprint(entry); });
    _rebuildAllStructureMeshes();
    return main;
  }

  function previewDeedPlacement(pieceKey, col, row) {
    const def = deps.getPieceCatalog()[pieceKey];
    if (!def?.deedItem) return null;
    const homeId = window.FarmAccess?.householdHomeId?.() || null;
    const dimensions = deedDimensions(def, homeId);
    const candidate = { id: 'preview', col, row, ...dimensions, homeId };
    const allowed = deps.hasFarmPermission('alterFarm') && (!window.FarmAccess?.ownsHome || window.FarmAccess.ownsHome(homeId))
      && (deps.inventory[def.deedItem] || 0) > 0;
    return { ...candidate, valid: allowed && (homeId ? canPlaceCabinRoom(homeId, candidate) : canPlaceAt(col,row,candidate.w,candidate.h)) };
  }

  function placeDeed(pieceKey, col, row) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can build here." };
    const def = deps.getPieceCatalog()[pieceKey];
    if (!def || !def.deedItem) return { ok: false, message: 'Unknown house deed.' };
    if ((deps.inventory[def.deedItem] || 0) < 1) return { ok: false, message: `No ${def.label} in your bag.` };
    const homeId = window.FarmAccess?.householdHomeId?.() || null; // Only the active household receives the deed.
    if (window.FarmAccess?.ownsHome && !window.FarmAccess.ownsHome(homeId)) return { ok: false, message: 'You need a built home before adding rooms.' };
    const dimensions = deedDimensions(def, homeId);
    const entry = { id: 'housepiece_' + Math.random().toString(36).slice(2, 10), pieceKey, col, row, ...dimensions, stage: 'foundation',
      ...(homeId ? { homeId, cabinSlot: cabinForHome(homeId)?.cabinSlot } : {}) };
    if (homeId ? !canPlaceCabinRoom(homeId, entry) : !canPlaceAt(col, row, entry.w, entry.h)) {
      return { ok: false, message: 'Choose clear ground touching a built room of your own home, within its expansion limit.' };
    }
    deps.inventory[def.deedItem]--;
    deps.clampInventoryStack(def.deedItem);
    const pieces = deps.getHousePieces();
    pieces.push(entry);
    spawnEntry(entry);
    if (!homeId) {
      clearFootprint(col, row, entry.w, entry.h);
      deps.saveFarmLayout();
      deps.saveMemberWorldData();
      return { ok: true, message: `Placed a ${def.label} foundation. Interact with it to build.`, addition: entry };
    }
    // Cutting weeds never moves water; skip the farmhouse's recomputation.
    const restoreWeeds = cutCabinWeeds([entry]);
    const layoutSaved = deps.saveFarmLayout() !== false;
    const memberSaved = layoutSaved && deps.saveMemberWorldData() !== false;
    if (!layoutSaved || !memberSaved) {
      restoreWeeds();
      _unregisterFootprint(entry); _disposeMesh(entry._mesh);
      pieces.splice(pieces.indexOf(entry), 1);
      deps.inventory[def.deedItem]++;
      const rolledBack = !layoutSaved || deps.saveFarmLayout({ rollbackCabinFoundationId: entry.id }) !== false;
      if (!rolledBack) {
        // The primary layout still contains the foundation. Keep live state aligned with it rather than making a later capture erase housing.
        pieces.push(entry); deps.inventory[def.deedItem]--; spawnEntry(entry);
        deps.debugLog?.('House deed rollback failed: please save again before switching characters.', 'error');
        return { ok: false, message: 'Placement was saved but the inventory could not be saved. Please save again before switching characters.' };
      }
      return { ok: false, message: 'Could not save placement. Your deed was restored.' };
    }
    return { ok: true, message: `Placed a ${def.label} foundation. Interact with it to build.`, addition: entry };
  }

  function demolishVacantCabin(homeId) {
    const access = window.FarmAccess;
    if (!access?.canDemolishVacantCabin?.(homeId) || !deps.hasFarmPermission('alterFarm'))
      return {ok:false,message:'Only the owner may demolish an unassigned cabin. Finish pending farm jobs first.'};
    const starter = cabinForHome(homeId), rooms = homeRooms(homeId);
    if (!starter || starter.stage !== 'built') return {ok:false,message:'The cabin is not available.'};
    if (deps.canChangeCabinGeometry?.() === false || deps.canEmptyCabin?.(homeId) !== true)
      return {ok:false,message:'Step outside and wait for everyone to leave the cabin.'};
    if (cabinHasWindow(homeId) || deps.hasMountedCabinDecor?.(homeId))
      return {ok:false,message:'Remove all cabin windows and wall decorations first.'};
    const checked = window.FarmEditor?.prepareVacantCabinRemoval?.(homeId,rooms);
    if (!checked?.ok) return checked || {ok:false,message:'Cabin contents could not be verified.'};
    const original = deps.getHousePieces().slice(), planner = window.FarmhouseRoomPlanner;
    const partitions = planner.serialize(), fixtures = _fixtureInventory.slice(); // Rollback state; never recover furniture by deleting it.
    const features = original.map(piece => ({piece,features:(piece.features || []).map(f=>({...f}))}));
    try {
      for (const room of rooms) {
        _unregisterFeatureDoors(room);
        _unregisterFootprint(room);
        _disposeMesh(room._mesh); room._mesh = null;
        planner.onPieceRemoved(room.id);
        for (const f of room.features || []) if (f.type === 'chimney') _recoverFixture(f, room.id);
      }
      // Transfer already recovered architectural fixtures too. The starter
      // door is part of the free structure; built rooms/deeds are not refunded.
      _fixtureInventory = _fixtureInventory.map(f => f.homeId === homeId ? {...f,homeId:null} : f);
      deps.setHousePieces(original.filter(piece => piece.homeId !== homeId));
      _rebuildAllStructureMeshes({skipFurnitureRecovery:true});
      if (deps.saveFarmLayout({removeVacantCabin:checked.plan}) === false) throw new Error('Could not save cabin demolition.');
    } catch (error) {
      deps.getHousePieces().filter(piece=>piece.stage==='built').forEach(_unregisterFeatureDoors);
      deps.setHousePieces(original);
      for (const {piece,features:old} of features) piece.features = old;
      _fixtureInventory = fixtures;
      planner.restore(partitions);
      for (const room of rooms) {
        _registerFootprint(room);
        if (room.stage !== 'built' && !room._mesh) room._mesh = _buildFoundationMesh(room.col,room.row,room.w,room.h);
      }
      _rebuildAllStructureMeshes({skipFurnitureRecovery:true});
      deps.debugLog?.('Cabin demolition rejected: '+error.message,'error');
      return {ok:false,message:error.message+' Original cabin restored.'};
    }
    // Layout receipt is authoritative, even if a quota error prevents metadata
    // cleanup. Reconciliation on Play or the next owner action is idempotent.
    const finalized = access.finalizeCabinDemolitions();
    return {ok:true,message:finalized ? 'Vacant cabin demolished. Architectural fixtures recovered.'
      : 'Cabin demolished. Save records still need cleanup; Play or another owner action will retry.'};
  }

  function demolish(id) {
    const pieces = deps.getHousePieces();
    const entry = pieces.find(p => p.id === id);
    if (!entry || !canEditRoom(entry)) return { ok: false, message: 'This room is not yours to demolish.' };
    if (isCabin(entry)) return removeCabinRoom(entry);
    if (entry.pieceKey === 'starter') return { ok: false, message: "The original house can't be demolished." };
    if (!_preservesHouseConnections(pieces.filter(piece => piece.id !== id)))
      return { ok: false, message: 'Cannot demolish this room while it connects other rooms. Move those rooms first.' };
    const interiorRoom = window.FarmhouseRoomPlanner?.roomRect?.(entry); // Recover only this full-size section's actual indoor furniture, not a neighbor's offset floor.
    const recovered = entry.stage === 'built'
      ? deps.recoverFurnitureInInteriorRect(interiorRoom?.col ?? entry.col * 2, interiorRoom?.row ?? entry.row * 2,
          interiorRoom?.w ?? entry.w * 2, interiorRoom?.h ?? entry.h * 2)
      : 0;
    _unregisterFeatureDoors(entry);
    _unregisterFootprint(entry);
    _disposeMesh(entry._mesh);
    deps.setHousePieces(pieces.filter(p => p.id !== id));
    window.FarmhouseRoomPlanner?.onPieceRemoved?.(id); // Custom subdivisions belong to their wing; demolishing it removes their wall records.
    // Removing this piece can change its former neighbors' roof-axis vote
    // and/or same-direction extensions, not just its own geometry.
    _rebuildAllStructureMeshes();
    deps.saveFarmLayout();
    deps.saveMemberWorldData();
    const msg = recovered > 0
      ? `${label(entry)} demolished — ${recovered} furniture item${recovered === 1 ? '' : 's'} returned to farm storage.`
      : `${label(entry)} demolished.`;
    return { ok: true, message: msg };
  }

  // Moves the whole house cluster (every piece, starter plus any built/
  // foundation deeds) together by one rigid delta — mirrors FarmBuildings'
  // per-barn move(), just applied to every piece at once so their existing
  // relative arrangement (already valid — each piece was placed touching
  // another) never needs re-validating against itself. `newStarterCol/Row`
  // is the new position for the (main) starter piece; every other piece
  // keeps its offset from it.
  function moveHouse(newStarterCol, newStarterRow) {
    if (!deps.hasFarmPermission('alterFarm') || (window.FarmAccess?.ownsHome && !window.FarmAccess.ownsHome(null))) return { ok: false, message: 'Only the farmhouse owner can move this house.' };
    const pieces = farmhousePieces();
    const starter = pieces.find(p => p.id === 'house_starter');
    if (!starter) return { ok: false, message: 'House not found.' };
    const dCol = newStarterCol - starter.col, dRow = newStarterRow - starter.row;
    if (!dCol && !dRow) return { ok: false, message: 'Already there.' };

    // Unregister every piece's footprint/door first so the hazard/barn check
    // below doesn't trip over the house's own current tiles, then validate
    // every piece's new position before touching anything else.
    pieces.forEach(p => { _unregisterFeatureDoors(p); _unregisterFootprint(p); });
    const allClear = pieces.every(p => _footprintClearOfHazardsAndBarns(p.col + dCol, p.row + dRow, p.w, p.h));
    if (!allClear) {
      pieces.forEach(p => { _registerFootprint(p); _registerFeatureDoors(p); });
      return { ok: false, message: 'Cannot move the house there — needs clear, untilled ground for every room.' };
    }

    pieces.forEach(p => {
      const oldRect = { col: p.col, row: p.row, w: p.w, h: p.h };
      p.col += dCol; p.row += dRow;
      deps.transformFurnitureWithHousePiece?.(p.id, oldRect, { col: p.col, row: p.row, w: p.w, h: p.h }, false);
    });
    pieces.forEach(p => {
      _registerFootprint(p);
      clearFootprint(p.col, p.row, p.w, p.h);
      if (p.stage === 'foundation' && p._mesh) {
        p._mesh.position.set(p.col + p.w / 2, 0.07, p.row + p.h / 2);
      }
    });
    _rebuildAllStructureMeshes(); // rebuilds every built piece at its new position; also re-resolves/re-registers doors
    deps.saveFarmLayout();
    deps.saveMemberWorldData();
    return { ok: true, message: 'Moved the house.' };
  }

  // Read-only "would movePiece to (col,row) succeed" check — the piece's
  // OWN footprint/door are unregistered before testing and always
  // re-registered before returning, so a candidate spot that overlaps the
  // piece's OWN current position (extremely common with a drag interface —
  // most drags only nudge a piece a tile or two, so the new footprint
  // almost always overlaps the old one) doesn't spuriously read as
  // "occupied by something" and get rejected. Shared by movePiece's own
  // commit path and the live drag-preview ground/connectivity check in farm-panel.js.
  // Cabin window, hearth and resident checks run only at commit; do not scan
  // wall sidecars or rebuild indoor layouts on each preview frame.
  function canMovePieceTo(id, col, row) {
    const pieces = deps.getHousePieces();
    const entry = pieces.find(p => p.id === id);
    if (!entry || !canEditRoom(entry) || entry.id === 'house_starter') return false;
    if (isCabin(entry)) return canRearrangeCabinRoom(entry, { ...entry, col, row });
    const others = pieces.filter(p => p.id !== id);
    if (!_preservesHouseConnections(pieces.map(piece => piece.id === id ? { ...piece, col, row } : piece))) return false;
    _unregisterFeatureDoors(entry);
    _unregisterFootprint(entry);
    const ok = _footprintClearOfHazardsAndBarns(col, row, entry.w, entry.h)
      && !others.some(b => rectsOverlap(col, row, entry.w, entry.h, b.col, b.row, b.w, b.h))
      && others.some(b => !isCabin(b) && rectsAdjacent(col, row, entry.w, entry.h, b.col, b.row, b.w, b.h));
    _registerFootprint(entry);
    _registerFeatureDoors(entry);
    return ok;
  }

  // Moves one piece on its own (mirrors FarmBuildings' per-barn move()) —
  // only the main starter room ('house_starter') is excluded, since every
  // other piece (including the starter annex) is placed relative to it; use
  // moveHouse to reposition that anchor and drag the whole cluster together
  // instead. Every other piece, starter annex included, can be repositioned
  // independently as long as it ends up touching some other piece — same
  // rule canPlaceAt enforces for a brand-new placement — so the player can
  // freely rearrange rooms around the fixed anchor.
  function movePiece(id, newCol, newRow) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can move house pieces." };
    const pieces = deps.getHousePieces();
    const entry = pieces.find(p => p.id === id);
    if (!entry) return { ok: false, message: 'House piece not found.' };
    if (!canEditRoom(entry)) return { ok: false, message: 'This room cannot be edited here.' };
    if (isCabin(entry)) {
      if (newCol === entry.col && newRow === entry.row) return { ok: false, message: 'Already there.' };
      return rearrangeCabinRoom(entry, { col: newCol, row: newRow, w: entry.w, h: entry.h, authoredW: entry.authoredW, authoredH: entry.authoredH }, false);
    }
    if (entry.id === 'house_starter') return { ok: false, message: 'Move the whole house instead of the main room on its own.' };
    if (newCol === entry.col && newRow === entry.row) return { ok: false, message: 'Already there.' };
    if (!canMovePieceTo(id, newCol, newRow)) {
      return { ok: false, message: 'Cannot move there — needs clear, untilled ground and must keep connected rooms together.' };
    }

    _unregisterFeatureDoors(entry);
    _unregisterFootprint(entry);
    const oldRect = { col: entry.col, row: entry.row, w: entry.w, h: entry.h };
    entry.col = newCol; entry.row = newRow;
    deps.transformFurnitureWithHousePiece?.(entry.id, oldRect, { col: entry.col, row: entry.row, w: entry.w, h: entry.h }, false);
    _registerFootprint(entry);
    clearFootprint(entry.col, entry.row, entry.w, entry.h);
    if (entry.stage === 'foundation' && entry._mesh) {
      entry._mesh.position.set(entry.col + entry.w / 2, 0.07, entry.row + entry.h / 2);
    } else if (entry.stage === 'built') {
      // Rebuilds every built piece, not just this one — moving it can change
      // the roof-axis vote/same-direction extensions for whichever pieces it
      // used to (or now does) touch.
      _rebuildAllStructureMeshes();
    }
    deps.saveFarmLayout();
    deps.saveMemberWorldData();
    return { ok: true, message: `Moved ${label(entry)}.` };
  }

  // Rotates one piece 90° in place — everything except the main starter room
  // ('house_starter'), same exclusion as movePiece. Since every piece is a
  // simple axis-aligned rectangle rendered live by HousePieceGen.buildGroup
  // (roof direction is independently resolved per-cluster by the roof-axis
  // vote, never baked into oriented content), a 90° turn is exactly a w/h
  // swap around the piece's own footprint origin — no mesh/quaternion
  // rotation needed. Still re-validates against hazards/other pieces exactly
  // like movePiece, since swapping w/h can newly overlap a neighbor or push
  // the piece off clear ground even though its (col,row) origin is unchanged.
  function rotatePiece(id) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can rotate house pieces." };
    const pieces = deps.getHousePieces();
    const entry = pieces.find(p => p.id === id);
    if (!entry) return { ok: false, message: 'House piece not found.' };
    if (!canEditRoom(entry)) return { ok: false, message: 'This room cannot be edited here.' };
    if (isCabin(entry)) return rearrangeCabinRoom(entry, { col: entry.col, row: entry.row, w: entry.h, h: entry.w, authoredW: entry.authoredH, authoredH: entry.authoredW }, true);
    if (entry.id === 'house_starter') return { ok: false, message: "The main room can't be rotated on its own." };
    const newW = entry.h, newH = entry.w;
    if (!_preservesHouseConnections(pieces.map(piece => piece.id === id ? { ...piece, w: newW, h: newH } : piece)))
      return { ok: false, message: 'Cannot rotate this room because it would disconnect other rooms.' };

    const others = pieces.filter(p => p.id !== id);
    _unregisterFeatureDoors(entry);
    _unregisterFootprint(entry);
    const clear = _footprintClearOfHazardsAndBarns(entry.col, entry.row, newW, newH)
      && !others.some(b => rectsOverlap(entry.col, entry.row, newW, newH, b.col, b.row, b.w, b.h))
      && others.some(b => !isCabin(b) && rectsAdjacent(entry.col, entry.row, newW, newH, b.col, b.row, b.w, b.h));
    if (!clear) {
      _registerFootprint(entry);
      _registerFeatureDoors(entry);
      return { ok: false, message: 'Cannot rotate here — the turned footprint needs clear ground touching the rest of your house.' };
    }

    const oldRect = { col: entry.col, row: entry.row, w: entry.w, h: entry.h };
    entry.w = newW; entry.h = newH;
    deps.transformFurnitureWithHousePiece?.(entry.id, oldRect, { col: entry.col, row: entry.row, w: entry.w, h: entry.h }, true);
    _registerFootprint(entry);
    clearFootprint(entry.col, entry.row, entry.w, entry.h);
    if (entry.stage === 'foundation' && entry._mesh) {
      _disposeMesh(entry._mesh);
      entry._mesh = _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h);
    } else if (entry.stage === 'built') {
      // Rebuilds every built piece, not just this one — a rotated footprint
      // can change the roof-axis vote/same-direction extensions for whichever
      // pieces it used to (or now does) touch.
      _rebuildAllStructureMeshes();
    }
    deps.saveFarmLayout();
    deps.saveMemberWorldData();
    return { ok: true, message: `Rotated ${label(entry)}.` };
  }

  // Rotates a piece's ROOF ridge 90° — separate from rotatePiece (footprint
  // w/h swap): this never touches col/row/w/h, so it can't fail a clear-
  // ground/touching check and works on every built piece, including the
  // main starter room (footprint rotatePiece explicitly refuses). Pinning
  // (see _roofAxisDecision) means once a piece's roof has been rotated it
  // stays exactly there — including through drags/rotates of OTHER pieces —
  // until rotated again.
  function rotateRoofAxis(id) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can rotate a roof." };
    const pieces = deps.getHousePieces();
    const entry = pieces.find(p => p.id === id);
    if (!entry) return { ok: false, message: 'House piece not found.' };
    if (!canEditRoom(entry)) return { ok: false, message: 'This roof cannot be edited here.' };
    if (isCabin(entry) && deps.canChangeCabinGeometry?.() === false) return { ok: false, message: 'Step outside before changing the cabin roof.' };
    if (entry.stage !== 'built') return { ok: false, message: 'Build it first.' };
    const built = pieces.filter(p => p.stage === 'built' && (p.homeId || null) === (entry.homeId || null));
    const current = _roofAxisDecision(entry, built);
    const previous = entry.roofAxis; // Restore the previous explicit or auto axis if the save is rejected.
    entry.roofAxis = current === 'x' ? 'z' : 'x';
    if (isCabin(entry)) {
      if (!_commitCabinFixtureEdit(() => { entry.roofAxis = previous; }))
        return { ok: false, message: 'Could not save the roof. Original roof restored.' };
    } else { _rebuildAllStructureMeshes(); deps.saveFarmLayout(); }
    return { ok: true, message: `Rotated ${label(entry)}'s roof.` };
  }

  // Sets a piece's pinned roof axis without rebuilding or saving — for
  // restoring saved roofAxis values onto already-spawned pieces (the main
  // room/annex, which loadFarmLayout repositions in place rather than
  // recreating) during load, where the caller does one bulk
  // rebuildStructureMeshes() afterward instead of one per piece.
  function setRoofAxis(id, axis) {
    const entry = deps.getHousePieces().find(p => p.id === id);
    if (entry) entry.roofAxis = axis === 'x' || axis === 'z' ? axis : null;
  }

  // Whether (col,row) — a farm-grid tile, not a local piece offset — could
  // accept a NEW feature of `type`: must belong to some built piece, have
  // at least one exposed side, and not already hold a feature.
  function canPlaceFeatureAt(col, row) {
    const entry = deps.getHousePieces().find(p => p.stage === 'built' && col >= p.col && col < p.col + p.w && row >= p.row && row < p.row + p.h);
    if (!entry || !canEditRoom(entry)) return false;
    if (!_exposedSidesAt(col, row).length) return false;
    return !_featureOnLocalTile(entry, col - entry.col, row - entry.row);
  }

  // Places a manual entrance or chimney on whichever built piece owns
  // (col,row) — worldX/worldZ (fractional world coords, e.g. from the House
  // Layout editor's own screen-to-world conversion) pick which of that
  // tile's exposed sides the feature faces (nearest edge to the actual tap)
  // and, for an entrance, which of the wall tile's two interior sub-cells
  // its exit nub centers on. Consumes a matching recovered fixture from
  // the architectural inventory first if one exists, reusing its identity,
  // exactly like the reference demo.
  function placeFeature(col, row, worldX, worldZ, type) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can do that." };
    const entry = deps.getHousePieces().find(p => p.stage === 'built' && col >= p.col && col < p.col + p.w && row >= p.row && row < p.row + p.h);
    if (!entry || !canEditRoom(entry)) return { ok: false, message: 'That tile is not part of an editable household room.' };
    if (!['entrance', 'chimney'].includes(type)) return { ok: false, message: 'Unknown architectural fixture.' };
    if (isCabin(entry) && (type !== 'chimney' || deps.canChangeCabinGeometry?.() === false))
      return { ok: false, message: 'Cabin entrances are fixed. Step outside to place a chimney.' };
    const sides = _exposedSidesAt(col, row);
    if (!sides.length) return { ok: false, message: 'That tile is not on the outer edge of the house — entrances and chimneys need an exposed wall.' };
    const lx = col - entry.col, ly = row - entry.row;
    if (_featureOnLocalTile(entry, lx, ly)) return { ok: false, message: 'That tile already has an entrance or chimney — remove it first.' };
    const fx = Math.min(0.9999, Math.max(0, worldX - col)), fz = Math.min(0.9999, Math.max(0, worldZ - row));
    const distance = { north: fz, south: 1 - fz, west: fx, east: 1 - fx };
    const orderedSides = [...sides].sort((a, b) => distance[a] - distance[b]);
    // An exposed side (no OTHER PIECE in the way) can still have its
    // exterior tile blocked by a plain farm decoration (tree, rock, ...) —
    // that would leave the door silently unregistered (see
    // _entranceExteriorClear) even though the feature itself looks valid,
    // so an entrance tries every exposed side nearest-tap-first and only
    // fails if none of them are actually clear. Chimneys don't register
    // anything on their exterior tile, so they just take the nearest side.
    const side = type === 'entrance'
      ? orderedSides.find(s => _entranceExteriorClear(entry, { lx, ly, side: s })) || null
      : (orderedSides[0] || null);
    if (!side) return { ok: false, message: 'The ground just outside every exposed side of that tile is blocked — try a different spot.' };
    const edgeSlot = (side === 'north' || side === 'south') ? (fx < 0.5 ? 0 : 1) : (fz < 0.5 ? 0 : 1);
    const candidate = { type, lx, ly, side, edgeSlot: type === 'entrance' ? edgeSlot : undefined, autoGenerated: false, invalid: false };
    if (isCabin(entry) && window.HouseWindowLinkage?.featureOverlapsWindow?.(entry, candidate)) return { ok: false, message: 'That wall slot already has a window or mounted decoration.' };
    if (isCabin(entry)) {
      const hearth=_chimneyHearthPlacement(entry,candidate); // Test the actual full-size interior wall as well as the compact exterior slot.
      if (window.HouseWindowLinkage?.hearthOverlapsWindow?.(hearth)) return {ok:false,message:'The interior fireplace would cover an existing window.'};
      if (deps.canPlaceCabinHearth?.(hearth, entry.homeId) !== true)
        return { ok: false, message: 'The interior hearth needs two clear floor cells away from doors, residents and furniture.' };
    }
    const previousInventory = [..._fixtureInventory]; // Only mutate durable fixture storage after validation.
    const recovered = _takeFixtureFromInventory(type, entry.homeId || null);
    if (!Array.isArray(entry.features)) entry.features = [];
    const feature = { ...candidate, id: recovered?.id || (type + '_' + Math.random().toString(36).slice(2, 9)) };
    entry.features.push(feature);
    if (isCabin(entry)) {
      if (!_commitCabinFixtureEdit(() => { entry.features = entry.features.filter(f => f !== feature); _fixtureInventory = previousInventory; }))
        return { ok: false, message: 'Could not save the chimney. Original layout restored.' };
    } else { _rebuildAllStructureMeshes(); deps.saveFarmLayout(); }
    return { ok: true, message: `${type === 'chimney' ? 'Chimney' : 'Entrance'} placed${recovered ? ' (restored from storage)' : ''}, facing ${side}.` };
  }

  function _commitCabinFixtureEdit(rollback) {
    try {
      _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
      if (deps.saveFarmLayout() !== false) return true;
    } catch (error) { deps.debugLog?.('Cabin fixture edit failed: ' + error.message, 'error'); }
    rollback();
    _rebuildAllStructureMeshes({ skipFurnitureRecovery: true });
    return false;
  }

  // Removes whichever manual feature sits at farm tile (col,row) and
  // recovers it into the architectural inventory. Auto-derived entrances
  // can't be removed this way (there's nothing to recover — place a manual
  // entrance instead and the auto one disappears on its own).
  function removeFeatureAt(col, row) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can do that." };
    const entry = deps.getHousePieces().find(p => p.stage === 'built' && col >= p.col && col < p.col + p.w && row >= p.row && row < p.row + p.h);
    if (!entry || !canEditRoom(entry)) return { ok: false, message: 'No editable entrance or chimney there.' };
    const f = _featureOnLocalTile(entry, col - entry.col, row - entry.row);
    if (!f) return { ok: false, message: 'No entrance or chimney there.' };
    if (isCabin(entry) && (f.type !== 'chimney' || deps.canChangeCabinGeometry?.() === false))
      return { ok: false, message: 'Cabin entrances are fixed. Step outside to remove a chimney.' };
    if (f.autoGenerated) return { ok: false, message: 'That entrance is automatic — place a manual one elsewhere and it will disappear on its own.' };
    const previous = entry.features, previousInventory = [..._fixtureInventory];
    entry.features = entry.features.filter(x => x.id !== f.id);
    _recoverFixture(f, entry.id, entry.homeId || null);
    if (isCabin(entry)) {
      if (!_commitCabinFixtureEdit(() => { entry.features = previous; _fixtureInventory = previousInventory; }))
        return { ok: false, message: 'Could not save removal. Original chimney restored.' };
    } else { _rebuildAllStructureMeshes(); deps.saveFarmLayout(); }
    return { ok: true, message: `${f.type === 'chimney' ? 'Chimney' : 'Entrance'} removed and stored — place it elsewhere any time.` };
  }

  function getInteriorShiftableFeatures() {
    return deps.getHousePieces().filter(entry => entry.stage === 'built' && !isCabin(entry) && canEditRoom(entry)).flatMap(entry =>
      (entry.features || []).filter(feature => !feature.invalid && (feature.type === 'entrance' || feature.type === 'chimney'))
        .map(feature => ({ pieceId: entry.id, featureId: feature.id, type: feature.type,
          label: feature.type === 'chimney' ? 'Fireplace' : 'Entrance',
          interiorShift: Math.max(-1, Math.min(1, Math.trunc(Number(feature.interiorShift) || 0))),
          autoGenerated: !!feature.autoGenerated })));
  }

  function shiftInteriorFeature(pieceId, featureId, direction) {
    if (!deps?.hasFarmPermission?.('alterFarm')) return { ok: false, message: 'You do not have permission to adjust farmhouse fixtures.' };
    const entry = deps.getHousePieces().find(piece => piece.id === pieceId && piece.stage === 'built');
    const feature = canEditRoom(entry) && !isCabin(entry) && entry?.features?.find(item => item.id === featureId && !item.invalid
      && (item.type === 'entrance' || item.type === 'chimney'));
    const step = Math.sign(Number(direction) || 0);
    if (!feature || !step) return { ok: false, message: 'That farmhouse fixture cannot be shifted.' };
    const current = Math.max(-1, Math.min(1, Math.trunc(Number(feature.interiorShift) || 0)));
    const baseSlot = feature.edgeSlot === 0 ? 0 : 1;
    const rightAlongPositive = feature.side === 'north' || feature.side === 'east';
    const minShift = Math.max(-1, feature.type === 'entrance' ? (rightAlongPositive ? -baseSlot : baseSlot - 1) : -1);
    const maxShift = Math.min(1, feature.type === 'entrance' ? (rightAlongPositive ? 1 - baseSlot : baseSlot) : 1);
    const next = Math.max(minShift, Math.min(maxShift, current + step));
    if (next === current) return { ok: false, message: 'The interior fixture has reached its adjustment limit.' };
    feature.interiorShift = next; // Positive means right when viewed from inside facing the fixture wall.
    _rebuildAllStructureMeshes();
    deps.saveFarmLayout();
    return { ok: true, message: feature.type === 'chimney' ? 'Interior fireplace shifted.' : 'Interior entrance shifted.' };
  }

  function getFixtureInventory(homeId) { return _fixtureInventory.filter(x => homeId === undefined || (x.homeId || null) === homeId).map(x => ({ ...x })); }
  // Restores the fixture inventory from a save — replaces whatever's
  // currently held (called once at load, before any placement happens).
  function loadFixtureInventory(saved) {
    _fixtureInventory = Array.isArray(saved) ? saved.map(x => ({ ...x })) : [];
  }
  // Restores a piece's saved features onto an already-spawned entry (the
  // main room/annex, which loadFarmLayout repositions in place rather than
  // recreating) without rebuilding — the caller does one bulk
  // rebuildStructureMeshes() afterward instead of one per piece, same
  // pattern as setRoofAxis.
  function setFeatures(id, features) {
    const entry = deps.getHousePieces().find(p => p.id === id);
    if (entry && !isCabin(entry)) entry.features = Array.isArray(features) ? features.map(f => ({ ...f })) : [];
  }

  function clearAll() {
    const pieces = deps.getHousePieces();
    pieces.forEach(entry => { _unregisterFeatureDoors(entry); _unregisterFootprint(entry); _disposeMesh(entry._mesh); });
    _extensionProxyMeshes.forEach(m => _disposeMesh(m));
    _extensionProxyMeshes = [];
    deps.setHousePieces([]);
  }

  function getPieceRects() {
    return deps.getHousePieces().map(e => ({ col: e.col, row: e.row, w: e.w, h: e.h }));
  }

  // ── Merged-interior geometry ─────────────────────────────────────────
  // 3-interior-cell-wide × 1-deep threshold strip immediately outside the
  // feature's own wall tile's doubled interior block, centered on the
  // feature — the exact convention proven by the reference modular-
  // farmhouse join demo's entranceNubCells(). `edgeSlot` (which of the wall
  // tile's 2 interior sub-cells the strip centers on) is fixed at 1 for
  // auto-derived entrances, but reflects where the player actually tapped
  // for a manually placed one (see placeFeature).
  function _entranceNubCells(entry, f) {
    if (isCabin(entry)) { const rect = window.FarmhouseRoomPlanner.roomRect(entry); return [{ c: rect.col + 5, r: rect.row + rect.h }]; }
    const room = window.FarmhouseRoomPlanner?.roomRect?.(entry); // Exterior positions remain untouched; indoor origin includes room-only separation.
    const gx = (room?.col ?? entry.col * 2) + f.lx * 2, gy = (room?.row ?? entry.row * 2) + f.ly * 2;
    const slot = Math.max(0, Math.min(1, (f.edgeSlot === 0 ? 0 : 1) + (Math.trunc(Number(f.interiorShift) || 0) * ((f.side === 'north' || f.side === 'east') ? 1 : -1))));
    // Exactly one floorless exit marker per entrance; the door is rendered
    // at the floor boundary using InteriorDoorTiles, like an authored church.
    if (f.side === 'north') return [{ c: gx + slot, r: gy - 1 }];
    if (f.side === 'south') return [{ c: gx + slot, r: gy + 2 }];
    if (f.side === 'west') return [{ c: gx - 1, r: gy + slot }];
    return [{ c: gx + 2, r: gy + slot }];
  }
  // One interior cell inward from the nub's center — where the player
  // spawns when entering through this feature's door.
  function _entranceEnterCell(entry, f) {
    if (isCabin(entry)) { const rect = window.FarmhouseRoomPlanner.roomRect(entry); return { c: rect.col + 5, r: rect.row + rect.h - 1 }; }
    const room = window.FarmhouseRoomPlanner?.roomRect?.(entry); // Exterior positions remain untouched; indoor origin includes room-only separation.
    const gx = (room?.col ?? entry.col * 2) + f.lx * 2, gy = (room?.row ?? entry.row * 2) + f.ly * 2;
    const slot = Math.max(0, Math.min(1, (f.edgeSlot === 0 ? 0 : 1) + (Math.trunc(Number(f.interiorShift) || 0) * ((f.side === 'north' || f.side === 'east') ? 1 : -1))));
    if (f.side === 'north') return { c: gx + slot, r: gy };
    if (f.side === 'south') return { c: gx + slot, r: gy + 1 };
    if (f.side === 'west')  return { c: gx, r: gy + slot };
    return { c: gx + 1, r: gy + slot };
  }
  const HEARTH_YAW = { north: 0, east: -Math.PI / 2, south: Math.PI, west: Math.PI / 2 };
  // World-space (interior-grid-unit) center + facing for a chimney's
  // derived hearth, glued to the same wall the chimney backs onto — exact
  // port of the reference demo's derivedHearthGroup positioning.
  function cabinHearthAlong(entry,f,room) {
    const horizontal = f.side==='north' || f.side==='south';
    const length = horizontal ? room.w : room.h;
    const tile = horizontal ? f.lx : f.ly, outer = horizontal ? entry.w : entry.h;
    const shift = Math.max(-1,Math.min(1,Math.trunc(Number(f.interiorShift)||0)))
      * (f.side==='north'||f.side==='east'?1:-1);
    return Math.max(1,Math.min(length-1,Math.round((tile+0.5)*length/outer)+shift));
  }
  function _chimneyHearthPlacement(entry, f) {
    const room = window.FarmhouseRoomPlanner?.roomRect?.(entry); // Hearth follows its room without modifying its exterior chimney.
    if (isCabin(entry)) {
      // A compact cell represents up to four indoor cells. Project its
      // centre onto the actual authored room edge, never a padded exterior.
      const along = cabinHearthAlong(entry,f,room);
      let cx = room.col + along, cz = room.row + along;
      if (f.side === 'north') cz = room.row + 0.5;
      else if (f.side === 'south') cz = room.row + room.h - 0.5;
      else if (f.side === 'west') cx = room.col + 0.5;
      else if (f.side === 'east') cx = room.col + room.w - 0.5;
      return { pieceId: entry.id, featureId: f.id, cx, cz, yaw: HEARTH_YAW[f.side] ?? 0 };
    }
    const gx = (room?.col ?? entry.col * 2) + f.lx * 2, gy = (room?.row ?? entry.row * 2) + f.ly * 2;
    const shift = Math.max(-1, Math.min(1, Math.trunc(Number(f.interiorShift) || 0))) * ((f.side === 'north' || f.side === 'east') ? 1 : -1); // Positive shifts to the viewer's right from inside the room.
    let cx = gx + 1, cz = gy + 0.5;
    if (f.side === 'south') { cx = gx + 1 + shift; cz = gy + 1.5; }
    else if (f.side === 'west') { cx = gx + 0.5; cz = gy + 1 + shift; }
    else if (f.side === 'east') { cx = gx + 1.5; cz = gy + 1 + shift; }
    else cx += shift;
    return { pieceId: entry.id, featureId: f.id, cx, cz, yaw: HEARTH_YAW[f.side] ?? 0 };
  }

  // Returns { floorSet, exitSet, doors, hearths } for every BUILT piece —
  // the union of every piece's doubled footprint block, plus each valid
  // entrance feature's exit-nub strip (also folded into floorSet so the
  // threshold is walkable, and into exitSet so InteriorSceneBuilder.
  // buildWallPanels knows not to wall off that opening), plus each valid
  // chimney feature's derived hearth placement. `doors` is one entry per
  // entrance feature (a piece can have more than one), for enterInterior(pieceId).
  function computeInteriorLayout() {
    const floorSet = new Set(), exitSet = new Set(), doors = [], hearths = [];
    window.FarmhouseRoomPlanner?.layoutBuiltRooms?.(deps.getHousePieces()); // Resolve all indoor room origins before supplying floor/door positions.
    for (const entry of deps.getHousePieces()) {
      if (entry.stage !== 'built') continue;
      const room = window.FarmhouseRoomPlanner?.roomRect?.(entry); // Preserve the complete doubled footprint for each individual section.
      const bx = room?.col ?? entry.col * 2, by = room?.row ?? entry.row * 2;
      const w = room?.w ?? entry.w * 2, h = room?.h ?? entry.h * 2;
      for (let r = 0; r < h; r++) for (let c = 0; c < w; c++) floorSet.add((bx + c) + ',' + (by + r));
      (entry.features || []).forEach(f => {
        if (f.invalid) return;
        if (f.type === 'entrance') {
          if (!f._doorObj) return; // no farm-side entrance registered for this feature
          const nub = _entranceNubCells(entry, f);
          const enter = _entranceEnterCell(entry, f);
          nub.forEach(q => exitSet.add(q.c + ',' + q.r)); // Outside floor; one exit per door.
           doors.push({ pieceId: entry.id, featureId: f.id, enter, side: f.side, exitCells: nub.map(q => q.c + ',' + q.r) });
        } else if (f.type === 'chimney') {
          hearths.push(_chimneyHearthPlacement(entry, f));
        }
      });
    }
    return window.FarmhouseRoomPlanner?.apply?.({ floorSet, exitSet, doors, hearths }, deps.getHousePieces()) || { floorSet, exitSet, doors, hearths };
  }

  // NPC links use the same resolved physical doors and room landing cells as
  // player travel. Recomputed only when the house geometry changes.
  function npcHouseTransitions(doors) {
    const result = [];
    for (const door of doors || []) {
      const entry = deps.getHousePieces().find(piece => piece.id === door.pieceId);
      const feature = entry?.features?.find(item => item.id === door.featureId);
      if (feature?.invalid || !feature?._doorObj || !feature._approachKey) continue;
      const [c, r] = feature._approachKey.split(',').map(Number);
      if (![c, r, door.enter?.c, door.enter?.r].every(Number.isFinite)) continue;
      const homeId = entry.homeId || null; // A cabin is a distinct route endpoint inside the shared scene.
      result.push({ area: 'farm', col: c, row: r, target: 'interior', targetCol: door.enter.c, targetRow: door.enter.r, homeId },
        { area: 'interior', col: door.enter.c, row: door.enter.r, target: 'farm', targetCol: c, targetRow: r, homeId });
    }
    return result;
  }

  // Which entrance the player last went in by. Leaving the interior returns
  // the player to where they stood when entering (game.js's farmPlayerSave),
  // so this is also the door they come back out of — DoorstepVisits puts
  // waiting visitors outside it. Recorded by each door's Enter action and by
  // js/farmhouse-login-spawn.js for the login-inside-the-house case.
  let _lastEnteredEntrance = null;
  function recordEnteredEntrance(pieceId, featureId) {
    _lastEnteredEntrance = pieceId && featureId ? { pieceId, featureId } : null;
  }
  function lastEnteredEntrance() {
    return _lastEnteredEntrance ? { ..._lastEnteredEntrance } : null;
  }

  // QA/console hook — inspects each piece's resolved architectural features
  // without needing to poke module-private fields directly.
  function debugPieceFeatures() {
    return deps.getHousePieces().map(e => ({
      id: e.id, homeId: e.homeId || null, pieceKey: e.pieceKey, stage: e.stage,
      features: (e.features || []).map(f => ({
        id: f.id, type: f.type, lx: f.lx, ly: f.ly, side: f.side, edgeSlot: f.edgeSlot,
        autoGenerated: !!f.autoGenerated, invalid: !!f.invalid, hasDoorObj: !!f._doorObj,
        doorTile: f._doorKey || null, approachTile: f._approachKey || null,
      })),
    }));
  }

  // How a set of same-level rooms roofs itself: each room's ridge axis, roof
  // rectangle and shared-wall cuts, plus the bridging and cross-gable pieces.
  // Pure; also used by ruined fort canopies (js/ruined-fort-canopy.js).
  function roofPlan(rooms, options) {
    const exts = _sameDirectionExtensions(rooms);
    return {
      rooms: rooms.map(room => ({ room, axis: _roofAxisDecision(room, rooms), roofRect: _renderRectFor(room, exts), wallCuts: _sharedWallCutsFor(room, rooms) })),
      bridges: exts.filter(e => !e.fullSourceSide).map(e => ({ sourceId: e.sourceId, axis: e.axis, rect: _partialExtensionRect(e, rooms) })).filter(b => b.rect && b.rect.w > 0 && b.rect.h > 0),
      crossGables: _crossGableConnections(rooms).map(join => ({ sourceId: join.sourceId, piece: _crossGablePiece(join, rooms, options) })).filter(c => c.piece),
    };
  }

  window.HousePieces = {
    roofPlan,
    CABIN_SIZE, OLD_CABIN_W, cabinForHome, canPlaceCabinAt, placeCabin, moveCabin, widenOldCabins, demolishVacantCabin, npcHouseTransitions,
    init,
    canPlaceAt,
    clearFootprint,
    label,
    spawnEntry,
    seedStarter,
    placeDeed, previewDeedPlacement,
    build,
    demolish,
    moveHouse,
    movePiece,
    canMovePieceTo,
    rotatePiece,
    rotateRoofAxis,
    setRoofAxis,
    canPlaceFeatureAt,
    placeFeature,
    removeFeatureAt,
    getFixtureInventory,
    getInteriorShiftableFeatures,
    shiftInteriorFeature,
    loadFixtureInventory,
    setFeatures,
    rebuildStructureMeshes: _rebuildAllStructureMeshes,
    clearAll,
    getPieceRects,
    computeInteriorLayout,
    getExteriorRenderRect,
    debugPieceFeatures,
    recordEnteredEntrance,
    lastEnteredEntrance,
  };
})();
