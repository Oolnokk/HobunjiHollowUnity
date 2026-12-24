(() => {
  'use strict';

  // Cliff climbing: the player must be facing straight into a plateau's
  // auto-reserved incline wall (see mergeZoneTiles in game.js) from solid
  // ground, with an actual walkable tile at a different elevation tier on
  // the far side — otherwise there's nothing to climb. Works either
  // direction (climbing up onto a plateau or back down off one uses the
  // same check). Once triggered it's a scripted crossing — bypasses
  // tileSpeedAt/canPlayerOccupy entirely (it deliberately walks through
  // incline tiles that are otherwise impassable) and drains no stamina.
  //
  // Extracted out of game.js following the same window.<Namespace> +
  // init(deps) pattern as its sibling systems. facingCardinal stays behind
  // in game.js on purpose — it's also used by unrelated aiming/tool-use
  // code, not owned by climbing alone — and comes in through deps.
  // facingAngle/targetAimAngle/lastMoveAngle are threaded as getter/setter
  // pairs since they're plain `let`s reassigned all over game.js's
  // movement code.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; window.PlayerJump?.init?.(injectedDeps); }

  // World interaction uses the centered reticle in every exterior camera mode;
  // ranged projectile aim remains on getPlayerAimRay, while climb/nest focus
  // can still work with a melee weapon or empty hands equipped.
  function getInteractionRay() {
    return deps?.getPlayerInteractionRay?.() || deps?.getPlayerAimRay?.() || null;
  }
  const climbSafetyDebug = {
    lastBlockReason: null, lastBlockRideState: 'none', lastBlockAt: 0,
    lastWallFacingSource: null, lastWallFacingAngle: null, lastWallFacingCardinal: null,
    lastFocusType: null, lastFocusId: null, lastFocusPoint: null,
    lastFocusDistanceWorld: null, lastFocusAt: 0, lastJumpMode: null,
  }; // Used by Pixel Probe and the interaction-ray overlay on mobile.

  // Climbable shadewood branches, registered per zone by game.js right after
  // it positions each shadewood tree instance (see FoliageGenerator's
  // getClimbBranchWorld). Keyed by mapId/currentArea so a target in one zone
  // is never offered while standing in another. baseX/Y and tipX/Y are world
  // px (player.x/y convention); baseWorldY/tipWorldY are THREE-unit heights
  // (player.climbSurfaceY/branchSurfaceY convention).
  const branchesByArea = new Map();
  function resetAreaBranches(mapId) {
    for (const branch of branchesByArea.get(mapId) || []) {
      if (!branch) continue;
      branch._streamRetired = true; // Cached perch descriptors must not revive removed geometry.
      window.PerchSupport?.unregister?.(mapId, window.PerchSupport.fromBranch(branch).id);
    }
    branchesByArea.set(mapId, []); // Clears Shadewood only; independently registered rock perches survive a foliage rebuild.
  }
  function registerBranch(mapId, branch) {
    if (!branchesByArea.has(mapId)) branchesByArea.set(mapId, []);
    branchesByArea.get(mapId).push(branch);
    if (branch && !branch.felled) window.PerchSupport?.register?.(mapId, window.PerchSupport.fromBranch(branch));
  }
  // Chunk ownership belongs to the authored trunk tile, not the elevated
  // branch base (which can project across an adjacent tile after rotation).
  function branchOwnedByBounds(branch, bounds) {
    if (!branch || !bounds) return false;
    const col = Number.isInteger(branch.col) ? branch.col : Math.floor(branch.baseX / deps?.TILE);
    const row = Number.isInteger(branch.row) ? branch.row : Math.floor(branch.baseY / deps?.TILE);
    return col >= bounds.colStart && col < bounds.colEnd && row >= bounds.rowStart && row < bounds.rowEnd;
  }
  function removeBranchesInBounds(mapId, bounds) {
    const branches = branchesByArea.get(mapId);
    if (!branches?.length || !bounds) return 0;
    const kept = [];
    for (const branch of branches) {
      if (!branchOwnedByBounds(branch, bounds)) { kept.push(branch); continue; }
      branch._streamRetired = true; // Prevent stale cached references from being offered or attached.
      window.PerchSupport?.unregister?.(mapId, window.PerchSupport.fromBranch(branch).id);
    }
    branchesByArea.set(mapId, kept);
    return branches.length - kept.length;
  }

  const CLIMB_MAX_WALL_TILES = 4;
  // Shared across player/creature movement and mesa rendering; cached per live grid.
  function currentCliffNetwork() {
    if (!deps?._isZoneArea?.(deps.getCurrentArea())) return null;
    const grid = deps.getActiveGrid?.();
    return window.CliffRouteNetwork?.forGrid?.(grid, {
      area: deps.getCurrentArea(),
      blocked: t => !t || t.incline || deps.isSolid(t.type) || ['river', 'stream', 'trench'].includes(String(t.type).toLowerCase()),
      isBoundary: t => window.MapBoundaryGuard?.isBoundaryTile?.(t) || false,
      tileY: t => deps.tileSurfaceYInArea(t, deps.getCurrentArea()),
    }) || null;
  }
  function getWallClimbTarget() {
    const player = deps.player;
    const wallFacingAngle = player.angle; // Scripted wall targeting is exclusively on foot; mounted vaults use camera aim.
    const dir = deps.facingCardinal(wallFacingAngle);
    climbSafetyDebug.lastWallFacingSource = 'player';
    climbSafetyDebug.lastWallFacingAngle = wallFacingAngle;
    climbSafetyDebug.lastWallFacingCardinal = dir?.name || `${dir?.x ?? 0},${dir?.y ?? 0}`;
    const grid = deps.getActiveGrid();
    const aC = deps.getActiveCols(), aR = deps.getActiveRows();
    const minCol = window.GridTileAccessors?.getActiveMinCol?.() ?? 0;
    const startCol = Math.floor(player.x / deps.TILE), startRow = Math.floor(player.y / deps.TILE);
    const startTile = grid[startRow]?.[startCol];
    if (!startTile || startTile.incline) return null;
    const startElevTier = startTile.elevTier || 0;
    let col = startCol, row = startRow, wallTiles = 0;
    for (let steps = 0; steps < CLIMB_MAX_WALL_TILES; steps++) {
      col += dir.x; row += dir.y;
      if (col < minCol || row < 0 || col >= aC || row >= aR) return null;
      const t = grid[row]?.[col];
      if (!t) return null;
      // Map-boundary escarpments (MapBoundaryGuard) are scenery, never a
      // route: neither their face nor their top can be climbed.
      if (window.MapBoundaryGuard?.isBoundaryTile?.(t)) return null;
      if (!t.incline) {
        if (deps.isSolid(t.type)) return null;
        if (wallTiles === 0) {
          // A direct discontinuity can still be a legitimate cliff, even
          // without a painted incline tile. It may only be crossed if the
          // shared route graph generated an actual handhold entrance.
          const net = currentCliffNetwork();
          const edge = net && window.CliffRouteNetwork.crossing(net, startCol, startRow, col, row);
          return edge ? { type: 'cliffRoute', dir, route: edge.route, entry: edge.entry } : null;
        }
        if ((t.elevTier || 0) === startElevTier) return null;
        const landElevTier = t.elevTier || 0;
        const network = currentCliffNetwork(); // Stops unrestricted auto-ascent at every unmarked cliff face.
        const entry = network && window.CliffRouteNetwork.crossing(network, startCol, startRow, col, row);
        if (entry) return { type: 'cliffRoute', dir, route: entry.route, entry: entry.entry };
        if (network && landElevTier > startElevTier) return null; // Only carved handhold paths are climbable.
        return { type: 'wall', dir, landCol: col, landRow: row, startElevTier, landElevTier, wallTiles, descending: landElevTier < startElevTier };

      }
      wallTiles++;
    }
    return null;
  }

  // Camera-ray focus owns branch interactions whenever a 3D aim ray exists;
  // the old facing test remains as the non-shoulder/mobile fallback.
  const BRANCH_CLIMB_PROXIMITY_TILES = 1.15;
  const BRANCH_CLIMB_FACING_COS = 0.55; // ~56 degrees either side of dead-on.
  function branchTrunkBox(branch) {
    const x = branch.baseX / deps.TILE, z = branch.baseY / deps.TILE;
    const half = Math.max(0.32, Number(branch.radius) || 0.25);
    const groundY = deps.worldSurfaceY?.(branch.baseX, branch.baseY) ?? 0;
    const topY = Math.max(groundY + 0.6, Number(branch.baseWorldY) + half);
    return new THREE.Box3(
      new THREE.Vector3(x - half, groundY, z - half),
      new THREE.Vector3(x + half, topY, z + half),
    );
  }
  function recordClimbFocusDebug(focus, type) {
    climbSafetyDebug.lastFocusType = focus ? type : null;
    climbSafetyDebug.lastFocusId = focus?.candidate?.id || null;
    climbSafetyDebug.lastFocusPoint = focus?.point
      ? { x: focus.point.x, y: focus.point.y, z: focus.point.z }
      : null;
    climbSafetyDebug.lastFocusDistanceWorld = focus?.distanceWorld ?? null;
    climbSafetyDebug.lastFocusAt = performance.now();
    if (focus) window.DebugHitboxes?.noteInteractionFocus?.(focus);
  }

  function focusedWorldCandidate(candidates, maxDistanceWorld = 12) {
    const focus = (window.InteractionTargeting || window.RangedWeapons)?.focusCandidates?.(candidates, maxDistanceWorld) || null;
    if (!focus) return null;
    const hostile = (window.InteractionTargeting || window.RangedWeapons)?.focusedHostile?.(maxDistanceWorld) || null;
    return hostile && hostile.distanceWorld <= focus.distanceWorld + 0.05 ? null : focus;
  }
  function getBranchClimbTarget() {
    const branches = branchesByArea.get(deps.getCurrentArea());
    if (!branches || !branches.length) return null;
    const player = deps.player;
    const proximityPx = deps.TILE * BRANCH_CLIMB_PROXIMITY_TILES;
    const nearby = branches.filter(branch => Math.hypot(branch.baseX - player.x, branch.baseY - player.y) <= proximityPx);
    const hasAimRay = !!getInteractionRay();
    if (hasAimRay && (window.InteractionTargeting || window.RangedWeapons)?.focusCandidates) {
      const focus = focusedWorldCandidate(nearby.map(branch => ({
        type: 'branch', id: branch.id || (branch.col + ',' + branch.row), data: branch, box: branchTrunkBox(branch),
      })));
      recordClimbFocusDebug(focus, 'branch');
      return focus ? { type: 'branch', branch: focus.candidate.data, aimDistanceWorld: focus.distanceWorld } : null;
    }
    const facingX = Math.cos(player.angle), facingY = Math.sin(player.angle);
    let best = null, bestDist = Infinity;
    for (const branch of nearby) {
      const dx = branch.baseX - player.x, dy = branch.baseY - player.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1 || dist >= bestDist) continue;
      if ((dx * facingX + dy * facingY) / dist < BRANCH_CLIMB_FACING_COS) continue;
      bestDist = dist; best = branch;
    }
    climbSafetyDebug.lastFocusType = best ? 'branch-facing-fallback' : null;
    climbSafetyDebug.lastFocusId = best ? (best.id || (best.col + ',' + best.row)) : null;
    climbSafetyDebug.lastFocusPoint = null;
    climbSafetyDebug.lastFocusDistanceWorld = null;
    climbSafetyDebug.lastFocusAt = performance.now();
    return best ? { type: 'branch', branch: best } : null;
  }

  function branchNestBox(branch, nest) {
    const x = nest.x / deps.TILE, z = nest.y / deps.TILE;
    const y = Number(nest.worldY) || ((branch.baseWorldY + branch.tipWorldY) / 2);
    // Interaction selection owns a dedicated collider instead of depending
    // on the decorative mesh pivot or visible geometry.
    const collider = nest.interactionCollider || {};
    const halfWidth = Math.max(0.1, Number(collider.halfWidth) || 0.55);
    const bottomOffset = Number.isFinite(Number(collider.bottomOffset)) ? Number(collider.bottomOffset) : -0.15;
    const topOffset = Number.isFinite(Number(collider.topOffset)) ? Number(collider.topOffset) : 0.65;
    const authoredBox = new THREE.Box3(
      new THREE.Vector3(x - halfWidth, y + bottomOffset, z - halfWidth),
      new THREE.Vector3(x + halfWidth, y + topOffset, z + halfWidth),
    );
    if (nest.mesh?.isObject3D) {
      nest.mesh.updateWorldMatrix?.(true, true);
      const meshBox = new THREE.Box3().setFromObject(nest.mesh);
      if (!meshBox.isEmpty()) return meshBox.expandByScalar(0.12).union(authoredBox);
    }
    return authoredBox;
  }

  // Branch nests share the exact centered ray/nearest-hit arbitration used
  // by hostile aim. They are only collectible from their own branch.
  function getAimedNest() {
    const player = deps.player;
    const branch = player?.onBranch;
    const nest = branch?.nest;
    if (!nest || nest.remaining <= 0 || nest.areaId !== deps.getCurrentArea()) return null;
    if (Math.hypot(player.x - nest.x, player.y - nest.y) > deps.TILE * 1.6) return null;
    if (getInteractionRay() && (window.InteractionTargeting || window.RangedWeapons)?.focusCandidates) {
      const focus = focusedWorldCandidate([{ type: 'nest', id: nest.id, data: nest, box: branchNestBox(branch, nest) }]);
      recordClimbFocusDebug(focus, 'nest');
      return focus?.candidate?.data || null;
    }
    const dx = nest.x - player.x, dy = nest.y - player.y;
    const dist = Math.hypot(dx, dy);
    const facing = dist > 0 ? (dx * Math.cos(player.angle) + dy * Math.sin(player.angle)) / dist : 1;
    return facing >= BRANCH_CLIMB_FACING_COS ? nest : null;
  }

  function currentLook2D() {
    const direction = getInteractionRay()?.direction;
    const len = Math.hypot(Number(direction?.x) || 0, Number(direction?.z) || 0);
    return len > 0.001
      ? { x: direction.x / len, y: direction.z / len }
      : { x: Math.cos(deps.player.angle), y: Math.sin(deps.player.angle) };
  }

  // Jump-down is available at the tip while looking outward, or anywhere on
  // the branch while looking roughly perpendicular to it.
  const BRANCH_TIP_T_THRESHOLD = 0.85;
  const BRANCH_JUMP_FACING_COS = 0.7; // ~45 degrees either side of dead-on outward.
  const BRANCH_JUMP_PERP_DOT_MAX = 0.42;
  function getClimbTarget() {
    if ((deps.getMountRideState?.() || window.Mounts?.rideState || 'none') !== 'none') return null; // No scripted climb target or prompt during mount ownership.
    if (!deps._isZoneArea(deps.getCurrentArea())) return null;
    const player = deps.player;
    if (player.onCliffBalcony) {
      const network = currentCliffNetwork();
      const shelf = window.CliffRouteNetwork?.shelfAt?.(network, player.onCliffBalcony);
      const route = shelf && network?.routes[shelf.routeId];
      return route ? { type: 'cliffRoute', route, entry: shelf.nodeId } : null;
    }
    if (player.onBranch) {
      const branch = player.onBranch;
      // An enemy under the same centered ray keeps Action 1 in combat; jump
      // down only claims it when no hostile body volume is in front.
      const hostileFocus = getInteractionRay() ? (window.InteractionTargeting || window.RangedWeapons)?.focusedHostile?.(24) : null;
      if (hostileFocus) {
        climbSafetyDebug.lastFocusType = 'hostile';
        climbSafetyDebug.lastFocusId = hostileFocus.candidate?.id || null;
        climbSafetyDebug.lastFocusPoint = hostileFocus.point
          ? { x: hostileFocus.point.x, y: hostileFocus.point.y, z: hostileFocus.point.z }
          : null;
        climbSafetyDebug.lastFocusDistanceWorld = hostileFocus.distanceWorld;
        climbSafetyDebug.lastFocusAt = performance.now();
        return null;
      }
      const axisX = (branch.tipX - branch.baseX) / branch.length;
      const axisY = (branch.tipY - branch.baseY) / branch.length;
      const look = currentLook2D();
      const along = axisX * look.x + axisY * look.y;
      if (Math.abs(along) <= BRANCH_JUMP_PERP_DOT_MAX) {
        return { type: 'branchJumpDown', mode: 'perpendicular', dir: look };
      }
      if ((player.branchT ?? 0) >= BRANCH_TIP_T_THRESHOLD && along >= BRANCH_JUMP_FACING_COS) {
        return { type: 'branchJumpDown', mode: 'tip', dir: { x: axisX, y: axisY } };
      }
      return null;
    }
    for (const provider of routeProviders) {
      const target = provider();
      if (target) return target;
    }
    return getWallClimbTarget() || getBranchClimbTarget();
  }

  const CLIMB_HOP_ACTIVE_S = 0.32;
  const CLIMB_HOP_PAUSE_S  = 0.26;
  const CLIMB_HOP_BOUNCE_UNITS = 0.4;
  // Going DOWN a cliff is one quick leap off the edge that lands into a
  // forward roll, instead of the slow staggered hop sequence an ascent uses.
  const CLIFF_JUMP_DOWN_ACTIVE_S = 0.34;
  const CLIFF_JUMP_DOWN_BOUNCE_UNITS = 0.55;
  // Holding the stick/keys away from the wall mid-ascent lets go: a quick
  // drop straight back to the ground the climb started from.
  const CLIMB_CANCEL_HOLD_S = 0.12;
  const CLIMB_CANCEL_MIN_ELAPSED_S = 0.1;
  const CLIMB_CANCEL_BACK_DOT = -0.55;
  const CLIMB_DROP_ACTIVE_S = 0.26;
  // Non-grid climbables (Random Test Ruin ledges, ...) register a provider
  // returning { start() } for the ledge the player faces, or null. game.js
  // starts it from a forward dodge, exactly like a cliff (performContextAction).
  const worldClimbProviders = new Set();
  function registerWorldClimbProvider(provider) {
    if (typeof provider !== 'function') return () => {};
    worldClimbProviders.add(provider);
    return () => worldClimbProviders.delete(provider);
  }
  function getWorldClimbTarget() {
    if (deps?.player?.climbing) return null;
    for (const provider of worldClimbProviders) {
      try { const target = provider(); if (target?.start) return target; } catch (_) {}
    }
    return null;
  }

  // Built structures with their own hold routes (ruined fort ladders) register a
  // provider returning a { type: 'cliffRoute', route, entry, dir } target, so
  // they are offered, gripped and fallen from exactly like cliff handholds.
  const routeProviders = new Set();
  function registerRouteProvider(provider) {
    if (typeof provider !== 'function') return () => {};
    routeProviders.add(provider);
    return () => routeProviders.delete(provider);
  }

  // Per-climb timing/cancel state, reset by every climb starter so one
  // climb's jump-down timing or dropped flag never leaks into the next.
  function resetClimbTiming(player, { activeS = CLIMB_HOP_ACTIVE_S, pauseS = CLIMB_HOP_PAUSE_S, bounce = CLIMB_HOP_BOUNCE_UNITS, cancelable = false } = {}) {
    player._climbHopActiveS = activeS;
    player._climbHopPauseS = pauseS;
    player._climbHopBounceUnits = bounce;
    player._climbCancelable = cancelable;
    player._climbCancelHoldS = 0;
    player._climbDropped = false;
    player._climbFall = null; // Starters that are falls set this after calling us.
  }

  function startScriptedWorldClimb(config = {}) {
    const player = deps?.player;
    if (!player || player.climbing) return false;
    const mountRideState = deps.getMountRideState?.() || window.Mounts?.rideState || 'none';
    if (mountRideState !== 'none') {
      deps.showToast?.('Dismount before climbing.', false);
      return false;
    }
    const endX=Number(config.endX), endY=Number(config.endY);
    const startWorldY=Number(config.startWorldY), endWorldY=Number(config.endWorldY);
    if (![endX,endY,startWorldY,endWorldY].every(Number.isFinite)) return false;
    player.climbing = true;
    player.climbElapsed = 0;
    const minHops = config.shortHops === true ? 2 : 3; // Short variant: ruin ledges climb in two hops.
    player.climbHopCount = Math.max(minHops, Math.min(12, Math.floor(Number(config.hopCount) || minHops)));
    player.climbStartX = player.x;
    player.climbStartY = player.y;
    player.climbEndX = endX;
    player.climbEndY = endY;
    player.climbSurfaceStartY = startWorldY;
    player.climbSurfaceEndY = endWorldY;
    player.climbSurfaceY = startWorldY;
    player.climbHopBounce = 0;
    player.vx = 0; player.vy = 0;
    const facing = Number.isFinite(Number(config.facingAngle))
      ? Number(config.facingAngle)
      : Math.atan2(endY-player.y,endX-player.x);
    player.angle = facing;
    deps.setFacingAngle(facing);
    deps.setTargetAimAngle(facing);
    deps.setLastMoveAngle(facing);
    player._climbTargetBranch = null;
    player._climbJumpDownAxis = null;
    player._climbLastHopIndex = -1;
    resetClimbTiming(player, { cancelable: endWorldY > startWorldY + 0.05 });
    climbSafetyDebug.lastBlockReason = null;
    climbSafetyDebug.lastBlockRideState = 'none';
    return true;
  }

  // A cliff climb stays attached between *individual* hops. Each new
  // direction chooses a neighboring hold, including lateral/diagonal forks.
  function startRouteClimb(climb) {
    const player = deps.player, node = climb.route?.nodes[climb.entry];
    if (!node || player.climbing) return false;
    player.onCliffBalcony = null;
    player._cliffRouteSession = {
      area: deps.getCurrentArea(), route: climb.route, nodeIndex: climb.entry,
      moving: false, toIndex: -1, progress: 0, phase: 0, distance: 0,
    };
    // Climbing faces the rock, not each new sideways/upward handhold direction.
    const outward = climb.route.normal; // The terrain generator's actual cliff-face normal, reused by the crawl renderer.
    if (outward && Number.isFinite(outward.x) && Number.isFinite(outward.z)) {
      player.angle = Math.atan2(-outward.z, -outward.x);
      deps.setFacingAngle(player.angle); deps.setTargetAimAngle(player.angle); deps.setLastMoveAngle(player.angle);
    }
    player.climbing = true;
    player.x = node.x * deps.TILE; player.y = node.z * deps.TILE;
    player.climbSurfaceY = node.y;
    player.climbHopBounce = 0; player.vx = 0; player.vy = 0;
    player._climbTargetBranch = null; player._climbJumpDownAxis = null;
    player._cliffLandingShelf = null;
    resetClimbTiming(player, { cancelable: false });
    window.FallSystem?.resetGrip?.(player); // Every route starts with a full grip.
    return true;
  }

  function findAirRouteGrab(pos, direction, radius = 0.45, reachY = 0.5) {
    const network = currentCliffNetwork(); // Shared search for free jumps and existing scripted falls.
    let best = null, distance = Infinity; // Nearest actual handhold at the body's physical height.
    for (const route of network?.routes || []) {
      if (direction && direction.x * route.normal.x + direction.z * route.normal.z > -0.2) continue;
      for (const node of route.nodes) {
        if (node.id === 0 || node.id === route.upperNode || node.balconyId || Math.abs(node.y - pos.y) > reachY) continue;
        const d = Math.hypot(node.x - pos.x, node.z - pos.z); // Never redirect an airborne player to a distant route entrance.
        if (d < radius && d < distance) { best = { route, node }; distance = d; }
      }
    }
    return best;
  }

  function tryAirGrab(pos, direction) {
    const player = deps?.player; // Movement ownership transfers only after finding a real grip.
    if (!player || player.climbing || player.onBranch || player.onClimbSurface) return false;
    const hit = findAirRouteGrab(pos, direction); // Same authority as falling off a scripted cliff route.
    if (!hit) return false;
    window.PlayerJump?.reset?.();
    return startRouteClimb({ route: hit.route, entry: hit.node.id });
  }

  function startClimb(climb) {
    const mountRideState = deps.getMountRideState?.() || window.Mounts?.rideState || 'none'; // Used to keep scripted climbing mutually exclusive with every mount transition phase.
    if (mountRideState !== 'none') {
      climbSafetyDebug.lastBlockReason = 'mounted';
      climbSafetyDebug.lastBlockRideState = mountRideState;
      climbSafetyDebug.lastBlockAt = Date.now();
      deps.showToast?.('Dismount before climbing.', false);
      window.__farmLog?.(`[climb] blocked while mount rideState=${mountRideState}`, 'wildlife');
      return false;
    }
    if (climb.type === 'cliffRoute') return startRouteClimb(climb);
    if (climb.type === 'branch') return startBranchClimb(climb.branch);
    if (climb.type === 'branchJumpDown') return startBranchJumpDown(climb);

    const player = deps.player;
    const currentArea = deps.getCurrentArea();
    const grid = deps.getActiveGrid();
    const startCol = Math.floor(player.x / deps.TILE), startRow = Math.floor(player.y / deps.TILE);
    const startTile = grid[startRow][startCol];
    const landTile = grid[climb.landRow][climb.landCol];
    const descending = climb.descending ?? ((climb.landElevTier || 0) < (climb.startElevTier || 0));
    player.climbing = true;
    player.climbElapsed = 0;
    player.climbHopCount = descending ? 1 : Math.max(3, climb.wallTiles + 1);
    player.climbStartX = player.x;
    player.climbStartY = player.y;
    player.climbEndX = (climb.landCol + 0.5) * deps.TILE;
    player.climbEndY = (climb.landRow + 0.5) * deps.TILE;
    player.climbSurfaceStartY = deps.tileSurfaceYInArea(startTile, currentArea);
    player.climbSurfaceEndY = deps.tileSurfaceYInArea(landTile, currentArea);
    // Descending remains possible from *any* cliff. Catch a real elevated
    // mini-cliff on the fall line before reaching the ordinary ground tile.
    const network = descending ? currentCliffNetwork() : null;
    const shelf = descending && window.CliffRouteNetwork?.highestBelow?.(
      network, player.climbEndX / deps.TILE, player.climbEndY / deps.TILE,
      player.climbSurfaceStartY, player.climbSurfaceEndY
    );
    player._cliffLandingShelf = shelf?.id || null;
    if (shelf) {
      player.climbEndX = shelf.x * deps.TILE;
      player.climbEndY = shelf.z * deps.TILE;
      player.climbSurfaceEndY = shelf.y;
    }
    player.climbSurfaceY = player.climbSurfaceStartY;
    player.climbHopBounce = 0;
    player.vx = 0; player.vy = 0;
    player.angle = Math.atan2(climb.dir.y, climb.dir.x);
    deps.setFacingAngle(player.angle);
    deps.setTargetAimAngle(player.angle);
    deps.setLastMoveAngle(player.angle);
    player._climbTargetBranch = null;
    // A descent lands into the same forward roll a branch jump-down uses.
    player._climbJumpDownAxis = descending ? { x: climb.dir.x, y: climb.dir.y } : null;
    // -1 so updateClimb's hopIndex-change check always fires for hop 0
    // (the very first stagger) instead of only from hop 1 onward.
    player._climbLastHopIndex = -1;
    if (descending) resetClimbTiming(player, { activeS: CLIFF_JUMP_DOWN_ACTIVE_S, pauseS: 0, bounce: CLIFF_JUMP_DOWN_BOUNCE_UNITS });
    else resetClimbTiming(player, { cancelable: true });
    player._climbFall = descending ? { dropWorld: Math.max(0, player.climbSurfaceStartY - player.climbSurfaceEndY), deliberate: true, rolled: true, source: 'cliff jump down', dirX: climb.dir.x, dirY: climb.dir.y } : null;
    climbSafetyDebug.lastJumpMode = descending ? 'cliff' : null;
    climbSafetyDebug.lastBlockReason = null;
    climbSafetyDebug.lastBlockRideState = 'none';
    return true;
  }

  // Reuses the exact same scripted hop-lerp crossing as a wall climb — same
  // animation, same stagger cadence — just landing on the branch's base
  // point (offset sideways from the trunk) at the branch's own height
  // instead of a grid tile at a grid elevation tier. That sideways offset
  // from climbStartX/Y (near the trunk, on the ground) to climbEndX/Y (the
  // branch's base) is the "lerp sideways onto it" the branch feature asks
  // for — see updateClimb's completion, which hands off to beginOnBranch.
  function startBranchClimb(branch) {
    if (!branch || branch.felled || branch._streamRetired) return false;
    const player = deps.player;
    const currentArea = deps.getCurrentArea();
    const grid = deps.getActiveGrid();
    const startCol = Math.floor(player.x / deps.TILE), startRow = Math.floor(player.y / deps.TILE);
    const startTile = grid[startRow]?.[startCol];
    player.climbing = true;
    player.climbElapsed = 0;
    player.climbHopCount = 3;
    player.climbStartX = player.x;
    player.climbStartY = player.y;
    player.climbEndX = branch.baseX;
    player.climbEndY = branch.baseY;
    player.climbSurfaceStartY = startTile ? deps.tileSurfaceYInArea(startTile, currentArea) : 0;
    player.climbSurfaceEndY = branch.baseWorldY;
    player.climbSurfaceY = player.climbSurfaceStartY;
    player.climbHopBounce = 0;
    player.vx = 0; player.vy = 0;
    player.angle = Math.atan2(branch.baseY - player.y, branch.baseX - player.x);
    deps.setFacingAngle(player.angle);
    deps.setTargetAimAngle(player.angle);
    deps.setLastMoveAngle(player.angle);
    player._climbTargetBranch = branch;
    player._climbJumpDownAxis = null;
    player._climbLastHopIndex = -1;
    resetClimbTiming(player, { cancelable: true });
    climbSafetyDebug.lastBlockReason = null;
    climbSafetyDebug.lastBlockRideState = 'none';
    return true;
  }

  // A quick one-hop vertical drop from the player's current branch point,
  // followed by the existing landing roll in the aimed jump direction.
  const BRANCH_JUMP_LAND_ROLL_S = 0.32;
  function startBranchJumpDown(climb = {}) {
    const player = deps.player;
    const branch = player.onBranch;
    if (!branch) return false;
    const currentArea = deps.getCurrentArea();
    const grid = deps.getActiveGrid();
    const startX = player.x, startY = player.y;
    const col = Math.floor(startX / deps.TILE), row = Math.floor(startY / deps.TILE);
    const groundTile = grid[row]?.[col];
    const axisX = (branch.tipX - branch.baseX) / branch.length;
    const axisY = (branch.tipY - branch.baseY) / branch.length;
    const jumpDir = climb.dir || { x: axisX, y: axisY };
    player.onBranch = null;
    window.PerchSupport?.forget?.(player); // Jumping down is intentional: the old point/line perch must not trigger a later phantom fall.
    player.climbing = true;
    player.climbElapsed = 0;
    player.climbHopCount = 1;
    player.climbStartX = startX;
    player.climbStartY = startY;
    player.climbEndX = startX;
    player.climbEndY = startY;
    player.climbSurfaceStartY = player.branchSurfaceY ?? (branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * (player.branchT ?? 0));
    player.climbSurfaceEndY = groundTile ? deps.tileSurfaceYInArea(groundTile, currentArea) : 0;
    player.climbSurfaceY = player.climbSurfaceStartY;
    player.climbHopBounce = 0;
    player.vx = 0; player.vy = 0;
    player._climbTargetBranch = null;
    player._climbJumpDownAxis = jumpDir;
    player._climbLastHopIndex = -1;
    resetClimbTiming(player);
    climbSafetyDebug.lastJumpMode = climb.mode || 'tip';
    climbSafetyDebug.lastBlockReason = null;
    climbSafetyDebug.lastBlockRideState = 'none';
    return true;
  }

  // Snaps an entity onto a branch at fraction t along it (0 = base/trunk end,
  // 1 = tip) and derives its ground-plane position + height from that.
  function beginOnBranch(entity, branch, t) {
    window.PerchSupport?.forget?.(entity); // Moving to a native Shadewood branch supersedes any prior authored perch.
    entity.onBranch = branch;
    entity.branchT = deps.clamp(t, 0, 1);
    entity.x = branch.baseX + (branch.tipX - branch.baseX) * entity.branchT;
    entity.y = branch.baseY + (branch.tipY - branch.baseY) * entity.branchT;
    entity.branchSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * entity.branchT;
  }

  // 1D movement while on a branch: only the component of input along the
  // branch's own axis moves the player, and branchT is clamped to [0,1] —
  // there is no way to walk off the end by accident, only get knocked off
  // (see resolveBranchKnockback, driven from game.js's applyKnockback).
  //
  // Reads deps.getMovementInput() rather than player.inputX/Y: those are
  // written later in game.js's updateMovement than the onBranch early-return
  // that reaches here, so by the time this runs this frame they're still
  // last frame's values (stale, often still zero from before the player
  // ever climbed up) — getMovementInput reads the same raw keyboard/stick
  // vector fresh, independent of that write order.
  const BRANCH_WALK_SPEED_PX_S = 90;

  // Projects any branch-bound entity back onto the finite branch segment.
  // Creature AI can still choose a direction normally, but it cannot retain
  // branch height while wandering sideways through empty air.
  function constrainEntityToBranch(entity) {
    const branch = entity?.onBranch;
    if (!branch || !(branch.length > 0)) return false;
    const axisX = (branch.tipX - branch.baseX) / branch.length;
    const axisY = (branch.tipY - branch.baseY) / branch.length;
    const projectedPx = (entity.x - branch.baseX) * axisX + (entity.y - branch.baseY) * axisY;
    entity.branchT = deps.clamp(projectedPx / branch.length, 0, 1);
    entity.x = branch.baseX + (branch.tipX - branch.baseX) * entity.branchT;
    entity.y = branch.baseY + (branch.tipY - branch.baseY) * entity.branchT;
    entity.branchSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * entity.branchT;
    return true;
  }

  function updateBranchMovement(dt) {
    const player = deps.player;
    const branch = player.onBranch;
    if (!branch) return;
    const axisX = (branch.tipX - branch.baseX) / branch.length;
    const axisY = (branch.tipY - branch.baseY) / branch.length;
    const raw = deps.getMovementInput?.() || { x: 0, y: 0 };
    const rawLen = Math.hypot(raw.x, raw.y);
    const nx = rawLen > 0.001 ? raw.x / rawLen : 0, ny = rawLen > 0.001 ? raw.y / rawLen : 0;
    player.inputX = nx;
    player.inputY = ny;
    player.inputStrength = Math.min(1, rawLen);
    const inputAlong = nx * axisX + ny * axisY;
    if (Math.abs(inputAlong) > 0.001) {
      player.branchT = deps.clamp(player.branchT + (inputAlong * BRANCH_WALK_SPEED_PX_S * dt) / branch.length, 0, 1);
      const dirSign = Math.sign(inputAlong);
      player.angle = Math.atan2(axisY * dirSign, axisX * dirSign);
      deps.setFacingAngle(player.angle);
      deps.setTargetAimAngle(player.angle);
      deps.setLastMoveAngle(player.angle);
    }
    player.x = branch.baseX + (branch.tipX - branch.baseX) * player.branchT;
    player.y = branch.baseY + (branch.tipY - branch.baseY) * player.branchT;
    player.branchSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * player.branchT;
    player.vx = 0; player.vy = 0;
  }

  // Pure branch-axis knockback math, called from game.js's applyKnockback
  // when the target being hit is onBranch. Knockback beyond the branch's own
  // length (t pushed outside [0,1]) sends the target to the ground at
  // whichever end it went past — game.js applies the actual footing damage
  // and clears any lingering combat state, this only resolves position.
  const BRANCH_KNOCKBACK_DUR_S = 0.18; // Mirrors game.js's own KNOCKBACK_DUR_S so a shove off a branch covers the same distance a ground knockback would.
  function resolveBranchKnockback(entity, fromX, fromY, speedPxS) {
    const branch = entity.onBranch;
    if (branch && window.TzatzulFlightRuntime?.resistsCarryKnockback?.(entity)) {
      // Companion strikes still damage the Tzatzul; only fleeing, a true knockdown or death ends a carry.
      entity.knockbackT = 0; entity.knockbackVX = 0; entity.knockbackVY = 0;
      return { fell: false };
    }
    if (branch && Math.abs(Number(speedPxS) || 0) > 0 && window.PerchSupport?.release) {
      return window.PerchSupport.release(entity, 'knocked from Shadewood perch', { deferLegacyKnockback: true });
    }
    if (!branch) return null;
    const axisX = (branch.tipX - branch.baseX) / branch.length;
    const axisY = (branch.tipY - branch.baseY) / branch.length;
    const ang = Math.atan2(entity.y - fromY, entity.x - fromX);
    const alongPx = speedPxS * BRANCH_KNOCKBACK_DUR_S * (Math.cos(ang) * axisX + Math.sin(ang) * axisY);
    const newT = (entity.branchT ?? 0) + alongPx / branch.length;
    if (newT >= 0 && newT <= 1) {
      entity.branchT = newT;
      entity.x = branch.baseX + (branch.tipX - branch.baseX) * newT;
      entity.y = branch.baseY + (branch.tipY - branch.baseY) * newT;
      entity.branchSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * newT;
      return { fell: false };
    }
    const endT = newT < 0 ? 0 : 1;
    const groundX = branch.baseX + (branch.tipX - branch.baseX) * endT;
    const groundY = branch.baseY + (branch.tipY - branch.baseY) * endT;
    entity.onBranch = null;
    entity.branchT = 0;
    entity.x = groundX;
    entity.y = groundY;
    return { fell: true, x: groundX, y: groundY };
  }

  // Moving away from the wall mid-ascent lets go. The remaining crossing is
  // retargeted into one short drop from the current height straight back to
  // where the climb started (the incline tiles it is passing through are
  // impassable, so the start point is the only safe place to land).
  function climbCancelRequested(player, dt) {
    if (!player._climbCancelable || player._climbDropped) return false;
    if (player.climbElapsed < CLIMB_CANCEL_MIN_ELAPSED_S) return false;
    const dx = player.climbEndX - player.climbStartX, dy = player.climbEndY - player.climbStartY;
    const len = Math.hypot(dx, dy);
    const raw = deps.getMovementInput?.() || { x: 0, y: 0 };
    const rawLen = Math.hypot(raw.x, raw.y);
    const backward = len > 0.001 && rawLen > 0.35 && ((raw.x * dx + raw.y * dy) / (len * rawLen)) <= CLIMB_CANCEL_BACK_DOT;
    player._climbCancelHoldS = backward ? (player._climbCancelHoldS || 0) + dt : 0;
    return player._climbCancelHoldS >= CLIMB_CANCEL_HOLD_S;
  }

  function dropFromClimb(player, reason = 'cancelled by moving away from the wall') {
    const groundX = player.climbStartX, groundY = player.climbStartY;
    const groundSurfaceY = player.climbSurfaceStartY;
    player.climbStartX = player.x;
    player.climbStartY = player.y;
    player.climbSurfaceStartY = player.climbSurfaceY;
    player.climbEndX = groundX;
    player.climbEndY = groundY;
    player.climbSurfaceEndY = groundSurfaceY;
    player.climbElapsed = 0;
    player.climbHopCount = 1;
    player._climbLastHopIndex = -1;
    player._climbTargetBranch = null;
    player._climbJumpDownAxis = null;
    resetClimbTiming(player, { activeS: CLIMB_DROP_ACTIVE_S, pauseS: 0, bounce: 0.12 });
    player._climbDropped = true;
    climbSafetyDebug.lastJumpMode = 'cancel-drop';
    window.__farmLog?.('[climb] ' + reason + '; dropping back down', 'wildlife');
  }

  function cancelBranchClimb(player, branch) {
    if (player?._climbTargetBranch !== branch) return false;
    if (player.climbing) dropFromClimb(player, 'target branch removed');
    else player._climbTargetBranch = null;
    return true;
  }

  // Only selected exterior handhold routes use the surface crawl. Dungeon
  // ladders, trees, jumps and legacy scripted climbs keep their own timings.
  // Shared fall: let go of the cliff face and drop to the route's base. The
  // animation is the ordinary scripted crossing (so camera/renderer/landing
  // code is unchanged); FallSystem decides the landing cost on arrival.
  const GRIP_WARN_TOAST_COOLDOWN_MS = 6000;
  function fallFromClimb(player, why = 'slipped') {
    const session = player._cliffRouteSession;
    const base = session?.route?.nodes?.[0];
    if (!session || !base) return false;
    const fromY = player.climbSurfaceY;
    player._cliffRouteSession = null;
    player.climbing = false;
    player.onCliffBalcony = null;
    if (!startScriptedWorldClimb({
      endX: base.x * deps.TILE, endY: base.z * deps.TILE,
      startWorldY: fromY, endWorldY: base.y, hopCount: 2, shortHops: true,
      facingAngle: player.angle,
    })) return false;
    const dropWorld = Math.max(0, fromY - base.y);
    const tiers = window.FallSystem?.dropTiers?.(dropWorld) ?? dropWorld / 2.5;
    player.climbHopCount = 1; // One uninterrupted drop, not a stagger of hops.
    resetClimbTiming(player, { activeS: Math.max(0.2, Math.min(0.55, 0.18 + tiers * 0.07)), pauseS: 0, bounce: 0 });
    const deliberate = why === 'released'; // Used by FallSystem landing costs to distinguish pressing Dodge from an involuntary slip.
    player._climbFall = { dropWorld, deliberate, rolled: false, noGrab: true, source: 'climb ' + why }; // A released grip falls to the safe route base without immediately re-grabbing the face.
    climbSafetyDebug.lastJumpMode = 'fall-' + why;
    if (!deliberate) deps.showToast?.('You lose your grip!', false);
    window.__farmLog?.('[climb] ' + (deliberate ? 'released grip' : 'grip lost') + '; falling ' + dropWorld.toFixed(2) + ' units to the base', 'wildlife');
    return true;
  }

  // Grip only drains while hanging from a mid-route handhold; resting nodes
  // (base, summit, ledges) recover it. See FallSystem.CONFIG for the numbers.
  function tickRouteGrip(player, session, dt) {
    const FS = window.FallSystem;
    if (!FS) return false;
    const node = session.route.nodes[session.nodeIndex];
    const atRest = !session.moving && (session.nodeIndex === 0 || session.nodeIndex === session.route.upperNode || !!node?.balconyId);
    const state = FS.tickGrip(player, dt, !atRest);
    player._gripWarn = state === 'warn';
    if (state === 'warn') {
      const now = Date.now();
      if (!(now - (player._gripWarnToastAt || 0) < GRIP_WARN_TOAST_COOLDOWN_MS)) {
        player._gripWarnToastAt = now;
        deps.showToast?.('Your grip is slipping - find a ledge to rest.', false);
      }
    }
    return state === 'slip' && fallFromClimb(player, 'slipped');
  }

  function beginRouteHop(player, session, next) {
    session.toIndex = next.id; session.moving = true; session.progress = 0;
    session.elapsed = 0; // Seconds elapsed on this single graph edge, not on the whole route.
    player.climbStartX = player.x; player.climbStartY = player.y;
    player.climbEndX = next.x * deps.TILE; player.climbEndY = next.z * deps.TILE;
    player.climbSurfaceStartY = player.climbSurfaceY;
    player.climbSurfaceEndY = next.y;
    session.distance = Math.hypot(
      (player.climbEndX - player.x) / deps.TILE,
      (player.climbEndY - player.y) / deps.TILE,
      next.y - player.climbSurfaceY
    ); // True movement in the cliff plane, including lateral or diagonal traverses.
    session.duration = Math.max(0.28, session.distance / 1.35);
  }

  function updateRouteCrawl(player, session, dt) {
    if (tickRouteGrip(player, session, dt)) return;
    if (!session.moving) {
      const raw = deps.getMovementInput?.() || { x: 0, y: 0 };
      let next = window.CliffRouteNetwork?.nextHop?.(session.route, session.nodeIndex, { x: raw.x, z: raw.y });
      // Topping out is automatic: once the rim hold is reached there is only one
      // way to go, onto the walkable surface, so no further input is needed.
      const here = session.route.nodes[session.nodeIndex];
      if (!next && here?.transfer && session.route.nodes[session.route.upperNode]) next = session.route.nodes[session.route.upperNode];
      if (!next) {
        player.vx = 0; player.vy = 0; player.climbHopBounce = 0;
        return; // Maintain hand/foot contact on the selected hold, including at forks.
      }
      beginRouteHop(player, session, next);
    }
    const step = Math.max(0, Math.min(0.1, Number(dt) || 0));
    session.elapsed += step;
    session.progress = Math.min(1, session.elapsed / session.duration);
    const t = session.progress;
    // Linear path speed prevents the vertical, staggered leap-and-pause cadence.
    // The procedural limbs provide planting, reaching and weight transfer.
    player.x = player.climbStartX + (player.climbEndX - player.climbStartX) * t;
    player.y = player.climbStartY + (player.climbEndY - player.climbStartY) * t;
    player.climbSurfaceY = player.climbSurfaceStartY + (player.climbSurfaceEndY - player.climbSurfaceStartY) * t;
    player.climbHopBounce = 0;
    player.vx = 0; player.vy = 0;
    session.phase += step * (session.distance / session.duration) * (Math.PI * 2 / 0.7);
    if (t < 1) return;
    session.nodeIndex = session.toIndex; session.moving = false; session.progress = 0;
    const node = session.route.nodes[session.nodeIndex];
    if (node?.balconyId) {
      player.onCliffBalcony = node.balconyId;
      player._cliffBalconyY = node.y;
    }
    if (!node?.balconyId && session.nodeIndex !== 0 && session.nodeIndex !== session.route.upperNode) {
      return; // Stop at the chosen hold, but never hop without a fresh legal direction.
    }
    player._cliffRouteSession = null;
    player.climbing = false;
    player._climbCancelable = false;
    player._climbDropped = false;
  }

  // Falling past a climbable face grabs it automatically (no input needed).
  // Searches every cliff route in the zone for a hold close to the body, after a
  // short grace so a deliberate jump-down is not snagged by the face it left.
  const AUTO_GRAB_GRACE_S = 0.15, AUTO_GRAB_RADIUS_TILES = 0.75, AUTO_GRAB_REACH_Y = 0.7;
  function tryAutoGrab(player, dt) {
    const fall = player._climbFall;
    if (!fall || player.prone || player._cliffRouteSession || player.climbElapsed < AUTO_GRAB_GRACE_S) return false; // Prone characters cannot catch a handhold while tumbling.
    if (fall.noGrab) return false;
    const best = findAirRouteGrab({ x: player.x / deps.TILE, z: player.y / deps.TILE,
      y: player.climbSurfaceY }, null, AUTO_GRAB_RADIUS_TILES, AUTO_GRAB_REACH_Y); // Scripted falls share the free-jump handhold search.
    if (!best) return false;
    const grip = player._grip;
    player.climbing = false; player._climbFall = null; player._climbCancelable = false;
    if (!startRouteClimb({ route: best.route, entry: best.node.id })) return false;
    player._grip = Math.max(Number.isFinite(grip) ? grip : 1, 0.35); // A catch is a scramble: never a full reset, never an instant re-slip.
    deps.showToast?.('You catch a handhold!', false);
    climbSafetyDebug.lastJumpMode = 'auto-grab';
    return true;
  }

  // Called when a real hit knocks a scripted climber prone. Reuse the
  // existing scripted descent owner; don't strand its world-space height
  // behind the prone movement gate or add a second, competing fall timer.
  function knockProneOffClimb(player = deps?.player) {
    if (!player?.climbing) return false;
    if (player._climbFall) { player._climbFall.noGrab = true; return true; } // Already falling: do not restart the interpolation.
    if (player._cliffRouteSession) return fallFromClimb(player, 'knocked prone');
    const currentY = Number(player.climbSurfaceY);
    const startY = Number(player.climbSurfaceStartY), endY = Number(player.climbSurfaceEndY);
    if (![currentY, startY, endY].every(Number.isFinite)) return false;
    const returnToStart = startY <= endY; // Fall to the lower existing endpoint, never teleport to a higher rim.
    const landingX = returnToStart ? player.climbStartX : player.climbEndX;
    const landingY = returnToStart ? player.climbStartY : player.climbEndY;
    const landingHeight = Math.min(startY, endY);
    const dropWorld = Math.max(0, currentY - landingHeight);
    const tiers = window.FallSystem?.dropTiers?.(dropWorld) ?? dropWorld / 2.5;
    player.climbStartX = player.x; player.climbStartY = player.y;
    player.climbSurfaceStartY = currentY;
    player.climbEndX = landingX; player.climbEndY = landingY;
    player.climbSurfaceEndY = landingHeight;
    player.climbHopCount = 1;
    player.climbElapsed = 0;
    player._climbLastHopIndex = -1;
    player._climbTargetBranch = null; player._climbJumpDownAxis = null; player._cliffLandingShelf = null;
    resetClimbTiming(player, { activeS: Math.max(0.2, Math.min(0.55, 0.18 + tiers * 0.07)), pauseS: 0, bounce: 0 });
    player._climbFall = { dropWorld, deliberate: false, noGrab: true, source: 'knocked prone while climbing' };
    return true;
  }

  function updateClimb(dt) {
    const player = deps.player;
    const session = player._cliffRouteSession; // Active only for exterior directional handhold climbing.
    if (session && session.area !== deps.getCurrentArea()) {
      player._cliffRouteSession = null; player.climbing = false; return;
    }
    if (session) {
      updateRouteCrawl(player, session, dt);
      return;
    }
    if (climbCancelRequested(player, dt)) dropFromClimb(player);
    if (player._climbFall && tryAutoGrab(player, dt)) return;
    const hopActiveS = player._climbHopActiveS ?? CLIMB_HOP_ACTIVE_S;
    const hopPauseS = player._climbHopPauseS ?? CLIMB_HOP_PAUSE_S;
    const hopBounce = player._climbHopBounceUnits ?? CLIMB_HOP_BOUNCE_UNITS;
    const cycle = hopActiveS + hopPauseS;
    const totalDur = player.climbHopCount * cycle;
    player.climbElapsed = Math.min(player.climbElapsed + dt, totalDur);
    const hopIndex = Math.min(player.climbHopCount - 1, Math.floor(player.climbElapsed / cycle));
    // One low gravel thud per stagger — each scripted hop up/down the cliff
    // face lands like a foot planting on loose rock, distinct from ordinary
    // footsteps (see playObjectSfx's climbStep cue, pitched well below a
    // normal gravelstep).
    if (hopIndex !== player._climbLastHopIndex) {
      player._climbLastHopIndex = hopIndex;
      window.AudioSystem?.playObjectSfx(window.AudioSystem?.objectSfxConfig().climbStep,1,1,null,
        {x:player.x,y:player.y,areaId:deps?.getCurrentArea?.()}); // Local climber hop uses the shared positioned object path.
    }
    const withinCycle = player.climbElapsed - hopIndex * cycle;
    const hopActive = withinCycle < hopActiveS;
    const hopLocalT = hopActive ? deps.clamp(withinCycle / hopActiveS, 0, 1) : 1;
    const eased = 1 - Math.pow(1 - hopLocalT, 2); // quick lift-off, settles into each landing
    const overall = deps.clamp((hopIndex + eased) / player.climbHopCount, 0, 1);

    player.x = player.climbStartX + (player.climbEndX - player.climbStartX) * overall;
    player.y = player.climbStartY + (player.climbEndY - player.climbStartY) * overall;
    player.climbSurfaceY = player.climbSurfaceStartY + (player.climbSurfaceEndY - player.climbSurfaceStartY) * overall;
    player.climbHopBounce = hopActive ? Math.sin(hopLocalT * Math.PI) * hopBounce : 0;
    player.vx = 0; player.vy = 0;

    if (player.climbElapsed >= totalDur) {
      player.x = player.climbEndX;
      player.y = player.climbEndY;
      player.climbSurfaceY = player.climbSurfaceEndY;
      player.climbHopBounce = 0;
      if (session) {
        session.nodeIndex = session.toIndex; session.moving = false;
        const node = session.route.nodes[session.nodeIndex];
        if (node.balconyId) {
          player.onCliffBalcony = node.balconyId;
          player._cliffBalconyY = node.y;
          player._cliffRouteSession = null;
        } else if (session.nodeIndex !== 0 && session.nodeIndex !== session.route.upperNode) {
          player.climbing = true; // Wait for the next input; no automatic hop chains.
          return;
        } else {
          player._cliffRouteSession = null;
        }
      }
      if (player._cliffLandingShelf) {
        const net = currentCliffNetwork();
        const landed = window.CliffRouteNetwork?.shelfAt?.(net, player._cliffLandingShelf);
        if (landed) { player.onCliffBalcony = landed.id; player._cliffBalconyY = landed.y; }
        player._cliffLandingShelf = null;
        player._climbJumpDownAxis = null; // No ground-level tumble when caught by a ledge.
      }
      player.climbing = false;
      player._climbCancelable = false;
      player._climbDropped = false;
      const fall = player._climbFall;
      player._climbFall = null;
      if (fall) {
        const impact = player.prone ? window.HobunjiCliffFallImpact?.resolve?.(player, {
          dropWorld: fall.dropWorld, dropTiers: window.FallSystem?.dropTiers?.(fall.dropWorld) ?? fall.dropWorld / 2.5,
          dirX: fall.dirX || 0, dirY: fall.dirY || 0,
        }) : null; // Knocked-off prone climbers use the same cliff collision profile, not the gentle grip-slip Footing cost.
        if (!impact) window.FallSystem?.land?.(player, fall);
      }
      if (player._climbTargetBranch) {
        const branch = player._climbTargetBranch;
        player._climbTargetBranch = null;
        beginOnBranch(player, branch, 0);
      }
      if (player.prone) player._climbJumpDownAxis = null; // Landing prone must not queue a free evasive roll after recovery.
      if (player._climbJumpDownAxis && !player.prone) {
        // Reuses the same tumble/roll movement state an evasive combat
        // dodge uses (see game.js's performDodge), just without its
        // stamina cost, cooldown, or invulnerability window — this is a
        // landing flourish, not an evasive action.
        const axis = player._climbJumpDownAxis;
        player._climbJumpDownAxis = null;
        player.dodging = true;
        player.dodgeT = BRANCH_JUMP_LAND_ROLL_S;
        player.dodgeDirX = axis.x;
        player.dodgeDirY = axis.y;
        player.angle = Math.atan2(axis.y, axis.x);
        deps.setFacingAngle(player.angle);
        deps.setTargetAimAngle(player.angle);
        deps.setLastMoveAngle(player.angle);
      }
    }
  }

  function balconyTopAt(shelf, x, z) {
    const stepUp = window.PlayerJump?.config?.maxStepUp ?? .25; // Same reachable height band as ordinary balcony walking.
    return window.DynamicSurfaces?.samplePressurePlate?.(
      deps.getCurrentArea(), x, z, shelf.y, shelf.y + stepUp,
    )?.y ?? shelf.y;
  }

  // Airborne landings on a registered cliff cap or its plate must restore the
  // same shelf owner used by climbing; the plate does not replace the shelf.
  function acceptBalconyLanding(shelfId, topY) {
    const player = deps?.player, net = currentCliffNetwork(); // Resolve only the live area's shelf.
    const shelf = window.CliffRouteNetwork?.shelfAt?.(net, shelfId);
    if (!player || !shelf || !Number.isFinite(topY) || Math.abs(topY - shelf.y) > (window.PlayerJump?.config?.maxStepUp ?? .25) + .01) return false;
    const x = player.x / deps.TILE, z = player.y / deps.TILE; // Validate the real landing footprint before transferring movement ownership.
    const supported = window.CliffElevatedSurfaces?.canStandOn
      ? window.CliffElevatedSurfaces.canStandOn(net, shelf.id, x, z, -0.12)
      : window.CliffRouteNetwork?.shelfContains?.(shelf, x, z, -0.12);
    if (!supported) return false;
    player.onCliffBalcony = shelf.id;
    player._cliffBalconyY = shelf.y; // Store the structural elevation, never the live pressure plate height.
    player.climbSurfaceY = topY;
    player.vx = 0; player.vy = 0;
    return true;
  }

  // Balcony movement keeps the support elevation independent from whichever
  // ground, plateau, or second balcony occupies the exact same X/Z cells.
  function jumpFromBalcony(direction = null) {
    const player = deps?.player, net = currentCliffNetwork();
    const shelf = window.CliffRouteNetwork?.shelfAt?.(net, player?.onCliffBalcony);
    if (!shelf || player.climbing) return false;
    const raw = direction || deps.getMovementInput?.() || { x: shelf.normal.x, y: shelf.normal.z };
    const length = Math.hypot(raw.x, raw.y);
    const dir = length > 0.25 ? { x: raw.x / length, y: raw.y / length } : { x: shelf.normal.x, y: shelf.normal.z };
    const grid = deps.getActiveGrid();
    const takeoffX = player.x / deps.TILE, takeoffZ = player.y / deps.TILE; // Jump starts at the actual feet, not the authored balcony center.
    const takeoffY = balconyTopAt(shelf, takeoffX, takeoffZ); // A pressure plate can raise the feet above the shelf.
    let destination = null;
    for (const distance of [0.7, 1.2, 1.8, 2.5, 3.2]) {
      const wx = takeoffX + dir.x * distance, wz = takeoffZ + dir.y * distance;
      if (window.CliffRouteNetwork.shelfContains(shelf, wx, wz, 0.02)) continue; // Never drop through the ledge we're standing on.
      const tile = grid[Math.floor(wz)]?.[Math.floor(wx)];
      const validGround = !!tile && !tile.incline && !deps.isSolid(tile.type)
        && !window.MapBoundaryGuard?.isBoundaryTile?.(tile);
      const floor = validGround ? deps.tileSurfaceYInArea(tile, deps.getCurrentArea()) : -Infinity;
      // Sample raised supports independently of the ground tile. A balcony
      // can overhang an otherwise impassable cliff or another balcony.
      const lower = window.CliffRouteNetwork?.highestBelow?.(net, wx, wz, shelf.y, floor);
      if ((!Number.isFinite(floor) || floor >= shelf.y - 0.1) && !lower) continue;
      if (validGround && floor >= shelf.y - 0.1) continue; // Do not jump through a plateau roof.
      destination = { x: wx * deps.TILE, y: wz * deps.TILE,
        surfaceY: lower ? balconyTopAt(lower, wx, wz) : floor, balconyId: lower?.id || null };
      break;
    }
    if (!destination) return false; // Never leap into an ungrounded/unreachable void.
    player.onCliffBalcony = null;
    if (!startScriptedWorldClimb({
      endX: destination.x, endY: destination.y,
      startWorldY: takeoffY, endWorldY: destination.surfaceY,
      hopCount: 2, shortHops: true
    })) { player.onCliffBalcony = shelf.id; return false; }
    player.climbHopCount = 1;
    player._cliffLandingShelf = destination.balconyId;
    player._climbJumpDownAxis = dir;
    resetClimbTiming(player, { activeS: 0.42, pauseS: 0, bounce: 0.32 });
    player._climbFall = { dropWorld: Math.max(0, takeoffY - destination.surfaceY), deliberate: true, rolled: true, source: 'ledge jump', dirX: dir.x, dirY: dir.y };
    return true;
  }

  // A committed directional step off a wilderness balcony is real airborne
  // movement, not a scripted teleport. This deliberately leaves manual
  // jumpFromBalcony alone for its existing authored jump-down/roll action.
  function fallOffBalconyInAir(raw, outside, windFall = null) {
    const player = deps?.player;
    const shelf = window.CliffRouteNetwork?.shelfAt?.(currentCliffNetwork(), player?.onCliffBalcony);
    if (!player || !shelf || player.climbing || !window.PlayerJump?.beginFlight || !outside) return false;
    const length = Math.hypot(Number(raw?.x) || 0, Number(raw?.y) || 0);
    if (length <= 0.01) return false;
    const nx = raw.x / length, nz = raw.y / length; // Normalized movement aimed across the shelf lip.
    const takeoffY = balconyTopAt(shelf, player.x / deps.TILE, player.y / deps.TILE); // Sample the final standing point inside the lip.
    if (windFall) { // Wind may request a much longer stride than a manual step: sweep from the real feet to the departure point.
      const sx = player.x / deps.TILE, sz = player.y / deps.TILE;
      const count = Math.max(1, Math.ceil(Math.hypot(outside.x - sx, outside.z - sz) / .08));
      for (let i = 1; i <= count; i++) {
        const t = i / count;
        if (window.PlayerJump.canOccupyAir?.(sx + (outside.x - sx) * t, sz + (outside.z - sz) * t, takeoffY) === false) return false;
      }
    }
    let launchX = outside.x, launchZ = outside.z; // Actual physical edge is slightly beyond the walkability inset.
    for (let probe = 0; probe < 8; probe++) {
      if (window.PlayerJump?.canOccupyAir?.(launchX, launchZ, takeoffY) === false) return false;
      if (!window.CliffRouteNetwork?.shelfContains?.(shelf, launchX, launchZ, 0.02)) break;
      launchX += nx * 0.04; launchZ += nz * 0.04; // Short collision-checked sweep across the final lip; no teleport to the landing tile.
    }
    if (window.CliffRouteNetwork?.shelfContains?.(shelf, launchX, launchZ, 0.02) ||
        window.PlayerJump?.canOccupyAir?.(launchX, launchZ, takeoffY) === false) return false;
    const balconyId = player.onCliffBalcony; // Used only to restore the original support if flight creation fails.
    player.onCliffBalcony = null;
    const flight = window.PlayerJump.beginFlight({
      x: launchX, y: takeoffY, z: launchZ,
      vx: nx * 0.6, vy: 0, vz: nz * 0.6,
      safeX: player.x / deps.TILE, safeZ: player.y / deps.TILE,
    }, { source: windFall ? 'windblown balcony fall' : 'cliff balcony fall', deliberate: !windFall, windFall });
    if (!flight) { player.onCliffBalcony = balconyId; return false; }
    window.FallSystem?.clearEdgeIntent?.(player);
    player._edgeToe = 0;
    return true;
  }

  function updateBalcony(dt) {
    const player = deps?.player, net = currentCliffNetwork();
    if (!player?.onCliffBalcony) return false;
    const shelf = window.CliffRouteNetwork?.shelfAt?.(net, player.onCliffBalcony);
    if (!shelf) { player.onCliffBalcony = null; return false; }
    const step = player._cliffSideStep;
    if (step) { // Dodge sidestep along the ledge: stops at the lip, never steps off.
      const advance = Math.min(step.dur - step.t, Math.max(0, dt));
      step.t += advance;
      const dist = step.tiles * advance / step.dur;
      const x = player.x / deps.TILE + step.dx * dist, z = player.y / deps.TILE + step.dz * dist;
      const ok = window.CliffElevatedSurfaces?.canStandOn
        ? window.CliffElevatedSurfaces.canStandOn(net, shelf.id, x, z, -0.12)
        : window.CliffRouteNetwork.shelfContains(shelf, x, z, -0.12);
      if (ok) { player.x = x * deps.TILE; player.y = z * deps.TILE; }
      if (step.t >= step.dur || !ok) player._cliffSideStep = null;
      player.vx = 0; player.vy = 0;
      return true;
    }
    const raw = deps.getMovementInput?.() || { x: 0, y: 0 };
    const length = Math.hypot(raw.x, raw.y);
    const reference = 2.1 * Math.max(0, dt); // Native balcony walk budget, in tiles.
    const intentX = length > .22 ? raw.x / length * Math.min(1, length) * reference : 0;
    const intentZ = length > .22 ? raw.y / length * Math.min(1, length) * reference : 0;
    const rs = window.ResourceSystem;
    const motion = rs?.hasWindblown?.(player) ? rs.composeMovement?.(player, intentX, intentZ, { mode: 'walk', scalarApplied: true, reference, dt, voluntary: length > .22, airborne: false }) : null;
    const dx = motion?.x ?? intentX, dz = motion?.y ?? intentZ;
    const distance = Math.hypot(dx, dz); // Travel in tiles for both the destination and the blocker sweep.
    if (distance > 1e-6) {
      const x = player.x / deps.TILE + dx;
      const z = player.y / deps.TILE + dz;
      const supported = window.CliffElevatedSurfaces?.canStandOn
        ? window.CliffElevatedSurfaces.canStandOn(net, shelf.id, x, z, -0.12)
        : window.CliffRouteNetwork.shelfContains(shelf, x, z, -0.12);
      const DS=window.DynamicSurfaces; // Shared generic world blocker registry; used by authored cliff doors without introducing a second pathing system.
      const fromX=player.x/deps.TILE,fromZ=player.y/deps.TILE;
      const probes=Math.max(1,Math.min(6,Math.ceil(distance/.12))); // Sweep across the thin raised slab on mobile frames, not only at the destination endpoint.
      let blocked=false;
      for(let step=1;step<=probes;step++){
        const fraction=step/probes;
        const sampleX=fromX+(x-fromX)*fraction,sampleZ=fromZ+(z-fromZ)*fraction;
        if(DS?.blockerAt?.(sampleX,sampleZ,{
          scope:'puzzle-cave-cliff-door:'+deps.getCurrentArea(),worldY:shelf.y,
          actorHeight:1.55,radius:.09,
        })){blocked=true;break;}
      }
      if(supported&&!blocked) {
        player.x = x * deps.TILE; player.y = z * deps.TILE;
        if (motion?.wind) rs.commitMovement?.(player, motion, 1);
      } else if(!blocked && motion?.wind && motion.windStrength > 0 && dx * motion.windX + dz * motion.windY > 1e-6) {
        // Involuntary downwind movement skips the deliberate hold at the lip.
        // Never use a scripted fallback if physical collision prevents release.
        const fell = fallOffBalconyInAir({ x: dx, y: dz }, { x, z }, motion);
        rs.commitMovement?.(player, motion, fell ? Math.min(1, Math.hypot(player.x / deps.TILE - fromX, player.y / deps.TILE - fromZ) / distance) : 0);
        if (fell) return true; // Do not run any old shelf logic after physical flight owns the actor.
      } else if(!blocked) {
        // A locked gate stops movement. At a genuine ledge edge the player
        // stops at the lip and must hold outward briefly to step off, so
        // brushing the edge never drops you (FallSystem.edgeIntent).
        const FS = window.FallSystem;
        if (!FS) { if (!fallOffBalconyInAir(raw, { x, z })) jumpFromBalcony(raw); }
        else {
          const intent = FS.edgeIntent(player, dt, true);
          player._edgeToe = intent.progress;
          if (intent.state === 'commit') {
            player._edgeToe = 0;
            if (!fallOffBalconyInAir(raw, { x, z })) jumpFromBalcony(raw);
          }
        }
      }
      if (motion?.wind && blocked) rs.commitMovement?.(player, motion, 0);
      if (supported && !blocked) { window.FallSystem?.clearEdgeIntent?.(player); player._edgeToe = 0; }
    } else if (player._edgeCommitS) { window.FallSystem?.edgeIntent?.(player, dt, false); player._edgeToe = 0; }
    player.vx = 0; player.vy = 0;
    return true;
  }

  // Dodge is a deliberate release while attached to a cliff, not an
  // invulnerable sidestep. Keep the existing short dodge on a balcony, since
  // standing on a ledge is no longer climbing.
  function cliffDodge() {
    const player = deps?.player;
    if (!player) return false;
    if (window.ClimbSurfaces?.release?.({ fall: true })) return true; // Dodge releases authored wall grips into physical free fall, never an evasive roll.
    if (player.climbing) {
      if (player._cliffRouteSession) return fallFromClimb(player, 'released');
      if (player._climbCancelable && !player._climbDropped) dropFromClimb(player);
      return true; // Even an already-descending climb must not start a combat dodge.
    }
    if (player._cliffSideStep) return false;
    if (deps?.getCurrentArea?.() === 'map_i_dev_random_ruin' && !player.dodging) {
      const move = deps.getMovementInput?.() || { x: 0, y: 0 }; // Used to reserve authored dungeon climbing for a forward Dodge, not Jump.
      const length = Math.hypot(Number(move.x) || 0, Number(move.y) || 0); // Used to distinguish forward climbing intent from sideways/backward evasive rolls.
      const forward = length < 0.08 || ((Number(move.x) || 0) * Math.cos(player.angle) + (Number(move.y) || 0) * Math.sin(player.angle)) / length > 0.35;
      if (forward && window.GameplayInputRouter?.isInCombat?.() !== true) {
        const world = getWorldClimbTarget(); // Used only on a deliberate dungeon Dodge, preserving ledge/wall climbing without hijacking a jump.
        if (world?.start?.()) return true;
      }
    }
    const net = currentCliffNetwork();
    const shelf = player.onCliffBalcony ? window.CliffRouteNetwork?.shelfAt?.(net, player.onCliffBalcony) : null;
    if (!shelf) return false;
    if (!deps.beginCliffDodgeEffects?.()) return true;
    const raw = deps.getMovementInput?.() || { x: 0, y: 0 };
    const tangent = shelf.tangent;
    const along = raw.x * tangent.x + raw.y * tangent.z;
    const sign = Math.abs(along) > 0.2 ? Math.sign(along) : (player._cliffDodgeSign = -(player._cliffDodgeSign || 1));
    player._cliffSideStep = { t: 0, dur: 0.22, dx: tangent.x * sign, dz: tangent.z * sign, tiles: 1.1 };
    return true;
  }

  // Jump/Climb: the one deliberate vertical action. Up a cliff it hops to the next
  // hold, on a ledge it steps off toward the input, otherwise it grabs whatever
  // climbable is in front (cliff, branch, authored ledge).
  function jumpAction() {
    const player = deps?.player;
    if (!player) return false;
    const rideState = deps.getMountRideState?.() || window.Mounts?.rideState || 'none'; // Mounted input bypasses all cliff scans and scripted crossings.
    if (rideState === 'mounted') return window.Mounts?.rideEntity?._mountHop ? true : !!window.Mounts?.jumpMount?.();
    if (rideState !== 'none') return false;
    const session = player._cliffRouteSession;
    if (session && player.climbing) {
      if (session.moving) return true;
      const n = session.route.normal;
      const next = window.CliffRouteNetwork?.nextHop?.(session.route, session.nodeIndex, { x: -n.x, z: -n.z });
      if (next) beginRouteHop(player, session, next);
      return true;
    }
    if (player._freeJump) return window.PlayerJump?.start?.() || false;
    if (player.climbing) return false;
    if (player.onCliffBalcony) return jumpFromBalcony();
    const climb = getClimbTarget();
    if (climb) return startClimb(climb);
    if (deps?.getCurrentArea?.() === 'map_i_dev_random_ruin') return window.PlayerJump?.start?.() || false; // A dungeon Jump always starts physical jumping; nearby climbable world objects are handled by forward Dodge instead.
    const world = getWorldClimbTarget();
    if (world) { world.start(); return true; }
    return window.PlayerJump?.start?.() || false; // Empty ground still has a valid Jump action.
  }

  window.ClimbSystem = {
    cliffDodge, jumpAction, tryAirGrab, knockProneOffClimb,
    updateBalcony, jumpFromBalcony, fallFromClimb, acceptBalconyLanding,
    init,
    getClimbTarget,
    getAimedNest,
    startClimb,
    registerWorldClimbProvider, getWorldClimbTarget, registerRouteProvider,
    startScriptedWorldClimb, // Reuses the cliff-climb hop lerp for authored non-grid climbs such as Random Test Ruin stone ladders.
    updateClimb,
    getCrawlState: () => {
      const player = deps?.player, session = player?._cliffRouteSession; // Renderer reads, never mutates, the traversal graph state.
      return player?.climbing && session?.area === deps?.getCurrentArea()
        ? { player, route: session.route, moving: session.moving, phase: session.phase, progress: session.progress, tileSize: deps.TILE }
        : null;
    },
    updateBranchMovement,
    constrainEntityToBranch,
    resolveBranchKnockback,
    resetAreaBranches,
    registerBranch,
    removeBranchesInBounds,
    branchOwnedByBounds,
    cancelBranchClimb,
    debugBranchesFor: (mapId) => (branchesByArea.get(mapId) || []).slice(),
    // Ground height at a world point, in the same THREE-unit convention as
    // branch.baseWorldY/tipWorldY — used by wildlife-cloud-forest-
    // behavior.js to tell how far a given branch actually sits above its
    // own local terrain (each tree's single climbable branch attaches at
    // a fixed ~42% up ITS OWN trunk, so a short-generated tree's branch
    // can end up barely above the ground despite being architecturally
    // "a branch").
    groundYAt: (wx, wy) => deps?.worldSurfaceY?.(wx, wy) ?? 0,
    get debug() {
      return {
        playerClimbing: !!deps?.player?.climbing,
        playerOnBranch: !!deps?.player?.onBranch,
        handholdRoute: deps?.player?._cliffRouteSession?.route.id ?? null,
        handholdNode: deps?.player?._cliffRouteSession?.nodeIndex ?? null,
        balcony: deps?.player?.onCliffBalcony ?? null,
        mountRideState: deps?.getMountRideState?.() || 'none',
        ...climbSafetyDebug,
        freeJump: window.PlayerJump?.debug || null, // Developer/mobile debug for physical foot height and obstacle checks.
      };
    },
  };
})();


// Branch safety/defense extension. Kept beside the original climb module so the
// old wall-climb animation remains authoritative while branch-specific state
// can be repaired without another interaction or collider implementation.
(() => {
  'use strict';
  const system = window.ClimbSystem;
  if (!system) return;
  let deps = null;
  const originalInit = system.init;
  const originalRegister = system.registerBranch;
  const originalGetClimbTarget = system.getClimbTarget;
  const originalGetAimedNest = system.getAimedNest;
  const originalResolveKnockback = system.resolveBranchKnockback;
  const originalRemoveBranchesInBounds = system.removeBranchesInBounds;
  const originalResetAreaBranches = system.resetAreaBranches;
  const fallenNests = new Set();
  const branchList = area => system.debugBranchesFor?.(area) || [];
  const currentArea = () => deps?.getCurrentArea?.() || null;
  const clamp01 = value => Math.max(0, Math.min(1, Number(value) || 0));
  const groundY = (x, y) => Number(deps?.worldSurfaceY?.(x, y)) || 0;
  const branchNest = branch => branch?.nest || null;

  system.init = injected => {
    deps = injected;
    originalInit?.(injected);
  };

  // Wilderness chunk streaming tears down and rebuilds a chunk's branches
  // (removeBranchesInBounds -> registerBranch) any time its underlying grid
  // tiles change nearby — most visibly, a bandit camp clearing/restoring the
  // shrub tiles it sits on (see bandit-camps.js's _syncBanditFlora), which
  // triggers a rebuild of every currently-loaded chunk, not just the camp's
  // own. Regenerating the SAME tile is normally deterministic (same seed,
  // same shape), but an entity mid-climb holds a direct reference to the
  // OLD branch object, not a live lookup — if that reference ever does end
  // up describing a different shape (or the old object simply never gets
  // replaced because the tile no longer regrows a tree there at all), the
  // entity is left standing on stale, invisible geometry that doesn't match
  // whatever's actually rendered. pendingReattach bridges exactly that
  // removal-then-rebuild window: seatBranchAt below re-anchors anyone
  // riding a doomed branch onto its freshly rebuilt replacement (same
  // col/row) the moment registerBranch supplies one, or gently drops them
  // if the tile never regrows one at all.
  const pendingReattach = new Map(); // mapId -> Map("col,row" -> [{ entity, t }])
  function reattachKey(branch) { return branch.col + ',' + branch.row; }
  function seatBranchAt(entity, branch, t) {
    const clamped = clamp01(t);
    window.PerchSupport?.forget?.(entity); // Chunk reattachment must never retain the previous perch identity.
    entity.onBranch = branch;
    entity.branchT = clamped;
    entity.x = branch.baseX + (branch.tipX - branch.baseX) * clamped;
    entity.y = branch.baseY + (branch.tipY - branch.baseY) * clamped;
    entity.branchSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * clamped;
  }

  function branchRequestKind(entity, branch) {
    if (entity._climbTargetBranch === branch) return 'climb';
    if (entity._branchDefense?.branch === branch) return 'defense';
    if (entity.onBranch === branch || entity.onBranch?.nativeBranch === branch) return 'perched';
    return null;
  }

  function reattachBranchRequest(request, branch) {
    const entity = request.entity; // The entity may have jumped or changed targets before a chunk finished rebuilding.
    if (branchRequestKind(entity, request.branch) !== request.kind) return;
    if (request.kind === 'climb') {
      entity._climbTargetBranch = branch;
      entity.climbEndX = branch.baseX;
      entity.climbEndY = branch.baseY;
      entity.climbSurfaceEndY = branch.baseWorldY;
    } else if (request.kind === 'defense') {
      const state = entity._branchDefense;
      state.branch = branch;
      state.endX = branch.baseX + (branch.tipX - branch.baseX) * state.targetT;
      state.endY = branch.baseY + (branch.tipY - branch.baseY) * state.targetT;
      state.endSurfaceY = branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * state.targetT;
    } else seatBranchAt(entity, branch, request.t);
  }

  system.registerBranch = (area, branch) => {
    if (branch) {
      branch.id = branch.id || String(area) + ':' + String(branch.col) + ',' + String(branch.row);
      branch.felled = !!branch.felled;
      branch._streamRetired = false;
    }
    originalRegister?.(area, branch);
    if (!branch || branch.felled) return;
    const areaMap = pendingReattach.get(area);
    const waiting = areaMap?.get(reattachKey(branch));
    if (!waiting?.length) return;
    for (const request of waiting) reattachBranchRequest(request, branch);
    areaMap.delete(reattachKey(branch));
  };

  system.removeBranchesInBounds = (area, bounds) => {
    const doomed = bounds ? branchList(area).filter(branch => system.branchOwnedByBounds(branch, bounds)) : [];
    if (doomed.length) {
      const entities = [deps?.player, ...(deps?.hostileObjects || []), ...(deps?.companionObjects || [])].filter(Boolean);
      for (const branch of doomed) {
        for (const entity of entities) {
          const kind = branchRequestKind(entity, branch);
          if (!kind) continue; // Includes active climbs, defenders and wild animals using the global perch adapter.
          if (!pendingReattach.has(area)) pendingReattach.set(area, new Map());
          const key = reattachKey(branch);
          const areaMap = pendingReattach.get(area);
          const list = areaMap.get(key) || [];
          list.push({ entity, t: entity.branchT, branch, kind });
          areaMap.set(key, list);
        }
      }
      // The chunk rebuild that immediately follows this removal (unload
      // then load, synchronously within the same call) resolves every
      // request above via registerBranch. Anything still unresolved after
      // that — the tile genuinely stopped growing a tree — falls back to
      // the same graceful drop a felled tree already uses, rather than
      // leaving the entity parked on a branch that no longer exists.
      queueMicrotask(() => {
        const areaMap = pendingReattach.get(area);
        if (!areaMap?.size) return;
        for (const [key, list] of [...areaMap]) {
          for (const request of list) {
            // Still riding the exact same (now-removed) branch object means
            // registerBranch never supplied a replacement for this col/row —
            // the tile genuinely stopped growing a tree. Any other value
            // (a fresh branch, or null from an unrelated jump-down/knockback
            // in the meantime) means this request already resolved.
            if (branchRequestKind(request.entity, request.branch) !== request.kind) continue;
            if (request.kind === 'climb') system.cancelBranchClimb(request.entity, request.branch);
            else releaseBranchEntity(request.entity, request.branch, 'branch no longer present after area rebuild');
          }
          areaMap.delete(key);
        }
      });
    }
    return originalRemoveBranchesInBounds?.(area, bounds);
  };

  system.resetAreaBranches = area => {
    // Full scene rebuilds must invalidate the same active branch references as chunk unloads.
    system.removeBranchesInBounds(area, { colStart: -Infinity, rowStart: -Infinity, colEnd: Infinity, rowEnd: Infinity });
    originalResetAreaBranches?.(area);
  };

  system.getClimbTarget = () => {
    if ((deps?.getMountRideState?.() || window.Mounts?.rideState || 'none') !== 'none') return null;
    const player = deps?.player;
    if (player?.onBranch && !player.onBranch.felled) {
      const angle = Number(player.angle) || 0;
      // A branch drop is deliberately a direct context action. Hostile focus
      // must not make the player permanently trapped on the branch.
      return { type: 'branchJumpDown', mode: 'manual', dir: { x: Math.cos(angle), y: Math.sin(angle) } };
    }
    const target = originalGetClimbTarget?.();
    return target?.branch?.felled || target?.branch?._streamRetired ? null : target;
  };

  function nestBox(branch, nest) {
    const x = Number(nest.x || 0) / (deps?.TILE || 1);
    const z = Number(nest.y || 0) / (deps?.TILE || 1);
    const y = Number(nest.worldY) || groundY(nest.x, nest.y);
    const collider = nest.interactionCollider || {};
    const half = Math.max(0.1, Number(collider.halfWidth) || 0.55);
    const bottom = Number.isFinite(Number(collider.bottomOffset)) ? Number(collider.bottomOffset) : -0.15;
    const top = Number.isFinite(Number(collider.topOffset)) ? Number(collider.topOffset) : 0.65;
    const authored = new THREE.Box3(
      new THREE.Vector3(x - half, y + bottom, z - half),
      new THREE.Vector3(x + half, y + top, z + half),
    );
    if (nest.mesh?.isObject3D) {
      nest.mesh.updateWorldMatrix?.(true, true);
      const meshBox = new THREE.Box3().setFromObject(nest.mesh);
      if (!meshBox.isEmpty()) return meshBox.expandByScalar(0.12).union(authored);
    }
    return authored;
  }

  function rayFocusedNest(branch, nest) {
    const ray = deps?.getPlayerInteractionRay?.() || deps?.getPlayerAimRay?.();
    if (!ray || !(window.InteractionTargeting || window.RangedWeapons)?.focusCandidates) return null;
    const focus = (window.InteractionTargeting || window.RangedWeapons).focusCandidates([{
      type: 'nest', id: nest.id, data: nest, box: nestBox(branch, nest),
    }], 24);
    if (!focus?.candidate?.data) return null;
    const hostile = (window.InteractionTargeting || window.RangedWeapons).focusedHostile?.(24);
    if (hostile && hostile.distanceWorld <= focus.distanceWorld + 0.05) return null;
    window.DebugHitboxes?.noteInteractionFocus?.(focus);
    return focus.candidate.data;
  }

  system.getAimedNest = () => {
    const player = deps?.player;
    const onBranch = player?.onBranch;
    if (onBranch && !onBranch.felled && onBranch.nest && onBranch.nest.remaining > 0) {
      return rayFocusedNest(onBranch, onBranch.nest);
    }
    const area = currentArea();
    const tile = deps?.TILE || 1;
    const candidates = [];
    for (const branch of branchList(area)) {
      const nest = branchNest(branch);
      if (!nest || !nest.fallen || nest.remaining <= 0 || nest.areaId !== area) continue;
      if (Math.hypot((player?.x || 0) - nest.x, (player?.y || 0) - nest.y) > tile * 2.8) continue;
      candidates.push({ type: 'nest', id: nest.id, data: nest, box: nestBox(branch, nest) });
    }
    if (!candidates.length) return null;
    const ray = deps?.getPlayerInteractionRay?.() || deps?.getPlayerAimRay?.();
    if (!ray || !(window.InteractionTargeting || window.RangedWeapons)?.focusCandidates) return null;
    const focus = (window.InteractionTargeting || window.RangedWeapons).focusCandidates(candidates, 24);
    if (!focus?.candidate?.data) return null;
    const hostile = (window.InteractionTargeting || window.RangedWeapons).focusedHostile?.(24);
    if (hostile && hostile.distanceWorld <= focus.distanceWorld + 0.05) return null;
    window.DebugHitboxes?.noteInteractionFocus?.(focus);
    return focus.candidate.data;
  };

  function releaseBranchEntity(entity, branch, reason) {
    const defense = entity?._branchDefense?.branch === branch ? entity._branchDefense : null;
    const onBranch = entity?.onBranch === branch || entity?.onBranch?.nativeBranch === branch;
    if (!entity || (!onBranch && !defense)) return null; // Chopped trees must also eject native-branch-backed point/line perch occupants.
    const t = onBranch ? clamp01(entity.branchT) : clamp01(defense?.targetT ?? defense?.t ?? 0);
    const x = onBranch ? branch.baseX + (branch.tipX - branch.baseX) * t : Number(entity.x) || branch.baseX;
    const y = onBranch ? branch.baseY + (branch.tipY - branch.baseY) * t : Number(entity.y) || branch.baseY;
    entity.onBranch = null;
    window.PerchSupport?.forget?.(entity); // Felled-tree and streamed-branch fallback already owns this fall's damage.
    entity.branchT = 0;
    entity.branchSurfaceY = 0;
    entity.climbing = false;
    entity._branchDefense = null;
    entity.x = x;
    entity.y = y;
    const health = Number(entity.health);
    const impact = Math.min(4, Math.max(0, (Number.isFinite(health) ? health : 1) - 1));
    if (impact > 0) window.ResourceSystem?.applyDamage?.(entity, impact, { tag: 'blunt', source: reason });
    window.ResourceSystem?.spendFooting?.(entity, 47.5, reason);
    if (entity === deps?.player) entity._nestTakeActive = false;
    return { entity, x, y, impactHealth: impact, footing: 47.5 };
  }

  system.collapseTree = (area, col, row) => {
    const branch = branchList(area).find(item => Number(item.col) === Number(col) && Number(item.row) === Number(row));
    if (!branch) return { branch: null, nest: null, falls: [] };
    branch.felled = true;
    window.PerchSupport?.unregister?.(area, window.PerchSupport.fromBranch(branch).id); // Chopped Shadewood can never be selected as a fresh perch.
    // Chopping a Soursap tree releases its fruit safely onto adjacent ground.
    // A projectile hit instead uses Burden's ballistic fall + sticky impact.
    window.Shattercasks?.releaseFruitFromTree?.(area, col, row);
    const falls = [];
    const entities = [];
    if (deps?.player) entities.push(deps.player);
    for (const collection of [deps?.hostileObjects, deps?.companionObjects]) {
      if (!collection) continue;
      for (const entity of collection) if (entity && !entities.includes(entity)) entities.push(entity);
    }
    for (const entity of entities) {
      if (system.cancelBranchClimb(entity, branch)) continue;
      const fall = releaseBranchEntity(entity, branch, 'tree fell beneath branch');
      if (fall) falls.push(fall);
    }
    const nest = branch.nest;
    if (nest && nest.remaining > 0) {
      const start = Number(nest.worldY) || groundY(nest.x, nest.y);
      nest.fallen = true;
      nest.falling = true;
      nest.fallT = 0;
      nest.fallStartY = start;
      nest.fallEndY = groundY(nest.x, nest.y);
      nest.worldY = start;
      fallenNests.add(nest);
    }
    window.__farmLog?.('[wildlife] tree fell at ' + area + ':' + col + ',' + row + '; released ' + falls.length + ' branch occupant(s)', 'wildlife');
    return { branch, nest, falls };
  };

  system.updateFallenNests = dt => {
    const step = Math.max(0, Math.min(0.25, Number(dt) || 0));
    for (const nest of fallenNests) {
      if (!nest.falling) continue;
      nest.fallT = Math.min(1, (nest.fallT || 0) + step / 0.65);
      const eased = 1 - Math.pow(1 - nest.fallT, 2);
      nest.worldY = nest.fallStartY + (nest.fallEndY - nest.fallStartY) * eased;
      if (nest.mesh?.isObject3D) nest.mesh.position.y = nest.worldY;
      if (nest.fallT >= 1) {
        nest.falling = false;
        nest.worldY = nest.fallEndY;
      }
    }
  };

  function isDrenkirra(entity) {
    const key = String(entity?.creatureKey || entity?.def?.id || entity?.def?.key || '').toLowerCase();
    return key.includes('drenkirra');
  }

  system.updateBranchDefender = (entity, dt, targetPlayer) => {
    if (!deps || !entity || entity.health <= 0 || entity.areaId !== currentArea()) return false;
    if (entity.onBranch && !entity._branchDefense) {
      // A finished branch-defend climb never had its own way back down —
      // once wildlife-territorial.js escalates this creature past its
      // warning-stage hiss into a real 'fight' (see beginFight, and the
      // nest-wide alert broadcast that can put a creature into 'fight'
      // without it ever having climbed here itself), it needs genuine
      // ground pursuit: game.js's normal chase movement (updateHostiles)
      // fights constrainEntityToBranch's every-frame branch-line clamp
      // forever otherwise, silently freezing the creature in place near
      // its nest tree — state churns as 'chase' but it never actually
      // moves, reads as stuck/unresponsive, and the eventual first real
      // position sync reads as a sudden teleport.
      if (entity._territorialBehavior?.phase === 'fight') {
        entity.onBranch = null; entity.branchT = 0; entity.branchSurfaceY = 0;
        window.PerchSupport?.forget?.(entity); // Ground pursuit intentionally abandons elevated branch support.
      }
      return false;
    }
    if (entity._branchDefense) {
      const state = entity._branchDefense;
      state.t = Math.min(1, state.t + Math.max(0, Number(dt) || 0) / 0.78);
      const eased = 1 - Math.pow(1 - state.t, 2);
      entity.x = state.startX + (state.endX - state.startX) * eased;
      entity.y = state.startY + (state.endY - state.startY) * eased;
      entity.branchSurfaceY = state.startSurfaceY + (state.endSurfaceY - state.startSurfaceY) * eased;
      entity.facing = Math.atan2(state.endY - entity.y, state.endX - entity.x);
      if (state.t >= 1) {
        entity.onBranch = state.branch;
        entity.branchT = state.targetT;
        entity.x = state.endX;
        entity.y = state.endY;
        entity.branchSurfaceY = state.endSurfaceY;
        entity._branchDefense = null;
        entity.state = 'chase';
      }
      return true;
    }
    if (!isDrenkirra(entity)) return false;
    const nestKey = entity.nestTreeKey;
    if (!nestKey) return false;
    // A creature already in real 'fight' combat (as opposed to still just
    // warning) needs to keep chasing on the ground — never start (or
    // restart) a branch-defend climb out from under that, or it re-freezes
    // the same way the release above exists to prevent.
    if (entity._territorialBehavior?.phase === 'fight') return false;
    const branch = branchList(currentArea()).find(item => !item.felled && item.nest?.id === nestKey);
    const nest = branch?.nest;
    const player = targetPlayer || deps.player;
    if (!branch || !nest || nest.remaining <= 0 || !player || player.health <= 0) return false;
    if (Math.hypot(entity.x - nest.x, entity.y - nest.y) > (deps.TILE || 1) * 4.5) return false;
    if (Math.hypot(player.x - nest.x, player.y - nest.y) > (deps.TILE || 1) * 3.0) return false;
    const targetT = 0.42;
    const endX = branch.baseX + (branch.tipX - branch.baseX) * targetT;
    const endY = branch.baseY + (branch.tipY - branch.baseY) * targetT;
    entity._branchDefense = {
      branch, targetT, t: 0,
      startX: entity.x, startY: entity.y,
      endX, endY,
      startSurfaceY: groundY(entity.x, entity.y),
      endSurfaceY: branch.baseWorldY + (branch.tipWorldY - branch.baseWorldY) * targetT,
    };
    entity.targetPlayer = player;
    entity.state = 'branch-defend';
    window.__farmLog?.('[wildlife] ' + (entity.creatureKey || 'drenkirra') + ' climbing to defend nest ' + nestKey, 'wildlife');
    return true;
  };

  system.resolveBranchKnockback = (...args) => {
    const entity = args[0];
    const result = originalResolveKnockback?.(...args);
    if (result?.fell && entity) {
      entity.branchSurfaceY = 0;
      entity.climbing = false;
      entity._branchDefense = null;
      if (entity === deps?.player) entity._nestTakeActive = false;
    }
    return result;
  };
})();
