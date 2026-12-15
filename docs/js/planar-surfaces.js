// Planar environment surface builders shared by the Random Test Ruin's lich
// traditions and the planar mine bands (floors 61-90). Extracted from
// dev-random-ruin-lich-themes.js (ice caps, icicle clusters, ice physics) and
// dev-random-ruin-simple-puzzles.js (lava material and world-UV lava
// geometry). Every builder takes THREE explicitly and owns no scene state, so
// the ruin composer and MinePlanarEnvironment each keep their own lifecycle.
(function (global) {
  'use strict';

  // Minecraft-like ground friction (ice slipperiness .98 x normal drag .91 ≈ .892)
  // at a 20 Hz reference step. Normal movement's collision/swept handling stays
  // authoritative; no post-frame position override or accumulated hold timer.
  const ICE_PHYSICS = Object.freeze({ accelerationFactor: .28, turningFactor: .22, retention20Hz: .892 });
  const ICE_COLOR = 0x8bcdf5, ICE_OPACITY = .31, ICE_CAP_HEIGHT = .025;
  const ICICLE_COLOR = 0xa0d7ef, ICICLE_OPACITY = .82;
  const LAVA_TEXTURE_TILE = 4; // World units per lava texture repeat; matches MergedWaterRenderer's default water tiling.
  const LAVA_SURFACE_DEPTH = .82; // Shader depth mix: bright molten orange with visible flow pattern.

  // Kanthic plasm (shared with the ruin's Kanthic tradition).
  const PLASM_DEPTH = 0.22; // Match Western Slope snow's visibly raised cap and .22-wide curved perimeter lip.
  const PLASM_PULL_TILES_S = 0.72; // Player drift toward the nearest patch's interior.
  const PLASM_COLOR = 0xffffff, PLASM_OPACITY = 1; // The authored oil PNG untinted.
  const PLASM_WORLD_UV_TILES = 3.2; // World tiles one repeat of the plasm PNG covers on explicit-tile patches.
  const PLASM_SINK_SECONDS = 2.8; // Time immersed in the pull before a full-body fatal sink.
  const OIL_TEXTURE = 'assets/textures/dark_oil.png.png'; // The authored plasm oil PNG.

  const between = (value, lo, hi) => Math.min(hi, Math.max(lo, value));

  // Snow-style caps: adjacent tiles meet flush, but an exposed boundary drops
  // through a smooth curved shoulder to the original floor. 16 shared
  // neighbour-mask geometries avoid generating unique vertices for each tile.
  // N=1 E=2 S=4 W=8; mask selection also works for growing plasm patches.
  function surfaceMask(x, z, tiles) {
    return (tiles.has(x + ',' + (z - 1)) ? 1 : 0) |
      (tiles.has((x + 1) + ',' + z) ? 2 : 0) |
      (tiles.has(x + ',' + (z + 1)) ? 4 : 0) |
      (tiles.has((x - 1) + ',' + z) ? 8 : 0);
  }
  function curvedCapGeometry(THREE, mask, height) {
    const g = new THREE.BufferGeometry();
    const axis = [0, .17, .83, 1], verts = [], uv = [], indices = [];
    const smooth = t => { t = between(t, 0, 1); return t * t * (3 - 2 * t); };
    for (let zi = 0; zi < 4; zi++) for (let xi = 0; xi < 4; xi++) {
      const u = axis[xi], v = axis[zi];
      let factor = 1;
      if (!(mask & 1)) factor = Math.min(factor, smooth(v / .25));
      if (!(mask & 2)) factor = Math.min(factor, smooth((1 - u) / .25));
      if (!(mask & 4)) factor = Math.min(factor, smooth((1 - v) / .25));
      if (!(mask & 8)) factor = Math.min(factor, smooth(u / .25));
      verts.push(u - .5, height * factor, v - .5);
      uv.push(u, v);
    }
    for (let z = 0; z < 3; z++) for (let x = 0; x < 3; x++) {
      const i = z * 4 + x; indices.push(i, i + 4, i + 1, i + 1, i + 4, i + 5);
    }
    g.setAttribute('position', new THREE.Float32BufferAttribute(verts, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setIndex(indices);
    return g;
  }
  // One InstancedMesh per neighbour mask. floorY(x, z) gives each tile's
  // surface height; cache (Map) shares cap geometries between calls.
  function renderCurvedTiles(THREE, { tiles, material, height, label, floorY, cache, lift = .006 }) {
    const byMask = Array.from({ length: 16 }, () => []);
    for (const key of tiles) {
      const [x, z] = key.split(',').map(Number), mask = surfaceMask(x, z, tiles);
      byMask[mask].push({ x: x + .5, z: z + .5, y: Number(floorY?.(x + .5, z + .5)) || 0 });
    }
    const root = new THREE.Group();
    root.name = label;
    const dummy = new THREE.Object3D();
    byMask.forEach((items, mask) => {
      if (!items.length) return;
      const cacheKey = (height > .05 ? 'plasm' : 'ice') + mask;
      let geometry = cache?.get(cacheKey);
      if (!geometry) { geometry = curvedCapGeometry(THREE, mask, height); cache?.set(cacheKey, geometry); }
      const mesh = new THREE.InstancedMesh(geometry, material, items.length);
      mesh.name = label + '_edge_' + mask;
      items.forEach((p, i) => {
        dummy.position.set(p.x, p.y + lift, p.z); dummy.rotation.set(0, 0, 0); dummy.scale.set(1, 1, 1);
        dummy.updateMatrix(); mesh.setMatrixAt(i, dummy.matrix);
      });
      mesh.instanceMatrix.needsUpdate = true;
      mesh.frustumCulled = false;
      root.add(mesh);
    });
    return root;
  }
  function createIceMaterial(THREE) {
    return new THREE.MeshBasicMaterial({ color: ICE_COLOR, transparent: true, opacity: ICE_OPACITY, depthWrite: false, side: THREE.DoubleSide });
  }
  function createIcicleMaterial(THREE) {
    return new THREE.MeshBasicMaterial({ color: ICICLE_COLOR, transparent: true, opacity: ICICLE_OPACITY, side: THREE.DoubleSide });
  }
  // Ordinary hazards keep their 5–8-needle batched clusters; single mode is
  // one legible spike (Nanahi's emitter). rand(key, salt) -> [0,1) seeds it.
  function icicleClusterGeometry(THREE, variant, single, rand) {
    const vertices = [], spikes = single ? 1 : 5 + variant % 4;
    let deepest = 0;
    for (let n = 0; n < spikes; n++) {
      const jitter = rand(variant * 43 + n * 11, 0x8172), angle = n * 2.399963 + variant * .47;
      const radial = n === 0 ? 0 : .11 + rand(variant * 71 + n, 0x109b) * .23;
      const cx = Math.cos(angle) * radial, cz = Math.sin(angle) * radial;
      const radius = single ? .09 + rand(variant * 19 + n, 0x222f) * .045 : .021 + rand(variant * 19 + n, 0x222f) * .031;
      const height = single ? 1.05 + rand(variant * 37 + n, 0x8891) * .55 : .56 + rand(variant * 37 + n, 0x8891) * .86; // Single falling spikes are legible at gameplay distance.
      const top = -rand(variant * 27 + n, 0x331c) * .11;
      deepest = Math.max(deepest, height - top);
      for (let side = 0; side < 7; side++) {
        const a = side * Math.PI * 2 / 7, b = (side + 1) * Math.PI * 2 / 7;
        const pa = [cx + Math.cos(a) * radius, top, cz + Math.sin(a) * radius];
        const pb = [cx + Math.cos(b) * radius, top, cz + Math.sin(b) * radius];
        vertices.push(...pa, ...pb, cx + jitter * .035, height * -1 + top, cz + jitter * .03); // Outward-facing sides match the screen-depth mask.
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
    geometry.computeVertexNormals?.();
    return { geometry, deepest };
  }
  // Hanging and dropped ice enroll in the generated shell outline.
  function makeIcicleMesh(THREE, geometry, material) {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.layers?.enable(global.HobunjiRenderLayers?.SHELL_OUTLINE ?? 1);
    mesh.userData.shellOutline = true;
    return mesh;
  }

  // Height of a plasm surface point: a smooth curved shoulder measured to the
  // whole patch perimeter, shared by both sides of every tile seam.
  function plasmHeightFactor(x, z, patch) {
    let nearest = .22;
    for (let tz = Math.floor(z - .22); tz <= Math.floor(z + .22); tz++) {
      for (let tx = Math.floor(x - .22); tx <= Math.floor(x + .22); tx++) {
        if (!patch.has(tx + ',' + tz)) continue;
        const dx = Math.max(tx - x, 0, x - tx - 1), dz = Math.max(tz - z, 0, z - tz - 1); // Distance along an exposed unit edge, including its endpoints.
        if (!patch.has(tx + ',' + (tz - 1))) nearest = Math.min(nearest, Math.hypot(dx, z - tz));
        if (!patch.has(tx + ',' + (tz + 1))) nearest = Math.min(nearest, Math.hypot(dx, z - tz - 1));
        if (!patch.has((tx - 1) + ',' + tz)) nearest = Math.min(nearest, Math.hypot(x - tx, dz));
        if (!patch.has((tx + 1) + ',' + tz)) nearest = Math.min(nearest, Math.hypot(x - tx - 1, dz));
      }
    }
    const t = nearest / .22;
    return t * t * (3 - 2 * t);
  }
  // Connected, world-UV plasm surface over a Set of "x,z" tiles (the ruin's
  // explicit-tile patch mapping). floorY(x, z) gives each tile's ground.
  function plasmSurfaceGeometry(THREE, patch, floorY) {
    const axis = [0, .11, .22, .78, .89, 1], width = axis.length;
    const pos = [], idx = [], uv = [];
    for (const key of patch) {
      const [x, z] = key.split(',').map(Number), base = pos.length / 3, ground = Number(floorY?.(x + .5, z + .5)) || 0;
      for (let j = 0; j < width; j++) for (let i = 0; i < width; i++) {
        const u = axis[i], v = axis[j];
        pos.push(x + u, ground + .006 + PLASM_DEPTH * plasmHeightFactor(x + u, z + v, patch), z + v);
        uv.push((x + u) / PLASM_WORLD_UV_TILES, (z + v) / PLASM_WORLD_UV_TILES);
      }
      for (let j = 0; j < width - 1; j++) for (let i = 0; i < width - 1; i++) {
        const v00 = base + j * width + i, v10 = v00 + 1, v01 = v00 + width, v11 = v01 + 1;
        idx.push(v00, v01, v11, v00, v11, v10);
      }
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geometry.setIndex(idx);
    return geometry;
  }
  // Shared dark-oil material; returns { material, texture } so owners dispose both.
  function createPlasmMaterial(THREE) {
    const texture = THREE.TextureLoader ? new THREE.TextureLoader().load(OIL_TEXTURE, t => { t.wrapS = t.wrapT = THREE.RepeatWrapping; }) : null;
    const material = new THREE.MeshBasicMaterial({ color: PLASM_COLOR, map: texture, transparent: true, opacity: PLASM_OPACITY, depthWrite: false });
    return { material, texture };
  }
  // One immersion step: sink deepens over sinkSeconds while the actor is
  // pulled toward the nearest plasm tile centre. Returns the new sink and the
  // pulled point (the caller decides whether that point is clear).
  function plasmImmersionStep({ point, tiles, sink, dt, sinkSeconds = PLASM_SINK_SECONDS }) {
    let target = null, best = Infinity;
    for (const name of tiles) {
      const [x, z] = name.split(',').map(Number);
      const squared = (x + .5 - point.x) ** 2 + (z + .5 - point.z) ** 2;
      if (squared < best) { best = squared; target = { x: x + .5, z: z + .5 }; }
    }
    const nextSink = Math.min(1, sink + dt / sinkSeconds);
    if (!target) return { sink: nextSink, point: { ...point } };
    const d = Math.hypot(target.x - point.x, target.z - point.z);
    const pull = Math.min(d, PLASM_PULL_TILES_S * dt * (1 + nextSink));
    const k = d > .001 ? pull / d : 0;
    return { sink: nextSink, point: { x: point.x + (target.x - point.x) * k, z: point.z + (target.z - point.z) * k } };
  }

  // Molten rock is the ordinary animated water shader, recoloured and opaque.
  function createLavaMaterial(THREE, fallback) {
    const water = global.MergedWaterRenderer;
    if (typeof water?.createMaterial === 'function') {
      const material = water.createMaterial(THREE, {
        textureUrl: 'assets/textures/wibbly_surface.png',
        deepColor: 0xb72b0b,
        shallowColor: 0xff9a24,
        opacity: 1, // Floor tiles must not show through a lava strip.
      });
      material.name = 'dev_ruin_lava_water_material';
      return material;
    }
    return typeof fallback === 'function' ? fallback() : new THREE.MeshBasicMaterial({ color: 0xe34b16, transparent: true, opacity: .82, depthWrite: false });
  }
  function setLavaAttributes(THREE, geometry, count, flowFor) {
    geometry.setAttribute('aDepth', new THREE.Float32BufferAttribute(new Array(count).fill(LAVA_SURFACE_DEPTH), 1));
    geometry.setAttribute('aCoverage', new THREE.Float32BufferAttribute(new Array(count).fill(1), 1));
    const flow = [];
    for (let index = 0; index < count; index++) flow.push(...flowFor(index));
    geometry.setAttribute('aFlow', new THREE.Float32BufferAttribute(flow, 2));
  }
  // Flat lava surface (laid with rotation.x=-PI/2 at cx,cz). UVs are in world
  // units like ordinary water (one texture repeat per LAVA_TEXTURE_TILE).
  function lavaSurfaceGeometry(THREE, sizeX, sizeZ, cx, cz, flowX, flowZ) {
    const geometry = new THREE.PlaneGeometry(sizeX, sizeZ, 1, 1);
    const position = geometry.attributes.position, uv = geometry.attributes.uv, count = position.count;
    for (let index = 0; index < count; index++) uv.setXY(index, (cx + position.getX(index)) / LAVA_TEXTURE_TILE, (cz - position.getY(index)) / LAVA_TEXTURE_TILE);
    uv.needsUpdate = true;
    setLavaAttributes(THREE, geometry, count, () => [flowX, flowZ]);
    return geometry;
  }
  // World-space lava over whole tiles (no rotation needed): one quad per tile
  // at its own y (or the shared y), with a per-tile flow direction.
  // tiles: [{ x, z, y?, flow: [fx, fz] }].
  function lavaTileGeometry(THREE, tiles, y) {
    const positions = [], uvs = [], indices = [], flows = [];
    for (const tile of tiles) {
      const base = positions.length / 3;
      const tileY = Number.isFinite(tile.y) ? tile.y : y; // Per-tile surface height when the floor is uneven.
      for (const [dx, dz] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const x = tile.x + dx, z = tile.z + dz;
        positions.push(x, tileY, z);
        uvs.push(x / LAVA_TEXTURE_TILE, z / LAVA_TEXTURE_TILE);
        flows.push(tile.flow || [0, 0]);
      }
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geometry.setIndex(indices);
    setLavaAttributes(THREE, geometry, positions.length / 3, index => flows[index]);
    geometry.computeBoundingSphere?.();
    return geometry;
  }

  // Lava contact reuses the Drenkirra pellet acid-sizzle cue.
  function playLavaSizzle() {
    const cfg = global.HobunjiDrenkirraPellet?.sfx?.acidSizzle, audioCfg = global.AudioSystem?.gameAudioConfig?.() || {};
    if (audioCfg.enabled === false || global.AudioSystem?.combatSfxConfig?.()?.enabled === false) return;
    const url = cfg?.url || 'assets/audio/sfx/combat/sfx_acid_sizzle.mp3';
    try {
      const audio = new Audio(url);
      const gameVolume = Math.max(0, Math.min(1, Number(audioCfg.sfxVolume ?? 1)));
      audio.volume = Math.max(0, Math.min(1, (Number(cfg?.volume) || .9) * gameVolume));
      audio.play().catch(() => {});
    } catch (_) {}
  }

  global.PlanarSurfaces = Object.freeze({
    playLavaSizzle,
    ICE_PHYSICS, ICE_CAP_HEIGHT, LAVA_TEXTURE_TILE, LAVA_SURFACE_DEPTH,
    PLASM_DEPTH, PLASM_PULL_TILES_S, PLASM_COLOR, PLASM_OPACITY, PLASM_WORLD_UV_TILES, PLASM_SINK_SECONDS, OIL_TEXTURE,
    plasmHeightFactor, plasmSurfaceGeometry, createPlasmMaterial, plasmImmersionStep,
    surfaceMask, curvedCapGeometry, renderCurvedTiles, createIceMaterial, createIcicleMaterial,
    icicleClusterGeometry, makeIcicleMesh, createLavaMaterial, lavaSurfaceGeometry, lavaTileGeometry,
  });
})(window);
