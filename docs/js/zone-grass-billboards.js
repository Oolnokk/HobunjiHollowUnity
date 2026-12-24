(() => {
  'use strict';

  // Grass billboard tufts for a wilderness zone (mirrors the farm/town
  // grass billboard builders, sized to each zone's own grid) and rich
  // foliage patches' own tightly-packed, tall billboard clusters. Both obey
  // the Settings > Grass toggle so it is a truthful visual/performance switch.
  // Extracted
  // out of game.js following the same window.<Namespace> + init(deps)
  // pattern as its sibling systems, alongside js/zone-plateau-mesa.js,
  // js/zone-terrain-features.js, and js/zone-den-totem-features.js.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  // A single whole-zone InstancedMesh cannot be usefully frustum-culled while
  // the camera is standing inside the zone. Wilderness maps are much larger
  // than town and ordinary grass uses 28 crossed-blade instances PER grass
  // tile, so submitting one giant always-visible mesh made off-screen grass a
  // large steady-state GPU cost. Keep the exact same instance density and
  // placement, but split it into spatial chunks whose manually-authored
  // bounds cover their instance matrices. Three r128 can then frustum-cull
  // whole off-screen chunks without any per-frame JS visibility loop.
  const GRASS_CHUNK_TILES = 12;
  const GRASS_INSTANCE_CAPACITY_PER_TILE = 28;
  const RICH_BLADES_PER_TILE = 24;
  const BILLBOARD_VERTICAL_PAD = 1.5;

  function normalizedBounds(zcols, zrows, bounds) {
    return {
      colStart: Math.max(0, Math.floor(bounds?.colStart ?? 0)),
      rowStart: Math.max(0, Math.floor(bounds?.rowStart ?? 0)),
      colEnd: Math.min(zcols, Math.ceil(bounds?.colEnd ?? zcols)),
      rowEnd: Math.min(zrows, Math.ceil(bounds?.rowEnd ?? zrows)),
    };
  }

  function chunkBoundsGeometry(minCol, minRow, maxCol, maxRow, minBaseY, maxBaseY) {
    const geo = deps.grassBladeGeo.clone();
    const minX = minCol - 0.25;
    const maxX = maxCol + 1.25;
    const minZ = minRow - 0.25;
    const maxZ = maxRow + 1.25;
    const minY = minBaseY - 0.25;
    const maxY = maxBaseY + BILLBOARD_VERTICAL_PAD;
    geo.boundingBox = new THREE.Box3(
      new THREE.Vector3(minX, minY, minZ),
      new THREE.Vector3(maxX, maxY, maxZ)
    );
    const center = geo.boundingBox.getCenter(new THREE.Vector3());
    const size = geo.boundingBox.getSize(new THREE.Vector3());
    geo.boundingSphere = new THREE.Sphere(center, size.length() * 0.5);
    return geo;
  }

  function chunkTileBuckets(tiles) {
    const buckets = new Map();
    for (const tile of tiles) {
      const chunkCol = Math.floor(tile.col / GRASS_CHUNK_TILES);
      const chunkRow = Math.floor(tile.row / GRASS_CHUNK_TILES);
      const key = `${chunkCol},${chunkRow}`;
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(tile);
    }
    return buckets;
  }

  function makeChunkMesh(material, tiles, capacityPerTile, fillTile) {
    if (!tiles.length) return null;
    let minCol = Infinity, minRow = Infinity, maxCol = -Infinity, maxRow = -Infinity;
    let minBaseY = Infinity, maxBaseY = -Infinity;
    for (const tile of tiles) {
      minCol = Math.min(minCol, tile.col); maxCol = Math.max(maxCol, tile.col);
      minRow = Math.min(minRow, tile.row); maxRow = Math.max(maxRow, tile.row);
      minBaseY = Math.min(minBaseY, tile.baseY); maxBaseY = Math.max(maxBaseY, tile.baseY);
    }

    const geo = chunkBoundsGeometry(minCol, minRow, maxCol, maxRow, minBaseY, maxBaseY);
    const mesh = new THREE.InstancedMesh(geo, material, tiles.length * capacityPerTile);
    mesh.frustumCulled = true;
    mesh.visible = true;
    mesh.userData.isBillboard = true;
    mesh.userData.noOutline = true; // Grass cards contain their own ink; the volumetric shell pass must ignore them.
    mesh.userData.isWildernessGrassChunk = true;
    mesh.userData.wildernessChunkOwnsGeometry = true;
    mesh.userData.hobunjiAuthoredInstanceBounds = true; // Geometry bounds above enclose every instance, so depth-replay culls may trust them.
    mesh.userData.skipOcclusionFade = true;
    // Used by game.js's zone culler to reject entire grass chunks before draw submission.
    const bounds = geo.boundingBox;
    mesh.userData.cullSphere = {
      x: geo.boundingSphere.center.x,
      z: geo.boundingSphere.center.z,
      radius: geo.boundingSphere.radius,
      xzRadius: Math.hypot(
        (bounds.max.x - bounds.min.x) * 0.5,
        (bounds.max.z - bounds.min.z) * 0.5
      ),
    };
    const dummy = new THREE.Object3D();
    let idx = 0;
    for (const tile of tiles) idx = fillTile(mesh, dummy, idx, tile);
    mesh.count = idx;
    mesh.instanceMatrix.needsUpdate = true;
    return mesh;
  }

  function buildZoneGrassBillboards(zScene, zGrid, zcols, zrows, zoneBaseElev = 0, bounds = null) {
    const grassBillboardMat = deps.getGrassBillboardMat();
    if (!grassBillboardMat) return null;

    const range = normalizedBounds(zcols, zrows, bounds);
    const tiles = [];
    for (let row = range.rowStart; row < range.rowEnd; row++) {
      for (let col = range.colStart; col < range.colEnd; col++) {
        const tile = zGrid[row]?.[col];
        if (tile?.type !== deps.TileType.GRASS) continue;
        const tierY = (tile.elevTier || 0) * deps.PLATEAU_UNIT;
        tiles.push({
          col,
          row,
          yOffset: zoneBaseElev + tierY,
          baseY: deps.tileSurfaceY(deps.TileType.GRASS) + zoneBaseElev + tierY,
        });
      }
    }
    if (!tiles.length) return null;

    const group = new THREE.Group();
    group.visible = deps.getGrassEnabled();
    group.userData.isBillboard = true;
    group.userData.isWildernessGrassChunkGroup = true;
    group.userData.wildernessChunkBounds = range;
    let instances = 0;
    const buckets = chunkTileBuckets(tiles);
    for (const bucketTiles of buckets.values()) {
      const mesh = makeChunkMesh(
        grassBillboardMat,
        bucketTiles,
        GRASS_INSTANCE_CAPACITY_PER_TILE,
        (chunkMesh, dummy, idx, tile) => deps.fillBillboardInstances(
          chunkMesh, dummy, idx, tile.col, tile.row, 1.0, tile.yOffset
        )
      );
      if (!mesh) continue;
      instances += mesh.count;
      group.add(mesh);
    }
    zScene.add(group);
    window.__farmLog?.(`[wilderness] grass: ${tiles.length} tile(s), ${instances} blade-plane instance(s), ${group.children.length} frustum-cullable ${GRASS_CHUNK_TILES}x${GRASS_CHUNK_TILES} chunk(s)`, 'info');
    return group;
  }

  // Mini-cliff caps use the very same grass blade geometry, wind shader and
  // Settings > Grass visibility flag as ordinary wilderness floor grass.
  // Points are sampled against the actual asymmetric cap outline so none
  // can float in the air beside an overhanging, slanted ledge.
  function buildMiniCliffGrassBillboards(scene, network) {
    const material = deps?.getGrassBillboardMat?.();
    const shelves = (network?.balconies || []).filter(s => s.base?.footprint?.length);
    if (!scene || !material || !shelves.length || !deps.grassBladeGeo) return null;
    const counts = shelves.map(s => Math.max(7, Math.min(36, Math.round(s.width * s.depth * 7)))); // Density follows actual ledge area.
    const mesh = new THREE.InstancedMesh(deps.grassBladeGeo, material, counts.reduce((a, b) => a + b, 0) * 2);
    mesh.frustumCulled = false; // One inexpensive draw across disjoint elevated caps; never cull by the shared origin.
    mesh.userData.isBillboard = true;
    mesh.userData.isWildernessGrassChunk = true;
    mesh.userData.skipOcclusionFade = true;
    const dummy = new THREE.Object3D();
    let index = 0;
    for (let n = 0; n < shelves.length; n++) {
      const shelf = shelves[n];
      const seed = ((Math.imul(Math.floor(shelf.x * 100), 31337)
        ^ Math.imul(Math.floor(shelf.z * 100), 1009) ^ 0x91e10da5) >>> 0); // Stable per mini-cliff, independent of generation order.
      const rand = deps.mbRng(seed);
      for (let b = 0; b < counts[n]; b++) {
        let spot = null;
        for (let attempt = 0; attempt < 14; attempt++) {
          const u = (rand() - 0.5) * shelf.width * 0.92;
          const v = (rand() - 0.5) * shelf.depth * 0.88;
          const x = shelf.x + shelf.tangent.x * u + shelf.normal.x * v;
          const z = shelf.z + shelf.tangent.z * u + shelf.normal.z * v;
          if (!window.CliffRouteNetwork?.shelfContains?.(shelf, x, z)) continue;
          if (Math.hypot(x - shelf.x, z - shelf.z) < 0.36) continue; // Keep the visible reward cluster/rock clear.
          spot = { x, z };
          break;
        }
        if (!spot) continue;
        const width = 0.16 + rand() * 0.10;
        const height = 0.22 + rand() * 0.14;
        const yaw = rand() * Math.PI;
        dummy.position.set(spot.x, shelf.y + 0.016, spot.z); // Stand on elevated grass, not the lower grid tile.
        dummy.scale.set(width, height, 1);
        for (const turn of [0, Math.PI / 2]) {
          dummy.rotation.set(0, yaw + turn, 0);
          dummy.updateMatrix();
          mesh.setMatrixAt(index++, dummy.matrix);
        }
      }
    }
    if (!index) return null;
    mesh.count = index;
    mesh.instanceMatrix.needsUpdate = true;
    const group = new THREE.Group();
    group.name = network.area + '-mini-cliff-grass';
    group.visible = deps.getGrassEnabled(); // Honors the same settings toggle as the rest of the zone.
    group.userData.isBillboard = true;
    group.userData.isWildernessGrassChunkGroup = true; // Same cover/seasonal occlusion category as normal wilderness tufts.
    group.userData.miniCliffGrassGroup = true; // Used by the ordinary grass setting change handler below.
    group.add(mesh);
    scene.add(group);
    window.__farmLog?.(`[wilderness] mini-cliff grass: ${shelves.length} caps, ${index} billboard planes`, 'info');
    return group;
  }

  // Rich foliage patches (see workspace.foliagePatches' `rich` flag —
  // the dense copse clusters the wildlife schedule AI's herbivores graze
  // in and predators patrol near) get their own tightly-packed, tall
  // billboard cluster instead of blending into the zone's ordinary grass
  // tufts. It remains visually distinct as a landmark, but obeys the same
  // Settings > Grass toggle so disabling grass removes every grass draw.
  // Reuses the same blade
  // geometry/shader as ordinary grass — the visual distinction is
  // entirely density (more blades, tighter spread) and height (roughly
  // 2x), not a texture/color swap.
  function fillDenseTallBillboardInstances(mesh, dummy, startIdx, col, row, yOffset = 0) {
    const rand = deps.mbRng(((col * 31337 + row * 1009) >>> 0) ^ 0x9e3779b9);
    const baseY = deps.tileSurfaceY(deps.TileType.GRASS) + yOffset;
    let idx = startIdx;
    const BLADES = RICH_BLADES_PER_TILE;
    for (let b = 0; b < BLADES; b++) {
      const ox = (rand() - 0.5) * 0.55; // tighter spread than the normal ±0.45 tile so blades overlap into a clump
      const oz = (rand() - 0.5) * 0.55;
      const w  = 0.16 + rand() * 0.10; // width matches ordinary grass
      const h  = 0.48 + rand() * 0.26; // roughly 2x a normal blade's height
      const rot = rand() * Math.PI;
      const px = col + 0.5 + ox, pz = row + 0.5 + oz;
      dummy.position.set(px, baseY, pz);
      dummy.rotation.set(0, rot, 0);
      dummy.scale.set(w, h, 1);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx++, dummy.matrix);
      dummy.rotation.set(0, rot + Math.PI * 0.5, 0);
      dummy.updateMatrix();
      mesh.setMatrixAt(idx++, dummy.matrix);
    }
    return idx;
  }

  function buildRichFoliageBillboards(zScene, zoneData, zGrid, zoneBaseElev = 0, bounds = null) {
    const grassBillboardMat = deps.getGrassBillboardMat();
    if (!grassBillboardMat) return null;
    const richPatches = (zoneData?.foliagePatches || []).filter(p => p.rich);
    if (!richPatches.length) return null;

    const zrows = zGrid?.length || 0;
    const zcols = zGrid?.[0]?.length || 0;
    const range = normalizedBounds(zcols, zrows, bounds);
    const tiles = [];
    for (const patch of richPatches) {
      for (const t of patch.tiles) {
        if (t.x < range.colStart || t.x >= range.colEnd || t.y < range.rowStart || t.y >= range.rowEnd) continue;
        const liveTile = zGrid?.[t.y]?.[t.x]; // Used to suppress stale rich-patch grass after runtime terrain edits.
        if (!liveTile || ![deps.TileType.GRASS, deps.TileType.SHRUB, deps.TileType.WEEDS].includes(liveTile.type)) continue;
        const tierY = (liveTile.elevTier || 0) * deps.PLATEAU_UNIT;
        tiles.push({
          col: t.x,
          row: t.y,
          yOffset: zoneBaseElev + tierY,
          baseY: deps.tileSurfaceY(deps.TileType.GRASS) + zoneBaseElev + tierY,
        });
      }
    }
    if (!tiles.length) return null;

    const group = new THREE.Group();
    group.visible = deps.getGrassEnabled();
    group.userData.isRichFoliageBillboard = true;
    group.userData.wildernessChunkBounds = range;
    let instances = 0;
    const buckets = chunkTileBuckets(tiles);
    for (const bucketTiles of buckets.values()) {
      const mesh = makeChunkMesh(
        grassBillboardMat,
        bucketTiles,
        RICH_BLADES_PER_TILE * 2,
        (chunkMesh, dummy, idx, tile) => fillDenseTallBillboardInstances(
          chunkMesh, dummy, idx, tile.col, tile.row, tile.yOffset
        )
      );
      if (!mesh) continue;
      mesh.userData.isRichFoliageBillboard = true;
      mesh.userData.noOutline = true; // Authored foliage card colors/edges have no generated outline.
      instances += mesh.count;
      group.add(mesh);
    }
    zScene.add(group);
    window.__farmLog?.(`[wilderness] rich foliage: ${tiles.length} tile(s), ${instances} blade-plane instance(s), ${group.children.length} frustum-cullable chunk(s)`, 'info');
    return group;
  }

  // The ordinary setting updates existing wilderness grass meshes after the
  // checkbox changes. Mirror that visibility state for the separate elevated
  // cap group, without retaining old zone scenes or introducing a frame loop.
  if (typeof document !== 'undefined') document.addEventListener('change', () => {
    queueMicrotask(() => {
      const scene = window.GridTileAccessors?.getActiveScene?.();
      scene?.traverse?.(node => {
        if (node.userData?.miniCliffGrassGroup) node.visible = !!deps?.getGrassEnabled?.();
      });
    });
  });

  window.ZoneGrassBillboards = {
    init,
    buildZoneGrassBillboards,
    buildMiniCliffGrassBillboards,
    buildRichFoliageBillboards,
  };
})();

// Town subtle-height followers for instanced ground cover and paved roads.
// Town grass is one InstancedMesh; paved roads are WallBuilder instance groups
// compacted by the path-corridor filter. Work at those real matrix boundaries.
(() => {
  'use strict';
  if (typeof window === 'undefined' || typeof THREE === 'undefined') return;

  let townDeps = null;
  let roadRefreshQueued = false;
  const matrix = new THREE.Matrix4();
  const pos = new THREE.Vector3();
  const quat = new THREE.Quaternion();
  const scale = new THREE.Vector3();
  const worldUp = new THREE.Vector3(0, 1, 0);
  const surfaceNormal = new THREE.Vector3(0, 1, 0);
  const slopeQuat = new THREE.Quaternion();
  const SLOPE_SAMPLE_OFFSET = 0.20;
  const ROAD_NEIGHBOR_MULTIPLIER = 1.58;
  const ROAD_SOLVER_ITERATIONS = 8;
  const ROAD_SOLVER_STRENGTH = 0.72;
  const ROAD_MIN_PROJECTED_SPACING = 0.08;

  function sampleTownHeight(x, z) {
    const fn = window.HobunjiTownSubtleElevation?.sampleHeightAt;
    return typeof fn === 'function' ? (Number(fn(x, z)) || 0) : 0;
  }

  // Approximate the normal of the same bilinearly-sampled visual-height field
  // around this world point. This drives brick tilt only; brick scale is never
  // changed by the subtle-height follower.
  function sampleTownSurfaceNormal(x, z) {
    const d = SLOPE_SAMPLE_OFFSET;
    const hLeft = sampleTownHeight(x - d, z);
    const hRight = sampleTownHeight(x + d, z);
    const hBack = sampleTownHeight(x, z - d);
    const hFront = sampleTownHeight(x, z + d);
    const dx = (hRight - hLeft) / (2 * d);
    const dz = (hFront - hBack) / (2 * d);
    surfaceNormal.set(-dx, 1, -dz);
    if (surfaceNormal.lengthSq() < 1e-10) surfaceNormal.copy(worldUp);
    else surfaceNormal.normalize();
    return surfaceNormal;
  }

  // Path panels have an exact authored id. Tag the returned WallBuilder group
  // before game.js performs its corridor compaction; the tag survives it.
  function patchWallBuilderPathTag() {
    const proto = window.WallBuilder?.prototype;
    if (!proto || proto.__hobunjiPathSurfaceTagPatched || typeof proto.build !== 'function') return;
    const originalBuild = proto.build;
    proto.build = function (panels, opts) {
      const group = originalBuild.call(this, panels, opts);
      if (group && Array.isArray(panels) && panels.some(panel => panel?.id === 'path_surface_chunk')) {
        group.userData = group.userData || {};
        group.userData.hobunjiPathSurface = true;
      }
      return group;
    };
    proto.__hobunjiPathSurfaceTagPatched = true;
  }

  function projectTownGrassMatrix(target) {
    target.decompose(pos, quat, scale);
    pos.y += sampleTownHeight(pos.x, pos.z);
    target.compose(pos, quat, scale);
  }

  function elevateBillboardMesh(mesh) {
    if (!mesh?.isInstancedMesh || mesh.userData?.isBillboard !== true) return 0;
    const requiredLength = mesh.instanceMatrix?.array?.length || 0;
    if (!requiredLength) return 0;
    // A single pre-filter source prevents height refreshes from resurrecting
    // compacted grass or accumulating elevation on repeated rebuilds.
    if (!mesh.userData.hobunjiBillboardSourceMatrices || mesh.userData.hobunjiBillboardSourceMatrices.length !== requiredLength) {
      mesh.userData.hobunjiBillboardSourceMatrices = new Float32Array(mesh.instanceMatrix.array);
      mesh.userData.hobunjiBillboardSourceCount = mesh.count;
    }
    mesh.userData.hobunjiBillboardProjectMatrix = projectTownGrassMatrix;
    const filter = window.BuildingGrassSuppression;
    if (filter) {
      const stats = filter.filterBillboardMesh(mesh, filter.authoredBuildingFootprintKeys(townDeps?.getTownZone?.(), 'town'), 'hobunjiTownBuildingGrass');
      mesh.userData.hobunjiTownSubtleElevated = true;
      return stats.visible;
    }
    const base = mesh.userData.hobunjiBillboardSourceMatrices;
    const count = mesh.userData.hobunjiBillboardSourceCount;
    for (let i = 0; i < count; i++) {
      matrix.fromArray(base, i * 16);
      projectTownGrassMatrix(matrix);
      mesh.setMatrixAt(i, matrix);
    }
    mesh.count = count;
    mesh.instanceMatrix.needsUpdate = true;
    mesh.computeBoundingBox?.();
    mesh.computeBoundingSphere?.();
    mesh.userData.hobunjiTownSubtleElevated = true;
    return count;
  }

  function isPathSurfaceGroup(obj) {
    return !!(obj?.isGroup && obj.userData?.hobunjiPathSurface === true);
  }

  function _roadNodeKey(x, y, z) {
    // WallBuilder may create several InstancedMesh children for one GLB. Merge
    // matching transforms into one logical brick-center node so every child of
    // that brick receives the same position solve rather than being mistaken
    // for zero-distance neighbors.
    return `${Math.round(x * 10000)},${Math.round(y * 10000)},${Math.round(z * 10000)}`;
  }

  function collectRoadNodes(scene) {
    const nodeMap = new Map();
    const touchedMeshes = new Set();
    for (const group of (scene?.children || [])) {
      if (!isPathSurfaceGroup(group)) continue;
      group.traverse(inst => {
        if (!inst?.isInstancedMesh || !inst.count) return;
        const requiredLength = inst.instanceMatrix?.array?.length || 0;
        if (!requiredLength) return;
        if (!inst.userData.hobunjiTownSubtleBaseMatrices || inst.userData.hobunjiTownSubtleBaseMatrices.length !== requiredLength) {
          // Capture after game.js's corridor compaction/elevTier work. All later
          // road solves start from this immutable flat-layout matrix array.
          inst.userData.hobunjiTownSubtleBaseMatrices = new Float32Array(inst.instanceMatrix.array);
        }
        const base = inst.userData.hobunjiTownSubtleBaseMatrices;
        inst.count = inst.userData.hobunjiTownRoadBaseCount ??= inst.count; // Drop bank stones added by an earlier layout.
        touchedMeshes.add(inst);
        for (let i = 0; i < inst.count; i++) {
          matrix.fromArray(base, i * 16);
          matrix.decompose(pos, quat, scale);
          const key = _roadNodeKey(pos.x, pos.y, pos.z);
          let node = nodeMap.get(key);
          if (!node) {
            node = {
              baseX: pos.x, baseY: pos.y, baseZ: pos.z,
              x: pos.x, z: pos.z,
              y: pos.y + sampleTownHeight(pos.x, pos.z),
              records: [],
            };
            nodeMap.set(key, node);
          }
          node.records.push({ inst, index: i });
        }
      });
    }
    return { nodes: [...nodeMap.values()], touchedMeshes };
  }

  function buildRoadNeighborEdges(nodes) {
    if (nodes.length < 2) return [];

    // The path recipe already gives us the desired flat brick lattice. Infer
    // its nearest-neighbor spacing from those original X/Z centers, then keep
    // all local lattice links out through the first diagonal band. Using one
    // graph for every visible/culled chunk prevents a new gap at chunk seams.
    const bucketSize = 1.0;
    const buckets = new Map();
    const bucketKey = (x, z) => `${Math.floor(x / bucketSize)},${Math.floor(z / bucketSize)}`;
    for (let i = 0; i < nodes.length; i++) {
      const key = bucketKey(nodes[i].baseX, nodes[i].baseZ);
      if (!buckets.has(key)) buckets.set(key, []);
      buckets.get(key).push(i);
    }

    const nearest = [];
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const bx = Math.floor(a.baseX / bucketSize), bz = Math.floor(a.baseZ / bucketSize);
      let bestSq = Infinity;
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const j of (buckets.get(`${bx + dx},${bz + dz}`) || [])) {
            if (j === i) continue;
            const b = nodes[j];
            const ddx = b.baseX - a.baseX, ddz = b.baseZ - a.baseZ;
            const dsq = ddx * ddx + ddz * ddz;
            if (dsq > 1e-8 && dsq < bestSq) bestSq = dsq;
          }
        }
      }
      if (bestSq < Infinity) nearest.push(Math.sqrt(bestSq));
    }
    if (!nearest.length) return [];
    nearest.sort((a, b) => a - b);
    const nearestSpacing = nearest[Math.floor(nearest.length * 0.5)];
    const cutoff = nearestSpacing * ROAD_NEIGHBOR_MULTIPLIER;
    const cutoffSq = cutoff * cutoff;
    const minSq = nearestSpacing * nearestSpacing * 0.20;
    const edges = [];

    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const bx = Math.floor(a.baseX / bucketSize), bz = Math.floor(a.baseZ / bucketSize);
      for (let dz = -1; dz <= 1; dz++) {
        for (let dx = -1; dx <= 1; dx++) {
          for (const j of (buckets.get(`${bx + dx},${bz + dz}`) || [])) {
            if (j <= i) continue;
            const b = nodes[j];
            const ddx = b.baseX - a.baseX, ddz = b.baseZ - a.baseZ;
            const horizSq = ddx * ddx + ddz * ddz;
            if (horizSq < minSq || horizSq > cutoffSq) continue;
            const ddy = b.baseY - a.baseY;
            edges.push({
              a: i,
              b: j,
              baseHoriz: Math.sqrt(horizSq),
              target3d: Math.sqrt(horizSq + ddy * ddy),
            });
          }
        }
      }
    }
    return edges;
  }

  function solveRoadProjectedSpacing(nodes, edges) {
    if (!edges.length) return;
    for (const node of nodes) {
      node.x = node.baseX;
      node.z = node.baseZ;
      node.y = node.baseY + sampleTownHeight(node.x, node.z);
    }

    for (let iteration = 0; iteration < ROAD_SOLVER_ITERATIONS; iteration++) {
      // Heights change when the projected centers move, so refresh the surface
      // samples once per relaxation pass before satisfying the neighbor links.
      for (const node of nodes) node.y = node.baseY + sampleTownHeight(node.x, node.z);

      for (const edge of edges) {
        const a = nodes[edge.a], b = nodes[edge.b];
        const dx = b.x - a.x, dz = b.z - a.z;
        const horiz = Math.hypot(dx, dz);
        if (horiz < 1e-7) continue;
        const dy = b.y - a.y;

        // Keep the original flat-layout 3D center distance. Once a height
        // difference appears, the horizontal component must shrink so
        // sqrt(dx^2 + dz^2 + dy^2) remains the same. This changes positions,
        // not brick dimensions.
        const remainingSq = edge.target3d * edge.target3d - dy * dy;
        const minProjected = edge.baseHoriz * ROAD_MIN_PROJECTED_SPACING;
        const desiredHoriz = Math.max(minProjected, Math.sqrt(Math.max(0, remainingSq)));
        const error = horiz - desiredHoriz;
        if (Math.abs(error) < 1e-5) continue;
        const correction = error * ROAD_SOLVER_STRENGTH * 0.5;
        const ux = dx / horiz, uz = dz / horiz;
        a.x += ux * correction;
        a.z += uz * correction;
        b.x -= ux * correction;
        b.z -= uz * correction;
      }
    }
  }

  // The flat courses leave a mound's steep bank nearly bare. Each brick at the top of a bank lays stones down to the nearest
  // brick at its foot, tipped to the slope like every other brick. They use spare instance slots left by corridor pruning, so
  // no mesh or draw call is added.
  const BANK_STONE_LIFTS = [0.3, 0.65]; // Fractions of the bank's height where a stone is centered.
  const BANK_STONE_REACH = 1.3; // Longest top-to-foot distance seen from above; further apart is not one bank.
  function layBankStones(nodes) {
    const lifted = nodes.map(node => ({ node, lift: sampleTownHeight(node.x, node.z) }));
    const feet = lifted.filter(entry => entry.lift < 0.15);
    let added = 0;
    for (const { node: top, lift: topLift } of lifted) {
      if (topLift < 1) continue;
      let foot = null, best = BANK_STONE_REACH;
      for (const { node } of feet) {
        const distance = Math.hypot(node.x - top.x, node.z - top.z);
        if (distance < best) { best = distance; foot = node; }
      }
      if (!foot) continue;
      for (const fraction of BANK_STONE_LIFTS) {
        let x = foot.x, z = foot.z, lift = 0;
        for (let t = 0; t <= 1 && lift < topLift * fraction; t += 0.02) {
          x = foot.x + (top.x - foot.x) * t;
          z = foot.z + (top.z - foot.z) * t;
          lift = sampleTownHeight(x, z);
        }
        slopeQuat.setFromUnitVectors(worldUp, sampleTownSurfaceNormal(x, z));
        for (const { inst, index } of top.records) {
          if ((inst.count + 1) * 16 > inst.instanceMatrix.array.length) continue;
          matrix.fromArray(inst.userData.hobunjiTownSubtleBaseMatrices, index * 16);
          matrix.decompose(pos, quat, scale);
          pos.set(x, pos.y + lift, z);
          quat.premultiply(slopeQuat);
          matrix.compose(pos, quat, scale);
          inst.setMatrixAt(inst.count++, matrix);
          added++;
        }
      }
    }
    return added;
  }

  function relayoutTownRoads() {
    const scene = townDeps?.getTownScene?.();
    if (!scene) return 0;
    const { nodes, touchedMeshes } = collectRoadNodes(scene);
    if (!nodes.length) return 0;
    const edges = buildRoadNeighborEdges(nodes);
    solveRoadProjectedSpacing(nodes, edges);

    let moved = 0;
    for (const node of nodes) {
      const lift = sampleTownHeight(node.x, node.z);
      const normal = sampleTownSurfaceNormal(node.x, node.z);
      const projectedShift = Math.hypot(node.x - node.baseX, node.z - node.baseZ);
      for (const record of node.records) {
        const inst = record.inst;
        const base = inst.userData.hobunjiTownSubtleBaseMatrices;
        matrix.fromArray(base, record.index * 16);
        matrix.decompose(pos, quat, scale);
        pos.x = node.x;
        pos.z = node.z;
        pos.y += lift;

        // Preserve WallBuilder's road/yaw/random rotation, then tip the whole
        // unchanged brick so its up axis follows the local surface normal.
        slopeQuat.setFromUnitVectors(worldUp, normal);
        quat.premultiply(slopeQuat);
        matrix.compose(pos, quat, scale);
        inst.setMatrixAt(record.index, matrix);
        if (projectedShift > 1e-6 || Math.abs(lift) > 1e-7 || normal.y < 0.999999) moved++;
      }
    }
    moved += layBankStones(nodes);
    for (const inst of touchedMeshes) {
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingBox?.();
      inst.computeBoundingSphere?.();
    }
    return moved;
  }

  function queueTownRoadLayout() {
    if (roadRefreshQueued) return;
    roadRefreshQueued = true;
    const schedule = typeof window.requestAnimationFrame === 'function'
      ? window.requestAnimationFrame.bind(window)
      : (fn => setTimeout(fn, 0));
    schedule(() => {
      roadRefreshQueued = false;
      const moved = relayoutTownRoads();
      if (moved) townDeps?.debugLog?.(`Town subtle elevation: surface-spacing solve moved ${moved} road-brick instance(s)`);
    });
  }

  function elevateObject(obj) {
    if (!obj) return { grass: 0, road: 0 };
    const grass = elevateBillboardMesh(obj);
    if (isPathSurfaceGroup(obj)) queueTownRoadLayout();
    return { grass, road: 0 };
  }

  function patchTownSceneAdd() {
    const scene = townDeps?.getTownScene?.();
    if (!scene || scene.userData.hobunjiExactSubtleFollowersAddPatched) return;
    const originalAdd = scene.add;
    scene.add = function (...objects) {
      const result = originalAdd.apply(this, objects);
      for (const obj of objects) elevateObject(obj);
      return result;
    };
    scene.userData.hobunjiExactSubtleFollowersAddPatched = true;
  }

  function refreshTownFollowers() {
    const scene = townDeps?.getTownScene?.();
    if (!scene) return { grass: 0, road: 0 };
    patchTownSceneAdd();
    let grass = 0;
    for (const obj of scene.children || []) grass += elevateBillboardMesh(obj);
    const road = relayoutTownRoads();
    if (grass || road) {
      townDeps?.debugLog?.(`Town subtle elevation exact followers: moved ${grass} billboard instance(s), ${road} road-brick instance(s)`);
    }
    return { grass, road };
  }

  function patchTownZoneBuildings() {
    const api = window.TownZoneBuildings;
    if (!api || api.__hobunjiExactSubtleFollowersPatched) return;
    townDeps = api.grassContext?.() || townDeps;
    const originalInit = api.init;
    const originalSpawn = api.spawnTownBuildings;
    if (typeof originalInit !== 'function' || typeof originalSpawn !== 'function') return;

    api.init = function (injectedDeps) {
      townDeps = injectedDeps;
      return originalInit.call(this, injectedDeps);
    };
    api.spawnTownBuildings = function (...args) {
      const result = originalSpawn.apply(this, args);
      refreshTownFollowers();
      return result;
    };
    api.refreshTownSubtleHeightFollowersExact = refreshTownFollowers;
    api.__hobunjiExactSubtleFollowersPatched = true;
  }

  // config.js installs its own future-PixelProbe setter because this module is
  // loaded before game.js defines window.PixelProbe. Chain that setter rather
  // than returning early: otherwise this replacement never installs at all and
  // the older persistent player-Y hook remains active.
  function patchPlayerTownRenderHeight() {
    function install(api) {
      if (!api || api.__hobunjiTransientTownHeightRepair || typeof api.init !== 'function') return api;
      const compatibilityInit = api.init;
      api.init = function (injectedDeps) {
        const renderer = injectedDeps?.renderer;
        const baseRender = renderer?.render;
        const result = compatibilityInit.call(this, injectedDeps);
        if (!renderer || typeof baseRender !== 'function' || renderer.__hobunjiTransientTownHeightRepair) return result;

        renderer.render = function (...args) {
          const playerMesh = injectedDeps?.playerMesh;
          const sit = injectedDeps?.getSitInteraction?.();
          const townScene = townDeps?.getTownScene?.();
          const isTownScenePass = injectedDeps?.getCurrentArea?.() === 'town' && (!townScene || args[0] === townScene);
          if (!isTownScenePass || !playerMesh?.position || (sit && sit.phase !== 'out')) {
            return baseRender.apply(this, args);
          }

          const baseY = Number(playerMesh.position.y) || 0;
          const lift = sampleTownHeight(playerMesh.position.x, playerMesh.position.z);
          playerMesh.position.y = baseY + lift;
          try {
            return baseRender.apply(this, args);
          } finally {
            playerMesh.position.y = baseY;
          }
        };
        renderer.__hobunjiTransientTownHeightRepair = true;
        return result;
      };
      api.__hobunjiTransientTownHeightRepair = true;
      return api;
    }

    const existing = window.PixelProbe;
    if (existing) {
      install(existing);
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
        const patched = priorGet ? priorGet.call(window) : value;
        install(patched);
      },
    });
  }

  patchWallBuilderPathTag();
  patchTownZoneBuildings();
  patchPlayerTownRenderHeight();
})();
