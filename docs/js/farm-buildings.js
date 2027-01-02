(() => {
  'use strict';

  // Farm buildings: barns (movable, buildable via the Farm tab). Barn visuals
  // are authored house-piece JSONs, one per tier; the player's modular house
  // remains owned by HousePieces. This module intentionally owns barn-specific
  // asset readiness, placement footprints, world registration, and livestock
  // proximity so those concerns stay out of game.js.
  const BARN_PIECES = {
    small:  { file: 'config/pieces/barn-small.json',  w: 4, h: 3 },
    medium: { file: 'config/pieces/barn-medium.json', w: 4, h: 5 },
    large:  { file: 'config/pieces/barn-large.json',  w: 6, h: 5 },
  };

  let deps = null, blockedTileTypes;
  let _sharedFarmStructureAssetPromise = null; // Used to make the real brick/shingle upgrade one shared readiness boundary for barns and the player house.

  function _pieceDef(tier) { return BARN_PIECES[tier] || BARN_PIECES.small; }

  // All rotations use the same clockwise quarter-turn in farm-grid coordinates.
  function rotationOf(entry) { return Number.isInteger(entry?.rot) ? ((entry.rot % 4) + 4) % 4 : 0; }
  const cardinalSides = ['north', 'east', 'south', 'west']; // Used for walls, doorways and incubator attachments.
  function rotateSide(side, turns = 1) {
    const i = cardinalSides.indexOf(side); // Preserve non-cardinal metadata.
    return i < 0 ? side : cardinalSides[(i + turns + 4) % 4];
  }
  function rotateRect(rect, origin) {
    return { col: origin.col + origin.h - (rect.row - origin.row) - rect.h,
      row: origin.row + rect.col - origin.col, w: rect.h, h: rect.w };
  }
  function localJoin(entry, join) {
    // Shared edges are found in world coordinates, but authored walls are cut before rendering rotates them.
    let side = join.side, w = entry.w, h = entry.h; // Current dimensions during inverse rotation.
    let rect = side === 'north' || side === 'south'
      ? { col: join.start, row: side === 'north' ? 0 : h - 1, w: join.end - join.start, h: 1 }
      : { col: side === 'west' ? 0 : w - 1, row: join.start, w: 1, h: join.end - join.start };
    for (let i = 0; i < (4 - rotationOf(entry)) % 4; i++) {
      rect = rotateRect(rect, { col: 0, row: 0, w, h });
      [w, h] = [h, w];
      side = rotateSide(side);
    }
    const horizontal = side === 'north' || side === 'south'; // Authored interval axis.
    const start = horizontal ? rect.col : rect.row;
    return { side, start, end: start + (horizontal ? rect.w : rect.h) };
  }

  function _applySharedFarmStructureTints() {
    if (!deps?.houseWallBuilder || typeof HousePieceGen === 'undefined') return;
    deps.houseWallBuilder.tintDefaultGlb?.('assets/textures/carved_smooth.png', '#4d4d4d');
    HousePieceGen.tintShingleMaterial?.('assets/textures/carved_smooth.png', '#7d7355');
  }

  // WallBuilder intentionally lets structures render immediately with a brown
  // placeholder when Roughbrick1.glb is still loading. The old farm path only
  // rebuilt the player house when the *shingle* GLB became ready, so if shingles
  // won that race the rebuilt house permanently retained placeholder bricks.
  // Treat both shared structure assets as one boundary, queue the texture tint
  // before loading, then rebuild every already-built farm structure once both
  // real templates are available. Town/zone buildings already do the same thing.
  function _ensureSharedFarmStructureAssets() {
    if (_sharedFarmStructureAssetPromise || !deps?.houseWallBuilder || typeof HousePieceGen === 'undefined') return _sharedFarmStructureAssetPromise;
    _applySharedFarmStructureTints();
    _sharedFarmStructureAssetPromise = Promise.all([
      deps.houseWallBuilder.loadDefaultGlb(),
      HousePieceGen.loadShingleGlb('assets/models/'),
    ]).then(() => {
      _applySharedFarmStructureTints();
      for (const entry of deps.getFarmBuildings()) {
        if (entry.stage === 'built') _buildStructureMesh(entry);
      }
      window.HousePieces?.rebuildStructureMeshes?.();
      deps.debugLog?.('Farm structures: upgraded to textured brick + shingle assets.');
    }).catch(error => {
      _sharedFarmStructureAssetPromise = null;
      deps.debugLog?.(`Farm structure asset upgrade failed: ${error?.message || error}`, 'warn');
    });
    return _sharedFarmStructureAssetPromise;
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    blockedTileTypes = new Set([
      deps.TileType.TRENCH, deps.TileType.TILLED, deps.TileType.RAISED, deps.TileType.PADDY,
      deps.TileType.RIVER, deps.TileType.STREAM, deps.TileType.WATERFALL, deps.TileType.RAMP,
    ]);
    _ensureSharedFarmStructureAssets();
  }

  // The shared farm occupancy map is maintained by each structure's own
  // placement/load/move/rotation/removal code. Query it directly rather than
  // building a second collision index or depending on asynchronously loaded meshes.
  function isRegisteredCollisionTile(col, row) {
    const object = deps?.worldObjects?.get(col + ',' + row); // Used by the common farm movement/projectile tile query.
    return object?.type === 'farm_production' || object?.type === 'barn_addition' || object?.blocksMovement === true;
  }

  function rectsOverlap(aCol, aRow, aW, aH, bCol, bRow, bW, bH) {
    return aCol < bCol + bW && aCol + aW > bCol && aRow < bRow + bH && aRow + aH > bRow;
  }

  // excludeId may be one id or a Set of ids (a structure moving as one rigid group).
  function canPlaceAt(col, row, w, h, excludeId) {
    if (![col,row,w,h].every(Number.isInteger) || w < 1 || h < 1) return false;
    const excluded = id => excludeId instanceof Set ? excludeId.has(id) : id === excludeId;
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    if (col < minCol || row < 0 || col + w > cols || row + h > rows) return false;
    const grid = deps.getGrid();
    for (let r = row; r < row + h; r++) {
      for (let c = col; c < col + w; c++) {
        const tile = grid[r]?.[c];
        if (!tile || blockedTileTypes.has(tile.type) || tile.crop) return false;
        const obj = deps.worldObjects.get(c + ',' + r);
        if (obj && !excluded(obj.id)) return false;
      }
    }
    for (const h2 of deps.getHousePieceRects()) {
      if (rectsOverlap(col, row, w, h, h2.col, h2.row, h2.w, h2.h)) return false;
    }
    for (const b of deps.getFarmBuildings()) {
      if (excluded(b.id)) continue;
      if (rectsOverlap(col, row, w, h, b.col, b.row, b.w, b.h)) return false;
    }
    return true;
  }

  function clearFootprint(col, row, w, h) {
    const grid = deps.getGrid();
    const cleared = []; // Record only the mutated cosmetic/terrain cells for failed plan placement.
    for (let r = row; r < row + h; r++) {
      for (let c = col; c < col + w; c++) {
        const tile = grid[r]?.[c];
        if (tile && (tile.type === deps.TileType.ROCK || tile.type === deps.TileType.SHRUB || tile.type === deps.TileType.WEEDS)) {
          cleared.push({ c, r, type: tile.type });
          tile.type = deps.TileType.GRASS;
          deps.markTileDirty(c, r);
        }
      }
    }
    window.WaterSystem?.invalidateFarmWaterVisuals?.(); // Building placement does not advance rain, silting or irrigation.
    return cleared;
  }
  function restoreFootprint(cleared) {
    for (const cell of cleared || []) {
      const tile = deps.getGrid()[cell.r]?.[cell.c];
      if (!tile) continue;
      tile.type = cell.type; deps.markTileDirty(cell.c, cell.r);
    }
    window.WaterSystem?.invalidateFarmWaterVisuals?.();
  }

  // Each barn tier has its own authored piece and cache. The three supplied
  // v37 pieces share the Highland visual language but intentionally differ
  // in footprint: Small 4x3, Medium 4x5, Large 6x5.
  const _barnPiecePromises = new Map();
  function _loadBarnPiece(tier) {
    const key = BARN_PIECES[tier] ? tier : 'small';
    if (!_barnPiecePromises.has(key)) {
      _barnPiecePromises.set(key, fetch(_pieceDef(key).file).then(r => {
        if (!r.ok) throw new Error(`${r.status} ${r.statusText}`);
        return r.json();
      }).catch(e => {
        _barnPiecePromises.delete(key);
        deps.debugLog(`Barn piece load error (${key}): ${e}`, 'warn');
        return null;
      }));
    }
    return _barnPiecePromises.get(key);
  }

  // The editor stores green entry-tunnel tiles in footprint metadata. Barn
  // source pieces deliberately keep those markers but omit previously baked
  // tunnel faces so this runtime pass can generate one continuous mouth from
  // an adjacent run. This avoids preserving the old "first tile is a doorway,
  // second tile is a solid wall" export bug in existing v37 files.
  function _clonePiece(piece) {
    return JSON.parse(JSON.stringify(piece?.currentPiece || piece));
  }

  function _lerp3(a, b, t) {
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  }

  function _entryRun(piece) {
    const fp = piece?.footprint;
    const cells = fp?.cells || [];
    const ext = fp?.extensions || {};
    const regular = Array.isArray(ext.entryTunnels) ? ext.entryTunnels : [];
    const tall = Array.isArray(ext.tallEntryTunnels) ? ext.tallEntryTunnels : [];
    const source = tall.length ? tall : regular;
    if (!cells.length || !source.length) return null;

    const minX = Math.min(...cells.map(c => c.x)), maxX = Math.max(...cells.map(c => c.x));
    const minY = Math.min(...cells.map(c => c.y)), maxY = Math.max(...cells.map(c => c.y));
    const sides = [
      { side: 'south', cells: source.filter(c => c.y === maxY), axis: 'x' },
      { side: 'north', cells: source.filter(c => c.y === minY), axis: 'x' },
      { side: 'east',  cells: source.filter(c => c.x === maxX), axis: 'y' },
      { side: 'west',  cells: source.filter(c => c.x === minX), axis: 'y' },
    ].filter(s => s.cells.length);
    if (!sides.length) return null;

    const picked = sides.sort((a, b) => b.cells.length - a.cells.length)[0];
    const sorted = picked.cells.slice().sort((a, b) => a[picked.axis] - b[picked.axis]);
    let best = [], run = [];
    for (const cell of sorted) {
      if (!run.length || cell[picked.axis] === run[run.length - 1][picked.axis] + 1) run.push(cell);
      else { if (run.length > best.length) best = run; run = [cell]; }
    }
    if (run.length > best.length) best = run;
    return { side: picked.side, cells: best, heightScale: tall.length ? 1.5 : 1 };
  }

  function _wallSideMap(faces) {
    const walls = faces.filter(f => f.tag === 'wall' && f.highlandFrustumWall && !f.gableEnd);
    if (!walls.length) return new Map();
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const f of walls) {
      for (const p of [f.v[0], f.v[3]]) {
        minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2]);
      }
    }
    const map = new Map();
    for (const f of walls) {
      const cx = (f.v[0][0] + f.v[3][0]) / 2, cz = (f.v[0][2] + f.v[3][2]) / 2;
      const d = { north: Math.abs(cz - minZ), south: Math.abs(cz - maxZ), west: Math.abs(cx - minX), east: Math.abs(cx - maxX) };
      map.set(f, Object.entries(d).sort((a, b) => a[1] - b[1])[0][0]);
    }
    return map;
  }

  function _cutWallForEntryRun(faces, run, piece) {
    const sideMap = _wallSideMap(faces);
    const target = faces.find(f => sideMap.get(f) === run.side);
    if (!target || !run.cells.length) return faces;

    const tile = Math.max(0.0001, Number(piece.tileSize) || 1);
    const half = (Number(piece.gridSize) || 18) * tile / 2;
    const minCell = Math.min(...run.cells.map(c => run.side === 'north' || run.side === 'south' ? c.x : c.y));
    const maxCell = Math.max(...run.cells.map(c => run.side === 'north' || run.side === 'south' ? c.x : c.y));
    const coord0 = minCell * tile - half;
    const coord1 = (maxCell + 1) * tile - half;
    const axis = run.side === 'north' || run.side === 'south' ? 0 : 2;
    const a = target.v[0][axis], b = target.v[3][axis];
    const toU = coord => Math.max(0, Math.min(1, (coord - a) / (b - a || 1)));
    const ua = toU(coord0), ub = toU(coord1);
    const u0 = Math.min(ua, ub), u1 = Math.max(ua, ub);
    const b0 = target.v[0], t0 = target.v[1], t1 = target.v[2], b1 = target.v[3];
    const bottom = u => _lerp3(b0, b1, u);
    const top = u => _lerp3(t0, t1, u);
    const point = (u, v) => _lerp3(bottom(u), top(u), v);
    const openTop = Math.min(0.98, 0.92 * run.heightScale);

    const replacements = [];
    if (u0 > 1e-5) replacements.push({ ...target, v: [bottom(0), top(0), top(u0), bottom(u0)], entryPortalCut: true, entryPortalPart: 'solidBesideEntryPortal' });
    if (openTop < 0.999) replacements.push({ ...target, v: [point(u0, openTop), top(u0), top(u1), point(u1, openTop)], entryPortalCut: true, entryPortalPart: run.heightScale > 1 ? 'tallEntryLintel' : 'nearFullHeightEntryLintel' });
    if (u1 < 1 - 1e-5) replacements.push({ ...target, v: [bottom(u1), top(u1), top(1), bottom(1)], entryPortalCut: true, entryPortalPart: 'solidBesideEntryPortal' });

    const out = [];
    for (const f of faces) {
      if (f === target) out.push(...replacements);
      else out.push(f);
    }
    return out;
  }

  function _pushFace(faces, v, tag, extra = {}) {
    faces.push({ id: 0, v, tag, color: null, ...extra });
  }

  function _addBoxFaces(faces, rect, y0, y1, tag, extra = {}) {
    const P = (x, y, z) => [x, y, z];
    _pushFace(faces, [P(rect.minX,y0,rect.minZ),P(rect.maxX,y0,rect.minZ),P(rect.maxX,y0,rect.maxZ),P(rect.minX,y0,rect.maxZ)], tag, { extensionFace:'floor', ...extra });
    _pushFace(faces, [P(rect.minX,y1,rect.maxZ),P(rect.maxX,y1,rect.maxZ),P(rect.maxX,y1,rect.minZ),P(rect.minX,y1,rect.minZ)], tag, { extensionFace:'top', ...extra });
    _pushFace(faces, [P(rect.minX,y0,rect.minZ),P(rect.minX,y1,rect.minZ),P(rect.maxX,y1,rect.minZ),P(rect.maxX,y0,rect.minZ)], tag, { extensionFace:'north', ...extra });
    _pushFace(faces, [P(rect.maxX,y0,rect.minZ),P(rect.maxX,y1,rect.minZ),P(rect.maxX,y1,rect.maxZ),P(rect.maxX,y0,rect.maxZ)], tag, { extensionFace:'east', ...extra });
    _pushFace(faces, [P(rect.maxX,y0,rect.maxZ),P(rect.maxX,y1,rect.maxZ),P(rect.minX,y1,rect.maxZ),P(rect.minX,y0,rect.maxZ)], tag, { extensionFace:'south', ...extra });
    _pushFace(faces, [P(rect.minX,y0,rect.maxZ),P(rect.minX,y1,rect.maxZ),P(rect.minX,y1,rect.minZ),P(rect.minX,y0,rect.minZ)], tag, { extensionFace:'west', ...extra });
  }

  function _addWallBox(faces, rect, side, y0, y1, t, extra = {}) {
    let r;
    if (side === 'north') r = { minX:rect.minX,maxX:rect.maxX,minZ:rect.minZ,maxZ:rect.minZ+t };
    else if (side === 'south') r = { minX:rect.minX,maxX:rect.maxX,minZ:rect.maxZ-t,maxZ:rect.maxZ };
    else if (side === 'east') r = { minX:rect.maxX-t,maxX:rect.maxX,minZ:rect.minZ,maxZ:rect.maxZ };
    else r = { minX:rect.minX,maxX:rect.minX+t,minZ:rect.minZ,maxZ:rect.maxZ };
    _addBoxFaces(faces, r, y0, y1, 'entryTunnel', { extensionFace:side, solidifiedWall:true, wallThickness:t, ...extra });
  }

  function _addOpeningFrame(faces, rect, side, y0, y1, t, extra = {}) {
    const openH = (y1 - y0) * 0.92;
    const openW = (side === 'north' || side === 'south') ? (rect.maxX-rect.minX)*0.82 : (rect.maxZ-rect.minZ)*0.82;
    const cx=(rect.minX+rect.maxX)/2, cz=(rect.minZ+rect.maxZ)/2;
    const add=(r,a,b,part)=>_addBoxFaces(faces,r,a,b,'entryTunnel',{extensionFace:side,solidifiedWall:true,doorwayFrame:true,doorwayFramePart:part,wallThickness:t,...extra});
    if (side === 'north' || side === 'south') {
      const z0=side==='north'?rect.minZ:rect.maxZ-t, z1=side==='north'?rect.minZ+t:rect.maxZ;
      const o0=cx-openW/2, o1=cx+openW/2;
      if(o0>rect.minX) add({minX:rect.minX,maxX:o0,minZ:z0,maxZ:z1},y0,y1,'leftJamb');
      if(o1<rect.maxX) add({minX:o1,maxX:rect.maxX,minZ:z0,maxZ:z1},y0,y1,'rightJamb');
      add({minX:o0,maxX:o1,minZ:z0,maxZ:z1},y0+openH,y1,'lowLintel');
    } else {
      const x0=side==='west'?rect.minX:rect.maxX-t, x1=side==='west'?rect.minX+t:rect.maxX;
      const o0=cz-openW/2, o1=cz+openW/2;
      if(o0>rect.minZ) add({minX:x0,maxX:x1,minZ:rect.minZ,maxZ:o0},y0,y1,'leftJamb');
      if(o1<rect.maxZ) add({minX:x0,maxX:x1,minZ:o1,maxZ:rect.maxZ},y0,y1,'rightJamb');
      add({minX:x0,maxX:x1,minZ:o0,maxZ:o1},y0+openH,y1,'lowLintel');
    }
  }

  function _addRim(faces, rect, side, y, t, extra = {}) {
    let r;
    if (side === 'north') r={minX:rect.minX,maxX:rect.maxX,minZ:rect.minZ,maxZ:rect.minZ+t};
    else if(side === 'south') r={minX:rect.minX,maxX:rect.maxX,minZ:rect.maxZ-t,maxZ:rect.maxZ};
    else if(side === 'east') r={minX:rect.maxX-t,maxX:rect.maxX,minZ:rect.minZ,maxZ:rect.maxZ};
    else r={minX:rect.minX,maxX:rect.minX+t,minZ:rect.minZ,maxZ:rect.maxZ};
    _pushFace(faces, [[r.minX,y,r.maxZ],[r.maxX,y,r.maxZ],[r.maxX,y,r.minZ],[r.minX,y,r.minZ]], 'entryTunnel', { extensionFace:'topRimCap', rimSide:side, explicitSkywardCap:true, wallThickness:t, ...extra });
  }

  function _addEntryTunnelFaces(faces, piece, run) {
    const tile = Math.max(0.0001, Number(piece.tileSize) || 1);
    const half = (Number(piece.gridSize) || 18) * tile / 2;
    const xs = run.cells.map(c => c.x), ys = run.cells.map(c => c.y);
    const rect = {
      minX: Math.min(...xs) * tile - half,
      maxX: (Math.max(...xs) + 1) * tile - half,
      minZ: Math.min(...ys) * tile - half,
      maxZ: (Math.max(...ys) + 1) * tile - half,
    };
    const y0 = Number(piece.base?.groundY) || 0;
    const regularH = Math.max(tile * 1.05, (Number(piece.base?.height) || 1.4) * 0.82);
    const y1 = y0 + regularH * run.heightScale;
    const t = Math.max(0.06, tile * 0.13);
    const P = (x,y,z)=>[x,y,z];

    _pushFace(faces,[P(rect.minX,y0+0.006,rect.minZ),P(rect.maxX,y0+0.006,rect.minZ),P(rect.maxX,y0+0.006,rect.maxZ),P(rect.minX,y0+0.006,rect.maxZ)],'entryTunnel',{extensionFace:'floor',extensionType:'entryTunnel',openingRunTiles:run.cells.length,tallEntryTunnel:run.heightScale>1});
    _pushFace(faces,[P(rect.minX,y1+0.008,rect.maxZ),P(rect.maxX,y1+0.008,rect.maxZ),P(rect.maxX,y1+0.008,rect.minZ),P(rect.minX,y1+0.008,rect.minZ)],'entryTunnel',{extensionFace:'ceiling',extensionType:'entryTunnel',openingRunTiles:run.cells.length,tallEntryTunnel:run.heightScale>1});

    _addOpeningFrame(faces, rect, run.side, y0, y1, t, { exteriorEntryOpening:true, continuousMultiTileOpening:run.cells.length>1, openingRunTiles:run.cells.length, tallEntryTunnel:run.heightScale>1 });
    _addRim(faces, rect, run.side, y1+0.006, t, { exteriorEntryOpening:true, continuousMultiTileOpening:run.cells.length>1, openingRunTiles:run.cells.length, tallEntryTunnel:run.heightScale>1 });

    const sides = ['north','east','south','west'].filter(side => side !== run.side);
    for (const side of sides) {
      _addWallBox(faces, rect, side, y0, y1, t, { extensionType:'entryTunnel', wallRunTiles:run.cells.length, continuousWhenAdjacent:run.cells.length>1, tallEntryTunnel:run.heightScale>1 });
      _addRim(faces, rect, side, y1+0.002, t, { extensionType:'entryTunnel', wallRunTiles:run.cells.length, continuousWhenAdjacent:run.cells.length>1, tallEntryTunnel:run.heightScale>1 });
    }
  }

  function sharedEdge(a, b) {
    if (!a || !b || a === b || !['small','medium'].includes(a.tier) || !['small','medium'].includes(b.tier) || a.nursery || b.nursery || a.stage !== 'built' || b.stage !== 'built') return null;
    const horizontal = Math.min(a.col + a.w, b.col + b.w) - Math.max(a.col, b.col); // Shared frontage must include at least one complete farm tile.
    const vertical = Math.min(a.row + a.h, b.row + b.h) - Math.max(a.row, b.row); // Corner contacts cannot connect rooms.
    if (horizontal >= 1 && a.row === b.row + b.h) return { side:'north', start:Math.max(a.col,b.col)-a.col, end:Math.min(a.col+a.w,b.col+b.w)-a.col };
    if (horizontal >= 1 && a.row + a.h === b.row) return { side:'south', start:Math.max(a.col,b.col)-a.col, end:Math.min(a.col+a.w,b.col+b.w)-a.col };
    if (vertical >= 1 && a.col === b.col + b.w) return { side:'west', start:Math.max(a.row,b.row)-a.row, end:Math.min(a.row+a.h,b.row+b.h)-a.row };
    if (vertical >= 1 && a.col + a.w === b.col) return { side:'east', start:Math.max(a.row,b.row)-a.row, end:Math.min(a.row+a.h,b.row+b.h)-a.row };
    return null;
  }
  function connectedBarnRooms(id) {
    const start = deps.getFarmBuildings().find(entry => entry.id === id); // Entry point may be any room in the connected barn.
    if (!start) return [];
    const rooms = [start]; // Breadth-first room union; each retains its own livestock/trough identity.
    for (let index = 0; index < rooms.length; index++) for (const candidate of deps.getFarmBuildings()) {
      if (!rooms.includes(candidate) && sharedEdge(rooms[index], candidate)) rooms.push(candidate);
    }
    return rooms;
  }
  function cutAttachedBarnWalls(piece, entry) {
    if (!entry) return piece;
    const faces = piece.base.faces, sides = _wallSideMap(faces); // Existing authored wall-side authority, reused for precise shared-edge cuts.
    const joins = deps.getFarmBuildings().map(other => sharedEdge(entry, other)).filter(Boolean).map(join => localJoin(entry, join)); // Only actual built touching rooms remove brick walls.
    const result = faces.flatMap(face => { // Cut every neighboring interval against the original face, including multiple rooms on one side.
      const side = sides.get(face); // Existing wall-side classification remains valid for the original authored face.
      if (face.tag !== 'wall' || !side) return [face];
      const authored = _pieceDef(entry.tier); // Wall cuts use the unrotated template dimensions.
       const dimension = side === 'north' || side === 'south' ? authored.w : authored.h; // Farm frontage converted to authored coordinates.
      const axis = side === 'north' || side === 'south' ? 0 : 2; // Supports either winding direction.
      const forward = face.v[3][axis] >= face.v[0][axis]; // Preserve the original wall normal.
      const intervals = joins.filter(join => join.side === side).map(join => forward
        ? [join.start / dimension, join.end / dimension]
        : [1 - join.end / dimension, 1 - join.start / dimension]).sort((a,b) => a[0]-b[0]); // Ordered openings may overlap.
      const sections = []; // Original-face slices keep repeated neighboring cuts precise.
      let cursor = 0; // First uncut coordinate after each joined interval.
      const append = (start,end) => { // Emit only the remaining wall between openings.
        if (end-start > .001) sections.push({ ...face, v:[_lerp3(face.v[0],face.v[3],start),_lerp3(face.v[1],face.v[2],start),_lerp3(face.v[1],face.v[2],end),_lerp3(face.v[0],face.v[3],end)] });
      };
      for (const [start,end] of intervals) { append(cursor,start); cursor = Math.max(cursor,end); }
      append(cursor,1);
      return sections;
    });
    piece.base.faces = result; return piece;
  }
  function _prepareBarnPiece(piece, entry) {
    const next = _clonePiece(piece);
    if (!next?.base?.faces) return next;
    cutAttachedBarnWalls(next, entry);
    const run = _entryRun(next);
    if (!run) return next;

    // Drop baked tunnel geometry from older exports, then regenerate from the
    // marker run so adjacent tiles automatically become one wide opening.
    let faces = next.base.faces.filter(f => f.tag !== 'entryTunnel');
    faces = _cutWallForEntryRun(faces, run, next);
    _addEntryTunnelFaces(faces, next, run);
    next.base.faces = faces.map((f, index) => ({ ...f, id:index + 1 }));
    return next;
  }

  const _barnWbDefaults = { unitMult: 0.4375, rockScale: 1.5, preScale: [1, 1, 0.6],
                             brickJitter: { rotYDeg: 8, shiftU: 0.04, shiftV: 0.03 } };
  let _barnBoardsMat = null, _barnStoneMat = null, _barnCanvasMat = null;
  function _barnFaceMats() {
    if (!_barnBoardsMat) {
      _barnBoardsMat = deps.loadHousePieceFaceTexture('assets/textures/boards.png', 0x8b6914, 1.2);
      _barnStoneMat  = deps.loadHousePieceFaceTexture('assets/textures/carved_smooth.png', 0x888888, 1.5, '#4d4d4d');
      _barnCanvasMat = deps.loadHousePieceFaceTexture('assets/textures/canvas.png', 0xcbb489, 2);
    }
    return { matBoards: _barnBoardsMat, matStone: _barnStoneMat, matCanvas: _barnCanvasMat };
  }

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
    mesh.traverse(o => {
      if (o.userData?.stackedLogWall) return; // Generated log clones share cached geometry and atlas materials with other buildings.
      o.geometry?.dispose?.();
      if (Array.isArray(o.material)) o.material.forEach(material => material?.dispose?.());
      else o.material?.dispose?.();
    }); // Rotated authored structures can contain multi-material meshes.
  }

  function _buildStructureMesh(entry) {
    if (typeof HousePieceGen === 'undefined') { deps.debugLog('HousePieceGen not loaded — barn shown as foundation slab', 'warn'); return; }
    _loadBarnPiece(entry.tier).then(piece => {
      if (!piece || entry.stage !== 'built' || !deps.getFarmBuildings().includes(entry)) return;
      _disposeMesh(entry._mesh);
      entry._mesh = HousePieceGen.buildGroupFromPiece(THREE, _prepareBarnPiece(piece, entry), entry.col, entry.row, {
        topCoat: window.BrickTopCoat?.kindFor('farm'), wallBuilder: deps.houseWallBuilder, wbUsePlaceholder: true, wbOpts: _barnWbDefaults, ...window.FarmWorldSettings?.barnExteriorOptions?.(),
        ..._barnFaceMats(),
        rotationDeg: ((4 - rotationOf(entry)) % 4) * 90, // HousePieceGen's signed planar transform is opposite farm-grid clockwise turns.
      });
      deps.scene.add(entry._mesh);
    });
  }

  function label(entry) { return deps.getBarnTiers()[entry.tier]?.label || 'Barn'; }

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

  function _makeWorldObject(entry) {
    return {
      id: entry.id, type: 'barn', kind: 'barn',
      get col() { return entry.col; }, get row() { return entry.row; },
      get label() { return '🏚 ' + label(entry); },
      getButtons() {
        // Destructive barn management lives in the Farm menu rather than the world interaction arch.
        if (entry.stage === 'foundation') {
          return [
            { icon: '🔨', label: 'Build ' + label(entry), action: 'obj_barn_build_' + entry.id, style: 'primary', allowed: deps.hasFarmPermission('alterFarm') },
          ];
        }
        const tier = deps.getBarnTiers()[entry.tier];
        const occupants = deps.loadWorldLivestock().filter(l => l.barnId === entry.id).length;
        return [
          { icon: '🚪', label: 'Enter Barn', action: 'obj_barn_enter_' + entry.id, style: 'primary', allowed: true },
          { icon: '🐐', label: `Manage Livestock (${occupants}/${tier.slots})`, action: 'obj_barn_manage_' + entry.id, style: 'secondary', allowed: deps.hasFarmPermission('livestock') },
        ];
      },
      onAction(action) {
        if (action === 'obj_barn_build_' + entry.id) {
          if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can do that." };
          if (entry.stage !== 'foundation') return { ok: false, message: 'Already built.' };
          entry.stage = 'built';
          _disposeMesh(entry._mesh); entry._mesh = null;
          window.FarmBuildings.refreshConnections();
          deps.saveFarmLayout();
          return { ok: true, message: `🔨 ${label(entry)} construction complete!` };
        }
        if (action === 'obj_barn_manage_' + entry.id) {
          if (!deps.hasFarmPermission('livestock')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can manage livestock." };
          deps.setFarmLivestockFocusBarnId(entry.id);
          deps.openMenu('farm');
          return { ok: true, message: 'Opened the Farm tab’s Livestock panel.' };
        }
        if (action === 'obj_barn_enter_' + entry.id) {
          if (entry.stage !== 'built') return { ok: false, message: 'Build the barn first.' };
          deps.enterBuilding('map_i_barn_' + entry.id);
          return { ok: true, message: `Entered the ${label(entry)}.` };
        }
        return { ok: false, message: 'Unknown barn action.' };
      },
      reset() { _disposeMesh(entry._mesh); entry._mesh = null; },
    };
  }

  function spawnEntry(entry) {
    const def = _pieceDef(entry.tier);
    entry.rot = rotationOf(entry); // Old saves default to the original south-facing barn.
    entry.w = entry.rot % 2 ? def.h : def.w; entry.h = entry.rot % 2 ? def.w : def.h; // Restore orientation and migrate retired footprints.
    entry._worldObj = _makeWorldObject(entry);
    entry._mesh = entry.stage === 'built' ? null : _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h);
    if (entry.stage === 'built') _buildStructureMesh(entry);
    _registerFootprint(entry);
  }

  function ensureStarterBarn(tier, id) {
    const existing = deps.getFarmBuildings().find(entry => entry.id === id); // Deterministic starter identity makes interrupted grants/reloads safe.
    if (existing) return { ok:true, entry:existing };
    if (!deps.getBarnTiers()[tier]) return { ok:false, message:'Unknown starter barn tier.' };
    const definition = _pieceDef(tier); // Reuse authored barn footprint and regular farm occupancy validation.
    for (let row = 7; row + definition.h < deps.ROWS; row++) for (let col = 20; col + definition.w < deps.COLS; col++) {
      if (!canPlaceAt(col,row,definition.w,definition.h)) continue;
      const entry = { id, kind:'barn', tier, col, row, w:definition.w, h:definition.h, stage:'built' }; // Completed structure uses normal barn serialization and interaction paths.
      deps.getFarmBuildings().push(entry);
      clearFootprint(col,row,entry.w,entry.h);
      window.FarmBuildings.spawnEntry(entry);
      return { ok:true, entry };
    }
    return { ok:false, message:'No clear ground for the starter barn.' };
  }

  // One completed tutorial barn, with the normal footprint, fixtures and
  // serialization. Unlike a fresh preset, this may run on a developed farm.
  function ensureTutorialBarn() {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: 'Only the farm owner can receive the tutorial barn.' };
    const list = deps.getFarmBuildings(); // Includes the protected Nursery, which is not adult housing.
    const existing = list.find(entry => entry.kind === 'barn' && entry.stage === 'built' && !entry.nursery && entry.tier !== 'nursery');
    if (existing) return { ok: true, entry: existing, created: false };
    const def = _pieceDef('small');
    const { minCol = 0, cols = deps.COLS, rows = deps.ROWS } = window.FarmExpansion?.bounds || {};
    const grid = deps.getGrid();
    const ground = new Set([deps.TileType.GRASS, deps.TileType.WEEDS, deps.TileType.SHRUB, deps.TileType.ROCK]);
    const check = (col, row) => {
      if (!canPlaceAt(col, row, def.w, def.h) || deps.playerOccupiesFarmRect?.(col, row, def.w, def.h)) return false;
      // Keep farm paths, crops, dew and other cultivated or occupied cells intact.
      for (let r = row; r < row + def.h; r++) for (let c = col; c < col + def.w; c++) {
        const tile = grid[r]?.[c];
        if (!ground.has(tile?.type) || tile.dewPile) return false;
      }
      // Do not auto-connect an existing room and change its interior.
      return !list.some(entry => sharedEdge({ col, row, w: def.w, h: def.h, tier: 'small', kind: 'barn', stage: 'built' }, entry));
    };
    // Prefer the regular starter area; fall back to purchased farm sections.
    let spot = null;
    for (const [startCol, startRow, endCol, endRow] of [[20, 7, deps.COLS, deps.ROWS], [minCol, 0, cols, rows]]) {
      for (let row = startRow; !spot && row + def.h <= endRow; row++) {
        for (let col = startCol; col + def.w <= endCol; col++) {
          if (check(col, row)) { spot = { col, row }; break; }
        }
      }
      if (spot) break;
    }
    if (!spot) return { ok: false, message: 'Clear an open 4×3 patch for your free Little Barn.' };
    const entry = { id: 'starter_farm_tutorial_barn', kind: 'barn', tier: 'small', ...spot, w: def.w, h: def.h, stage: 'built' };
    const cleared = clearFootprint(entry.col, entry.row, entry.w, entry.h);
    list.push(entry);
    let committed = false; // Failed saves cannot leave a phantom barn or erased vegetation.
    try {
      window.FarmBuildings.spawnEntry(entry);
      committed = deps.saveFarmLayout() === true;
    } catch (_) {}
    if (!committed) {
      _unregisterFootprint(entry);
      _disposeMesh(entry._mesh);
      list.splice(list.indexOf(entry), 1);
      restoreFootprint(cleared);
      return { ok: false, message: 'Could not save your free Little Barn; will retry.' };
    }
    return { ok: true, entry, created: true };
  }

  function placePlan(tier, col, row) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can build here." };
    const tierDef = deps.getBarnTiers()[tier];
    if (!tierDef) return { ok: false, message: 'Unknown barn plan.' };
    const pieceDef = _pieceDef(tier);
    if ((deps.inventory[tierDef.planItem] || 0) < 1) return { ok: false, message: `No ${tierDef.label} plan in your bag.` };
    if (!canPlaceAt(col, row, pieceDef.w, pieceDef.h)) {
      return { ok: false, message: 'Cannot build here — needs clear, untilled, un-trenched ground.' };
    }
    const owned = deps.inventory[tierDef.planItem]; // Exact plan count for rollback.
    deps.inventory[tierDef.planItem]--;
    deps.clampInventoryStack(tierDef.planItem);
    const entry = {
      id: 'barn_' + Math.random().toString(36).slice(2, 10),
      kind: 'barn', tier, col, row, w: pieceDef.w, h: pieceDef.h, stage: 'foundation',
    };
    deps.getFarmBuildings().push(entry);
    spawnEntry(entry);
    const cleared = clearFootprint(col, row, entry.w, entry.h);
    const layoutSaved = deps.saveFarmLayout() !== false;
    if (!layoutSaved || deps.saveMemberWorldData() === false) {
      _unregisterFootprint(entry); _disposeMesh(entry._mesh);
      const list = deps.getFarmBuildings(); list.splice(list.indexOf(entry),1);
      restoreFootprint(cleared); deps.inventory[tierDef.planItem] = owned;
      if (layoutSaved && deps.saveFarmLayout() === false) deps.debugLog?.('Barn plan rollback failed. Check farm data.', 'error');
      return { ok: false, message: 'Could not save the foundation; plan restored.' };
    }
    return { ok: true, message: `Placed a ${tierDef.label} foundation. Interact with it to build.` };
  }

  function demolish(id) {
    const farmBuildings = deps.getFarmBuildings();
    const entry = farmBuildings.find(b => b.id === id);
    if (!entry) return { ok: false, message: 'Barn not found.' };
    const livestock = deps.loadWorldLivestock();
    livestock.forEach(l => {
      if (l.barnId !== id) return;
      l.barnId = null;
      l.troughIndex = null;
      if (l.kind === 'uumkaoii') {
        // Re-arm the dew cooldown so stasis genuinely pauses dew progress
        // instead of letting an already-armed drop fire the instant this
        // animal is re-housed in a new barn — see farm-animals.js's
        // unassignFromBarn for the same fix on manual unassignment.
        l.dewReady = false;
        l.dewDaysUntil = deps.UUMKAOII_DEW_COOLDOWN_DAYS;
        l.dewReadyStaleDays = 0;
      }
      const animal = [...deps.animalObjects].find(a => a.livestockId === l.id);
      if (animal) { deps.worldObjects.delete(animal.col + ',' + animal.row); deps.animalObjects.delete(animal); animal.reset && animal.reset(); }
    });
    deps.saveWorldLivestock(livestock);
    _unregisterFootprint(entry);
    _disposeMesh(entry._mesh);
    deps.setFarmBuildings(farmBuildings.filter(b => b.id !== id));
    window.FarmBuildings.refreshConnections();
    deps.saveFarmLayout();
    deps.saveMemberWorldData();
    return { ok: true, message: 'Barn demolished — its livestock are back in stasis.' };
  }

  // Co-op guest: takes a building away without touching its livestock, whose records come from the host as well.
  function removeShared(id) {
    const entry = deps.getFarmBuildings().find(b => b.id === id);
    if (!entry) return;
    _unregisterFootprint(entry); _disposeMesh(entry._mesh); entry._mesh = null;
    deps.setFarmBuildings(deps.getFarmBuildings().filter(b => b !== entry));
  }

  // Transaction boundary for rigid barn moves/rotations. The existing mesh and
  // footprint authorities do the same work on commit and on rollback.
  function relocateRooms(entries, plans, additions, { starterGrant = false, rotate = false } = {}) {
    const old = entries.map(({ col, row, w, h, rot }) => ({ col, row, w, h, rot })); // Exact geometry of each original room.
    function apply(positions) {
      entries.forEach(_unregisterFootprint);
      entries.forEach((entry, i) => {
        const resized = entry.w !== positions[i].w || entry.h !== positions[i].h;
        Object.assign(entry, positions[i]);
        if (entry.stage === 'foundation' && entry._mesh && !resized) entry._mesh.position.set(entry.col + entry.w / 2, 0.07, entry.row + entry.h / 2);
        else {
          _disposeMesh(entry._mesh);
          entry._mesh = entry.stage === 'built' ? null : _buildFoundationMesh(entry.col, entry.row, entry.w, entry.h);
        }
        _registerFootprint(entry);
      });
      window.FarmBuildings.refreshConnections();
    }
    const next = entries.map((entry, i) => ({ col: plans[i].col, row: plans[i].row, w: plans[i].w, h: plans[i].h, rot: rotate ? (rotationOf(entry) + 1) % 4 : entry.rot }));
    apply(next);
    const undoAdditions = rotate ? window.BarnIncubator?.applyRotatedParts?.(plans.slice(entries.length), { persist: false }) : null;
    if (!rotate) window.BarnIncubator?.rebuildExteriorAll?.(); // Barn-local additions follow the new room coordinates.
    const cleared = plans.flatMap(plan => clearFootprint(plan.col, plan.row, plan.w, plan.h)); // Includes attached incubator rectangles.
    if (rotate) deps.invalidateBarnInteriors?.();
    let layoutSaved = false, additionSaveAttempted = false, committed = false;
    const saveLayout = () => deps.saveFarmLayout(starterGrant ? { allowStartupStarterGrant: true } : undefined) !== false;
    try {
      layoutSaved = saveLayout();
      const saveAdditions = layoutSaved && rotate && additions.length > 0;
      if (saveAdditions) additionSaveAttempted = true;
      committed = layoutSaved && (!saveAdditions || window.BarnIncubator?.persistPlacement?.() !== false)
        && (starterGrant || deps.saveMemberWorldData() !== false);
    } catch (_) {}
    if (committed) return true;
    apply(old);
    if (typeof undoAdditions === 'function') undoAdditions();
    else window.BarnIncubator?.rebuildExteriorAll?.();
    restoreFootprint(cleared);
    if (rotate) deps.invalidateBarnInteriors?.();
    // Independently compensate each persistence owner. One failed rollback
    // must never prevent the other authoritative record from being restored.
    try {
      if (additionSaveAttempted && window.BarnIncubator?.persistPlacement?.() === false) throw new Error('incubator rollback rejected');
    } catch (error) { deps.debugLog?.('Barn relocation rollback save failed: ' + error.message, 'error'); }
    try {
      if (!saveLayout()) throw new Error('layout rollback rejected');
    } catch (error) { deps.debugLog?.('Barn relocation rollback save failed: ' + error.message, 'error'); }
    return false;
  }

  function move(id, newCol, newRow, options = {}) {
    const entry = deps.getFarmBuildings().find(b => b.id === id);
    if (!entry) return { ok: false, message: 'Building not found.' };
    const additions = window.BarnIncubator?.rotationParts?.([id]) || [];
    return moveGroup([id], newCol - entry.col, newRow - entry.row, [id, ...additions.map(part => part.id)], options);
  }

  // Moves several rooms and their attached additions by one rigid delta.
  function moveGroup(ids, dCol, dRow, excludeIds = ids, options = {}) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: "Only the farm's owner (or a granted farmhand) can move buildings." };
    const entries = [...new Set(ids)].map(id => deps.getFarmBuildings().find(b => b.id === id));
    if (!entries.length || entries.some(entry => !entry)) return { ok: false, message: 'Building not found.' };
    if (!Number.isInteger(dCol) || !Number.isInteger(dRow)) return { ok: false, message: 'Invalid move.' };
    if (!dCol && !dRow) return { ok: false, message: 'Already there.' };
    const additions = window.BarnIncubator?.rotationParts?.(ids) || [];
    const excluded = new Set([...excludeIds, ...additions.map(part => part.id)]);
    const plans = [...entries, ...additions].map(part => ({ id: part.id, col: part.col + dCol, row: part.row + dRow, w: part.w, h: part.h }));
    if (!plans.every(plan => window.FarmBuildings.canPlaceAt(plan.col, plan.row, plan.w, plan.h, excluded))) {
      return { ok: false, message: 'Cannot move there — needs clear, untilled, un-trenched ground.' };
    }
    if (!relocateRooms(entries, plans, additions, options)) return { ok: false, message: 'Could not save the barn move; original placement restored.' };
    return { ok: true, message: entries.length > 1 ? 'Moved the barn.' : `Moved the ${label(entries[0])}.` };
  }

  function rotateGroup(id) {
    if (!deps.hasFarmPermission('alterFarm')) return { ok: false, message: 'Building permission required.' };
    if (deps.canRotateBarn?.() === false) return { ok: false, message: 'Leave the barn before rotating it.' };
    const entries = connectedBarnRooms(id); // Re-read connectivity at commit time, not from a stale editor selection.
    if (!entries.length) return { ok: false, message: 'Barn not found.' };
    const additions = window.BarnIncubator?.rotationParts?.(entries.map(entry => entry.id)) || []; // Attached incubators travel as part of the rigid group.
    const parts = [...entries, ...additions];
    const col = Math.min(...parts.map(part => part.col)), row = Math.min(...parts.map(part => part.row)); // Stable top-left pivot avoids half-tile drift over four turns.
    const origin = { col, row, w: Math.max(...parts.map(part => part.col + part.w)) - col, h: Math.max(...parts.map(part => part.row + part.h)) - row };
    const excluded = new Set(parts.map(part => part.id)); // Ignore only the group's old occupancy.
    const plans = parts.map(part => ({ id: part.id, barnId: part.barnId, ...rotateRect(part, origin) }));
    if (!plans.every(plan => window.FarmBuildings.canPlaceAt(plan.col, plan.row, plan.w, plan.h, excluded))) {
      return { ok: false, message: 'Not enough clear ground to rotate the entire barn and its additions.' };
    }
    if (!relocateRooms(entries, plans, additions, { rotate: true })) return { ok: false, message: 'Could not save the barn rotation; original placement restored.' };
    deps.debugLog?.('Farm layout: rotated barn group ' + id + ' (rooms: ' + entries.length + ', additions: ' + additions.length + ').');
    return { ok: true, message: 'Rotated the barn 90°.' };
  }

  function clearAll() {
    window.FarmProduction?.clear?.();
    const farmBuildings = deps.getFarmBuildings();
    farmBuildings.forEach(entry => { _unregisterFootprint(entry); _disposeMesh(entry._mesh); });
    deps.setFarmBuildings([]);
  }

  function findOpenTileNear(barn) {
    for (let ring = 1; ring <= 8; ring++) {
      const rMin = barn.row - ring, rMax = barn.row + barn.h + ring - 1;
      const cMin = barn.col - ring, cMax = barn.col + barn.w + ring - 1;
      for (let r = rMin; r <= rMax; r++) {
        for (let c = cMin; c <= cMax; c++) {
          const onRing = r === rMin || r === rMax || c === cMin || c === cMax;
          if (!onRing || !deps.getGrid()[r]?.[c]) continue;
          if (window.FarmAnimals.canSpawnAt(c, r)) return { col: c, row: r };
        }
      }
    }
    return null;
  }

  function debugFarmMenuDemolish() {
    const buttons = typeof document === 'undefined' ? [] : Array.from(document.querySelectorAll('.farm-barn-demolish-btn')); // Diagnoses stale cached menu controls without restoring any demolition action.
    return {
      mostRecentChange: 'Barn and house demolition controls are no longer offered in menus or world interaction prompts.',
      decoratorInstalled: false,
      visibleButtonBarnIds: buttons.map(button => button.dataset.barnId),
    };
  }

  window.FarmBuildings = {
    init,
    canPlaceAt,
    isRegisteredCollisionTile,
    sharedEdge, connectedBarnRooms,
    clearFootprint, restoreFootprint,
    label,
    spawnEntry,
    placePlan,
    ensureStarterBarn, ensureTutorialBarn,
    demolish,
    move,
    moveGroup,
    rotateGroup, rotationOf, rotateRect, rotateSide, localJoin,
    clearAll,
    findOpenTileNear,
    debugFarmMenuDemolish, removeShared,
    refreshConnections: () => { for (const entry of deps.getFarmBuildings()) if (entry.kind === 'barn' && entry.stage === 'built') _buildStructureMesh(entry); },
    refreshColors: () => { for (const entry of deps.getFarmBuildings()) if (entry.stage === 'built') _buildStructureMesh(entry); },
    pieceDefForTier: tier => ({ ..._pieceDef(tier) }),
    BARN_PIECES,
  };
})();
