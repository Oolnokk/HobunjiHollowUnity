// Registers authored subtle terrain and walkable porch/furniture supports.
// Normal walking, jumping and NPC footing consume these surfaces as physical
// ground; the visual composer must NOT reapply that lift after movement.
//
// Porches are derived from House Piece Author extension geometry. Furniture
// uses a THREE.Box3 calculated from the rendered object (or explicitly marked
// authored support parts) and is enabled per placed instance with
// `walkableElevation: true` in the map JSON.
//
// HobunjiWalkableElevation.surfaceLiftAt/worldSurfaceTopAt are the shared
// support authority; player movement uses absolute worldSurfaceTopAt under
// a step-up ceiling and NPC movement uses npcSurfaceYAt (same ceiling),
// while the existing terrain sampler owns smooth town ground displacement.
(() => {
  'use strict';

  const composer = window.PlayerBodyTransformComposer;
  const terrain = window.HobunjiTownSubtleElevation;
  if (!composer || !terrain?.sampleHeightAt || window.__hobunjiTownBodyElevationBridgeInstalled) return;
  window.__hobunjiTownBodyElevationBridgeInstalled = true;

  const CHANNEL = 'townSubtleElevation';
  const CHANNEL_PRIORITY = 50;
  const EPSILON = 1e-8;
  const FURNITURE_METADATA_KEY = 'walkableElevation'; // Used by both map editors and runtime scene matching.
  const SUPPORT_EDGE_EPSILON = 0.025; // Used to keep exact box-edge floating-point noise from flickering support selection.
  const supports = new Map(); // Used by per-frame support sampling and mobile diagnostics.
  const authoredMapCache = new Map(); // Used to avoid refetching the active map's furniture metadata every render.
  let nextSupportId = 1; // Used to assign stable diagnostic ids to generated porch/furniture support surfaces.
  let activeFurnitureSync = null; // Used to collapse duplicate asynchronous scene scans for the same active area.
  let lastFurnitureSyncArea = null; // Used to avoid rescanning static furniture on every render.
  let runtimeDeps = null; // Captured from PixelProbe.init so area/sit state stays aligned with the live game.
  let lastDebug = {
    active: false,
    lift: 0,
    terrainLift: 0,
    supportLift: 0,
    supportId: null,
    x: null,
    z: null,
    movementOwnedBaseY: null,
    reason: 'not-initialized',
  };

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function activeArea() {
    return runtimeDeps?.getCurrentArea?.()
      || window.__hobunjiFurnitureDebug?.getCurrentArea?.()
      || null;
  }

  function activeScene() {
    try { return window.GridTileAccessors?.getActiveScene?.() || null; }
    catch (_) { return null; }
  }

  function objectInActiveScene(object) {
    if (!object) return true;
    const scene = activeScene();
    if (!scene) return true;
    let root = object;
    while (root?.parent) root = root.parent;
    return root === scene;
  }

  function normalizeBounds(bounds) {
    if (!bounds) return null;
    const minX = finite(bounds.minX, NaN);
    const maxX = finite(bounds.maxX, NaN);
    const minZ = finite(bounds.minZ, NaN);
    const maxZ = finite(bounds.maxZ, NaN);
    const baseY = finite(bounds.baseY, NaN);
    const topY = finite(bounds.topY, NaN);
    if (![minX, maxX, minZ, maxZ, baseY, topY].every(Number.isFinite)) return null;
    if (maxX <= minX || maxZ <= minZ || topY <= baseY + EPSILON) return null;
    return { minX, maxX, minZ, maxZ, baseY, topY };
  }

  // Tile-cell spatial index over `supports`, so matchingSupports only checks
  // the handful of supports actually near a query point instead of scanning
  // every registered porch/furniture box in the area on every call (this
  // backs npcSurfaceY, called for every NPC/player every frame). Supports
  // are authored in the same 1-world-unit-per-tile space as the tile grid,
  // so a support box is indexed under every integer tile cell it overlaps —
  // expanded by SUPPORT_EDGE_EPSILON so the existing edge-tolerance in the
  // exact bounds check below can never see a point whose cell the box wasn't
  // also indexed into.
  const supportCells = new Map(); // "cx,cz" -> Set<supportId>

  function cellKey(cx, cz) {
    return `${cx},${cz}`;
  }

  function cellsForBounds(bounds) {
    const minCx = Math.floor(bounds.minX - SUPPORT_EDGE_EPSILON);
    const maxCx = Math.floor(bounds.maxX + SUPPORT_EDGE_EPSILON);
    const minCz = Math.floor(bounds.minZ - SUPPORT_EDGE_EPSILON);
    const maxCz = Math.floor(bounds.maxZ + SUPPORT_EDGE_EPSILON);
    const cells = [];
    for (let cx = minCx; cx <= maxCx; cx++) {
      for (let cz = minCz; cz <= maxCz; cz++) cells.push(cellKey(cx, cz));
    }
    return cells;
  }

  function indexEntry(entry) {
    for (const key of cellsForBounds(entry.bounds)) {
      let set = supportCells.get(key);
      if (!set) supportCells.set(key, set = new Set());
      set.add(entry.id);
    }
  }

  function unindexEntry(entry) {
    if (!entry) return;
    for (const key of cellsForBounds(entry.bounds)) {
      const set = supportCells.get(key);
      if (!set) continue;
      set.delete(entry.id);
      if (!set.size) supportCells.delete(key);
    }
  }

  function registerBox(bounds, options = {}) {
    const normalized = normalizeBounds(bounds);
    if (!normalized) return null;
    const id = String(options.id || `walk_support_${nextSupportId++}`); // Used to replace/reuse the same authored support deterministically.
    const existing = supports.get(id);
    if (existing) unindexEntry(existing); // Re-registering the same id (e.g. a re-authored porch) must not leave stale cell entries behind.
    const entry = {
      id,
      kind: options.kind || 'surface',
      area: options.area || null,
      sourceKey: options.sourceKey || null,
      sourceId: options.sourceId || null,
      owner: options.owner || null,
      bounds: normalized,
      bridgeFootprints: Array.isArray(options.bridgeFootprints) ? options.bridgeFootprints : null, // Exact angled walkable faces for the one authored town bridge.
      bridgeBaseY: Number.isFinite(options.bridgeBaseY) ? options.bridgeBaseY : null, // Ground datum for each stair/deck surface height.
    };
    supports.set(id, entry);
    indexEntry(entry);
    return id;
  }

  function bridgeFootprintFromPart(mesh) {
    const geometry = mesh.geometry; // Deformed geometry already includes the bridge's expanded middle.
    if (!geometry) return null;
    if (!geometry.boundingBox) geometry.computeBoundingBox?.();
    const bounds = geometry.boundingBox; // Mesh-local top plane, before the bridge's world yaw.
    if (!bounds || !mesh.matrixWorld) return null;
    const corner = (x, z) => new THREE.Vector3(x, bounds.max.y, z).applyMatrix4(mesh.matrixWorld);
    const a = corner(bounds.min.x, bounds.min.z); // First top corner anchors the oriented rectangle.
    const b = corner(bounds.max.x, bounds.min.z); // Longitudinal top edge.
    const c = corner(bounds.min.x, bounds.max.z); // Transverse top edge.
    const d = corner(bounds.max.x, bounds.max.z); // Last corner supplies conservative deck-top height.
    const ux = b.x - a.x, uz = b.z - a.z, vx = c.x - a.x, vz = c.z - a.z;
    const det = ux * vz - uz * vx; // Nonzero projected area permits a cheap inverse 2D transform.
    if (!Number.isFinite(det) || Math.abs(det) < 1e-6) return null;
    return { ax: a.x, az: a.z, ux, uz, vx, vz, det, topY: Math.max(a.y, b.y, c.y, d.y) };
  }

  function containsBridgeFootprint(surface, x, z) {
    const dx = x - surface.ax, dz = z - surface.az; // Offset from the authored top-plane corner.
    const u = (dx * surface.vz - dz * surface.vx) / surface.det; // Position along the stair/deck.
    const v = (surface.ux * dz - surface.uz * dx) / surface.det; // Position across the stair/deck.
    const edge = SUPPORT_EDGE_EPSILON / Math.max(0.1, Math.min(Math.hypot(surface.ux, surface.uz), Math.hypot(surface.vx, surface.vz)));
    return u >= -edge && u <= 1 + edge && v >= -edge && v <= 1 + edge;
  }

  function registerObject(object, options = {}) {
    if (!object || !window.THREE?.Box3) return null;
    try {
      object.updateWorldMatrix?.(true, true);
      const supportParts = [...(object.userData?.meshById?.values?.() || [])].filter(mesh => mesh.userData?.authoredPart?.walkableElevation === true); // Authored stage platform excludes its taller decorative rail/posts from standing height.
      const box = new THREE.Box3().setFromObject(object); // Complete rendered geometry remains the default for existing furniture.
      if (supportParts.length) {
        box.makeEmpty();
        for (const mesh of supportParts) box.expandByObject(mesh);
      }
      if (box.isEmpty()) return null;
      const baseY = finite(box.min.y, NaN);
      const topY = finite(box.max.y, NaN);
      const bridgeFootprints = object.userData?.townBridgeCrossing
        ? supportParts.map(bridgeFootprintFromPart).filter(Boolean) : null; // Stairs keep individual heights; neither railings nor water beside the deck support a character.
      if (object.userData?.townBridgeCrossing && !bridgeFootprints?.length) return null;
      const bridgeBaseY = bridgeFootprints ? object.getWorldPosition(new THREE.Vector3()).y : null; // Terrain height below the bridge, not the first tread's bounding-box minimum.
      return registerBox({
        minX: box.min.x,
        maxX: box.max.x,
        minZ: box.min.z,
        maxZ: box.max.z,
        baseY,
        topY,
      }, { ...options, owner: object, bridgeFootprints, bridgeBaseY });
    } catch (error) {
      console.warn('[walkable-elevation] furniture bounds failed:', error);
      return null;
    }
  }

  function unregister(id) {
    const key = String(id || '');
    const entry = supports.get(key);
    if (!entry) return false;
    unindexEntry(entry);
    supports.delete(key);
    return true;
  }

  function clearKind(kind) {
    for (const [id, entry] of supports) {
      if (entry.kind === kind) {
        unindexEntry(entry);
        supports.delete(id);
      }
    }
  }

  function matchingSupports(worldX, worldZ, area = activeArea()) {
    const x = finite(worldX, NaN);
    const z = finite(worldZ, NaN);
    if (!Number.isFinite(x) || !Number.isFinite(z)) return [];
    const ids = supportCells.get(cellKey(Math.floor(x), Math.floor(z)));
    if (!ids || !ids.size) return [];
    const matches = [];
    for (const id of ids) {
      const entry = supports.get(id);
      if (!entry) continue;
      if (entry.area && area && entry.area !== area) continue;
      if (entry.owner && !objectInActiveScene(entry.owner)) continue;
      const b = entry.bounds;
      if (x < b.minX - SUPPORT_EDGE_EPSILON || x > b.maxX + SUPPORT_EDGE_EPSILON
          || z < b.minZ - SUPPORT_EDGE_EPSILON || z > b.maxZ + SUPPORT_EDGE_EPSILON) continue;
      if (entry.bridgeFootprints?.length) {
        const supported = entry.bridgeFootprints.filter(surface => containsBridgeFootprint(surface, x, z)); // Reject points in the rotated bridge's AABB but outside its true deck.
        if (!supported.length) continue;
        const topY = Math.max(...supported.map(surface => surface.topY)); // Neighboring tread edges favor the higher surface.
        matches.push({ ...entry, bounds: { ...b, baseY: entry.bridgeBaseY, topY } });
      } else matches.push(entry);
    }
    return matches;
  }

  function supportAt(worldX, worldZ, area = activeArea(), maxTopY = Infinity) {
    const ceiling = Number.isFinite(maxTopY) ? maxTopY + SUPPORT_EDGE_EPSILON : Infinity; // Optional vertical reach prevents a lower-floor actor from standing on a bridge overhead.
    const matches = matchingSupports(worldX, worldZ, area); // Already indexed to the few supports touching this cell.
    let highest = null; // NPC and player ground probes select the reachable deck without allocating a filtered/sorted copy.
    for (const entry of matches) {
      if (entry.bounds.topY <= ceiling && (!highest || entry.bounds.topY > highest.bounds.topY)) highest = entry;
    }
    return highest; // Among reachable, staggered treads prefer the highest real walking surface.
  }

  function roofHatchAt(worldX, worldZ, area = activeArea()) {
    const col=Math.floor(worldX),row=Math.floor(worldZ);
    // This map is tiny (typically one per building); checking only on a player's first unsupported town tick avoids per-frame scans.
    for(const hatch of roofHatches.values()){
      if(hatch.area!==area || hatch.col!==col || hatch.row!==row || !objectInActiveScene(hatch.owner))continue;
      return hatch;
    }
    return null;
  }

  function isBalconyAt(worldX, worldZ, worldY, area = activeArea()) {
    if (!Number.isFinite(worldY)) return false;
    return matchingSupports(worldX,worldZ,area).some(entry=>entry.kind==='balcony' &&
      Math.abs(entry.bounds.topY-worldY)<=.25); // Only actual rooftop footing authorizes hatch interaction and supported landings.
  }

  function isAboveBalconyAt(worldX, worldZ, worldY, area = activeArea()) {
    if (!Number.isFinite(worldY)) return false;
    return matchingSupports(worldX,worldZ,area).some(entry=>entry.kind==='balcony' &&
      worldY>=entry.bounds.topY-.2); // Movement remains clear of the shell while airborne above the deck, but never authorizes the hatch.
  }

  function surfaceLiftAt(worldX, worldZ, area = activeArea()) {
    const entry = supportAt(worldX, worldZ, area);
    return entry ? Math.max(0, entry.bounds.topY - entry.bounds.baseY) : 0;
  }

  function worldSurfaceTopAt(worldX, worldZ, fallbackY = 0, area = activeArea(), maxTopY = Infinity) {
    const entry = supportAt(worldX, worldZ, area, maxTopY); // Normal walking and jump takeoff pass an approach ceiling; cameras can still inspect every overhead deck.
    return entry ? Math.max(finite(fallbackY, 0), entry.bounds.topY) : finite(fallbackY, 0); // Never sink an actor below existing raised terrain.
  }

  // NPC footing at the actor's actual XZ, under the same reachability rule
  // ordinary player walking uses (game.js playerReachableWalkableSupportAt):
  // a support top is eligible only within one step-up of the higher of the
  // terrain under the actor and the actor's current foot height. Sampling
  // the tile centre with no ceiling lifted NPCs standing beside a stage
  // onto its deck height, and let same-path NPCs disagree by tile. Omitting
  // currentY is placement (spawn/station arrival), where an authored spot
  // on a deck must resolve to that deck's top regardless of approach height.
  // One indexed support query, no allocation, same as worldSurfaceTopAt.
  function npcSurfaceYAt(worldX, worldZ, baseY = 0, area = activeArea(), currentY = NaN) {
    const base = finite(baseY, 0);
    const stepUp = finite(window.PlayerJump?.config?.maxStepUp, 0.25); // Shared with the player; the fallback mirrors PlayerJump's own default.
    const maxTopY = Number.isFinite(currentY) ? Math.max(base, currentY) + stepUp : Infinity;
    return worldSurfaceTopAt(worldX, worldZ, base, area, maxTopY);
  }

  function normalizePiece(pieceData) {
    return pieceData?.currentPiece && typeof pieceData.currentPiece === 'object'
      ? pieceData.currentPiece
      : pieceData;
  }

  function allPieceCells(piece) {
    return []
      .concat(piece?.footprint?.cells || [])
      .concat(piece?.footprint?.extensions?.entryTunnels || [])
      .concat(piece?.footprint?.extensions?.tallEntryTunnels || [])
      .concat(piece?.footprint?.extensions?.chimneys || [])
      .concat(piece?.footprint?.extensions?.porches || [])
      .concat(piece?.footprint?.extensions?.porchStairs || [])
      .concat(piece?.footprint?.extensions?.railings || [])
      .concat((piece?.balconies || []).flatMap(b=>b.cells||[])); // Balcony cells share the building's unrotated full-footprint mapping.
  }

  function rotateCell(localX, localY, width, depth, rotationDeg) {
    if (window.BuildingDoor?.rotateCell) return window.BuildingDoor.rotateCell(localX, localY, width, depth, rotationDeg);
    const rot = ((Math.round(finite(rotationDeg, 0) / 90) * 90) % 360 + 360) % 360;
    if (rot === 90) return { x: localY, y: width - 1 - localX };
    if (rot === 180) return { x: width - 1 - localX, y: depth - 1 - localY };
    if (rot === 270) return { x: depth - 1 - localY, y: localX };
    return { x: localX, y: localY };
  }

  function topForExtensionCell(piece, cell, extensionType) {
    const faces = piece?.base?.faces || [];
    let top = -Infinity;
    for (const face of faces) {
      if (String(face?.extensionType || face?.tag || '') !== extensionType
          || face?.extensionFace !== 'top') continue; // Roofs/tunnel ceilings, railings and vertical skirting are NOT walkable porch treads.
      if (finite(face?.sourceTile?.x, NaN) !== finite(cell?.x, NaN)
          || finite(face?.sourceTile?.y, NaN) !== finite(cell?.y, NaN)) continue;
      for (const vertex of (face.v || [])) {
        if (Array.isArray(vertex) && Number.isFinite(Number(vertex[1]))) top = Math.max(top, Number(vertex[1]));
      }
    }
    if (Number.isFinite(top)) return top;
    if (extensionType === 'balcony') return NaN; // A metadata-only rooftop is not a real walkable surface.
    const groundY = finite(piece?.base?.groundY, 0);
    if (extensionType === 'porch') {
      const tile = Math.max(0.001, finite(piece?.tileSize, 1));
      return groundY + Math.max(0.08, tile * 0.18);
    }
    return groundY + Math.max(0.08, finite(piece?.tileSize, 1) * 0.18);
  }

  function registerPiecePorches(group, pieceData, gridX, gridZ, options = {}) {
    const piece = normalizePiece(pieceData);
    const porches = piece?.footprint?.extensions?.porches || [];
    const stairs = piece?.footprint?.extensions?.porchStairs || [];
    const balconies = (piece?.balconies || []).flatMap(b=>b.cells||[]); // Height-aware roof deck cells (never ground-level porches).
    if (!porches.length && !stairs.length && !balconies.length) return [];
    const allCells = piece?.placementOrigin === 'fullFootprint' ? allPieceCells(piece) : (piece?.footprint?.cells || []); // Keep support rotation rooted at precisely the same authored origin as HousePieceGen.
    if (!allCells.length) return [];
    const minX = Math.min(...allCells.map(cell => finite(cell.x, 0)));
    const minY = Math.min(...allCells.map(cell => finite(cell.y, 0)));
    const maxX = Math.max(...allCells.map(cell => finite(cell.x, 0)));
    const maxY = Math.max(...allCells.map(cell => finite(cell.y, 0)));
    const width = maxX - minX + 1;
    const depth = maxY - minY + 1;
    const elevationY = finite(options.elevationY, 0);
    const groundLocalY = finite(piece?.base?.groundY, 0);
    const ids = [];

    const addCells = (cells, kind, extensionType) => {
      for (const cell of cells) {
        const localX = finite(cell.x, 0) - minX;
        const localY = finite(cell.y, 0) - minY;
        const rotated = rotateCell(localX, localY, width, depth, options.rotationDeg || 0);
        const topLocalY = topForExtensionCell(piece, cell, extensionType);
        if (!Number.isFinite(topLocalY)) continue; // Never register an invisible balcony if its top faces were not exported.
        const id = registerBox({
          minX: finite(gridX, 0) + rotated.x,
          maxX: finite(gridX, 0) + rotated.x + 1,
          minZ: finite(gridZ, 0) + rotated.y,
          maxZ: finite(gridZ, 0) + rotated.y + 1,
          baseY: elevationY + groundLocalY,
          topY: elevationY + topLocalY,
        }, {
          id: `${kind}:${piece.id || piece.name || 'piece'}:${gridX},${gridZ}:${rotated.x},${rotated.y}:${options.rotationDeg || 0}`,
          kind,
          sourceKey: piece.id || piece.name || null,
          owner: group,
        });
        if (id) ids.push(id);
      }
    };
    addCells(porches, 'porch', 'porch');
    addCells(stairs, 'porchStair', 'porchStair');
    addCells(balconies, 'balcony', 'balcony'); // Raised supports follow the existing approach-ceiling and fall/landing logic.
    for(const balcony of piece?.balconies||[]){
      const hatch=balcony?.access?.openingTile; // One interior ladder authorizes access without opening a ground-level route.
      if(!hatch||balcony.access?.type!=='interiorFurniture')continue;
      if(!balcony.cells?.some(c=>c.x===hatch.x&&c.y===hatch.y))continue; // The hatch must lie inside the authored deck.
      const hatchDeckY=topForExtensionCell(piece,hatch,'balcony'); // Uses the actual serialized top face.
      if(!Number.isFinite(hatchDeckY))continue;
      const localX=finite(hatch.x,NaN)-minX, localY=finite(hatch.y,NaN)-minY;
      if(!Number.isFinite(localX)||!Number.isFinite(localY))continue;
      const rotated=rotateCell(localX,localY,width,depth,options.rotationDeg||0);
      const col=finite(gridX,0)+rotated.x,row=finite(gridZ,0)+rotated.y;
      const topY=elevationY+hatchDeckY; // Exact physical deck top; no inferred teleport height from metadata.
      const id=piece.id+':'+gridX+','+gridZ+':'+balcony.id;
      roofHatches.set(id,{col,row,topY,owner:group,area:options.area||'town',mapId:balcony.access.mapId,balconyId:balcony.id}); // Explicit interior exit must match both this room and its exact balcony.
    }
    return ids;
  }

  const roofHatches = new Map(); // Rotated interior-ladder roof spawn tiles, indexed independently of their non-walkable building shell.
  const railCollisionCells = new Map(); // Grid cell -> railing face boxes, so normal walking/NPC collision does not scan every placed building.
  const railCollidersByPiece = new Map(); // Stable piece placement -> live railing boxes; replacing a house does not leave ghost blockers.
  const furnitureRailCollidersByOwner = new Map(); // Registered authored bridge roots -> narrow rail colliders; cleared when town meshes rebuild.
  let railCollisionProviderInstalled = false; // The shared AreaFootprintBlockers provider is registered once.
  let railCollisionQuery = 0; // Deduplicates a face reached through multiple neighboring grid cells in a single query.

  function indexRailCollider(collider, add) {
    for (const key of cellsForBounds(collider.bounds)) {
      let entries = railCollisionCells.get(key);
      if (add) {
        if (!entries) railCollisionCells.set(key, entries = new Set());
        entries.add(collider);
      } else if (entries) {
        entries.delete(collider);
        if (!entries.size) railCollisionCells.delete(key);
      }
    }
  }


  // Cached projected separating axes keep diagonal rail collision precise without mesh raycasts.
  function orientedRailingFootprint(mesh) {
    const geometry = mesh.geometry; // Final tile-span-deformed mesh geometry.
    if (!geometry) return null;
    if (!geometry.boundingBox) geometry.computeBoundingBox?.();
    const b = geometry.boundingBox; // Mesh-local bounds, avoiding an overly broad rotated world AABB.
    if (!b || !mesh.matrixWorld || !window.THREE?.Vector3) return null;
    const y = (b.min.y + b.max.y) * 0.5; // Rail's representative horizontal cross-section.
    const a = new window.THREE.Vector3(b.min.x, y, b.min.z).applyMatrix4(mesh.matrixWorld);
    const endX = new window.THREE.Vector3(b.max.x, y, b.min.z).applyMatrix4(mesh.matrixWorld);
    const endZ = new window.THREE.Vector3(b.min.x, y, b.max.z).applyMatrix4(mesh.matrixWorld);
    const ux = endX.x - a.x, uz = endX.z - a.z, vx = endZ.x - a.x, vz = endZ.z - a.z;
    const lenU = Math.hypot(ux, uz), lenV = Math.hypot(vx, vz); // One-time projected basis lengths.
    if (lenU < 1e-6 || lenV < 1e-6) return null;
    const n1x = -uz / lenU, n1z = ux / lenU, n2x = -vz / lenV, n2z = vx / lenV;
    return {
      cx: a.x + (ux + vx) * 0.5, cz: a.z + (uz + vz) * 0.5,
      n1x, n1z, r1: Math.abs(vx * n1x + vz * n1z) * 0.5,
      n2x, n2z, r2: Math.abs(ux * n2x + uz * n2z) * 0.5,
    }; // SAT half-widths permit an actor-sized square to approach an angled rail accurately.
  }

  function railTouchesBox(collider, x, z, edge) {
    const b = collider.bounds;
    if (x + edge < b.minX || x - edge > b.maxX || z + edge < b.minZ || z - edge > b.maxZ) return false;
    const oriented = collider.oriented; // Authored rails alone need a rotated narrow-phase after tile-index/AABB rejection.
    if (!oriented) return true;
    const dx = x - oriented.cx, dz = z - oriented.cz; // Actor center relative to the cached rail shape.
    return Math.abs(dx * oriented.n1x + dz * oriented.n1z) <= oriented.r1 + edge * (Math.abs(oriented.n1x) + Math.abs(oriented.n1z))
      && Math.abs(dx * oriented.n2x + dz * oriented.n2z) <= oriented.r2 + edge * (Math.abs(oriented.n2x) + Math.abs(oriented.n2z));
  }

  // The top of a railing can be stood on. Only the highest piece at a spot
  // counts, so a fence's lower beam never lifts whoever walks up to it. The
  // reach is a little over the player's width: stepping off clears the rail.
  const RAIL_STAND_MARGIN = 0.18;
  function railSupportAt(x, z, maxY = Infinity) {
    if (!railCollisionCells.size) return null;
    let top = null; // Highest live rail over this point.
    for (let row = Math.floor(z - RAIL_STAND_MARGIN); row <= Math.floor(z + RAIL_STAND_MARGIN); row++) {
      for (let col = Math.floor(x - RAIL_STAND_MARGIN); col <= Math.floor(x + RAIL_STAND_MARGIN); col++) {
        for (const collider of railCollisionCells.get(cellKey(col, row)) || []) {
          if (top !== null && collider.bounds.maxY <= top) continue;
          if (railTouchesBox(collider, x, z, RAIL_STAND_MARGIN) && objectInActiveScene(collider.owner)) top = collider.bounds.maxY;
        }
      }
    }
    return top !== null && top <= maxY ? { y: top, kind: 'railing', id: 'railing' } : null;
  }

  function railBlocksBox(x, z, half = 0, worldY = null, actorHeight = 0) {
    if (!railCollisionCells.size) return false;
    const query = ++railCollisionQuery; // A wide actor box can overlap a rail's indexed cells more than once.
    const edge = Math.max(0, Number(half) || 0);
    for (let row = Math.floor(z - edge); row <= Math.floor(z + edge); row++) {
      for (let col = Math.floor(x - edge); col <= Math.floor(x + edge); col++) {
        const colliders = railCollisionCells.get(cellKey(col, row));
        if (!colliders) continue;
        for (const collider of colliders) {
          if (collider.lastQuery === query) continue;
          collider.lastQuery = query;
          if (!objectInActiveScene(collider.owner)) continue;
          if (!railTouchesBox(collider, x, z, edge)) continue;
          const b = collider.bounds;
          if (Number.isFinite(worldY) && (worldY + Math.max(0, Number(actorHeight) || 0) < b.minY - 0.05 || worldY > b.maxY - 0.01)) continue; // Supported walkers collide with beams above their feet, not with the one they stand on; airborne probes pass no actor height.
          return true;
        }
      }
    }
    return false;
  }

  // Does a fence cross the line between two points, for a fight at height `y`? The gaps between its beams do not count:
  // only its top does. A railing on another storey is not in the way.
  function railBetween(from, to, y) {
    if (!railCollisionCells.size) return false;
    const dx = to.x - from.x, dz = to.z - from.z, length = Math.hypot(dx, dz);
    if (!(length > 0.01) || length > 8) return false; // Nobody swings that far.
    const steps = Math.ceil(length / 0.05);
    let col = NaN, row = NaN, cell = null;
    for (let i = 1; i < steps; i++) {
      const x = from.x + dx * i / steps, z = from.z + dz * i / steps, c = Math.floor(x), r = Math.floor(z);
      if (c !== col || r !== row) { col = c; row = r; cell = railCollisionCells.get(cellKey(c, r)); }
      if (!cell) continue;
      for (const collider of cell) {
        if (y >= collider.bounds.maxY || collider.bounds.minY > y + 0.6) continue;
        if (railTouchesBox(collider, x, z, 0.03) && objectInActiveScene(collider.owner)) return true;
      }
    }
    return false;
  }
  // Is any fence near enough to matter to a fight between these two?
  function railNear(from, to) {
    if (!railCollisionCells.size) return false;
    for (let r = Math.floor(Math.min(from.z, to.z) - 0.6); r <= Math.floor(Math.max(from.z, to.z) + 0.6); r++) {
      for (let c = Math.floor(Math.min(from.x, to.x) - 0.6); c <= Math.floor(Math.max(from.x, to.x) + 0.6); c++) if (railCollisionCells.has(cellKey(c, r))) return true;
    }
    return false;
  }

  function ensureRailCollisionProvider() {
    if (railCollisionProviderInstalled || !window.AreaFootprintBlockers?.register) return;
    window.AreaFootprintBlockers.register('hobunji-porch-railing-faces', {
      blocksBox: railBlocksBox, // Thin modeled railings block movement without claiming an entire walkable porch tile.
      supportAt: railSupportAt,
    });
    railCollisionProviderInstalled = true;
  }

  function registerPieceRails(group, pieceData, gridX, gridZ, options = {}) {
    if (!group?.traverse || !window.THREE?.Box3) return 0;
    const piece = normalizePiece(pieceData);
    const id = `${piece?.id || piece?.name || 'house'}:${gridX},${gridZ}:${options.rotationDeg || 0}`; // Same authored placement always replaces its old railing boxes.
    const previous = railCollidersByPiece.get(id);
    if (previous) for (const entry of previous) indexRailCollider(entry, false);
    const next = [];
    group.traverse(mesh => {
      if (!mesh?.isMesh || mesh.userData?.housePieceFaceTag !== 'railing') return;
      const box = new window.THREE.Box3().setFromObject(mesh); // Rendered authored face geometry has already applied the house rotation/placement.
      if (box.isEmpty?.() || !Number.isFinite(box.min.x) || !Number.isFinite(box.max.z)) return;
      const bounds = {
        minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z,
        minY: box.min.y, maxY: box.max.y,
      }; // Narrow physical railing boundary, not the full 1x1 source tile.
      const entry = { owner: group, bounds, lastQuery: 0 }; // Reused by every subsequent movement probe until the piece is rebuilt.
      next.push(entry);
      indexRailCollider(entry, true);
    });
    if (next.length) railCollidersByPiece.set(id, next);
    else railCollidersByPiece.delete(id);
    ensureRailCollisionProvider();
    return next.length;
  }


  function unregisterFurnitureRails(group) {
    const previous = furnitureRailCollidersByOwner.get(group); // Live group identity is also used on removal.
    if (!previous) return 0;
    for (const entry of previous) indexRailCollider(entry, false);
    furnitureRailCollidersByOwner.delete(group);
    return previous.length;
  }

  function registerFurnitureRails(group) {
    unregisterFurnitureRails(group); // Replacing a bridge or changing its span cannot leave ghost collision.
    if (!group?.userData?.meshById || !window.THREE?.Box3) return 0;
    group.updateWorldMatrix?.(true, true);
    const next = []; // Only authored rail posts/beams with explicit railingCollision, never deck/stairs.
    for (const mesh of group.userData.meshById.values()) {
      if (mesh?.userData?.authoredPart?.railingCollision !== true || !mesh.isMesh) continue;
      const oriented = orientedRailingFootprint(mesh); // Precompute once for this final bridge rotation/length.
      if (!oriented) continue;
      const box = new window.THREE.Box3().setFromObject(mesh); // Broad-phase bounding box.
      if (box.isEmpty?.() || !Number.isFinite(box.min.x) || !Number.isFinite(box.max.z)) continue;
      const bounds = {
        minX: box.min.x, maxX: box.max.x, minZ: box.min.z, maxZ: box.max.z,
        minY: box.min.y, maxY: box.max.y,
      };
      const entry = { owner: group, bounds, oriented, lastQuery: 0 }; // Reused by every movement probe.
      next.push(entry);
      indexRailCollider(entry, true);
    }
    if (next.length) furnitureRailCollidersByOwner.set(group, next);
    ensureRailCollisionProvider();
    return next.length;
  }

  function patchHousePieceGen() {
    const api = window.HousePieceGen;
    if (!api?.buildGroupFromPiece || api.buildGroupFromPiece.__walkableElevationPatched) return false;
    const originalBuild = api.buildGroupFromPiece;
    const wrappedBuild = function walkablePorchAwareBuild(THREEArg, piece, gridX, gridZ, options) {
      const group = originalBuild.apply(this, arguments);
      try {
        registerPiecePorches(group, piece, gridX, gridZ, options || {});
        registerPieceRails(group, piece, gridX, gridZ, options || {});
      } catch (error) { console.warn('[walkable-elevation] porch/railing registration failed:', error); }
      return group;
    };
    wrappedBuild.__walkableElevationPatched = true;
    wrappedBuild.__originalBuildGroupFromPiece = originalBuild;
    api.buildGroupFromPiece = wrappedBuild;
    return true;
  }

  function normalizedFurnitureKey(record) {
    return String(record?.itemKey || record?.key || record?.kind || record?.type || '')
      .trim()
      .replace(/Furniture$/i, '')
      .toLowerCase();
  }

  function walkableFurnitureRecords(mapData) {
    const lists = [];
    if (Array.isArray(mapData?.decor)) lists.push(mapData.decor);
    if (Array.isArray(mapData?.furniture)) lists.push(mapData.furniture);
    if (Array.isArray(mapData?.buildingInteriorBase?.furniture)) lists.push(mapData.buildingInteriorBase.furniture);
    const out = [];
    for (const list of lists) {
      for (const record of list) {
        if (record?.[FURNITURE_METADATA_KEY]) out.push(record);
      }
    }
    return out;
  }

  async function loadAuthoredMap(area) {
    const key = String(area || '');
    if (!key) return null;
    if (authoredMapCache.has(key)) return authoredMapCache.get(key);
    const promise = (async () => {
      if (/^map_i_/.test(key) && window.NpcFurnitureWardrobes?.loadMap) {
        return window.NpcFurnitureWardrobes.loadMap(key);
      }
      const workspace = window.LocalDBOverrides?.loadDatabase
        ? await window.LocalDBOverrides.loadDatabase('townWorkspace')
        : await fetch('config/town-workspace-v1.json', { cache: 'no-store' }).then(response => response.ok ? response.json() : null);
      const maps = Array.isArray(workspace?.maps) ? workspace.maps : [];
      if (key === 'town') {
        return maps.find(map => map?.id === 'map_hobunji_town')
          || maps.find(map => map?.category === 'town')
          || null;
      }
      return maps.find(map => String(map?.id || '') === key) || null;
    })().catch(error => {
      console.warn('[walkable-elevation] map metadata load failed:', error);
      return null;
    });
    authoredMapCache.set(key, promise);
    return promise;
  }

  function candidateFurnitureRoots(scene) {
    const roots = [];
    scene?.traverse?.(node => {
      if (!node || node === scene) return;
      const name = String(node.name || '').toLowerCase();
      const userData = node.userData || {};
      if (name.startsWith('procedural_furniture_')
          || name.startsWith('authored_furniture_')
          || userData.authoredFurnitureKey
          || userData.furnitureKey) {
        roots.push(node);
      }
    });
    return roots;
  }

  function recordPosition(record) {
    const col = finite(record?.col ?? record?.c ?? record?.x, NaN);
    const row = finite(record?.row ?? record?.r ?? record?.y, NaN);
    return Number.isFinite(col) && Number.isFinite(row) ? { x: col + 0.5, z: row + 0.5 } : null;
  }

  // Multi-tile furniture (the inn stage is a 5x3 long table) is authored at its
  // top-left tile but its rendered root can sit at the footprint centre, which
  // is further than the match radius from the anchor tile alone.
  function recordFootprintCenter(record) {
    const position = recordPosition(record);
    const w = finite(record?.gridW, 1), d = finite(record?.gridD, 1);
    if (!position || (w <= 1 && d <= 1)) return null;
    const quarterTurn = Math.abs(Math.round(finite(record?.gridRot, 0) / 90)) % 2 === 1;
    return { x: position.x - 0.5 + (quarterTurn ? d : w) / 2, z: position.z - 0.5 + (quarterTurn ? w : d) / 2 };
  }

  function rootKey(root) {
    return String(root?.userData?.authoredFurnitureKey || root?.userData?.furnitureKey || root?.name || '')
      .replace(/^procedural_furniture_/i, '')
      .replace(/^authored_furniture_/i, '')
      .replace(/Furniture$/i, '')
      .toLowerCase();
  }

  function matchFurnitureRoot(record, roots) {
    const position = recordPosition(record);
    if (!position) return null;
    const expectedKey = normalizedFurnitureKey(record);
    let best = null;
    for (const root of roots) {
      root.updateWorldMatrix?.(true, false);
      const p = new THREE.Vector3();
      root.getWorldPosition?.(p);
      const center = recordFootprintCenter(record);
      const distance = Math.min(
        Math.hypot(p.x - position.x, p.z - position.z),
        center ? Math.hypot(p.x - center.x, p.z - center.z) : Infinity,
      );
      const key = rootKey(root);
      const keyPenalty = expectedKey && key && !key.includes(expectedKey) && !expectedKey.includes(key) ? 2 : 0;
      const score = distance + keyPenalty;
      if (!best || score < best.score) best = { root, distance, score };
    }
    return best && best.distance <= 1.6 ? best.root : null;
  }

  async function syncFurnitureSupports(area = activeArea()) {
    const scene = activeScene();
    if (!area || !scene) return { area, registered: 0, missing: 0 };
    const mapData = await loadAuthoredMap(area);
    const records = walkableFurnitureRecords(mapData);
    for (const [id, entry] of supports) {
      if (entry.kind === 'furniture' && (!entry.area || entry.area === area)) {
        unindexEntry(entry);
        supports.delete(id);
      }
    }
    const roots = candidateFurnitureRoots(scene);
    let registered = 0;
    let missing = 0;
    records.forEach((record, index) => {
      const root = matchFurnitureRoot(record, roots);
      if (!root) {
        missing += 1;
        return;
      }
      const id = registerObject(root, {
        id: `furniture:${area}:${record.id || normalizedFurnitureKey(record) || 'piece'}:${index}`,
        kind: 'furniture',
        area,
        sourceId: record.id || null,
        sourceKey: record.itemKey || record.key || null,
      });
      if (id) registered += 1;
    });
    lastFurnitureSyncArea = records.length && missing > 0 ? null : area;
    return { area, registered, missing, authored: records.length };
  }

  let lastFurnitureSyncAttemptAt = 0; // A sync that left furniture unmatched stays "dirty", so retries are spaced out instead of rescanning the scene every render.
  let lastFurnitureSyncAttemptArea = null;
  const FURNITURE_SYNC_RETRY_MS = 2000;

  function scheduleFurnitureSync(area = activeArea()) {
    if (!area || (lastFurnitureSyncArea === area && !activeFurnitureSync)) return;
    if (activeFurnitureSync) return activeFurnitureSync;
    const now = Date.now();
    if (lastFurnitureSyncAttemptArea === area && now - lastFurnitureSyncAttemptAt < FURNITURE_SYNC_RETRY_MS) return;
    lastFurnitureSyncAttemptArea = area;
    lastFurnitureSyncAttemptAt = now;
    activeFurnitureSync = Promise.resolve(syncFurnitureSupports(area))
      .finally(() => { activeFurnitureSync = null; });
    return activeFurnitureSync;
  }

  // NPCs use game.js npcSurfaceYAt()/npcSurfaceY(), which resolve an
  // absolute floor through npcSurfaceYAt() above. Do not apply a separate
  // post-render lift: it used to stack a second offset on walking NPCs'
  // already-lifted root Y.

  function clearChannel(reason, playerMesh = null) {
    composer.clearChannel(CHANNEL);
    lastDebug = {
      active: false,
      lift: 0,
      terrainLift: 0,
      supportLift: 0,
      supportId: null,
      x: Number.isFinite(Number(playerMesh?.position?.x)) ? Number(playerMesh.position.x) : null,
      z: Number.isFinite(Number(playerMesh?.position?.z)) ? Number(playerMesh.position.z) : null,
      movementOwnedBaseY: Number.isFinite(Number(playerMesh?.position?.y)) ? Number(playerMesh.position.y) : null,
      reason,
    };
  }

  function syncChannel(injectedDeps) {
    runtimeDeps = injectedDeps || runtimeDeps;
    patchHousePieceGen();
    const playerMesh = injectedDeps?.playerMesh || composer.getPlayerMesh?.();
    const area = injectedDeps?.getCurrentArea?.() || activeArea();
    if (!playerMesh?.position) {
      clearChannel('no-player-root');
      return;
    }

    scheduleFurnitureSync(area);

    const sit = injectedDeps?.getSitInteraction?.();
    if (sit && sit.phase !== 'out') {
      clearChannel('seated', playerMesh);
      return;
    }

    const x = finite(playerMesh.position.x, 0);
    const z = finite(playerMesh.position.z, 0);
    const baseY = finite(playerMesh.position.y, 0);
    const terrainLift = area === 'town' ? finite(terrain.sampleHeightAt(x, z), 0) : 0;
    const support = supportAt(x, z, area);
    const supportLift = support ? Math.max(0, support.bounds.topY - support.bounds.baseY) : 0;
    const lift = terrainLift + supportLift;

    // Movement now owns the player's actual world Y, including town visual
    // ground and registered walkable surfaces. The old extra composer lift
    // made the avatar appear raised while its standing physics remained on the
    // flat tile, and would now double-apply the actual floor displacement.
    composer.clearChannel(CHANNEL);
    lastDebug = {
      active: Math.abs(lift) > EPSILON,
      lift,
      terrainLift,
      supportLift,
      supportId: support?.id || null,
      x,
      z,
      movementOwnedBaseY: baseY,
      reason: support ? `${support.kind}-physical-ground` : 'terrain-physical-ground',
    };
  }

  function patchPixelProbe(api) {
    if (!api || api.__hobunjiTownBodyElevationBridge || typeof api.init !== 'function') return api;
    const compatibilityInit = api.init;

    api.init = function townBodyElevationAwarePixelProbeInit(injectedDeps) {
      runtimeDeps = injectedDeps || runtimeDeps;
      const renderer = injectedDeps?.renderer;

      if (renderer) renderer.__hobunjiTownHeightRenderHook = true;

      const result = compatibilityInit.call(this, injectedDeps);
      if (!renderer || typeof renderer.render !== 'function' || renderer.__hobunjiTownBodyElevationRenderHook) return result;
      if (window.RenderHooks?.register) {
        // Once per world frame, ahead of the player-body composer (js/render-hooks.js).
        window.RenderHooks.register({
          id: 'town-body-elevation',
          owner: 'town-player-body-elevation-bridge.js',
          order: window.RenderHooks.ORDER.TOWN_BODY_ELEVATION,
          scope: 'frame',
          appliesTo: ctx => ctx.renderer === renderer && (!ctx.frame || ctx.scene === ctx.frame.scene),
          before: () => { syncChannel(injectedDeps); return true; },
        });
        renderer.__hobunjiTownBodyElevationRenderHook = true;
        renderer.__hobunjiTransientTownHeightRepair = true;
        return result;
      }

      const baseRender = renderer.render;
      renderer.render = function townBodyElevationRender(...args) {
        syncChannel(injectedDeps);
        return baseRender.apply(this, args);
      };
      renderer.__hobunjiTownBodyElevationRenderHook = true;
      renderer.__hobunjiTransientTownHeightRepair = true;
      return result;
    };

    api.__hobunjiTownBodyElevationBridge = true;
    api.__hobunjiTransientTownHeightRepair = true;
    return api;
  }

  function installPixelProbeHook() {
    if (window.PixelProbe) {
      patchPixelProbe(window.PixelProbe);
      return;
    }

    const descriptor = Object.getOwnPropertyDescriptor(window, 'PixelProbe');
    if (!descriptor?.configurable || typeof descriptor.set !== 'function') return;
    const priorGet = descriptor.get;
    const priorSet = descriptor.set;
    Object.defineProperty(window, 'PixelProbe', {
      configurable: true,
      enumerable: descriptor.enumerable !== false,
      get() { return priorGet ? priorGet.call(window) : undefined; },
      set(value) {
        priorSet.call(window, value);
        patchPixelProbe(priorGet ? priorGet.call(window) : value);
      },
    });
  }

  function debugSnapshot() {
    const area = activeArea();
    const entries = [...supports.values()]
      .filter(entry => !entry.area || !area || entry.area === area)
      .map(entry => ({
        id: entry.id,
        kind: entry.kind,
        sourceId: entry.sourceId,
        sourceKey: entry.sourceKey,
        activeScene: !entry.owner || objectInActiveScene(entry.owner),
        bounds: { ...entry.bounds },
        bridgeTreads: entry.bridgeFootprints?.length || 0, // Mobile diagnostics show whether oriented bridge support was installed.
      }));
    return {
      ...lastDebug,
      area,
      supportCount: entries.length,
      railingFaceColliders: [...railCollidersByPiece.values()].reduce((total, faces) => total + faces.length, 0), // Mobile elevation debug shows whether narrow railing blockers were registered.
      bridgeRailColliders: [...furnitureRailCollidersByOwner.values()].reduce((total, rails) => total + rails.length, 0), // Mobile count verifies exact bridge blockers registered.
      furnitureSyncArea: lastFurnitureSyncArea,
      furnitureSyncPending: !!activeFurnitureSync,
      supports: entries,
    };
  }

  function installMobileDebugButton() {
    if (!/[?&]walkElevDebug=1(?:&|$)/.test(location.search) || document.getElementById('walkableElevationDebugButton')) return;
    const button = document.createElement('button'); // Used by mobile builds where devtools/console are unavailable.
    button.id = 'walkableElevationDebugButton';
    button.type = 'button';
    button.textContent = 'Elevation Debug';
    button.style.cssText = 'position:fixed;right:8px;top:86px;z-index:100000;padding:8px 10px;font:12px monospace';
    button.addEventListener('click', () => {
      const snapshot = debugSnapshot();
      const text = JSON.stringify(snapshot, null, 2);
      navigator.clipboard?.writeText(text).catch(() => {});
      alert(text);
    });
    document.body.appendChild(button);
  }

  patchHousePieceGen();
  installPixelProbeHook();
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', installMobileDebugButton, { once: true });
  else installMobileDebugButton();

  window.HobunjiWalkableElevation = Object.freeze({
    metadataKey: FURNITURE_METADATA_KEY,
    registerBox,
    registerObject,
    registerPiecePorches,
    registerPieceRails, // Test hooks and building reauthoring can refresh exact railing footprints without rescanning the world.
    isBalconyAt, // Strict support-level permission for rooftop access and landing.
    isAboveBalconyAt, // Airborne movement exemption, including upward jumps.
    roofHatchAt, // Lets the native upstairs/exit arrival transfer onto the actual roof support.
    registerFurnitureRails, // Authored town bridge reuses the existing railing collision grid.
    unregisterFurnitureRails, // Remove bridge blockers before town mesh teardown.
    railNear, railBetween, // Melee across a fence: js/combat/melee-cover.js.
    hasRails: () => railCollisionCells.size > 0,
    railBlocksBox, // Mobile diagnostics can compare a failed move with the visual railing geometry.
    unregister,
    clearKind,
    matchingSupports,
    supportAt,
    surfaceLiftAt,
    worldSurfaceTopAt,
    npcSurfaceYAt, // NPC footing: actual-XZ sample under the player's step-up reachability ceiling.
    hasSupports: () => supports.size > 0,
    syncFurnitureSupports,
    refreshFurniture: () => {
      lastFurnitureSyncArea = null;
      lastFurnitureSyncAttemptAt = 0;
      authoredMapCache.clear();
      return scheduleFurnitureSync(activeArea());
    },
    debugSnapshot,
  });
  window.__walkableElevationDebug = debugSnapshot;

  window.HobunjiTownBodyElevationBridge = {
    channel: CHANNEL,
    getDebug() {
      const attachmentDebug = window.PlayerBodyAttachmentBridge?.getDebug?.() || null;
      return {
        ...debugSnapshot(),
        visualRoots: composer.getVisualRoots?.().map(root => root?.name || root?.type || 'Object3D') || [],
        hasToolHolder: attachmentDebug?.hasToolHolder ?? null,
        activeShoulderPets: attachmentDebug?.activeShoulderPets ?? null,
      };
    },
  };
})();
