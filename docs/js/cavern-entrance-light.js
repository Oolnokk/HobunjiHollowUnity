// Cavern mouths are world-space daylight apertures, not permanent floor
// decals or point lights. The carved shell already leaves the exterior
// boundary uncapped; its depth naturally shapes the opening's silhouette.
(() => {
  'use strict';

  const SIDE = Object.freeze({ north: [0, -1, 0], east: [1, 0, -Math.PI / 2], south: [0, 1, Math.PI], west: [-1, 0, Math.PI / 2] }); // Outward X/Z and inward-facing plane yaw.
  const RADIUS_TILES = 2.8; // Existing daylight radius times the common indoor multiplier is seven tiles, matching the old entrance light.

  function mouthBounds(entranceTiles, mapData, surfaceYAt) {
    const exterior = (mapData?.exits || []).filter(exit => !exit.targetMap && !exit.requiresKeyItem && !exit.hiddenUntilKeyItem); // Secret doors and returns to another underground map cannot emit outdoor light.
    const exit = exterior.find(record => (record.tiles || []).some(tile => entranceTiles.has(tile.join(','))));
    if (!exit) return null;
    const tiles = (exit.tiles || []).filter(tile => entranceTiles.has(tile.join(',')) && tile.length === 2 && tile.every(Number.isFinite)); // Only the actual exterior transition footprint.
    if (!tiles.length) return null;
    const [dx, dz, yaw] = SIDE[String(exit.side || 'south').toLowerCase()] || SIDE.south; // Procedural maze mouths are always south; authored locale mouths may face any cardinal direction.
    const normalAxis = dx ? 0 : 1, tangentAxis = 1 - normalAxis; // Coordinates are col,row before conversion to world X,Z.
    const sign = dx || dz;
    const edgeTile = tiles.reduce((best, tile) => sign * tile[normalAxis] > sign * best ? tile[normalAxis] : best, tiles[0][normalAxis]);
    const edge = edgeTile + (sign > 0 ? 1 : 0);
    const boundaryTiles = tiles.filter(tile => tile[normalAxis] === edgeTile);
    const min = Math.min(...boundaryTiles.map(tile => tile[tangentAxis]));
    const max = Math.max(...boundaryTiles.map(tile => tile[tangentAxis])) + 1;
    const floorSamples = boundaryTiles.map(([c,r]) => Number(surfaceYAt?.(c,r))).filter(Number.isFinite);
    const floor = floorSamples.length ? Math.min(...floorSamples) : (Number(mapData.floorSurfaceY) || 0); // Actual walkable shell floor, including nonzero cave elevations.
    let bottom = floor - 0.08, top = -Infinity;
    const positions = mapData.mesh?.positions || []; // Original uncapped shell, before UV splitting; scanned once at scene construction.
    const heightScale = Math.max(1, Number(mapData.mesh?.wallHeightScale) || 1);
    const heightBase = Number(mapData.mesh?.wallHeightBaseY) || 0;
    for (let i = 0; i + 2 < positions.length; i += 3) {
      const normal = positions[i + (dx ? 0 : 2)], tangent = positions[i + (dx ? 2 : 0)];
      if (Math.abs(normal - edge) > 0.06 || tangent < min - 0.03 || tangent > max + 0.03) continue;
      const rawY = positions[i + 1];
      if (!Number.isFinite(rawY)) continue;
      const y = rawY > heightBase ? heightBase + (rawY - heightBase) * heightScale : rawY;
      bottom = Math.min(bottom, y - 0.03);
      top = Math.max(top, y + 0.03);
    }
    // A slightly oversized backing face is occluded by the real rock edges.
    // If a simplified/legacy mesh has no boundary vertices, use doorway height.
    top = top > floor + 0.5 ? top : floor + 2.4;
    const tangentCenter = (min + max) / 2;
    return { x: dx ? edge + dx * 0.015 : tangentCenter, z: dz ? edge + dz * 0.015 : tangentCenter,
      y: (bottom + top) / 2, width: max - min, height: top - bottom, yaw };
  }

  function build({ THREE, scene, entranceTiles, surfaceYAt, mapData }) {
    if (!THREE || !scene || !entranceTiles?.size || !mapData) return null;
    const runtime = window.DaylightWindowRuntime; // Existing shared source registry is the only lighting owner.
    if (!runtime?.registerCavernEntrance) return null;
    const existing = runtime.getCavernEntrance?.(scene); // Idempotent scene-local construction; detached apertures may be rebuilt.
    if (existing) return existing.mesh;
    const bounds = mouthBounds(entranceTiles, mapData, surfaceYAt);
    if (!bounds) return null;
    const material = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.FrontSide, depthWrite: true }); // Solid sky-colored backing behind the real opening, not transparent glass.
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(bounds.width, bounds.height), material);
    mesh.name = 'CavernExteriorDaylight';
    mesh.position.set(bounds.x, bounds.y, bounds.z);
    mesh.rotation.y = bounds.yaw;
    mesh.raycast = () => {}; // The existing transition and rock collision remain authoritative; this is a visual aperture, never an interaction blocker.
    mesh.userData.cavernExteriorDaylight = true;
    scene.add(mesh);
    const paneGlowRadius = Math.max(0.55, Math.min(2, Math.hypot(bounds.width, bounds.height) / 2)); // Scale the existing small moonlit pane reveal to the mouth silhouette, bounded to avoid a second large light pool.
    runtime.registerCavernEntrance(scene, mesh, RADIUS_TILES, paneGlowRadius);
    return mesh;
  }

  window.CavernEntranceLight = Object.freeze({ installed: true, build, __test: Object.freeze({ mouthBounds }) });
})();
