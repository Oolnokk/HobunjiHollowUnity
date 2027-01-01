(() => {
  'use strict';

  // Town-mine descent holes: the one-shot per-floor discovery roll (rock,
  // enemy kill, or collected Shattercask rubble), the walkable tile it opens
  // on, and the hole mesh + floor transition it adds. Extracted out of
  // game.js following the same window.<Namespace> + init(deps) pattern as
  // its sibling systems; game.js still owns the per-visit maps it reads.
  const THREE = window.THREE;
  let deps = null;
  const ROCK_CHANCE_GAIN_PER_BREAK = 0.02; // Used to raise rock-based descent odds by two percentage points for each previous break on this floor.

  function init(injectedDeps) { deps = injectedDeps; }

  function rockBreakCount(state) {
    return Math.max(0, Math.floor(Number(state?.rocksBrokenOnFloor) || 0));
  }

  function descentRollChance(source, state) {
    const baseChance = window.TownMine?.descentChance?.(source) ?? (source === 'enemy' ? 0.16 : source === 'rubble' ? 0.35 : 0.08); // Used to preserve base odds and Mining perks independently of the cumulative bonus.
    const rockBonus = (source === 'rock' || source === 'rubble') ? rockBreakCount(state) * ROCK_CHANCE_GAIN_PER_BREAK : 0; // Used only for rock-based discoveries, never enemy kills.
    return Math.min(1, Math.max(0, baseChance + rockBonus));
  }

  function debugStatus(mapId) {
    const state = deps?.runStates?.get(mapId); // Used to expose the active floor's next-roll odds through the existing in-game mine diagnostics.
    if (!state) return null;
    return {
      rocksBrokenOnFloor: rockBreakCount(state),
      nextRockChance: descentRollChance('rock', state),
      nextRubbleChance: descentRollChance('rubble', state),
      descentRevealed: !!state.descentRevealed,
    };
  }

  function buildDescentStoneRim(col, row) {
    const { stoneGeo, grassGeo } = window.TerrainGeometry.buildRockTileGeo(col, row); // Same irregular mound and UVs as full-size mine ore rocks.
    grassGeo?.dispose(); // The decorative rim has no grass component.
    const textures = window.OreRockTextures; // Same material choices as the full-size town-mine rock builder.
    const faceted = window.FacetedRocks; // Honor the existing rock appearance toggle, including the default faceted surface.
    const useFacets = faceted?.enabled?.() === true;
    const template = new THREE.Mesh(stoneGeo, useFacets
      ? textures.facetedMaterialFor(THREE, 'stone', {})
      : textures.materialFor(THREE, 'stone', {})); // Surface a normal mesh before copying its final geometry and material into the batch.
    if (useFacets) faceted.surfaceStone(template, { tint: textures.rockTintFor('stone', {}), label: 'mine_descent_stone_rim' });
    else textures.fitRockMesh(template);
    const count = 12; // One complete ring, rendered in a single draw call.
    const rim = new THREE.InstancedMesh(template.geometry, template.material, count);
    rim.name = 'mine_descent_stone_rim';
    rim.userData = { ...template.userData };
    if (rim.layers && template.layers) rim.layers.mask = template.layers.mask;
    rim.frustumCulled = false; // The r128 compatibility sphere ignores instance offsets; avoid angle-dependent disappearance.
    // Generated mine teardown disposes geometry, not InstancedMesh objects. Release the instance buffer too.
    rim.geometry.addEventListener?.('dispose', () => rim.dispose?.());
    const pose = new THREE.Object3D(); // Scratch transform reused for the static ring.
    for (let i = 0; i < count; i++) {
      const angle = i * Math.PI * 2 / count; // Even distribution around the open center.
      const radius = 0.35 + 0.008 * Math.sin(i * 2.4); // Slightly irregular perimeter inside the original descent tile.
      const size = 0.18 + 0.02 * Math.cos(i * 2.4); // A unit rock's half-diagonal times this scale plus radius stays below half a tile.
      pose.position.set(Math.cos(angle) * radius, 0.115, Math.sin(angle) * radius);
      pose.rotation.y = -angle + i * 1.7;
      pose.scale.set(size, 0.22 + 0.03 * Math.sin(i * 1.9), size);
      pose.updateMatrix();
      rim.setMatrixAt(i, pose.matrix);
    }
    rim.instanceMatrix.needsUpdate = true;
    return rim;
  }

  function revealMineDescentVisual(mapId, col, row) {
    const info = deps.buildingScenes.get(mapId);
    const floor = window.TownMine?.floorFromMapId?.(mapId);
    if (!info?.scene || !floor || floor >= 100) return false;
    const key = `${col},${row}`;
    let hole = deps.holeMeshes.get(mapId)?.get(key);
    if (!hole) {
      hole = new THREE.Group();
      const voidDisk = new THREE.Mesh(new THREE.CircleGeometry(0.37, 24), new THREE.MeshBasicMaterial({ color: 0x000000, depthWrite: false }));
      voidDisk.rotation.x = -Math.PI / 2;
      voidDisk.position.y = 0.135;
      hole.add(voidDisk);
      hole.add(buildDescentStoneRim(col, row));
      const surfaceY = info.grid?.[row]?.[col]?.surfaceY; // Keep the stone rim and black opening attached to the newly sampled floor.
      hole.position.set(col + 0.5, Number.isFinite(surfaceY) ? surfaceY : 0, row + 0.5);
      info.scene.add(hole);
      if (!deps.holeMeshes.has(mapId)) deps.holeMeshes.set(mapId, new Map());
      deps.holeMeshes.get(mapId).set(key, hole);
    }
    if (!info.transitions.some(transition => transition.mineDynamicDescent)) {
      info.transitions.push({
        col, row, area: mapId, target: 'building',
        targetMapId: window.TownMine.mapIdForFloor(floor + 1),
        mineDynamicDescent: true,
      });
    }
    return true;
  }

  function nearestWalkableMineHoleTile(mapId, preferredCol, preferredRow) {
    const info = deps.buildingScenes.get(mapId);
    if (!info?.grid) return null;
    const occupiedTransitions = new Set(info.transitions.map(transition => `${transition.col},${transition.row}`));
    for (let radius = 0; radius <= 6; radius++) {
      for (let row = preferredRow - radius; row <= preferredRow + radius; row++) {
        for (let col = preferredCol - radius; col <= preferredCol + radius; col++) {
          if (Math.max(Math.abs(col - preferredCol), Math.abs(row - preferredRow)) !== radius) continue;
          const tile = info.grid[row]?.[col];
          if (!tile || tile.type === deps.TileType.ROCK || tile.planarHazard || occupiedTransitions.has(`${col},${row}`)) continue; // Never open a hole in a lava stream.
          return { col, row };
        }
      }
    }
    return null;
  }

  function tryRevealMineDescent(mapId, preferredCol, preferredRow, source) {
    const state = deps.runStates.get(mapId);
    if (!state || state.descentRevealed) return false;
    const chance = descentRollChance(source, state); // Roll using prior breaks only: ten broken rocks add 20% to the eleventh roll.
    if (source === 'rock' || source === 'rubble') {
      state.remainingRocks = Math.max(0, state.remainingRocks - 1); // Each collected Shattercask rock pile counts as one broken rock.
      state.rocksBrokenOnFloor = rockBreakCount(state) + 1; // Used by future rock/rubble rolls; a newly generated floor starts again at zero.
    }
    if (source === 'enemy') state.remainingEnemies = Math.max(0, state.remainingEnemies - 1);
    if (!state.canDescend) return false;
    const guaranteedFallback = state.remainingRocks + state.remainingEnemies === 0;
    if (!guaranteedFallback && Math.random() >= chance) return false;
    const tile = nearestWalkableMineHoleTile(mapId, preferredCol, preferredRow);
    if (!tile || !revealMineDescentVisual(mapId, tile.col, tile.row)) return false;
    state.descentRevealed = true;
    state.descentCol = tile.col;
    state.descentRow = tile.row;
    window.CoopIndoors?.noteHole(mapId, tile.col, tile.row);
    return true;
  }

  // Co-op: rocks broken and enemies killed in another window count here without a roll of their own; the hole they find is ours too.
  function countOthers(mapId, rocks, enemies) {
    const state = deps?.runStates?.get(mapId);
    if (!state) return;
    state.remainingRocks = Math.max(0, state.remainingRocks - rocks);
    state.rocksBrokenOnFloor = rockBreakCount(state) + rocks;
    state.remainingEnemies = Math.max(0, state.remainingEnemies - enemies);
  }
  function takeHole(mapId, col, row) {
    const state = deps?.runStates?.get(mapId);
    if (!state || state.descentRevealed || !deps.buildingScenes.get(mapId)?.grid?.[row]?.[col] || !revealMineDescentVisual(mapId, col, row)) return false;
    state.descentRevealed = true; state.descentCol = col; state.descentRow = row;
    window.ToastNotifications?.showToast?.('A hole leading deeper has been found on this floor.', true);
    return true;
  }

  window.TownMineDescent = Object.freeze({
    init,
    tryReveal: tryRevealMineDescent, countOthers, takeHole,
    revealVisual: revealMineDescentVisual,
    nearestWalkableHoleTile: nearestWalkableMineHoleTile,
    debugStatus,
  });
})();
