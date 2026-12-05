// Cheap combat projectile cover using authored object height/footprint metadata only.
(() => {
  'use strict';

  const SPATIAL_CELL_TILES = 2; // Buckets static cover so each projectile only checks nearby semantic objects.
  const TREE_HALF_TILE = 0.5; // Native tree trunks already occupy one centered solid tile.
  const HEAD_CACHE_MS = 50; // Reuse the portrait-derived player head clearance across projectiles in the same few frames.
  const ROOT_STEP_TOLERANCE = 0.23; // Shallow, nearly buried roots remain ordinary walk-over ground clutter, not small invisible walls.
  const HEIGHT_EPSILON = 0.01;
  const EXPLICIT_HEIGHT_FIELDS = ['projectileCoverHeightTiles', 'coverHeightTiles', 'heightTiles'];
  const EXPLICIT_RADIUS_FIELDS = ['projectileCoverRadiusTiles', 'coverRadiusTiles', 'footprintRadiusTiles'];

  let deps = null;
  let cachedScene = null;
  let cachedCombat = false;
  let candidates = [];
  let spatial = new Map();
  let rootSpatial = new Map(); // Uses the existing two-tile buckets for real raised tree-root spines, not a second render-frame scan.
  let roots = []; // Only allocated when a scene's cached tree variants are indexed.
  let cachedRootResidencyVersion = null; // Streaming chunk version invalidates root physics without checking every loaded tree during movement.
  const placedRootCache = new WeakMap(); // Cache world-space spines for static placed trees across streamed-chunk rebuilds; dead trees are weakly held.
  let rootCacheHits = 0, rootCacheBuilds = 0; // Dev Companion diagnostics distinguish cheap index reuse from expensive geometric transforms.
  let unregisterRootCollision = null; // Replaces the same named footprint provider if this runtime is re-initialized.
  let refreshCount = 0;
  let lastSegmentCandidateCount = 0;
  let maxSegmentCandidateCount = 0;
  let lastSegmentMs = 0;
  let maxSegmentMs = 0;
  let lastRebuildMs = 0;
  let lastBlock = null;
  let playerHeadCache = { at: -Infinity, value: 1 };
  let options = { enabled: true, projectiles: true, textureAlpha: false }; // Legacy alpha option is permanently ignored; there is no texture sampling path.

  const proceduralRecipeBounds = new Map(); // Cached once per furniture key; recipes are expressed in tile-relative authored units.
  const authoredRecipeBounds = new Map(); // Cached once per authored furniture key from its runtime part metadata.

  function activeArea() {
    return deps?.getCurrentArea?.() ?? window.GridTileAccessors?.getCurrentArea?.() ?? null; // Root collision also works with the older projectile-cover init deps, which did not require an area getter.
  }

  function init(injectedDeps) {
    deps = injectedDeps;
    options = { ...options, ...(injectedDeps.options || {}), textureAlpha: false };
    invalidate();
    unregisterRootCollision?.();
    unregisterRootCollision = window.AreaFootprintBlockers?.register?.('wilderness-tree-roots', {
      get area() { return activeArea(); }, // Dynamic area ownership prevents another zone's path probes from seeing the current forest's roots.
      enabled: () => String(activeArea() || '').startsWith('map_'),
      blocksBox: (x, z, half, worldY) => rootBlocksBox(x, z, half, worldY),
      supportAt: (x, z, maxY) => rootSupportAt(x, z, maxY),
    }) || null; // One provider for the whole active forest; its cached spine index is never rebuilt per motion query.
    deps.debugLog?.('Nearby cover: height-only semantic projectile cover enabled; mesh, UV, triangle, and raycast collision are disabled.');
  }

  function setOptions(next = {}) {
    options = { ...options, ...next, textureAlpha: false };
    return { ...options };
  }

  function invalidate() {
    cachedScene = null;
    cachedCombat = false;
    candidates = [];
    spatial = new Map();
    rootSpatial = new Map(); roots = []; cachedRootResidencyVersion = null; // A shifted/regrown forest cannot retain ghost root contact.
    playerHeadCache = { at: -Infinity, value: playerHeadCache.value || 1 };
  }

  function finite(value, fallback = 0) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }

  function positive(...values) {
    for (const value of values) {
      const number = Number(value);
      if (Number.isFinite(number) && number > 0) return number;
    }
    return null;
  }

  function partExtents(part) {
    const transform = part?.transform || {};
    let sx = Math.abs(finite(transform.sx, 0));
    let sy = Math.abs(finite(transform.sy, 0));
    let sz = Math.abs(finite(transform.sz, 0));
    if (part?.kind === 'sphere') {
      const diameter = Math.max(sx, sy, sz);
      sx = sy = sz = diameter;
    }
    const hx = sx * 0.5, hy = sy * 0.5, hz = sz * 0.5;
    const rx = finite(transform.rx) * Math.PI / 180;
    const ry = finite(transform.ry) * Math.PI / 180;
    const rz = finite(transform.rz) * Math.PI / 180;
    const a = Math.cos(rx), b = Math.sin(rx);
    const c = Math.cos(ry), d = Math.sin(ry);
    const e = Math.cos(rz), f = Math.sin(rz);
    const ae = a * e, af = a * f, be = b * e, bf = b * f;
    const m00 = c * e, m01 = -c * f, m02 = d;
    const m10 = af + be * d, m11 = ae - bf * d, m12 = -b * c;
    const m20 = bf - ae * d, m21 = be + af * d, m22 = a * c;
    return {
      x: Math.abs(m00) * hx + Math.abs(m01) * hy + Math.abs(m02) * hz,
      y: Math.abs(m10) * hx + Math.abs(m11) * hy + Math.abs(m12) * hz,
      z: Math.abs(m20) * hx + Math.abs(m21) * hy + Math.abs(m22) * hz,
    };
  }

  function boundsFromParts(parts) {
    if (!parts?.length) return null;
    let topTiles = 0;
    let radiusTiles = 0;
    let valid = false;
    for (const part of parts) {
      const transform = part?.transform;
      if (!transform) continue;
      const extents = partExtents(part);
      const x = finite(transform.x), y = finite(transform.y), z = finite(transform.z);
      topTiles = Math.max(topTiles, y + extents.y);
      radiusTiles = Math.max(radiusTiles, Math.hypot(x, z) + Math.hypot(extents.x, extents.z));
      valid = true;
    }
    if (!valid || !(topTiles > 0)) return null;
    return {
      heightTiles: topTiles,
      radiusTiles: Math.max(0.08, radiusTiles),
    };
  }

  function proceduralFurnitureBounds(node) {
    const prefix = 'procedural_furniture_';
    if (!node?.name?.startsWith(prefix)) return null;
    const key = node.name.slice(prefix.length);
    if (!key) return null;
    if (!proceduralRecipeBounds.has(key)) {
      proceduralRecipeBounds.set(key, boundsFromParts(window.ProceduralFurniture?.CATALOG?.[key]) || null);
    }
    const bounds = proceduralRecipeBounds.get(key);
    return bounds ? { ...bounds, kind: 'furniture', key, source: 'procedural-recipe' } : null;
  }

  function authoredFurnitureBoundsFor(node) {
    const key = node?.userData?.authoredFurnitureKey;
    if (!key) return null;
    if (!authoredRecipeBounds.has(key)) {
      const partById = node.userData?.partById;
      const parts = partById instanceof Map ? [...partById.values()] : [];
      authoredRecipeBounds.set(key, boundsFromParts(parts) || null);
    }
    const bounds = authoredRecipeBounds.get(key);
    return bounds ? { ...bounds, kind: 'furniture', key, source: 'authored-parts' } : null;
  }

  function explicitCoverBounds(node) {
    const data = node?.userData || {};
    let heightTiles = null;
    for (const field of EXPLICIT_HEIGHT_FIELDS) {
      heightTiles = positive(data[field]);
      if (heightTiles != null) break;
    }
    if (heightTiles == null) return null;
    const halfTileX=positive(data.projectileCoverHalfXTiles); // Explicit thin walls need an oriented world-axis box, not an over-wide circular cover approximation.
    const halfTileZ=positive(data.projectileCoverHalfZTiles);
    if(halfTileX!=null&&halfTileZ!=null){
      return {
        heightTiles,halfTileX,halfTileZ,
        kind:data.projectileCoverKind||data.kind||data.type||'object',
        key:data.furnitureKey||data.objectType||node.name||'(semantic cover)',
        source:'explicit-aabb-metadata',
      };
    }
    let radiusTiles = null;
    for (const field of EXPLICIT_RADIUS_FIELDS) {
      radiusTiles = positive(data[field]);
      if (radiusTiles != null) break;
    }
    if (radiusTiles == null) {
      const width = positive(data.coverWidthTiles ?? data.widthTiles);
      const depth = positive(data.coverDepthTiles ?? data.depthTiles);
      if (width != null || depth != null) radiusTiles = Math.hypot((width || depth || 0.5) * 0.5, (depth || width || 0.5) * 0.5);
    }
    return {
      heightTiles,
      radiusTiles: Math.max(0.08, radiusTiles || 0.5),
      kind: data.projectileCoverKind || data.kind || data.type || 'object',
      key: data.furnitureKey || data.objectType || node.name || '(semantic cover)',
      source: 'explicit-metadata',
    };
  }

  function semanticCoverFor(node) {
    if (!node || node.visible === false) return null;
    const data = node.userData || {};
    if (data.isBillboard || data.isRichFoliageBillboard || data.isWildernessGrassChunkGroup) return null;
    if (data.actor || data.creature || data.isPlayerAvatar || Number.isFinite(data.portraitModelHeight)) return null;
    if (data.projectileCoverUsesTile) {
      return {
        kind: 'tree',
        key: node.name || 'tree',
        source: 'solid-tree-tile',
        heightTiles: Infinity,
        halfTileX: TREE_HALF_TILE,
        halfTileZ: TREE_HALF_TILE,
      };
    }
    return authoredFurnitureBoundsFor(node) || proceduralFurnitureBounds(node) || explicitCoverBounds(node);
  }

  function transformSnapshot(node) {
    const elements = node?.matrixWorld?.elements;
    if (elements?.length >= 16) {
      return {
        x: finite(elements[12]),
        y: finite(elements[13]),
        z: finite(elements[14]),
        sx: Math.hypot(elements[0], elements[1], elements[2]) || 1,
        sy: Math.hypot(elements[4], elements[5], elements[6]) || 1,
        sz: Math.hypot(elements[8], elements[9], elements[10]) || 1,
      };
    }
    return {
      x: finite(node?.position?.x),
      y: finite(node?.position?.y),
      z: finite(node?.position?.z),
      sx: Math.abs(finite(node?.scale?.x, 1)) || 1,
      sy: Math.abs(finite(node?.scale?.y, 1)) || 1,
      sz: Math.abs(finite(node?.scale?.z, 1)) || 1,
    };
  }

  function candidateFrom(node, semantic) {
    const transform = transformSnapshot(node);
    const heightWorld = semantic.heightTiles === Infinity ? Infinity : semantic.heightTiles * Math.abs(transform.sy);
    if (!(heightWorld > 0)) return null;
    // Rooted at the object's own placed world Y (its authored base/pivot —
    // heightTiles is measured up from that same local origin, see
    // boundsFromParts) rather than a separately re-derived terrain height.
    // Re-deriving it from outdoor ground height broke for anything not
    // placed flush on flat exterior terrain — a tent on a built-up camp
    // pad, furniture inside a building, anything on a step or plateau edge
    // — so a shot arcing above the object's real height still read as
    // blocked. Reading the node's actual placement instead matches
    // wherever the renderer really put it, with no separate terrain
    // lookup to fall out of sync. topY === Infinity for tile-cover trees
    // (their trunk is solid the entire authored height and beyond); every
    // other candidate gets a real, finite top so a shot arcing above it
    // (e.g. toward a player up a tree) is free to clear it instead of
    // being blocked by an object nowhere near that height.
    const bottomY = transform.y + finite(node.userData?.projectileCoverBottomOffsetTiles) * Math.abs(transform.sy);
    const topY = heightWorld === Infinity ? Infinity : bottomY + heightWorld;
    if (semantic.halfTileX != null || semantic.halfTileZ != null) {
      return {
        node,
        kind: semantic.kind,
        key: semantic.key,
        source: semantic.source,
        x: transform.x,
        z: transform.z,
        heightWorld,
        bottomY,
        topY,
        shape: 'aabb',
        halfX: Math.max(0.02, finite(semantic.halfTileX, 0.5) * Math.abs(transform.sx)),
        halfZ: Math.max(0.02, finite(semantic.halfTileZ, 0.5) * Math.abs(transform.sz)),
      };
    }
    return {
      node,
      kind: semantic.kind,
      key: semantic.key,
      source: semantic.source,
      x: transform.x,
      z: transform.z,
      heightWorld,
      bottomY,
      topY,
      shape: 'circle',
      radius: Math.max(0.02, semantic.radiusTiles * Math.max(Math.abs(transform.sx), Math.abs(transform.sz))),
    };
  }

  function indexCandidate(candidate) {
    candidates.push(candidate);
    const radiusX = candidate.shape === 'aabb' ? candidate.halfX : candidate.radius;
    const radiusZ = candidate.shape === 'aabb' ? candidate.halfZ : candidate.radius;
    const minCellX = Math.floor((candidate.x - radiusX) / SPATIAL_CELL_TILES);
    const maxCellX = Math.floor((candidate.x + radiusX) / SPATIAL_CELL_TILES);
    const minCellZ = Math.floor((candidate.z - radiusZ) / SPATIAL_CELL_TILES);
    const maxCellZ = Math.floor((candidate.z + radiusZ) / SPATIAL_CELL_TILES);
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      for (let cz = minCellZ; cz <= maxCellZ; cz++) {
        const key = `${cx},${cz}`;
        let bucket = spatial.get(key);
        if (!bucket) spatial.set(key, bucket = []);
        bucket.push(candidate);
      }
    }
  }

  function indexRootRecord(root) {
    roots.push(root);
    for (let cx = Math.floor(root.minX / SPATIAL_CELL_TILES); cx <= Math.floor(root.maxX / SPATIAL_CELL_TILES); cx++) {
      for (let cz = Math.floor(root.minZ / SPATIAL_CELL_TILES); cz <= Math.floor(root.maxZ / SPATIAL_CELL_TILES); cz++) {
        const key = cx + ',' + cz;
        let bucket = rootSpatial.get(key);
        if (!bucket) rootSpatial.set(key, bucket = []);
        bucket.push(root);
      }
    }
  }

  function indexTreeRoots(node) {
    const spans = node.userData?.wildernessRootSpansLocal;
    if (!Array.isArray(spans) || !spans.length || node.userData?.pottedBlossom) return;
    node.updateWorldMatrix?.(true,false); // One scene-build transform update, not a per-frame raycast; freshly placed trees must not index at identity.
    const transform = transformSnapshot(node); // Same authored model/world transform used by tree semantic cover.
    let sceneOwner = node; // Cache the scene-attached ancestor: removing a whole chunk leaves child.parent non-null.
    while (sceneOwner.parent && sceneOwner.parent !== cachedScene) sceneOwner = sceneOwner.parent;
    if (sceneOwner.parent !== cachedScene) return; // Detached scenery must not contribute collision at all.
    const elements = node.matrixWorld?.elements;
    const yaw = finite(node.rotation?.y);
    const signature = elements?.length >= 16 ? Array.from(elements)
      : [transform.x, transform.y, transform.z, transform.sx, transform.sy, transform.sz, yaw]; // Only transforms (not visibility) invalidate static root geometry.
    const previous = placedRootCache.get(node);
    if (previous?.spans === spans && previous.signature.length === signature.length &&
      signature.every((value, index) => value === previous.signature[index])) {
      for (const record of previous.roots) { record.sceneOwner = sceneOwner; indexRootRecord(record); }
      rootCacheHits++;
      return; // New chunks only require world-point transforms for their own newly created trees.
    }
    const built = []; // Persist this tree's immutable world-space spine records for later chunk residency updates.
    const cosine = Math.cos(yaw), sine = Math.sin(yaw);
    const worldPoint = p => elements?.length >= 16
      ? { x: elements[0] * p[0] + elements[4] * p[1] + elements[8] * p[2] + elements[12],
          y: elements[1] * p[0] + elements[5] * p[1] + elements[9] * p[2] + elements[13],
          z: elements[2] * p[0] + elements[6] * p[1] + elements[10] * p[2] + elements[14] }
      : { x: transform.x + (p[0] * cosine + p[2] * sine) * transform.sx,
          y: transform.y + p[1] * transform.sy,
          z: transform.z + (-p[0] * sine + p[2] * cosine) * transform.sz };
    for (let i = 0; i < spans.length; i++) {
      const part = spans[i];
      if (!Array.isArray(part?.points) || part.points.length < 2) continue;
      const radius = Math.abs(finite(part.radius)) * Math.max(transform.sx, transform.sz);
      if (radius < 0.055) continue; // Sub-foot-width roots do not become costly, unusable contact strips.
      const points = part.points.map(worldPoint);
      if (points.some(p => ![p.x,p.y,p.z].every(Number.isFinite))) continue;
      const maxTop = Math.max(...points.map(p => p.y)) + radius;
      if (maxTop < transform.y + 0.085) continue; // Buried roots have no exposed surface and no physical blocker.
      const minX = Math.min(...points.map(p => p.x)) - radius;
      const maxX = Math.max(...points.map(p => p.x)) + radius;
      const minZ = Math.min(...points.map(p => p.z)) - radius;
      const maxZ = Math.max(...points.map(p => p.z)) + radius;
      const root = { node, sceneOwner, id: (node.name || 'tree') + ':root:' + i, baseY: transform.y, points, radius,
        minX, maxX, minZ, maxZ }; // Indexed bounds are computed once per placed shape, not once per streamed chunk.
      built.push(root);
      indexRootRecord(root);
    }
    placedRootCache.set(node, { spans, signature, roots: built }); // Weak key permits unloaded forest geometry to be reclaimed.
    rootCacheBuilds++;
  }

  function rootContact(root, x, z) {
    let closest = null; // Closest point on the real sampled root centreline, including its local slope.
    for (let i = 1; i < root.points.length; i++) {
      const a = root.points[i - 1], b = root.points[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x-a.x)*dx+(z-a.z)*dz)/Math.max(1e-8,dx*dx+dz*dz)));
      const px = a.x + dx*t, pz = a.z + dz*t;
      const distanceSq = (x-px)**2 + (z-pz)**2;
      if (!closest || distanceSq < closest.distanceSq)
        closest = { distanceSq, topY: a.y+(b.y-a.y)*t+root.radius, bottomY:a.y+(b.y-a.y)*t-root.radius };
    }
    return closest;
  }

  function rootStillAttached(node) {
    // Harvesting can detach an inner tree group while its streaming chunk stays
    // scene-attached; merely checking node.parent or chunk.parent leaves a ghost.
    for (let ancestor = node, depth = 0; ancestor && depth < 24; ancestor = ancestor.parent, depth++) {
      if (ancestor === cachedScene) return true;
    }
    return false; // Also rejects orphaned/partially disposed subtrees.
  }

  function eachRootNear(x, z, half, visit) {
    if (!deps || !Number.isFinite(x) || !Number.isFinite(z)) return false;
    const version = window.WildernessChunks?.residencyVersion?.(); // Native streamed-zone change counter, checked without scanning any mesh.
    if (deps.getActiveScene?.() !== cachedScene ||
      (Number.isFinite(version) && version !== cachedRootResidencyVersion)) rebuild(); // New/unloaded chunks may reuse the exact same Three.js Scene.
    const h = Number.isFinite(half) ? Math.max(0,half) : 0;
    for (let cx = Math.floor((x-h)/SPATIAL_CELL_TILES); cx <= Math.floor((x+h)/SPATIAL_CELL_TILES); cx++)
      for (let cz = Math.floor((z-h)/SPATIAL_CELL_TILES); cz <= Math.floor((z+h)/SPATIAL_CELL_TILES); cz++)
        for (const root of rootSpatial.get(cx+','+cz) || []) {
          if (root.node?.parent && root.sceneOwner?.parent === cachedScene && rootStillAttached(root.node) &&
            visit(root, rootContact(root,x,z),h)) return true; // Both chunk unloads and direct inner-tree removal immediately stop physical contact.
        }
    return false;
  }

  function rootBlocksBox(x, z, half, worldY) {
    return eachRootNear(x,z,half,(root,contact,h) => {
      if (!contact || contact.distanceSq > (root.radius+h)**2) return false;
      if (worldY == null) return contact.topY > root.baseY + ROOT_STEP_TOLERANCE; // Shallow roots can be stepped over normally.
      return worldY >= contact.bottomY-.035 && worldY < contact.topY-.02;
    });
  }

  function rootSupportAt(x, z, maxY) {
    let best = null; // Only a securely centred foot may stand atop a tube; edge grazes never hold a floating player.
    eachRootNear(x,z,0,(root,contact) => {
      if (!contact || root.radius < 0.075 || contact.distanceSq > Math.max(0.02,root.radius-.045)**2) return false;
      if (contact.topY <= root.baseY + .06 || contact.topY > maxY) return false;
      if (!best || contact.topY > best.y) best = { y:contact.topY, kind:'tree root', id:root.id };
      return false;
    });
    return best;
  }

  function rebuild() {
    const startedAt = performance.now();
    const scene = deps?.getActiveScene?.();
    candidates = [];
    spatial = new Map();
    rootSpatial = new Map(); roots = []; // Reuse the scene-wide semantic cover traversal for native tree-root placement.
    cachedScene = scene || null;
    const version = window.WildernessChunks?.residencyVersion?.();
    cachedRootResidencyVersion = Number.isFinite(version) ? version : null; // Reuse the chunk owner's existing version instead of adding a per-frame tree scan.
    if (!scene) {
      lastRebuildMs = Number((performance.now() - startedAt).toFixed(2));
      return;
    }

    const stack = [...(scene.children || [])];
    while (stack.length) {
      const node = stack.pop();
      if (!node) continue;
      if (node.userData?.worldCollisionManagedCover) continue; // Explicit physical declarations own the entire prop; no stale recipe envelope.
      if (node.userData?.wildernessRootSpansLocal) indexTreeRoots(node); // Render-only tree culling must never switch physical roots off.
      if (node.visible === false) continue;
      const semantic = semanticCoverFor(node);
      if (semantic) {
        const candidate = candidateFrom(node, semantic);
        if (candidate) indexCandidate(candidate);
        continue;
      }
      const children = node.children;
      if (children?.length) for (let i = 0; i < children.length; i++) stack.push(children[i]);
    }
    refreshCount++;
    lastRebuildMs = Number((performance.now() - startedAt).toFixed(2));
  }

  function ensureCandidates(forSight = false) {
    if (!deps || (!forSight && (!options.enabled || !options.projectiles))) return false;
    const combat = !!deps.isCombatActive?.();
    if (!forSight && !combat) {
      cachedCombat = false;
      return false;
    }
    const scene = deps.getActiveScene?.();
    if (scene !== cachedScene || !cachedCombat) rebuild();
    cachedCombat = true;
    return true;
  }

  function playerHeadClearanceWorld() {
    const now = performance.now();
    if (now - playerHeadCache.at < HEAD_CACHE_MS && playerHeadCache.value > 0) return playerHeadCache.value;
    const ground = deps?.worldSurfaceY?.(deps.player.x, deps.player.y);
    const hitbox = window.RangedWeapons?.actorHitbox?.(deps.player);
    const headY = hitbox?.box?.max?.y;
    let clearance = Number.isFinite(headY) && Number.isFinite(ground) ? headY - ground : NaN;
    if (!(clearance > 0)) {
      const portraitHeight = positive(hitbox?.height, hitbox?.portraitHeight);
      clearance = portraitHeight || playerHeadCache.value || 1;
    }
    playerHeadCache = { at: now, value: Math.max(0.1, clearance) };
    return playerHeadCache.value;
  }

  function querySegmentCandidates(start, end, projectileRadius) {
    const minX = Math.min(start.x, end.x) - projectileRadius;
    const maxX = Math.max(start.x, end.x) + projectileRadius;
    const minZ = Math.min(start.z, end.z) - projectileRadius;
    const maxZ = Math.max(start.z, end.z) + projectileRadius;
    const minCellX = Math.floor(minX / SPATIAL_CELL_TILES);
    const maxCellX = Math.floor(maxX / SPATIAL_CELL_TILES);
    const minCellZ = Math.floor(minZ / SPATIAL_CELL_TILES);
    const maxCellZ = Math.floor(maxZ / SPATIAL_CELL_TILES);
    const found = [];
    const seen = new Set();
    for (let cx = minCellX; cx <= maxCellX; cx++) {
      for (let cz = minCellZ; cz <= maxCellZ; cz++) {
        for (const candidate of spatial.get(`${cx},${cz}`) || []) {
          if (seen.has(candidate)) continue;
          seen.add(candidate);
          found.push(candidate);
        }
      }
    }
    return found;
  }

  function segmentCircleEntry(start, end, x, z, radius) {
    const dx = end.x - start.x, dz = end.z - start.z;
    const fx = start.x - x, fz = start.z - z;
    const a = dx * dx + dz * dz;
    if (a <= 1e-10) return null;
    const b = 2 * (fx * dx + fz * dz);
    const c = fx * fx + fz * fz - radius * radius;
    const discriminant = b * b - 4 * a * c;
    if (discriminant < 0) return null;
    const root = Math.sqrt(discriminant);
    const t0 = (-b - root) / (2 * a);
    const t1 = (-b + root) / (2 * a);
    if (t1 < 0 || t0 > 1) return null;
    return { enter: Math.max(0, t0), exit: Math.min(1, t1) };
  }

  function segmentAabbEntry(start, end, minX, maxX, minZ, maxZ) {
    let enter = 0, exit = 1;
    for (const [s, e, min, max] of [[start.x, end.x, minX, maxX], [start.z, end.z, minZ, maxZ]]) {
      const delta = e - s;
      if (Math.abs(delta) < 1e-10) {
        if (s < min || s > max) return null;
        continue;
      }
      let a = (min - s) / delta;
      let b = (max - s) / delta;
      if (a > b) [a, b] = [b, a];
      enter = Math.max(enter, a);
      exit = Math.min(exit, b);
      if (enter > exit) return null;
    }
    return exit >= 0 && enter <= 1 ? { enter: Math.max(0, enter), exit: Math.min(1, exit) } : null;
  }

  // Clips an already-found horizontal (X/Z) entry/exit range down to the
  // sub-range where the segment's own Y also sits within [minY, maxY] — the
  // real per-shot vertical intersection this cover system was missing. A
  // fence that only reaches ankle height no longer blocks a shot arcing
  // toward a player up a tree just because its footprint happens to be in
  // the way; only cover whose actual vertical span the ray passes through
  // still counts. Cheap: one more linear range clip per candidate already
  // being tested, no new per-frame data structures.
  function clipRangeByY(start, end, range, minY, maxY) {
    if (!range) return null;
    if (minY === -Infinity && maxY === Infinity) return range;
    const deltaY = end.y - start.y;
    if (Math.abs(deltaY) < 1e-10) {
      return start.y >= minY && start.y <= maxY ? range : null;
    }
    let a = (minY - start.y) / deltaY;
    let b = (maxY - start.y) / deltaY;
    if (a > b) [a, b] = [b, a];
    const enter = Math.max(range.enter, a);
    const exit = Math.min(range.exit, b);
    return enter <= exit ? { enter: Math.max(0, enter), exit: Math.min(1, exit) } : null;
  }

  function candidateEntry(candidate, start, end, projectileRadius) {
    const horizontal = candidate.shape === 'aabb'
      ? segmentAabbEntry(
        start,
        end,
        candidate.x - candidate.halfX - projectileRadius,
        candidate.x + candidate.halfX + projectileRadius,
        candidate.z - candidate.halfZ - projectileRadius,
        candidate.z + candidate.halfZ + projectileRadius,
      )
      : segmentCircleEntry(start, end, candidate.x, candidate.z, candidate.radius + projectileRadius);
    const vertical = clipRangeByY(start, end, horizontal, candidate.bottomY - projectileRadius - HEIGHT_EPSILON, candidate.topY + projectileRadius + HEIGHT_EPSILON);
    return vertical ? vertical.enter : null;
  }

  function segmentHit(start, end, radiusWorld = 0, forSight = false, ignoreOwner = null) {
    if (!deps || !ensureCandidates(forSight)) return null;
    const startedAt = performance.now();
    const projectileRadius = Math.max(0, finite(radiusWorld));
    const nearby = querySegmentCandidates(start, end, projectileRadius);
    lastSegmentCandidateCount = nearby.length;
    maxSegmentCandidateCount = Math.max(maxSegmentCandidateCount, nearby.length);

    let nearest = null;
    for (const candidate of nearby) {
      if (candidate.node?.visible === false || !candidate.node?.parent) continue;
      if(ignoreOwner){let node=candidate.node;while(node&&node!==ignoreOwner)node=node.parent;if(node)continue;} // Keep looking beyond the target's own collider.
      const t = candidateEntry(candidate, start, end, projectileRadius);
      if (t == null || (nearest && t >= nearest.t)) continue;
      nearest = { candidate, t };
    }

    const declared=window.WorldCollision?.segmentHit?.(activeArea(),start,end,projectileRadius,ignoreOwner); // Reuse live crate/chest boxes; don't rebuild their geometry in the scene scan.
    if(declared&&(!nearest||declared.t<nearest.t)){
      nearest={t:declared.t,candidate:{node:declared.object,kind:'object',key:declared.id,source:'declared-world-collider',
        heightWorld:declared.bounds.maxY-declared.bounds.minY}};
    }
    lastSegmentMs = Number((performance.now() - startedAt).toFixed(3));
    maxSegmentMs = Math.max(maxSegmentMs, lastSegmentMs);
    if (!nearest) return null;

    const length = Math.hypot(end.x - start.x, end.y - start.y, end.z - start.z);
    const distanceWorld = nearest.t * length;
    const candidate = nearest.candidate;
    lastBlock = {
      kind: candidate.kind || 'object',
      object: candidate.key || candidate.node?.name || '(semantic cover)',
      source: candidate.source,
      heightWorld: candidate.heightWorld === Infinity ? 'inf' : Number(candidate.heightWorld.toFixed(3)),
      headClearanceWorld: Number(playerHeadClearanceWorld().toFixed(3)),
      distanceWorld: Number(distanceWorld.toFixed(3)),
      at: performance.now(),
    };
    return {
      t: nearest.t,
      distanceWorld,
      object: candidate.node,
      kind: candidate.kind,
      key: candidate.key,
      point: start.clone?.().lerp ? start.clone().lerp(end, nearest.t) : null,
    };
  }

  // Read-only walking/jumping cover query. Ordinary props reuse projectile
  // bounds even outside combat. The town bridge and fenced festival deck have
  // authored floor supports and narrow railing blockers in HobunjiWalkableElevation instead.
  function movementCoverNear(x, z, radius = 0.2) {
    if (!deps || !Number.isFinite(x) || !Number.isFinite(z)) return [];
    if (deps.getActiveScene?.() !== cachedScene) rebuild();
    return querySegmentCandidates({ x, z }, { x, z }, Math.max(0, radius))
      .filter(candidate => {
        if (candidate.node?.visible === false || !candidate.node?.parent) return false;
        // Fenced decks already register their floor and rails separately. Their
        // aggregate cover top is railing height, not a movement volume or landing.
        // Keep the cover envelope for projectile/sight queries only.
        if (candidate.node.userData?.townBridgeCrossing === true ||
            candidate.node.userData?.townFestivalDeckId) return false;
        if (candidate.shape === 'aabb') {
          return Math.abs(candidate.x - x) <= candidate.halfX + radius
            && Math.abs(candidate.z - z) <= candidate.halfZ + radius;
        }
        return Math.hypot(candidate.x - x, candidate.z - z) <= candidate.radius + radius;
      });
  }

  function debugVolumes(x, z, radius = 8) {
    if (!deps || !options.enabled || !options.projectiles) return [];
    const scene = deps.getActiveScene?.(); // Debugging can inspect cover outside combat without enabling gameplay collision.
    if (scene !== cachedScene) rebuild();
    return querySegmentCandidates({ x: x - radius, z: z - radius }, { x: x + radius, z: z + radius }, 0)
      .filter(candidate => candidate.node?.visible !== false && candidate.node?.parent);
  }

  function debugSnapshot() {
    return {
      mode: deps?.isCombatActive?.() ? 'combat-height-cover' : 'inactive',
      algorithm: 'semantic-height',
      candidates: candidates.length,
      spatialCells: spatial.size,
      rootRidges: roots.length, rootSpatialCells: rootSpatial.size, rootCollisionRegistered: !!unregisterRootCollision,
      rootResidencyVersion: cachedRootResidencyVersion, rootCacheHits, rootCacheBuilds, // Mobile profiling distinguishes reused shape data from full streamed-chunk rebuilds.
      radiusTiles: null,
      refreshCount,
      testedRayCount: 0,
      skippedLeafCardCount: 0,
      skippedTileCoverCount: 0,
      lastSegmentCandidateCount,
      maxSegmentCandidateCount,
      lastSegmentMs,
      maxSegmentMs: Number(maxSegmentMs.toFixed(3)),
      lastRebuildMs,
      cacheAgeMs: null,
      playerHeadClearanceWorld: deps ? Number(playerHeadClearanceWorld().toFixed(3)) : null,
      options: { ...options, textureAlphaIgnored: true },
      lastBlock: lastBlock ? { ...lastBlock, ageMs: Math.round(performance.now() - lastBlock.at) } : null,
    };
  }

  window.NearbyVolumeCollision = {
    init,
    setOptions,
    invalidate,
    segmentHit,
    segmentSightHit: (start, end, radiusWorld = 0, ignoreOwner = null) => segmentHit(start, end, radiusWorld, true, ignoreOwner), // NPC perception must retain semantic cover even when projectile collision is disabled or combat has not started.
    debugSnapshot,
    debugVolumes,
    movementCoverNear, // Reuses the exact cover heights for ordinary jump clearance and landings.
    constants: { SPATIAL_CELL_TILES, TREE_HALF_TILE, HEAD_CACHE_MS },
  };
})();
