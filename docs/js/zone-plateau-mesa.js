(() => {
  'use strict';

  // A wilderness zone's in-bounds elevated plateau/mesa terrain (the flat
  // raised tops players actually walk on, as opposed to js/border-terrain.js's
  // decorative skirt outside the playable grid) — same seam-hash + BFS-blend
  // + steep-face-stone-skin technique as buildZoneBorderTerrain, but blending
  // inward from a plateau's own footprint mask instead of a fixed outer
  // margin, and welding against any ramp tiles painted through its footprint
  // so a ramp's own slope isn't fought by the mesa's generic blend. Extracted
  // out of game.js following the same window.<Namespace> + init(deps)
  // pattern as its sibling systems. Deterministic given the same zone grid/
  // mesa footprint — no player/combat state — another clean candidate for
  // eventually running standalone (e.g. server-side world generation).
  //
  // buildZoneMesaMeshes/rebuildZoneMesaMeshes (the per-zone orchestration
  // that calls buildPlateauMesa once per tier-transition group and tracks
  // the resulting meshes in game.js's _zoneMesaMeshGroups) and the rounded
  // boulder-mound bump field (buildRockMoundBumpField/sampleRockMoundBump —
  // the same BFS-grown-plateau algorithm generalized to an arbitrary
  // col×row footprint) joined this file rather than becoming a separate
  // module: they're either direct callers of buildPlateauMesa above or
  // share its exact seam/roughness noise formulas, so keeping them apart
  // would just be an extra file for a five-line wrapper.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  function buildPlateauMesa(zScene, mapId, groupId, bb, elevOffset, zoneBaseElev = 0, zGrid = null) {
    const MARGIN_TILES = 1;
    const BASE = deps.NORMAL_TOP + zoneBaseElev;
    const W = bb.maxC - bb.minC + 1, D = bb.maxR - bb.minR + 1;
    const GW = W * 2 + 1, GH = D * 2 + 1; // vertices, 0.5-tile spacing, matching makeFloorGeo

    const hashDisp = (kx, kz) => {
      let h = (2166136261 ^ (kx * 374761393) ^ (kz * 668265263)) >>> 0;
      h = Math.imul(h ^ h>>>13, 1274126177) >>> 0;
      return (h / 4294967296 - 0.5) * 0.026;
    };

    // Multi-source BFS directly on the VERTEX grid (0.5-tile spacing, same
    // grid as the position buffer below) so every vertex's blend reflects its
    // own true distance to the nearest "outside" point — the bbox's literal
    // edge, or an internal gap in an irregular/concave mask. A vertex is an
    // "outside" seed if it touches the literal grid perimeter, or if any tile
    // it borders is outside the painted footprint mask. Each BFS hop is 0.5
    // tile, so hops*0.5 is exactly the tile-distance the old formula used.
    // (Doing this per-tile-then-min-over-adjacent-tiles, as before, collapses
    // the whole outer ring tile to blend 0 and renders mask cells next to an
    // internal gap as fully raised even though mergeZoneTiles' onRing logic
    // treats them as low ring tiles — both produced the grass-overhang bug.)
    const mask = bb.maskWorldKeys || null;
    // A neighbor is also "inside" (no blend needed there) if a different,
    // touching mesa has already raised it to at least this tier — without
    // this, two side-by-side mesas at the same height each independently
    // trench their own margin band right at the shared border instead of
    // merging into one continuous top ("blending curtains together").
    // Ring cells of another, still-sloping mesa don't count: only an
    // already-flat raised top at >= this tier reads as a seamless match.
    // Pure in (c, r) for this call, and the seed pass below asks about each tile up to ~8 times (4 vertices share a tile, each
    // vertex checks up to 4 tiles), so the answer -- and its `${c},${r}` string key -- is computed once per tile.
    const inMaskCache = new Map();
    const inMaskUncached = (c, r) => {
      if (!mask) return true;
      if (mask.has(`${c},${r}`)) return true;
      const t = zGrid?.[r]?.[c];
      return !!(t && !t.incline && (t.elevTier || 0) >= bb.toTier);
    };
    const inMask = (c, r) => {
      if (!mask) return true;
      const key = (r + 4) * 1048576 + (c + 4); // c/r may be a tile or two outside the grid (negative); offsets keep the key unique.
      let value = inMaskCache.get(key);
      if (value === undefined) { value = inMaskUncached(c, r); inMaskCache.set(key, value); }
      return value;
    };
    // Which tile(s) a vertex index borders along one axis — even gi sit on a
    // tile boundary (shared by the tile each side), odd gi sit at a single
    // tile's center. Deliberately NOT clamped to [0,N) — a perimeter vertex
    // (gi=0 or gi=GW-1) needs to see one tile step beyond this mesa's own
    // bbox too, so inMask can detect an adjacent mesa sitting right outside it.
    const axisTiles = (gi, N) => {
      const lo = Math.floor((gi - 1) / 2), hi = Math.floor(gi / 2), out = [lo];
      if (hi !== lo) out.push(hi);
      return out;
    };
    const vIdx = (gi, gj) => gj * GW + gi;
    const CAP = MARGIN_TILES * 2; // hops (0.5 tile each) — cap matches old margin in tiles
    const vertHops = new Int32Array(GW * GH).fill(CAP);
    // A higher tier's footprint sometimes lands right at the edge of a LOWER
    // tier's own ring band instead of fully inset onto its flat top (a tight
    // or irregularly-shaped lower mesa can leave less than one full margin
    // tile of flat interior at some rows/columns). Anchoring every seed
    // vertex to this mesa's own flat `BASE` then makes the upper curtain
    // float a flat ledge above the lower curtain's real (still-sloping,
    // lower) surface — two independently-blended heightfields disagreeing
    // right where they overlap. Anchor each seed to the ACTUAL elevation
    // already staked for whatever tile triggered it instead, so the upper
    // curtain starts from the lower curtain's real height there and the two
    // read as one continuous slope.
    const TOP = BASE + elevOffset;
    const seedHeightAt = (c, r) => {
      const t = zGrid?.[r]?.[c];
      return (t && typeof t.elevTier === 'number') ? deps.NORMAL_TOP + t.elevTier * deps.PLATEAU_UNIT : BASE;
    };
    const vertSeedY = new Float32Array(GW * GH).fill(BASE);
    const queue = []; // Vertex indices (k = gj * GW + gi); no per-vertex [gi, gj] arrays.
    for (let gj = 0; gj < GH; gj++) {
      const trs = axisTiles(gj, D);
      for (let gi = 0; gi < GW; gi++) {
        const tcs = axisTiles(gi, W);
        // A real outer edge (no neighboring mesa raised to match) naturally
        // seeds here too: inMask(c,r) for a world tile beyond the live grid
        // (zGrid[r]?.[c] undefined) falls through to false.
        let seedY = Infinity;
        for (const tc of tcs) for (const tr of trs) {
          const c = bb.minC + tc, r = bb.minR + tr;
          if (!inMask(c, r)) seedY = Math.min(seedY, seedHeightAt(c, r));
        }
        if (seedY !== Infinity) {
          const k = vIdx(gi, gj);
          vertHops[k] = 0; vertSeedY[k] = seedY; queue.push(k);
        }
      }
    }
    for (let qi = 0; qi < queue.length; qi++) {
      const k0 = queue[qi], d0 = vertHops[k0];
      if (d0 >= CAP) continue;
      const gi = k0 % GW, gj = (k0 - gi) / GW;
      const relax = nk => { if (d0 + 1 < vertHops[nk]) { vertHops[nk] = d0 + 1; vertSeedY[nk] = vertSeedY[k0]; queue.push(nk); } };
      if (gi + 1 < GW) relax(k0 + 1);       // +x
      if (gi - 1 >= 0) relax(k0 - 1);       // -x
      if (gj + 1 < GH) relax(k0 + GW);      // +z
      if (gj - 1 >= 0) relax(k0 - GW);      // -z
    }

    const Y = new Float32Array(GW * GH);
    for (let gj = 0; gj < GH; gj++) {
      for (let gi = 0; gi < GW; gi++) {
        const k = gj*GW+gi;
        const blend = Math.min(1, (vertHops[k] * 0.5) / MARGIN_TILES);
        const kx = bb.minC * 2 + gi, kz = bb.minR * 2 + gj; // absolute seam-hash key, matches adjacent makeFloorGeo tiles
        const seedY = vertSeedY[k];
        Y[k] = seedY + blend * (TOP - seedY) + hashDisp(kx, kz);
      }
    }

    // A ramp painted through this mesa's footprint (e.g. spooling around the
    // mesa's perimeter while climbing) doesn't follow this mesa's generic
    // 1-tile linear blend — it has its own, usually much slower, climb rate —
    // so the two heightfields disagree and visibly fight/clip where they
    // overlap. Wherever a ramp tile sits inside this bbox, snap that tile's
    // 3x3 vertex block onto the ramp's own corner heights (same averaging
    // buildZoneRampMeshes/buildRampCurtainMeshes use) instead of the BFS
    // blend, so the mesa surface there literally follows the ramp instead of
    // independently re-deriving a conflicting slope.
    const rampCornerY = (ci, cj) => {
      let sum = 0, n = 0;
      for (const [dc, dr] of [[0,0],[-1,0],[0,-1],[-1,-1]]) {
        const t = zGrid?.[cj + dr]?.[ci + dc];
        if (t && t.type === deps.TileType.RAMP) { sum += deps.NORMAL_TOP + (t.rampElevation || 0) * deps.PLATEAU_UNIT; n++; }
      }
      return n ? sum / n : null;
    };
    const isRampTile = (tc, tr) => zGrid?.[bb.minR + tr]?.[bb.minC + tc]?.type === deps.TileType.RAMP;
    for (let tr = 0; tr < D; tr++) {
      for (let tc = 0; tc < W; tc++) {
        if (!isRampTile(tc, tr)) continue;
        const wc = bb.minC + tc, wr = bb.minR + tr;
        const y00 = rampCornerY(wc, wr), y10 = rampCornerY(wc + 1, wr);
        const y01 = rampCornerY(wc, wr + 1), y11 = rampCornerY(wc + 1, wr + 1);
        for (let dj = 0; dj <= 2; dj++) {
          const fr = dj * 0.5;
          for (let di = 0; di <= 2; di++) {
            const fc = di * 0.5;
            const y = y00*(1-fc)*(1-fr) + y10*fc*(1-fr) + y01*(1-fc)*fr + y11*fc*fr;
            Y[(2*tr+dj)*GW + (2*tc+di)] = y;
          }
        }
      }
    }

    const pos = new Float32Array(GW * GH * 3);
    // World-space (X,Z) UV — same raw-world-units convention as
    // _mergeTileGeos, so resolveTileMat's textured materials (scaled via
    // texture.repeat) tile seamlessly across the mesa lid and line up
    // with the ordinary ground tiles surrounding it.
    const uv = new Float32Array(GW * GH * 2);
    for (let gj = 0; gj < GH; gj++)
      for (let gi = 0; gi < GW; gi++) {
        const k = gj*GW+gi;
        const wx = bb.minC + gi * 0.5, wz = bb.minR + gj * 0.5;
        pos[k*3]   = wx;
        pos[k*3+1] = Y[k];
        pos[k*3+2] = wz;
        uv[k*2] = wx; uv[k*2+1] = wz;
      }

    // Quads fully inside a ramp tile are left as holes — buildZoneRampMeshes
    // already renders that tile's own surface; doubling it here (even at a
    // matching height) just invites z-fighting.
    const quadIsRamp = (gi, gj) => isRampTile(gi >> 1, gj >> 1);
    // The bbox is just this mesa's bounding rectangle, not its painted shape —
    // an irregular/concave brush stroke leaves bbox cells that were never
    // painted at all. Those still get a flat BFS-blended Y above (so the BFS
    // distance field stays correct for the cells that ARE painted near them),
    // but they must NOT turn into a rendered quad, or the whole bbox reads as
    // a solid rectangular sheet regardless of the actual footprint. Gate on
    // the literal own-mask (bb.maskWorldKeys), not the broader inMask() —
    // inMask() also accepts a tile a DIFFERENT mesa already raised to match,
    // which must still skip rendering here since that tile belongs to the
    // other mesa, not this one.
    const ownMaskByTile = mask ? new Uint8Array(W * D).fill(2) : null; // 2 = not looked up yet; one string key per tile, not per quad.
    const quadInOwnMask = (gi, gj) => {
      if (!mask) return true;
      const slot = (gj >> 1) * W + (gi >> 1);
      let value = ownMaskByTile[slot];
      if (value === 2) { value = mask.has(`${bb.minC + (gi >> 1)},${bb.minR + (gj >> 1)}`) ? 1 : 0; ownMaskByTile[slot] = value; }
      return value === 1;
    };
    // A river/stream/waterfall/trench/raised cell carved INTO this mesa's own
    // footprint still gets a mask-passing, BFS-blended Y above (so neighboring
    // carved-tile geometry keeps blending against a sane height), but the flat
    // mesa lid/skin must not also render a quad on top of it — buildTerrainTileGeo
    // builds that cell's own carved-bed mesh, and without this check the mesa's
    // solid lid simply painted over it, hiding the channel under flat ground.
    const quadIsCarved = (gi, gj) => deps.CARVED_TILE_TYPES.has(zGrid?.[bb.minR + Math.floor(gj/2)]?.[bb.minC + Math.floor(gi/2)]?.type);
    // A quad's own corners already carry this mesa's real BFS-blended slope
    // (Y above) — steep quads (the cliff-face margin band) are exactly where
    // the old separate buildRockFormationMeshes wall used to get overlaid in
    // front of this same grass surface via polygonOffset, producing both a
    // visibly straight-edged stone plane AND the actual sloped/cliff-shaped
    // grass geometry showing through/around it. Splitting this single mesh's
    // faces into two material groups by the same steep-face rule the old
    // border-terrain stone skin used (faces steeper than ~41 degrees from
    // horizontal) puts the stone color directly on the real cliff geometry
    // instead, with no separate mesh needed.
    const grassIdx = [], stoneIdx = [];
    for (let gj = 0; gj < GH - 1; gj++) {
      for (let gi = 0; gi < GW - 1; gi++) {
        if (quadIsRamp(gi, gj) || quadIsCarved(gi, gj) || !quadInOwnMask(gi, gj)) continue;
        const v00 = gj*GW+gi, v10 = gj*GW+gi+1, v01 = (gj+1)*GW+gi, v11 = (gj+1)*GW+gi+1;
        const y00 = Y[v00], y10 = Y[v10], y01 = Y[v01], y11 = Y[v11];
        const cnx = -0.5 * ((y10 + y11) - (y00 + y01));
        const cnz =  0.5 * ((y10 - y01) - (y11 - y00));
        const steep = cnx * cnx + cnz * cnz > 0.194;
        if (steep) {
          const ownerTile = zGrid?.[bb.minR + Math.floor(gj / 2)]?.[bb.minC + Math.floor(gi / 2)]; // Tags the exact cell whose rendered quad became cliff rock.
          if (ownerTile) ownerTile.mesaCliffFace = true;
          stoneIdx.push(v00, v01, v11, v00, v11, v10);
        } else {
          grassIdx.push(v00, v01, v11, v00, v11, v10);
        }
      }
    }
    const idx = grassIdx.concat(stoneIdx);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    geo.setIndex(new THREE.BufferAttribute(idx.length > 65535 ? new Uint32Array(idx) : new Uint16Array(idx), 1));
    if (grassIdx.length) geo.addGroup(0, grassIdx.length, 0);
    if (stoneIdx.length) geo.addGroup(grassIdx.length, stoneIdx.length, 1);
    deps.displaceZoneGeometry(geo, mapId);
    geo.computeVertexNormals();
    const mesh = new THREE.Mesh(geo, [deps.resolveTileMat(mapId, deps.TileType.GRASS), deps.resolveTileMat(mapId, deps.TileType.ROCK)]);
    mesh.receiveShadow = true;
    // Named (unlike a bare default '') so terrain-source scanners that
    // pattern-match mesh names — e.g. environment-surface-micro-plateau.js's
    // Western Slope snow scan — actually find a zone's real elevated
    // plateau/mesa tops, not just its flat per-tile floor mesh.
    mesh.name = `${mapId}_plateau_mesa_${groupId}`;
    zScene.add(mesh);
    // A plateau's own lid+skin is the primary way the fixed follow camera
    // (see updateCameraPosition) can end up with something tall between
    // itself and the player — flagged so buildZoneScene can collect it
    // for the occlusion raycast.
    mesh.userData.cameraObstacle = true;
    mesh.userData.hobunjiGroundSurface = true; // Raised top and cliff skin are the genuine underlying terrain.
    mesh.userData.hobunjiGroundXray = true; // Stable x-ray identity survives Jigsaw material replacement and render batch metadata copies.
    mesh.userData.terrainJigsawShareMaterial = true; // A tier the cross-mesh cliff solve does not claim is Jigsaw-baked; one shared clone per source material keeps it batchable (terrain-render-chunks.js).
    mesh.userData.terrainTileDebug = (c, r) => { const tile = zGrid?.[r]?.[c]; return tile ? { type: tile.type, elevTier: tile.elevTier || 0, skipFloor: !!tile.skipFloor, mesaGroundOwned: !!tile.mesaGroundOwned, incline: !!tile.incline, mesaCliffFace: !!tile.mesaCliffFace } : null; }; // Pixel Probe identifies missing floor ownership without DevTools.

    console.log(`%c[zone:${mapId}] plateau mesa built for group ${groupId}: ${W}x${D} tiles, top=${(BASE+elevOffset).toFixed(2)}, margin=${MARGIN_TILES} tile(s), stone faces=${stoneIdx.length / 6}`, 'color:#22c55e;font-weight:bold');
    return mesh;
  }

  // Index the displaced stone triangles along both possible ray axes.
  // A horizontal cast then examines only the neighboring cliff column.
  function makeCliffFaceSampler(meshes) {
    const buckets = [new Map(), new Map()]; // Tangential X/Z tile -> projected stone triangles.
    for (const mesh of meshes) {
      const geometry = mesh.geometry;
      const stone = geometry.groups.find(group => group.materialIndex === 1);
      if (!stone) continue;
      const positions = geometry.getAttribute('position').array;
      const indices = geometry.index.array;
      for (let i = stone.start; i < stone.start + stone.count; i += 3) {
        const points = [0, 1, 2].map(j => {
          const k = indices[i + j] * 3;
          return [positions[k], positions[k + 1], positions[k + 2]];
        });
        for (const axis of [0, 1]) {
          const lateral = axis * 2;
          const [a, b, c] = points; // Project the triangle onto the lateral/height plane.
          const determinant = (b[lateral] - a[lateral]) * (c[1] - a[1]) - (c[lateral] - a[lateral]) * (b[1] - a[1]);
          if (Math.abs(determinant) < 0.00001) continue;
          const along = 2 - lateral;
          const triangle = { a, b, c, determinant, min: Math.min(a[along], b[along], c[along]),
            max: Math.max(a[along], b[along], c[along]) };
          const lo = Math.floor(Math.min(a[lateral], b[lateral], c[lateral]));
          const hi = Math.floor(Math.max(a[lateral], b[lateral], c[lateral]));
          for (let tile = lo; tile <= hi; tile++) {
            if (!buckets[axis].has(tile)) buckets[axis].set(tile, []);
            buckets[axis].get(tile).push(triangle);
          }
        }
      }
    }
    return (candidate, x, y, z) => {
      const axis = candidate.dir.x ? 1 : 0; // X-facing cliffs cast along X and index by Z.
      const lateral = axis * 2, along = 2 - lateral;
      const u = axis ? z : x;
      const sign = candidate.dir.x || candidate.dir.z;
      const start = (axis ? candidate.a.c : candidate.a.r) + 0.5 - sign * 0.65;
      const end = (axis ? candidate.b.c : candidate.b.r) + 0.5 + sign * 0.35;
      const min = Math.min(start, end), max = Math.max(start, end);
      let nearest = Infinity;
      for (const { a, b, c, determinant, min: lo, max: hi } of buckets[axis].get(Math.floor(u)) || []) {
        if (hi < min || lo > max) continue;
        const du = u - a[lateral], dy = y - a[1];
        const wb = (du * (c[1] - a[1]) - dy * (c[lateral] - a[lateral])) / determinant;
        const wc = ((b[lateral] - a[lateral]) * dy - (b[1] - a[1]) * du) / determinant;
        if (wb < -1e-6 || wc < -1e-6 || wb + wc > 1.000001) continue;
        const hit = a[along] + wb * (b[along] - a[along]) + wc * (c[along] - a[along]);
        const depth = (hit - start) * sign;
        if (depth >= 0 && depth <= max - min) nearest = Math.min(depth, nearest);
      }
      if (!Number.isFinite(nearest)) return null;
      const hit = start + nearest * sign;
      return axis ? { x: hit, z } : { x, z: hit };
    };
  }

  const terrainSamplers = new Map(); // Area -> spatially indexed final plateau/minicliff triangles, also used after render batching.

  // These triangles stay for as long as the zone is built. As objects (four each,
  // plus a list per tile) they held ~47 MB that every major garbage collection
  // had to walk; flat arrays hold a fraction of that and are never walked. Coordinates keep the precision they came with.
  function makeTerrainHeightSampler(meshes) {
    const sources = [];
    let capacity = 0, float32 = true;
    for (const mesh of meshes) {
      if (!mesh.userData?.hobunjiGroundSurface || !mesh.geometry) continue;
      const positions = mesh.geometry.getAttribute('position').array; // Terrain builders already emit world-space vertices.
      const indices = mesh.geometry.index?.array;
      const count = indices?.length ?? positions.length / 3;
      sources.push({ positions, indices, count });
      capacity += Math.ceil(count / 3);
      float32 &&= positions.BYTES_PER_ELEMENT === 4;
    }
    let corners = float32 ? new Float32Array(capacity * 9) : new Float64Array(capacity * 9); // ax ay az bx by bz cx cy cz; never pins disposed meshes.
    let total = 0, minCol = Infinity, minRow = Infinity, maxCol = -Infinity, maxRow = -Infinity;
    for (const { positions, indices, count } of sources) for (let i = 0; i < count; i += 3) {
      const o = total * 9;
      for (let j = 0; j < 3; j++) {
        const k = (indices ? indices[i + j] : i + j) * 3; // Indexed mesas and unindexed mini-cliff shells share this index.
        corners[o + j * 3] = positions[k]; corners[o + j * 3 + 1] = positions[k + 1]; corners[o + j * 3 + 2] = positions[k + 2];
      }
      const ax = corners[o], az = corners[o + 2], bx = corners[o + 3], bz = corners[o + 5], cx = corners[o + 6], cz = corners[o + 8];
      if (!(Math.abs((bx - ax) * (cz - az) - (cx - ax) * (bz - az)) >= 1e-9)) continue; // Edge-on (or not a number): covers no ground.
      minCol = Math.min(minCol, Math.floor(Math.min(ax, bx, cx))); maxCol = Math.max(maxCol, Math.floor(Math.max(ax, bx, cx)));
      minRow = Math.min(minRow, Math.floor(Math.min(az, bz, cz))); maxRow = Math.max(maxRow, Math.floor(Math.max(az, bz, cz)));
      total++;
    }
    if (total < capacity) corners = corners.slice(0, total * 9);
    // Tile -> the triangles whose bounds touch it: tile t lists them in ids[starts[t]] up to ids[starts[t + 1]].
    const cols = total ? maxCol - minCol + 1 : 0, rows = total ? maxRow - minRow + 1 : 0;
    const starts = new Uint32Array(cols * rows + 1);
    const eachTile = visit => {
      for (let t = 0; t < total; t++) {
        const o = t * 9, ax = corners[o], az = corners[o + 2], bx = corners[o + 3], bz = corners[o + 5], cx = corners[o + 6], cz = corners[o + 8];
        const c0 = Math.floor(Math.min(ax, bx, cx)) - minCol, c1 = Math.floor(Math.max(ax, bx, cx)) - minCol;
        const r1 = Math.floor(Math.max(az, bz, cz)) - minRow;
        for (let r = Math.floor(Math.min(az, bz, cz)) - minRow; r <= r1; r++) for (let c = c0; c <= c1; c++) visit(r * cols + c, t);
      }
    };
    eachTile(tile => { starts[tile + 1]++; });
    for (let i = 1; i < starts.length; i++) starts[i] += starts[i - 1];
    const ids = new Uint32Array(starts[starts.length - 1]), next = starts.slice();
    eachTile((tile, t) => { ids[next[tile]++] = t; });

    function topAt(x, z, tile) {
      if (tile < 0) return null;
      let top = null; // Highest actual shell surface at the movement probe.
      for (let i = starts[tile], end = starts[tile + 1]; i < end; i++) {
        const o = ids[i] * 9, ax = corners[o], ay = corners[o + 1], az = corners[o + 2];
        const abx = corners[o + 3] - ax, abz = corners[o + 5] - az, acx = corners[o + 6] - ax, acz = corners[o + 8] - az;
        const determinant = abx * acz - acx * abz; // X/Z barycentric denominator.
        const dx = x - ax, dz = z - az; // Probe relative to the triangle origin.
        const u = (dx * acz - dz * acx) / determinant; // First barycentric coordinate.
        const v = (abx * dz - abz * dx) / determinant; // Second barycentric coordinate.
        if (u < -1e-6 || v < -1e-6 || u + v > 1.000001) continue;
        const y = ay + u * (corners[o + 4] - ay) + v * (corners[o + 7] - ay); // Interpolated visible terrain height.
        if (top == null || y > top) top = y;
      }
      return top;
    }
    // The tile's list, or -1 where no triangle reaches. Shared by centered and footprint probes.
    const cellAt = (col, row) => {
      const c = col - minCol, r = row - minRow;
      if (!(c >= 0 && r >= 0 && c < cols && r < rows)) return -1;
      const tile = r * cols + c;
      return starts[tile + 1] > starts[tile] ? tile : -1;
    };
    const sample = (x, z) => topAt(x, z, cellAt(Math.floor(x), Math.floor(z)));
    sample.footprintTop = (x, z, radius) => {
      const col = Math.floor(x), row = Math.floor(z); // Reuse the center bucket whenever an offset stays in the same cell.
      const center = cellAt(col, row);
      const leftCol = Math.floor(x - radius), rightCol = Math.floor(x + radius);
      const nearRow = Math.floor(z - radius), farRow = Math.floor(z + radius);
      const left = leftCol === col ? center : cellAt(leftCol, row);
      const right = rightCol === col ? center : cellAt(rightCol, row);
      const near = nearRow === row ? center : cellAt(col, nearRow);
      const far = farRow === row ? center : cellAt(col, farRow);
      if (center < 0 && left < 0 && right < 0 && near < 0 && far < 0) return null; // Open ground needs no triangle probes.
      const top = Math.max(topAt(x, z, center) ?? -Infinity, topAt(x - radius, z, left) ?? -Infinity,
        topAt(x + radius, z, right) ?? -Infinity, topAt(x, z - radius, near) ?? -Infinity, topAt(x, z + radius, far) ?? -Infinity);
      return Number.isFinite(top) ? top : null;
    };
    return sample;
  }

  function surfaceYAt(area, x, z) {
    return terrainSamplers.get(area)?.(x, z) ?? null;
  }

  function footprintTop(area, x, z, radius) {
    return terrainSamplers.get(area)?.footprintTop(x, z, radius) ?? null;
  }

  function cliffObstacles(mapId) {
    const layout = deps._zoneLayouts.get(mapId); // The same layout used by den and locale rendering.
    const rectangles = [];
    const add = (site, pad = 0) => {
      const x = Number(site?.gridX ?? site?.col ?? site?.x);
      const y = Number(site?.gridZ ?? site?.row ?? site?.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      rectangles.push({ x: x - pad, y: y - pad,
        w: Math.max(1, Number(site.footprintW ?? site.w) || 1) + 2 * pad,
        h: Math.max(1, Number(site.footprintD ?? site.h) || 1) + 2 * pad });
    };
    for (const den of layout?.dens || []) {
      add(den, 0.75); // Include the facade's uneven edge and room to enter the mouth.
      add(den.mouthAnchor);
      add(den.approachAnchor);
      const collision = window.ZoneDenTotemFeatures?.denEntranceCollisionState?.(den);
      for (const rect of collision?.rects || []) add(rect);
    }
    for (const cave of window.LocaleCaveRuntime?.cavesForZone?.(mapId) || []) add(cave, 0.75);
    for (const building of layout?.buildings || []) add(building);
    for (const instance of layout?.localeInstances || []) {
      for (const object of instance.objects || []) {
        const collision = object.collision;
        if (collision?.mode === 'footprint') add(object);
        if (collision?.mode === 'custom') add({ ...object, ...collision });
      }
    }
    for (const totem of layout?.rootTotems || []) add(totem, 0.35);
    return rectangles;
  }

  // One plateau group's footprint as a continuous heightfield mesa: flat raised
  // top across the interior, blending smoothly down to ground level over the
  // outer MARGIN_TILES band — the same seam-hash + blend + steep-face-stone-skin
  // technique buildZoneBorderTerrain uses for the distant boundary terrain beyond
  // the playable area, so an in-bounds plateau reads visually like those same
  // mesas instead of a flat-sided box. The margin band's width matches exactly
  // how much smaller each plateau's submap is than its parent (see
  // getOrCreateSubmap/resizeMapAndSubmaps in the Map Editor), since that band is
  // reserved for this cliff-face blend.
  // Builds every tier-transition mesa for a zone, returning the meshes so
  // the caller can track and later remove/rebuild them (see
  // rebuildZoneMesaMeshes) — used both by buildZoneScene's initial build
  // and by a runtime tile change on a plateau's flat top.
  function buildZoneMesaMeshes(zScene, mapId, plateauMesas, zGrid) {
    const meshes = [];
    // Rebuilds discard the previous geometry-derived ownership tags before
    // the current mesa faces mark their exact steep tiles below.
    for (const row of (zGrid || [])) for (const tile of (row || [])) if (tile) delete tile.mesaCliffFace;
    plateauMesas.forEach((mesa, i) => {
      const elevOffset = (mesa.toTier - mesa.fromTier) * deps.PLATEAU_UNIT;
      if (elevOffset <= 0) return;
      const mesh = buildPlateauMesa(zScene, mapId, `tier${i}`, mesa, elevOffset, mesa.fromTier * deps.PLATEAU_UNIT, zGrid);
      if (mesh) meshes.push(mesh);
    });
    // Routes are computed from the exact merged runtime grid (not authored
    // sub-map coordinates). Mini-cliff caps occupy their own Y layers, so
    // overlapping footprint tiles never overwrite the ground beneath them.
    const network = window.CliffRouteNetwork?.forGrid?.(zGrid, {
      area: mapId, rebuild: true, // Recompute after dug/changed tiles, not from a stale cached cliff graph.
      blocked: t => !t || t.incline || deps.isSolid(t.type) || t.type === deps.TileType.RIVER || t.type === deps.TileType.STREAM || t.type === deps.TileType.TRENCH,
      isBoundary: t => window.MapBoundaryGuard?.isBoundaryTile?.(t) || false,
      sampleFace: makeCliffFaceSampler(meshes), // Use the same final vertices as the visible cliff.
      obstacles: cliffObstacles(mapId),
      tileY: t => deps.tileSurfaceYInArea(t, mapId), // Same Y authority used by the player, creatures and scheduled NPCs.
    });
    if (network) {
      window.PuzzleCaveEntrances?.mount?.(mapId,network,zScene); // Reserve a reachable mini-cliff for each generated entrance.
      window.LocaleCliffWallMounts?.mount?.(mapId,network,zScene,deps?._zoneLayouts?.get?.(mapId)?.localeInstances||[]); // Resolve every authored unknown-wall furniture binding against the same exact cliff faces.
      // The dungeon's registered-support system is authoritative for all
      // mini-cliffs, including overlapping X/Z across multiple Y levels.
      window.CliffElevatedSurfaces?.mount?.(network, {
        isActive: () => deps.getCurrentArea?.() === mapId, // Offscreen zones cannot change an interior's support.
      });
      meshes.push(...window.CliffRouteNetwork.render(THREE, zScene, network,
        deps.resolveTileMat(mapId, deps.TileType.ROCK), deps.resolveTileMat(mapId, deps.TileType.GRASS))); // Shared rock/grass terrain materials.
      const miniGrass = window.ZoneGrassBillboards?.buildMiniCliffGrassBillboards?.(zScene, network); // Same wind-animated billboards as walkable wilderness grass.
      if (miniGrass) meshes.push(miniGrass); // Mesa rebuilds remove this with the old cap rather than leaking elevated grass.
      for (const route of network.routes) delete route.project; // The baked decals no longer need the triangle index.
    }
    terrainSamplers.set(mapId, makeTerrainHeightSampler(meshes)); // Includes the final translated mini-cliff rock shells.
    scheduleMesaRenderBatching(zScene, mapId, meshes);
    return meshes;
  }

  // ── Render batching ────────────────────────────────────────────────────
  // A wilderness zone has hundreds of tier-transition mesas (Western Slope:
  // ~770), most only a few dozen triangles, every one a separate scene child
  // drawing 1-2 times per render pass — about half of the zone's entire
  // per-frame draw-call budget, plus a long scene.children list for every
  // per-render scanner to walk. Once the per-mesh/cross-mesh natural-surface
  // passes (material parity, cliff UV solve — all scheduled as microtasks
  // around this builder) have settled, small mesas whose final materials,
  // vertex layout and tags are identical are concatenated into one render
  // mesh per BATCH_TILES x BATCH_TILES area. The source meshes stay in the
  // scene, hidden, so everything that holds them (camera-occlusion and
  // enemy-sight raycasts, _zoneMesaMeshGroups, rebuildZoneMesaMeshes) keeps
  // working on exactly the same objects; only the GPU-facing copy changes.
  const BATCH_TILES = 48; // Used as the spatial bucket edge so batches stay frustum-cullable instead of one zone-wide mesh. At 24 a wide view of Northern Cliffs took 56 draws, at 48 about 14, for ~30% more triangles.
  const BATCH_MAX_SOURCE_TRIANGLES = 6000; // Largest mesa that is merged with its neighbors; bigger ones are split instead.
  // A mesa above that size used to stay one draw. The largest tiers (up to
  // ~37k triangles) and the zone's cliff-handhold decals (~25k) each span
  // most of a zone, so neither the camera nor a scissored held/shell depth
  // replay could ever drop them: they were submitted whole in every pass.
  // They are now cut into the same BATCH_TILES cells as the merged batches,
  // with the source hidden behind them exactly like a batched source. An opaque
  // part joins the merged batch of its cell; transparent ones stay on their own.
  let bakedTierBatchingEnabled = true; // Debug A/B switch: ZonePlateauMesa.setBakedTierBatchingEnabled(false), applied at the next (re)build.
  let largeMesaSplitEnabled = true; // Debug A/B switch: ZonePlateauMesa.setLargeMesaSplitEnabled(false), applied at the next (re)build.
  const _mesaBatchesByMap = new Map(); // mapId -> render-only batch meshes, disposed when that zone's mesas are rebuilt.
  const batchStats = { passes: 0, sourceMeshes: 0, batchedMeshes: 0, batches: 0, emptyHidden: 0, skipped: 0, splitMeshes: 0, splitParts: 0, earlyJigsawBakes: 0 }; // Read by snapshot() for headless/mobile verification.

  const pendingMesaBatches = new Map(); // One cancellable render-only build per zone.
  const MESA_BATCH_SLICE_MS = 6; // Cooperative CPU budget; individual bounds calculations remain atomic.
  let mesaBatchSlices=0, mesaBatchCancelled=0, mesaBatchMaxSliceMs=0;
  function cancelMesaBatch(mapId) {
    const job=pendingMesaBatches.get(mapId);
    if(!job)return;
    pendingMesaBatches.delete(mapId);
    if(typeof clearTimeout==='function')clearTimeout(job.timer);
    job.iterator?.return?.();
    for(const batch of job.staged)batch.geometry?.dispose?.();
    mesaBatchCancelled++;
  }
  function disposeMesaBatches(mapId) {
    cancelMesaBatch(mapId);
    const old = _mesaBatchesByMap.get(mapId);
    if (!old) return;
    _mesaBatchesByMap.delete(mapId);
    for (const batch of old.batches) {
      batch.parent?.remove(batch);
      batch.geometry?.dispose?.();
    }
    for (const source of old.hidden) {
      if (source.userData?.plateauMesaRenderBatched) {
        source.visible = true;
        delete source.userData.plateauMesaRenderBatched;
      }
    }
  }

  function scheduleMesaRenderBatching(zScene, mapId, meshes) {
    disposeMesaBatches(mapId);
    if (!zScene || !meshes.length || typeof setTimeout !== 'function') return;
    // A macrotask runs after every microtask the wrapping natural-surface
    // modules queued around this call, so the meshes are in their final
    // material/UV state by then.
    const job={staged:[],iterator:null,timer:null}; // No scene objects are hidden until a complete replacement is ready.
    pendingMesaBatches.set(mapId,job);
    const run=()=>{
      if(pendingMesaBatches.get(mapId)!==job)return;
      if(deps?._zoneMesaMeshGroups?.get?.(mapId)!==meshes){cancelMesaBatch(mapId);return;}
      const started=typeof performance!=='undefined'?performance.now():0;
      const activity=window.GameplayHitchRecorder?.beginActivity?.('terrain: mesa render batch slice');
      try{
        job.iterator ||= batchMesaMeshes(zScene,mapId,meshes,job.staged);
        let step;
        do{step=job.iterator.next();}
        while(!step.done&&(typeof performance==='undefined'||performance.now()-started<MESA_BATCH_SLICE_MS));
        if(step.done){pendingMesaBatches.delete(mapId);job.staged.length=0;}
        else job.timer=setTimeout(run,0);
      }catch(error){
        cancelMesaBatch(mapId);console.warn('[mesa batching] render-only batch failed; sources retained',error);
      }finally{
        mesaBatchSlices++;
        if(typeof performance!=='undefined')mesaBatchMaxSliceMs=Math.max(mesaBatchMaxSliceMs,performance.now()-started);
        window.GameplayHitchRecorder?.endActivity?.(activity);
      }
    };
    job.timer=setTimeout(run,0);
  }

  function triangleVertexCount(geometry) {
    return geometry.index ? geometry.index.count : (geometry.attributes.position?.count || 0);
  }

  function attributeSignature(geometry) {
    return Object.keys(geometry.attributes).sort().map(name => {
      const a = geometry.attributes[name];
      return `${name}:${a.itemSize}:${a.normalized ? 1 : 0}:${a.isInterleavedBufferAttribute ? 'i' : 'p'}`;
    }).join('|');
  }

  function userDataSignature(userData) {
    const out = {};
    for (const key of Object.keys(userData || {}).sort()) {
      if (key === 'cameraObstacle' || key === 'plateauMesaRenderBatched') continue;
      const value = userData[key];
      if (value == null || typeof value !== 'object') out[key] = value;
    }
    return JSON.stringify(out);
  }

  function batchKeyFor(mesh, allowTransparent = false) {
    const g = mesh.geometry;
    if (!g?.attributes?.position || mesh.children.length || mesh.isSkinnedMesh || mesh.isInstancedMesh) return null;
    if (mesh.parent?.isScene !== true || mesh.visible !== true) return null;
    // TerrainJigsawUV (terrain-render-chunks.js) bakes any terrain mesh not
    // tagged terrainJigsawIgnore on a later render, giving it its own UVs and
    // material — such a mesh isn't final yet (and a batch of several would
    // be re-baked as one combined island layout). Only meshes whose UVs are
    // already owned by the cross-mesh plateau solve, or already baked, are
    // batched (batchMesaMeshes bakes the remaining tiers first).
    if (mesh.userData?.terrainJigsawIgnore !== true && (mesh.userData?.terrainJigsawBaked !== true || !bakedTierBatchingEnabled)) return null; // Baked meshes are final too: the scan never re-bakes them, and the batch copy keeps the flag.
    if (typeof mesh.onBeforeRender === 'function' && mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) return null;
    if (g.attributes.position.isInterleavedBufferAttribute || g.morphAttributes && Object.keys(g.morphAttributes).length) return null;
    const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    if (materials.some(m => !m || (m.transparent && !allowTransparent))) return null; // Merging would reorder blending between sources; splitting one source keeps its single sort position.
    const groups = g.groups || [];
    if (Array.isArray(mesh.material) && groups.length === 0) return null;
    return [
      materials.map(m => m.uuid).join(','),
      Array.isArray(mesh.material) ? 'multi' : 'single',
      attributeSignature(g),
      mesh.layers.mask, mesh.renderOrder, mesh.castShadow ? 1 : 0, mesh.receiveShadow ? 1 : 0, mesh.frustumCulled ? 1 : 0,
      userDataSignature(mesh.userData),
    ].join('#');
  }

  // Concatenates same-key sources into one geometry, preserving material
  // slots as groups (one draw per slot). Positions/normals are baked into
  // world space so the batch can sit at the scene origin.
  function* mergeBatchGeometry(sources, multiMaterial, scratch) {
    const {vec,normal,identityMatrix}=scratch; // Independent scratch across suspended zone builds.
    const first = sources[0].geometry;
    const names = Object.keys(first.attributes);
    const slotRanges = new Map(); // materialIndex -> [{ source, start, count }] in index/vertex order.
    for (const mesh of sources) {
      const g = mesh.geometry;
      const total = triangleVertexCount(g);
      const groups = multiMaterial ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
      for (const group of groups) {
        const start = Math.max(0, group.start | 0);
        const count = Math.min(total - start, Number.isFinite(group.count) ? group.count : total - start);
        if (count <= 0) continue;
        const slot = group.materialIndex | 0;
        if (!slotRanges.has(slot)) slotRanges.set(slot, []);
        slotRanges.get(slot).push({ mesh, start, count });
      }
    }
    const slots = [...slotRanges.keys()].sort((a, b) => a - b);
    let outVerts = 0;
    for (const slot of slots) for (const r of slotRanges.get(slot)) outVerts += r.count;
    const outAttrs = {};
    for (const name of names) {
      const a = first.attributes[name];
      outAttrs[name] = new (a.array.constructor)(outVerts * a.itemSize);
    }
    const merged = new THREE.BufferGeometry();
    let cursor = 0;
    for (const slot of slots) {
      const slotStart = cursor;
      for (const { mesh, start, count } of slotRanges.get(slot)) {
        const g = mesh.geometry;
        mesh.updateMatrixWorld(true);
        const identity = mesh.matrixWorld.equals(identityMatrix);
        if (!identity) normal.getNormalMatrix(mesh.matrixWorld);
        // Most final mesa caps sit at the scene origin. A flat source can be
        // copied by contiguous typed-array ranges instead of per-vertex/per-component JS.
        if(identity&&!g.index&&names.every(name=>typeof g.attributes[name].array?.subarray==='function')){
          for(const name of names){
            const attribute=g.attributes[name],size=attribute.itemSize;
            for(let i=0;i<count;i+=2048){
              const from=(start+i)*size,to=(start+Math.min(count,i+2048))*size;
              outAttrs[name].set(attribute.array.subarray(from,to),(cursor+i)*size);
              if(i+2048<count)yield;
            }
          }
          cursor+=count;
          yield;
          continue;
        }
        for (let i = 0; i < count; i++) {
          if(i && (i & 2047)===0)yield;
          const src = g.index ? g.index.getX(start + i) : start + i;
          const dst = cursor + i;
          for (const name of names) {
            const a = g.attributes[name], out = outAttrs[name], size = a.itemSize;
            if (!identity && (name === 'position' || name === 'normal')) {
              vec.fromBufferAttribute(a, src);
              if (name === 'position') vec.applyMatrix4(mesh.matrixWorld);
              else vec.applyMatrix3(normal).normalize();
              out[dst * 3] = vec.x; out[dst * 3 + 1] = vec.y; out[dst * 3 + 2] = vec.z;
            } else {
              for (let c = 0; c < size; c++) out[dst * size + c] = a.array[src * size + c];
            }
          }
        }
        cursor += count;
      }
      if (multiMaterial) merged.addGroup(slotStart, cursor - slotStart, slot);
    }
    for (const name of names) {
      const a = first.attributes[name];
      merged.setAttribute(name, new THREE.BufferAttribute(outAttrs[name], a.itemSize, a.normalized));
    }
    merged.userData = Object.assign({}, first.userData || {}, { plateauMesaRenderBatch: true, plateauMesaRenderBatchSources: sources.length });
    merged.computeBoundingBox();
    merged.computeBoundingSphere();
    return merged;
  }

  // Cuts one large source into per-cell indexed geometries (triangles keep
  // their material slot and their order within it). Positions/normals are
  // baked into world space like a merged batch. Returns null when every
  // triangle lands in one cell, i.e. there is nothing to gain.
  function* splitMesaGeometry(mesh, multiMaterial, scratch) {
    const {vec,normal,identityMatrix}=scratch;
    const g = mesh.geometry, index = g.index, names = Object.keys(g.attributes), position = g.attributes.position;
    const total = triangleVertexCount(g);
    const groups = multiMaterial ? g.groups : [{ start: 0, count: total, materialIndex: 0 }];
    mesh.updateMatrixWorld(true);
    const identity = mesh.matrixWorld.equals(identityMatrix);
    if (!identity) normal.getNormalMatrix(mesh.matrixWorld);
    const cells = new Map(); // "bx_bz" -> Map<slot, source vertex ids (3 per triangle)>
    for (const group of groups) {
      const start = Math.max(0, group.start | 0);
      const count = Math.min(total - start, Number.isFinite(group.count) ? group.count : total - start);
      const slot = group.materialIndex | 0;
      for (let i = start; i + 2 < start + count; i += 3) {
        if(i!==start && (i-start)%3072===0)yield;
        const a = index ? index.getX(i) : i, b = index ? index.getX(i + 1) : i + 1, c = index ? index.getX(i + 2) : i + 2;
        vec.set(
          (position.getX(a) + position.getX(b) + position.getX(c)) / 3,
          (position.getY(a) + position.getY(b) + position.getY(c)) / 3,
          (position.getZ(a) + position.getZ(b) + position.getZ(c)) / 3);
        if (!identity) vec.applyMatrix4(mesh.matrixWorld);
        const key = `${Math.floor(vec.x / BATCH_TILES)}_${Math.floor(vec.z / BATCH_TILES)}`;
        let slots = cells.get(key);
        if (!slots) cells.set(key, slots = new Map());
        let ids = slots.get(slot);
        if (!ids) slots.set(slot, ids = []);
        ids.push(a, b, c);
      }
    }
    if (cells.size < 2) return null;
    const parts = [];
    for (const [cell, slots] of cells) {
      const remap = new Map(), sourceIds = [], outIndex = [], outGroups = [];
      for (const slot of [...slots.keys()].sort((x, y) => x - y)) {
        const startIndex = outIndex.length;
        for (const id of slots.get(slot)) {
          if(outIndex.length && (outIndex.length&2047)===0)yield;
          let next = remap.get(id);
          if (next === undefined) { next = sourceIds.length; remap.set(id, next); sourceIds.push(id); }
          outIndex.push(next);
        }
        outGroups.push({ start: startIndex, count: outIndex.length - startIndex, slot });
      }
      const geometry = new THREE.BufferGeometry();
      for (const name of names) {
        const source = g.attributes[name], size = source.itemSize;
        const out = new (source.array.constructor)(sourceIds.length * size);
        const transform = !identity && (name === 'position' || name === 'normal');
        for (let v = 0; v < sourceIds.length; v++) {
          if(v && (v&2047)===0)yield;
          const src = sourceIds[v];
          if (transform) {
            vec.fromBufferAttribute(source, src);
            if (name === 'position') vec.applyMatrix4(mesh.matrixWorld);
            else vec.applyMatrix3(normal).normalize();
            out[v * 3] = vec.x; out[v * 3 + 1] = vec.y; out[v * 3 + 2] = vec.z;
          } else {
            for (let c = 0; c < size; c++) out[v * size + c] = source.array[src * size + c];
          }
        }
        geometry.setAttribute(name, new THREE.BufferAttribute(out, size, source.normalized));
      }
      geometry.setIndex(new THREE.BufferAttribute(sourceIds.length > 65535 ? new Uint32Array(outIndex) : new Uint16Array(outIndex), 1));
      if (multiMaterial) for (const group of outGroups) geometry.addGroup(group.start, group.count, group.slot);
      geometry.userData = Object.assign({}, g.userData || {}, { plateauMesaRenderBatch: true, plateauMesaRenderSplit: true });
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      parts.push({ cell, geometry });
      yield;
    }
    return parts;
  }

  // The GPU-facing stand-in for one or more hidden sources: same layers,
  // order, shadow flags and tags (ground-surface, outline, jigsaw-ignore,
  // cross-mesh UV ownership — so runtime UV repair keeps the already solved
  // UVs) minus cameraObstacle: the hidden sources remain the occlusion
  // raycast targets.
  function makeMesaRenderMesh(first, geometry, name, mapId) {
    const batch = new THREE.Mesh(geometry, Array.isArray(first.material) ? first.material.slice() : first.material);
    batch.name = name;
    batch.layers.mask = first.layers.mask;
    batch.renderOrder = first.renderOrder;
    batch.castShadow = first.castShadow;
    batch.receiveShadow = first.receiveShadow;
    batch.frustumCulled = first.frustumCulled;
    const userData = Object.assign({}, first.userData);
    delete userData.cameraObstacle;
    delete userData.plateauMesaRenderBatched;
    userData.plateauMesaRenderBatch = true;
    userData.plateauMesaRenderBatchMapId = mapId;
    batch.userData = userData;
    batch.matrixAutoUpdate = false;
    batch.updateMatrix();
    return batch;
  }

  function* batchMesaMeshes(zScene, mapId, meshes, batches) {
    const scratch={vec:new THREE.Vector3(),normal:new THREE.Matrix3(),identityMatrix:new THREE.Matrix4()}; // Private to this suspended build.
    batchStats.passes++;
    const hidden = [];
    const sourceStates=new Map(); // Verify source ownership before publishing a staged replacement.
    const buckets = new Map(); // batchKey|bx,bz -> source meshes
    const addToBucket = (key, x, z, mesh) => {
      const bucketKey = `${key}|${x},${z}`;
      if (!buckets.has(bucketKey)) buckets.set(bucketKey, []);
      buckets.get(bucketKey).push(mesh);
    };
    const large = []; // Sources too big to merge; split into per-cell render meshes below.
    for (const mesh of meshes) {
      if (!mesh?.isMesh || !mesh.geometry || mesh.parent !== zScene || mesh.userData?.cliffGenerated) continue; // Mini-cliff inverted silhouettes must retain their own mesh and raycast/occlusion tags.
      batchStats.sourceMeshes++;
      if (bakedTierBatchingEnabled && mesh.visible && window.TerrainJigsawUV?.isAutoBakeCandidate?.(mesh)) {
        // A tier the cross-mesh cliff solve left alone would be Jigsaw-baked by
        // the render-time scan on a later frame, after this job had already
        // skipped it as unfinished: ~120 single draws in the Southern Cloud
        // Forest. Same baker and post-bake repair as the scan, done here so the
        // final mesh (with its shared material) joins a batch.
        if (window.TerrainJigsawUV.bakeMesh(mesh)) batchStats.earlyJigsawBakes++;
        yield;
        if (mesh.parent !== zScene) continue;
      }
      const g = mesh.geometry; // The bake replaces the geometry.
      mesh.updateMatrixWorld(true);
      sourceStates.set(mesh,{geometry:g,material:mesh.material,key:batchKeyFor(mesh,true),matrix:mesh.matrixWorld.clone(),
        attributes:Object.entries(g.attributes).map(([name,attribute])=>[name,attribute,attribute.version]),index:g.index,indexVersion:g.index?.version});
      if((batchStats.sourceMeshes&31)===0)yield;
      const verts = triangleVertexCount(g);
      if (verts === 0 && mesh.visible) {
        // Nothing to draw, but a draw call (program/material setup) is
        // still paid per pass. Still a valid (empty) raycast target.
        hidden.push(mesh); // Defer visibility changes until publication.
        batchStats.emptyHidden++;
        continue;
      }
      if (verts / 3 > BATCH_MAX_SOURCE_TRIANGLES) {
        if (largeMesaSplitEnabled && batchKeyFor(mesh, true)) large.push(mesh); else batchStats.skipped++;
        continue;
      }
      const key = batchKeyFor(mesh);
      if (!key) { batchStats.skipped++; continue; }
      if (!g.boundingBox) g.computeBoundingBox();
      const center = g.boundingBox.getCenter(scratch.vec).applyMatrix4(mesh.matrixWorld);
      addToBucket(key, Math.floor(center.x / BATCH_TILES), Math.floor(center.z / BATCH_TILES), mesh);
    }
    let splitParts = 0;
    const parted = new Set(); // Detached per-cell parts of a large source: copied into a batch, or drawn as they are.
    for (const source of large) {
      const parts = yield* splitMesaGeometry(source, Array.isArray(source.material),scratch);
      const key = batchKeyFor(source); // Null for a transparent source: merging would change its blend order.
      if (!parts) { // Fits one cell: already as cullable as a part would be.
        if (key) {
          source.geometry.boundingBox || source.geometry.computeBoundingBox();
          const center = source.geometry.boundingBox.getCenter(scratch.vec).applyMatrix4(source.matrixWorld);
          addToBucket(key, Math.floor(center.x / BATCH_TILES), Math.floor(center.z / BATCH_TILES), source);
        } else batchStats.skipped++;
        continue;
      }
      for (const { cell, geometry } of parts) {
        const part = makeMesaRenderMesh(source, geometry, `${source.name || mapId + '_mesa'}__render_split_${cell}`, mapId);
        part.userData.plateauMesaRenderSplit = true;
        if (key) { parted.add(part); addToBucket(key, ...cell.split('_'), part); }
        else { batches.push(part); splitParts++; }
      }
      hidden.push(source);
      yield;
      batchStats.splitMeshes++;
    }
    let bucketIndex = 0;
    for (const [bucketKey, sources] of buckets) {
      bucketIndex++;
      if (sources.length < 2) {
        if (parted.has(sources[0])) { batches.push(sources[0]); splitParts++; }
        continue;
      }
      const first = sources[0];
      const multiMaterial = Array.isArray(first.material);
      const geometry = yield* mergeBatchGeometry(sources, multiMaterial,scratch);
      const cell = bucketKey.slice(bucketKey.lastIndexOf('|') + 1).replace(',', '_');
      const batch = makeMesaRenderMesh(first, geometry, `${mapId}_mesa_render_batch_${cell}_${bucketIndex}`, mapId);
      delete batch.userData.plateauMesaRenderSplit;
      for (const source of sources) {
        if (parted.has(source)) source.geometry.dispose(); // Copied; its large source is already hidden.
        else hidden.push(source);
      }
      batches.push(batch);
      yield;
      batchStats.batchedMeshes += sources.length;
    }
    batchStats.splitParts += splitParts;
    batchStats.batches += batches.length - splitParts;
    // Revalidate the actual source objects; a zone edit/retirement cannot publish stale stand-ins.
    if(hidden.some(source=>{
      const state=sourceStates.get(source);
      if(!state||source.parent!==zScene||source.geometry!==state.geometry||source.material!==state.material||!source.visible)return true;
      source.updateMatrixWorld(true);
      return !source.matrixWorld.equals(state.matrix)||batchKeyFor(source,true)!==state.key||source.geometry.index!==state.index||source.geometry.index?.version!==state.indexVersion
        ||Object.keys(source.geometry.attributes).length!==state.attributes.length
        ||state.attributes.some(([name,attribute,version])=>source.geometry.attributes[name]!==attribute||attribute.version!==version);
    })){
      for(const batch of batches)batch.geometry?.dispose?.();batches.length=0;return;
    }
    for(const source of hidden){source.visible=false;source.userData.plateauMesaRenderBatched=true;}
    for(const batch of batches)zScene.add(batch);
    _mesaBatchesByMap.set(mapId, { batches:batches.slice(), hidden });
    console.log(`%c[zone:${mapId}] plateau mesa render batching: ${hidden.length} source mesh(es) hidden behind ${batches.length} batch mesh(es)`, 'color:#22c55e');
  }

  function mesaBatchSnapshot() {
    const zones = {};
    for (const [mapId, entry] of _mesaBatchesByMap) zones[mapId] = { batches: entry.batches.length, hiddenSources: entry.hidden.length };
    return Object.assign({}, batchStats, { zones, pending:pendingMesaBatches.size, slices:mesaBatchSlices, cancelled:mesaBatchCancelled, maxSliceMs:mesaBatchMaxSliceMs });
  }

  // Rebuilds a zone's plateau mesa meshes from its current grid — used
  // after a dig/fill/raise/till/smooth changes a tile that sits on a
  // plateau's flat top, so a newly-carved CARVED_TILE_TYPES cell's hole
  // (or a filled-back-in cell's restored solid lid) actually shows up
  // instead of the mesa staying frozen at whatever it looked like when
  // the zone first loaded. See refreshZoneGroundVisuals.
  function refreshCliffPuzzleRewards(mapId) {
    const zi = deps._zoneScenes.get(mapId), network = window.CliffRouteNetwork?.forArea?.(mapId); // Reuse the existing physical cliff.
    const meshes = deps._zoneMesaMeshGroups.get(mapId); // Preserve terrain and collision mesh ownership.
    if (!zi?.scene || !network || !meshes || !window.CliffRouteNetwork?.renderRewards) return false;
    window.PuzzleCaveEntrances?.clear?.(mapId);
    window.PuzzleCaveEntrances?.mount?.(mapId, network, zi.scene);
    for (let i = meshes.length - 1; i >= 0; i--) {
      const mesh = meshes[i]; // Only reward presentation is replaced.
      if (!mesh.userData?.cliffRewardMesh) continue;
      mesh.parent?.remove(mesh);
      mesh.geometry?.dispose?.();
      mesh.dispose?.(); // Release instance GPU buffers; shared materials remain owned by their builders.
      meshes.splice(i, 1);
    }
    meshes.push(...window.CliffRouteNetwork.renderRewards(THREE, zi.scene, network, deps.resolveTileMat(mapId, deps.TileType.ROCK)));
    return true;
  }

  function tryIsolatedGroundDig(mapId, col, row, previousType) {
    if (previousType !== deps.TileType.GRASS || !Number.isInteger(col) || !Number.isInteger(row)) return false;
    const zi = deps._zoneScenes.get(mapId), layout = deps._zoneLayouts.get(mapId);
    if (!zi || !layout || !terrainSamplers.has(mapId) || zi.grid?.[row]?.[col]?.type !== deps.TileType.TRENCH) return false;
    // Mesa geometry depends on its bounding-box seam and ramp neighbors, not only its painted mask.
    if ((layout.mesas || []).some(m => col >= m.minC-16 && col <= m.maxC+16 && row >= m.minR-16 && row <= m.maxR+16)) return false;
    const api = window.CliffRouteNetwork, network = api?.forArea?.(mapId);
    if (!network || (network.balconies || []).some(s => Math.abs(s.x-col) <= 16 && Math.abs(s.z-row) <= 16)) return false;
    return api.tryIsolatedDig?.(network, zi.grid, col, row, {
      blocked: t => !t || t.incline || deps.isSolid(t.type) || t.type === deps.TileType.RIVER || t.type === deps.TileType.STREAM || t.type === deps.TileType.TRENCH,
      isBoundary: t => window.MapBoundaryGuard?.isBoundaryTile?.(t) || false,
      obstacles: cliffObstacles(mapId),
      tileY: t => deps.tileSurfaceYInArea(t, mapId),
    }) === true;
  }

  function rebuildZoneMesaMeshes(mapId) {
    const zi = deps._zoneScenes.get(mapId);
    const zoneData = deps._zoneLayouts.get(mapId);
    if (!zi || !zoneData?.mesas?.length) return;
    const oldMeshes = deps._zoneMesaMeshGroups.get(mapId);
    disposeMesaBatches(mapId);
    if (oldMeshes) for (const mesh of oldMeshes) { zi.scene.remove(mesh); if (mesh.geometry) mesh.geometry.dispose(); window.TerrainRenderChunks?.releaseBakedMaterials?.(mesh); } // A baked mesa may own a jigsaw material clone and map (dropping the mesh alone leaked both); shared clones (terrainJigsawShareMaterial) are left alone by the release.
    const activity=window.GameplayHitchRecorder?.beginActivity?.('terrain: physical mesa and cliff rebuild');
    const perf=window.PerfProfiler?.begin('terrain: physical mesa and cliff rebuild');
    try { deps._zoneMesaMeshGroups.set(mapId, buildZoneMesaMeshes(zi.scene, mapId, zoneData.mesas, zi.grid)); }
    finally { window.PerfProfiler?.end(perf); window.GameplayHitchRecorder?.endActivity?.(activity); }
  }

  // Rounded boulder-mound bump field — the exact same BFS-grown-plateau
  // algorithm (and the identical seam/roughness noise formulas) that
  // buildRockTileGeo already uses for every loose rock scattered on
  // farm/zone ground, generalized from a single 1x1 tile to an arbitrary
  // col×row footprint so a whole surface (a den face, a cavern wall
  // panel — see buildAnimalDenMeshes/buildCavernWalls) reads as one
  // continuous cluster of rounded lobes, matching the farm's rocks,
  // instead of a flat panel with small edge-only jitter. Boundary
  // vertices are forced to exactly 0 so adjacent faces/panels that meet
  // at a shared edge stay crack-free even though each field is grown
  // independently in its own local coordinate space.
  function buildRockMoundBumpField(colsTiles, rowsTiles, worldU0, worldV0, salt, peakScale = 1) {
    const CX = Math.max(1, Math.round(colsTiles * deps.ROCK_MOUND_CELLS_PER_TILE));
    const CZ = Math.max(1, Math.round(rowsTiles * deps.ROCK_MOUND_CELLS_PER_TILE));
    const VX = CX + 1, VZ = CZ + 1, STEP = 1 / deps.ROCK_MOUND_CELLS_PER_TILE;
    let _s = ((Math.round(worldU0 * 8) * 374761393) ^ (Math.round(worldV0 * 8) * 668265263) ^ Math.imul(salt, 2654435761)) >>> 0;
    const rng = () => { _s += 0x6D2B79F5; let t = Math.imul(_s ^ _s >>> 15, _s | 1); t ^= t + Math.imul(t ^ t >>> 7, t | 61); return ((t ^ t >>> 14) >>> 0) / 4294967296; };
    const seamDisp = (vx, vz) => {
      const kx = Math.round(vx * 2) | 0, kz = Math.round(vz * 2) | 0;
      let h = (2166136261 ^ (kx * 374761393) ^ (kz * 668265263)) >>> 0;
      h = Math.imul(h ^ h >>> 13, 1274126177) >>> 0;
      return (h / 4294967296 - 0.5) * 0.026;
    };
    const roughDisp = (vx, vz) => {
      const kx = Math.round(vx * 8) | 0, kz = Math.round(vz * 8) | 0;
      let h = (2166136261 ^ (kx * 374761393) ^ (kz * 668265263)) >>> 0;
      h = Math.imul(h ^ h >>> 13, 1274126177) >>> 0;
      return (h / 4294967296 - 0.5) * 0.05;
    };
    const Y = new Float32Array(VX * VZ);
    for (let vj = 0; vj < VZ; vj++) for (let vi = 0; vi < VX; vi++) Y[vj * VX + vi] = seamDisp(worldU0 + vi * STEP, worldV0 + vj * STEP);
    if (CX >= 3 && CZ >= 3) {
      const lobeCount = Math.max(1, Math.round(colsTiles * rowsTiles * 0.7));
      for (let lobe = 0; lobe < lobeCount; lobe++) {
        const startCi = 1 + Math.floor(rng() * (CX - 2));
        const startCj = 1 + Math.floor(rng() * (CZ - 2));
        const maxSize = 2 + Math.floor(rng() * 12);
        const group = new Set([startCj * CX + startCi]);
        const front = [[startCi, startCj]];
        while (front.length && group.size < maxSize) {
          const fi = Math.floor(rng() * front.length);
          const [ci, cj] = front.splice(fi, 1)[0];
          for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const ni = ci + dc, nj = cj + dr;
            if (ni < 1 || ni > CX - 2 || nj < 1 || nj > CZ - 2) continue;
            const nk = nj * CX + ni;
            if (group.has(nk)) continue;
            group.add(nk); front.push([ni, nj]);
          }
        }
        let maxY = -Infinity;
        const raised = new Set();
        for (const ck of group) {
          const ci = ck % CX, cj = (ck / CX) | 0;
          for (const vv of [cj * VX + ci, cj * VX + ci + 1, (cj + 1) * VX + ci, (cj + 1) * VX + ci + 1]) {
            raised.add(vv);
            if (Y[vv] > maxY) maxY = Y[vv];
          }
        }
        const PEAK = (0.22 + rng() * 0.3) * peakScale;
        const target = maxY + PEAK;
        for (const vv of raised) {
          const vix = vv % VX, viy = (vv / VX) | 0;
          const edgeDist = Math.min(vix, VX - 1 - vix, viy, VZ - 1 - viy);
          const blend = Math.min(1, edgeDist / 2);
          if (blend <= 0) continue;
          const vx = worldU0 + vix * STEP, vz = worldV0 + viy * STEP;
          const hgt = seamDisp(vx, vz) + blend * target + roughDisp(vx, vz) * blend;
          if (hgt > Y[vv]) Y[vv] = hgt;
        }
      }
    }
    for (let vi = 0; vi < VX; vi++) { Y[vi] = 0; Y[(VZ - 1) * VX + vi] = 0; }
    for (let vj = 0; vj < VZ; vj++) { Y[vj * VX] = 0; Y[vj * VX + VX - 1] = 0; }
    return { VX, VZ, Y };
  }
  function sampleRockMoundBump(field, u, v) {
    const fx = u * (field.VX - 1), fz = v * (field.VZ - 1);
    const ix = Math.max(0, Math.min(field.VX - 2, Math.floor(fx))), iz = Math.max(0, Math.min(field.VZ - 2, Math.floor(fz)));
    const tx = fx - ix, tz = fz - iz;
    const y00 = field.Y[iz * field.VX + ix], y10 = field.Y[iz * field.VX + ix + 1];
    const y01 = field.Y[(iz + 1) * field.VX + ix], y11 = field.Y[(iz + 1) * field.VX + ix + 1];
    return y00 * (1 - tx) * (1 - tz) + y10 * tx * (1 - tz) + y01 * (1 - tx) * tz + y11 * tx * tz;
  }

  window.ZonePlateauMesa = {
    init,
    buildPlateauMesa,
    buildZoneMesaMeshes,
    rebuildZoneMesaMeshes,
    tryIsolatedGroundDig,
    refreshCliffPuzzleRewards,
    mesaBatchSnapshot,
    setLargeMesaSplitEnabled: value => { largeMesaSplitEnabled = value !== false; return largeMesaSplitEnabled; }, // Takes effect when a zone's mesas are next built or rebuilt.
    setBakedTierBatchingEnabled: value => { bakedTierBatchingEnabled = value !== false; return bakedTierBatchingEnabled; }, // Takes effect when a zone's mesas are next built or rebuilt.
    hasTerrain: area => terrainSamplers.has(area), // Distinguishes empty space from an area with no geometry index.
    surfaceYAt, footprintTop, makeTerrainHeightSampler, // Shared physical airborne collision query and isolated geometry verification.
    releaseZone: mapId => { terrainSamplers.delete(mapId); disposeMesaBatches(mapId); }, // Called when a zone scene is torn down or evicted so _mesaBatchesByMap stops pinning it.
    buildRockMoundBumpField,
    sampleRockMoundBump,
  };
})();
