// The Howl stone: a standing rock in the Northern Cliffs that teaches the "Howl" picking pattern
// (PickingPatterns.LEARNABLE). Walk up and interact; nothing has to be played.
//
// It is a farm-style faceted rock (FacetedRocks.surfaceStone) twice as tall as a diggable rock, with
// scratchbone symbols scattered evenly over its whole surface at random angles. No rows, order, start
// or end on purpose: it is decoration, not a sequence to play back.
//
// Placement follows from the zone's layout, so it needs no save data; game.js keeps other scatter off
// its tile through reservedTiles(). What a character has learned is kept by InstrumentPatternLoadout.
(() => {
  'use strict';
  if (window.HowlStone) return;

  const ZONE_ID = 'map_northern_cliffs';
  const PATTERN_ID = 'custom:howl';
  const HEIGHT_TILES = 1.02; // Diggable mounds peak around 0.32-0.70 tiles (mean 0.51); this is twice that.
  const SYMBOL_URLS = Array.from({ length: 10 }, (_, i) => `assets/hud/scratchbone${i + 1}.png`);
  const SYMBOL_SIZE = 0.23; // Tiles across one symbol's square.
  const SYMBOL_GAP = 0.135; // Minimum distance between symbol centres.
  const LIFT = 0.006; // Offset off the facet, against z-fighting.
  const CELL = 64, ATLAS_COLS = 5, ATLAS_ROWS = 2;
  const BLOCK_HALF = 0.42;

  let deps = null;
  let placed = null; // { mapId, col, row, group, unblock, object }
  let atlasMaterial = null;
  const spotByLayout = new WeakMap(); // Layout -> chosen tile, so digging elsewhere cannot move the stone mid-session.

  function init(injected) { deps = injected; }

  // First shuffled flat tile in a 5x5 patch of dry grass, so it stands on open ground and can be walked around.
  function spotFor(mapId) {
    if (mapId !== ZONE_ID || !deps) return null;
    const zone = deps._zoneScenes.get(mapId), layout = deps._zoneLayouts.get(mapId);
    if (!zone?.grid || !layout) return null;
    let spot = spotByLayout.get(layout);
    if (spot === undefined) {
      const rules = window.WildernessPlacementRules;
      const rng = deps.mbRng(deps.seedFromString(mapId + ':howl-stone'));
      const open = rules.findFlatEmptyTiles(zone, layout, Infinity, rng, [], deps.TileType, deps.isSolid, window.WildernessObjectFootprints);
      const dry = new Set(open.filter(t => rules.canPlaceBuried(zone.grid[t.row][t.col], deps.TileType)).map(t => `${t.col},${t.row}`));
      const reach = [-2, -1, 0, 1, 2];
      spot = open.find(t => {
        const level = zone.grid[t.row][t.col].elevTier || 0;
        return reach.every(dr => reach.every(dc => dry.has(`${t.col + dc},${t.row + dr}`) && (zone.grid[t.row + dr][t.col + dc].elevTier || 0) === level));
      }) || open.find(t => dry.has(`${t.col},${t.row}`)) || null;
      spotByLayout.set(layout, spot);
    }
    return spot;
  }

  function reservedTiles(mapId) {
    const spot = spotFor(mapId);
    return spot ? [spot] : [];
  }

  // The broadest of a fixed run of diggable mound shapes, stretched to the stone's height.
  function moundGeometry() {
    let best = null;
    for (let seed = 1; seed <= 40; seed++) {
      const mound = window.TerrainGeometry.buildRockTileGeo(seed, 7);
      if (mound.stoneGeo && (!best || mound.stoneGeo.index.count > best.stoneGeo.index.count)) best = mound;
    }
    const geometry = best.stoneGeo.clone();
    const position = geometry.attributes.position;
    const scale = HEIGHT_TILES / best.heightTiles;
    for (let i = 0; i < position.count; i++) position.setY(i, position.getY(i) * scale);
    return geometry;
  }

  // Triangles of the finished stone as plain points with their face normals.
  function facetsOf(geometry) {
    const THREE = window.THREE;
    const position = geometry.attributes.position, index = geometry.index;
    const count = index ? index.count : position.count;
    const facets = [];
    for (let i = 0; i < count; i += 3) {
      const [a, b, c] = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(position, index ? index.getX(i + k) : i + k));
      const cross = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
      const area = cross.length() / 2;
      if (area > 1e-7) facets.push({ points: [a, b, c], normal: cross.normalize(), area });
    }
    return facets;
  }

  function clip(polygon, axis, limit, sign) {
    const out = [];
    for (let i = 0; i < polygon.length; i++) {
      const a = polygon[i], b = polygon[(i + 1) % polygon.length];
      const da = (a[axis] - limit) * sign, db = (b[axis] - limit) * sign;
      if (da >= 0) out.push(a);
      if ((da >= 0) !== (db >= 0)) {
        const t = da / (da - db);
        out.push({ p: a.p.clone().lerp(b.p, t), u: a.u + (b.u - a.u) * t, v: a.v + (b.v - a.v) * t });
      }
    }
    return out;
  }

  // Scatters symbols over the facets and cuts each one to the surface under it, so it folds over edges.
  function decalGeometry(geometry, baseY) {
    const THREE = window.THREE;
    const rng = deps.mbRng(deps.seedFromString('howl-stone:symbols'));
    const facets = facetsOf(geometry);
    const raised = facets.filter(f => Math.max(...f.points.map(p => p.y)) - baseY > 0.12);
    const total = raised.reduce((sum, f) => sum + f.area, 0);
    const centres = [], positions = [], uvs = [];
    for (let attempt = 0; attempt < 2500 && raised.length; attempt++) {
      let pick = rng() * total, facet = raised[0];
      for (const f of raised) { facet = f; if ((pick -= f.area) <= 0) break; }
      const r1 = Math.sqrt(rng()), r2 = rng();
      const [a, b, c] = facet.points;
      const centre = a.clone().multiplyScalar(1 - r1).addScaledVector(b, r1 * (1 - r2)).addScaledVector(c, r1 * r2);
      if (centre.y - baseY < 0.1 || centres.some(other => other.distanceTo(centre) < SYMBOL_GAP)) continue;
      centres.push(centre);
      const n = facet.normal;
      const across = new THREE.Vector3(0, 1, 0).cross(n);
      if (across.lengthSq() < 1e-4) across.set(1, 0, 0);
      across.normalize().applyAxisAngle(n, rng() * Math.PI * 2);
      const up = n.clone().cross(across);
      const symbol = Math.floor(rng() * SYMBOL_URLS.length);
      const cellU = symbol % ATLAS_COLS, cellV = ATLAS_ROWS - 1 - Math.floor(symbol / ATLAS_COLS);
      for (const target of facets) {
        if (target.normal.dot(n) < 0.35) continue;
        let polygon = target.points.map(p => {
          const d = p.clone().sub(centre);
          return { p, u: d.dot(across) / SYMBOL_SIZE + 0.5, v: d.dot(up) / SYMBOL_SIZE + 0.5, w: d.dot(n) };
        });
        if (polygon.every(q => q.w > SYMBOL_SIZE / 2) || polygon.every(q => q.w < -SYMBOL_SIZE / 2)) continue;
        for (const [axis, limit, sign] of [['u', 0, 1], ['u', 1, -1], ['v', 0, 1], ['v', 1, -1]]) polygon = clip(polygon, axis, limit, sign);
        for (let i = 1; i + 1 < polygon.length; i++) {
          for (const q of [polygon[0], polygon[i], polygon[i + 1]]) {
            positions.push(q.p.x + target.normal.x * LIFT, q.p.y + target.normal.y * LIFT, q.p.z + target.normal.z * LIFT);
            uvs.push((cellU + q.u) / ATLAS_COLS, (cellV + q.v) / ATLAS_ROWS);
          }
        }
      }
    }
    const result = new THREE.BufferGeometry();
    result.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    result.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    result.computeVertexNormals();
    result.userData.howlSymbols = centres.length;
    return result;
  }

  // One atlas material for every symbol; drawn when the PNGs arrive.
  function symbolMaterial() {
    if (atlasMaterial) return atlasMaterial;
    const THREE = window.THREE, sprites = window.HobunjiSpritePngSurface;
    const canvas = document.createElement('canvas');
    canvas.width = CELL * ATLAS_COLS; canvas.height = CELL * ATLAS_ROWS;
    const context = canvas.getContext('2d');
    const texture = sprites.makeCanvasTexture(THREE, canvas, 'howl-stone-symbols');
    atlasMaterial = sprites.makeMaterial(THREE, texture, 'howl-stone-symbols', { polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    SYMBOL_URLS.forEach((url, i) => {
      const image = new Image();
      image.crossOrigin = 'anonymous';
      image.onload = () => {
        context.drawImage(image, (i % ATLAS_COLS) * CELL + (CELL - image.width) / 2, Math.floor(i / ATLAS_COLS) * CELL + (CELL - image.height) / 2);
        texture.needsUpdate = true;
      };
      image.onerror = () => console.warn('[howl-stone] could not load', url);
      image.src = url;
    });
    return atlasMaterial;
  }

  function buildStone(mapId, col, row) {
    const THREE = window.THREE;
    const cx = col + 0.5, cz = row + 0.5;
    const geometry = moundGeometry();
    deps.displaceZoneGeometry(geometry, mapId, cx, cz);
    geometry.computeVertexNormals();
    const stone = new THREE.Mesh(geometry, deps.resolveTileMat(mapId, deps.TileType.ROCK));
    stone.name = 'howl_stone';
    stone.castShadow = stone.receiveShadow = true;
    stone.userData.wildernessChunkOwnsGeometry = true;
    window.FacetedRocks.surfaceStone(stone, { label: stone.name });
    const symbols = new THREE.Mesh(decalGeometry(stone.geometry, 0), symbolMaterial());
    symbols.name = 'howl_stone_symbols';
    symbols.layers.disable(window.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
    Object.assign(symbols.userData, { noOutline: true, terrainJigsawIgnore: true, wildernessChunkOwnsGeometry: true });
    const group = new THREE.Group();
    group.name = 'howl_stone_group';
    group.add(stone, symbols);
    return group;
  }

  function study() {
    const loadout = window.InstrumentPatternLoadout;
    if (!loadout?.learn) return { ok: false, message: 'The marks mean nothing to you yet.' };
    if (!loadout.learn(PATTERN_ID)) return { ok: true, message: 'You already know the Howl picking pattern.' };
    return { ok: true, message: 'You learned the Howl picking pattern. Assign it under Loadout → Instrument.' };
  }

  function worldObject(mapId, col, row) {
    return {
      id: `howl_stone:${mapId}`, type: 'howl_stone', col, row,
      getButtons: () => [{ icon: '🪨', label: 'Study Stone', action: 'obj_interact', style: 'primary', allowed: true, worldInteraction: true, promptRoot: placed?.group || null }],
      onAction: action => (action === 'obj_interact' ? study() : { ok: false, message: 'Unknown action.' }),
    };
  }

  function clear() {
    if (!placed) return;
    placed.unblock?.();
    placed.group.parent?.remove(placed.group);
    placed.group.traverse(node => node.geometry?.dispose?.()); // Materials are shared; the geometry is this stone's.
    placed = null;
  }

  function ensureZone(mapId) {
    if (mapId !== ZONE_ID) return false;
    const zone = deps?._zoneScenes.get(mapId), spot = spotFor(mapId);
    if (!zone?.scene || !spot) return false;
    const { col, row } = spot;
    if (placed && placed.group.parent === zone.scene && placed.col === col && placed.row === row) return true;
    clear();
    const group = buildStone(mapId, col, row);
    const tile = zone.grid[row]?.[col];
    group.position.set(col + 0.5, deps.NORMAL_TOP + (tile?.elevTier || 0) * deps.PLATEAU_UNIT, row + 0.5);
    zone.scene.add(group);
    const unblock = window.AreaFootprintBlockers?.register('howl-stone', {
      area: mapId,
      blocksBox: (x, z, half, worldY) => Math.abs(x - col - 0.5) < BLOCK_HALF + half && Math.abs(z - row - 0.5) < BLOCK_HALF + half
        && (worldY == null || worldY < group.position.y + HEIGHT_TILES), // Shots can pass over the top.
    });
    placed = { mapId, col, row, group, unblock, object: worldObject(mapId, col, row) };
    return true;
  }

  function objectAt(mapId, col, row) {
    return placed && placed.mapId === mapId && placed.col === col && placed.row === row
      && placed.group.parent === deps._zoneScenes.get(mapId)?.scene ? placed.object : null;
  }

  function debugSnapshot() {
    if (!placed) return null;
    const symbols = placed.group.children[1];
    return { mapId: placed.mapId, col: placed.col, row: placed.row, symbols: symbols.geometry.userData.howlSymbols,
      symbolTriangles: symbols.geometry.attributes.position.count / 3, learned: !!window.InstrumentPatternLoadout?.hasLearned?.(PATTERN_ID) };
  }

  window.HowlStone = Object.freeze({ ZONE_ID, PATTERN_ID, HEIGHT_TILES, init, ensureZone, objectAt, reservedTiles, clear, debugSnapshot });
})();
