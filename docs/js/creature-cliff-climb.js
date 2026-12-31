(() => {
  'use strict';

  // Attackers follow the player up (and down) cliffs. A chasing hostile that
  // reaches the foot of a plateau wall while its target stands on a
  // different elevation tier scales it with the same staggered hop crossing
  // the player's own cliff climb uses (js/climb-system.js) — a scripted lerp
  // from the wall's foot to the landing tile beyond it, with its height
  // carried in c._cliffClimb.surfaceY (read by game.js's updateCreatureMesh,
  // exactly like a mount's _climbLeap).
  //
  // A creature mid-climb is exposed: any projectile hit (game.js's
  // damageCreature calls knockOff for every ranged hit) peels it off the
  // face, and it drops back to where it started and lands hard (a Footing
  // hit plus a little Health, matching a branch fall). It may try again
  // after a short cooldown.
  //
  // Wired from game.js: init(deps) once, update(c, dt, target) at the top
  // of the hostile AI loop (returns true while the climb owns the creature
  // this frame), knockOff(c) from damageCreature.
  let deps = null;
  function init(injected) { deps = injected; }

  const HOP_ACTIVE_S = 0.34;
  const HOP_PAUSE_S = 0.22;
  const ENTRY_PATH_RETRY_MS = 1200; // Delay before wildlife repeats a failed search for the same climb entry.
  const ENTRY_PATH_MAX_RETRY_MS = 4800; // Repeated failures double the delay up to this; an unreachable entry floods the whole search box each time.
  const HOP_BOUNCE_UNITS = 0.35;
  const DESCEND_ACTIVE_S = 0.42; // Going down is one leap, like the player's jump-down.
  const FOLLOW_DROP_NEAR_TILES = 5; // Only mirror a nearby owner's descent, not a distant cliff shortcut.
  const FOLLOW_DROP_LANDING_TILES = 3.5; // The landing must be on the owner's reachable lower shelf.
  const ESCAPE_STATES = new Set(['herd-panic', 'fleeing-low-health', 'flee', 'fleeing']); // Shared panic/retreat states allowed to leap down without a lower target.
  const FALL_S = 0.38;
  const MAX_WALL_TILES = 4;
  const TRIGGER_PROBE_TILES = 0.6; // How close to the wall's foot the creature must be.
  const MAX_TARGET_DIST_TILES = 14;
  const RETRY_COOLDOWN_S = 2.5;
  const FALL_FOOTING = 47.5;
  const FALL_HEALTH_MAX = 3;

  const debug = { started: 0, completed: 0, knockedOff: 0, intentionalDrops: 0, lastEvent: null };

  const nowMs = () => (typeof performance !== 'undefined' && performance.now ? performance.now() : Date.now());
  function grid() { return deps?.getActiveGrid?.() || null; }
  function tileAtPx(g, x, y) { return g?.[Math.floor(y / deps.TILE)]?.[Math.floor(x / deps.TILE)] || null; }
  function isBoundary(tile) { return !!window.MapBoundaryGuard?.isBoundaryTile?.(tile); }

  // Elevation tier the target is on — or about to be on, mid-climb.
  function targetTier(g, target) {
    if (!target || target.onBranch) return null;
    if (target.climbing && Number.isFinite(target.climbEndX)) return tileAtPx(g, target.climbEndX, target.climbEndY)?.elevTier || 0;
    const t = tileAtPx(g, target.x, target.y);
    return t && !t.incline ? (t.elevTier || 0) : null;
  }

  // Same cardinal wall scan as ClimbSystem's getWallClimbTarget, from a
  // creature's tile: one or more incline tiles, then a walkable landing at a
  // different tier. Boundary escarpments are never climbable.
  function scanWall(g, startCol, startRow, dir) {
    const cols = deps.getActiveCols(), rows = deps.getActiveRows();
    const minCol = window.GridTileAccessors?.getActiveMinCol?.() ?? 0; // Western farm sections use signed tile columns.
    const startTile = g[startRow]?.[startCol];
    if (!startTile || startTile.incline || isBoundary(startTile)) return null;
    const startTier = startTile.elevTier || 0;
    let col = startCol, row = startRow, wallTiles = 0;
    for (let step = 0; step < MAX_WALL_TILES; step++) {
      col += dir.x; row += dir.y;
      if (col < minCol || row < 0 || col >= cols || row >= rows) return null;
      const t = g[row]?.[col];
      if (!t || isBoundary(t)) return null;
      if (!t.incline) {
        if (!wallTiles || deps.isSolid(t.type) || (t.elevTier || 0) === startTier) return null;
        return { dir, landCol: col, landRow: row, startTier, landTier: t.elevTier || 0, wallTiles, startTile, landTile: t };
      }
      wallTiles++;
    }
    return null;
  }

  function findClimbToward(c, target) {
    // Legacy probing is retained for authored non-route cliffs only; the
    // exterior route network takes priority in update/navigate below.
    const g = grid();
    if (!g) return null;
    const goalTier = targetTier(g, target);
    if (goalTier === null) return null;
    const startCol = Math.floor(c.x / deps.TILE), startRow = Math.floor(c.y / deps.TILE);
    const here = g[startRow]?.[startCol];
    if (!here || here.incline) return null;
    const hereTier = here.elevTier || 0;
    if (hereTier === goalTier) return null;
    const dx = target.x - c.x, dy = target.y - c.y;
    const dirs = Math.abs(dx) >= Math.abs(dy)
      ? [{ x: Math.sign(dx) || 1, y: 0 }, { x: 0, y: Math.sign(dy) || 1 }]
      : [{ x: 0, y: Math.sign(dy) || 1 }, { x: Math.sign(dx) || 1, y: 0 }];
    for (const dir of dirs) {
      // Only once the creature is actually at the wall's foot.
      const probe = tileAtPx(g, c.x + dir.x * deps.TILE * TRIGGER_PROBE_TILES, c.y + dir.y * deps.TILE * TRIGGER_PROBE_TILES);
      if (!probe?.incline) continue;
      const wall = scanWall(g, startCol, startRow, dir);
      if (!wall) continue;
      // The landing must bring it closer to its target's tier.
      if (Math.abs(wall.landTier - goalTier) >= Math.abs(hereTier - goalTier)) continue;
      return wall;
    }
    return null;
  }

  function beginClimb(c, wall, intentionalDrop = false) {
    const area = deps.getCurrentArea();
    const descending = wall.landTier < wall.startTier;
    const surfaceStartY = deps.tileSurfaceYInArea(wall.startTile, area);
    const surfaceEndY = deps.tileSurfaceYInArea(wall.landTile, area);
    const hops = descending ? 1 : Math.max(2, wall.wallTiles + 1);
    // Legacy authored-wall hops must not bypass the wall budget: each hop
    // is one budget leg, so a face whose per-hop rise exceeds the budget
    // needs a real route (handholds) instead of an unrestricted hop chain.
    if (!descending && surfaceEndY - surfaceStartY > WALL_BUDGET * hops + 1e-9) return false;
    c._cliffClimb = {
      phase: 'climb',
      t: 0,
      hops,
      activeS: descending ? DESCEND_ACTIVE_S : HOP_ACTIVE_S,
      pauseS: descending ? 0 : HOP_PAUSE_S,
      startX: c.x, startY: c.y,
      endX: (wall.landCol + 0.5) * deps.TILE, endY: (wall.landRow + 0.5) * deps.TILE,
      surfaceStartY, surfaceEndY, surfaceY: surfaceStartY,
      originX: c.x, originY: c.y, originSurfaceY: surfaceStartY,
      descending,
      intentionalDrop, // Landing applies the shared deliberate-fall rules only for a chosen shortcut.
    };
    c.vx = 0; c.vy = 0;
    c.facing = Math.atan2(wall.dir.y, wall.dir.x);
    // Never overwrite flee, herd panic, return or companion states just to animate a jump.
    debug.started++;
    if (intentionalDrop) debug.intentionalDrops++;
    debug.lastEvent = `${c.id || c.creatureKey} ${descending ? 'leaping down' : 'climbing'} toward tier ${wall.landTier}`;
    window.__farmLog?.(`[climb] ${c.creatureKey || 'hostile'} ${descending ? 'leaps down' : 'climbs'} a cliff after its target`, 'wildlife');
    return true;
  }

  function advance(c, dt) {
    const climb = c._cliffClimb;
    if (climb.obstacleHop && climb.phase === 'climb') { advanceObstacleHop(c, dt); return; }
    if (climb.phase === 'fall') {
      climb.t = Math.min(1, climb.t + dt / FALL_S);
      const eased = climb.t * climb.t; // Accelerates into the ground.
      c.x = climb.startX + (climb.endX - climb.startX) * Math.min(1, climb.t * 1.6);
      c.y = climb.startY + (climb.endY - climb.startY) * Math.min(1, climb.t * 1.6);
      climb.surfaceY = climb.surfaceStartY + (climb.surfaceEndY - climb.surfaceStartY) * eased;
      if (climb.t >= 1) land(c, true);
      return;
    }
    const cycle = climb.activeS + climb.pauseS;
    const total = climb.hops * cycle;
    climb.t = Math.min(total, climb.t + dt);
    const hop = Math.min(climb.hops - 1, Math.floor(climb.t / cycle));
    const within = climb.t - hop * cycle;
    const active = within < climb.activeS;
    const localT = active ? Math.max(0, Math.min(1, within / climb.activeS)) : 1;
    const eased = 1 - Math.pow(1 - localT, 2);
    const overall = Math.max(0, Math.min(1, (hop + eased) / climb.hops));
    c.x = climb.startX + (climb.endX - climb.startX) * overall;
    c.y = climb.startY + (climb.endY - climb.startY) * overall;
    climb.surfaceY = climb.surfaceStartY + (climb.surfaceEndY - climb.surfaceStartY) * overall
      + (active ? Math.sin(localT * Math.PI) * HOP_BOUNCE_UNITS : 0);
    c.facing = Math.atan2(climb.endY - climb.startY, climb.endX - climb.startX);
    if (climb.t >= total) land(c, false);
  }

  function land(c, fell) {
    const climb = c._cliffClimb;
    // Last-resort finite guard: a malformed record must never write
    // undefined/NaN into the actor's position.
    c.x = Number.isFinite(climb.endX) ? climb.endX : c.x;
    c.y = Number.isFinite(climb.endY) ? climb.endY : c.y;
    c._cliffClimb = null;
    c.vx = 0; c.vy = 0;
    c.knockbackT = 0; c.knockbackVX = 0; c.knockbackVY = 0;
    window.KnockbackCollisionImpact?.cancel?.(c);
    if (fell) {
      const dropWorld = Math.max(0, (Number(climb.surfaceStartY) || 0) - (Number(climb.surfaceEndY) || 0));
      if (climb.noImpact) { c._cliffClimbCooldownT = RETRY_COOLDOWN_S; return; } // Corpse/captured falls land without charging impact.
      const resolved = c.prone ? window.HobunjiCliffFallImpact?.resolve?.(c, {
        dropWorld, dropTiers: window.FallSystem?.dropTiers?.(dropWorld) ?? dropWorld / 2.5,
        dirX: 0, dirY: 0, popupCredit: climb.popupCredit === true,
      }) : null; // A knockdown during a cliff crossing uses height-scaled cliff effects once.
      if (!resolved) {
        const health = Number(c.health);
        const impact = Math.min(FALL_HEALTH_MAX, Math.max(0, (Number.isFinite(health) ? health : 1) - 1));
        const healthLost = impact > 0 ? window.ResourceSystem?.applyDamage?.(c, impact, { tag: 'blunt', source: 'fell from cliff' }) : 0; // Actual landing loss.
        const footingLost = window.ResourceSystem?.spendFooting?.(c, FALL_FOOTING, 'fell from cliff');
        // Numbers stay credit-only; the IMPACT!!! callout goes through the
        // collision owner's gate so an uncredited nearby cliff fall shows it
        // too, under the same radius/coalesce rules as ordinary shoves.
        let popupShown = false;
        if (climb.popupCredit === true) {
          const popup = window.WorldPopupText; // Same collision presentation path as ordinary shoves.
          const healthPopup = popup?.showCombatEffect?.(c, 'health', healthLost, true, 'impact');
          const footingPopup = popup?.showCombatEffect?.(c, 'footing', footingLost, true, 'impact');
          popupShown = healthPopup != null || footingPopup != null;
        }
        if (healthLost > 0 || footingLost > 0) {
          window.KnockbackCollisionImpact?.showImpactCalloutIfNearby?.(c, deps?.TILE, null, popupShown, { contact: { kind: 'ground', surfaceWorldY: Number.isFinite(Number(climb.surfaceEndY)) ? Number(climb.surfaceEndY) : undefined }, appliedTotal: healthLost + footingLost, strengthTiles: 0.5, sfxCue: 'blunt' });
        }
      }
      c._cliffClimbCooldownT = RETRY_COOLDOWN_S;
    } else {
      if (climb.intentionalDrop) window.FallSystem?.land?.(c, {
        dropWorld: Math.max(0, (Number(climb.surfaceStartY) || 0) - (Number(climb.surfaceEndY) || 0)),
        deliberate: true, source: 'intentional cliff descent',
      }); // Valid voluntary landings use FallSystem; an interrupted drop uses only the prone/fall-impact branch above.
      debug.completed++;
      c._cliffClimbCooldownT = 0.6;
    }
  }

  // Convert any climb (wall session, legacy hop, route descent) into a
  // fall to its lower destination. Prone, death and capture use this too:
  // clearing the record instead would drop the mesh straight to the tile
  // surface under the wall (a foot-drop) while the body is mid-face.
  // opts: noImpact (corpse/captured), capturedHold (carrier owns movement;
  // the record only preserves height until release hands ownership back).
  function beginFall(c, reason, popupCredit = false, opts = {}) {
    const climb = c?._cliffClimb;
    if (!climb || climb.phase !== 'climb' || climb.obstacleHop) return false;
    // A descending crossing preserves its lower destination while the
    // remaining height becomes an actual fall; an ascending one falls
    // back to its origin. Either way the destination is resolved to
    // finite coordinates here, never left undefined for land().
    const droppingTowardLowerEnd = climb.descending === true &&
      Number.isFinite(climb.endX) && Number.isFinite(climb.endY) &&
      Number.isFinite(climb.surfaceEndY);
    c._cliffWall = null;
    c._cliffRouteTravel = null; // Interrupted enemies must not resume a discarded climb from thin air.
    c._cliffEntryPath = null;
    climb.phase = 'fall';
    climb.popupCredit = popupCredit === true; // The hit that actually started the descent owns its landing.
    climb.noImpact = opts.noImpact === true;
    climb.capturedHold = opts.capturedHold === true;
    climb.t = 0;
    climb.startX = c.x; climb.startY = c.y;
    if (!droppingTowardLowerEnd) {
      climb.endX = Number.isFinite(climb.originX) ? climb.originX : c.x;
      climb.endY = Number.isFinite(climb.originY) ? climb.originY : c.y;
      climb.surfaceEndY = Number.isFinite(climb.originSurfaceY)
        ? climb.originSurfaceY : (Number(climb.surfaceY) || 0);
    }
    climb.surfaceStartY = Number.isFinite(climb.surfaceY)
      ? climb.surfaceY : (Number(climb.surfaceEndY) || 0);
    debug.knockedOff++;
    debug.lastEvent = `${c.id || c.creatureKey} knocked off (${reason})`;
    window.__farmLog?.(`[climb] ${c.creatureKey || 'hostile'} ${reason} — falls`, 'wildlife');
    return true;
  }

  // Projectile hit while on the face: let go and fall back to the foot.
  function knockOff(c, reason = 'shot while climbing', popupCredit = false) {
    const climb = c?._cliffClimb;
    if (!climb || climb.phase !== 'climb') {
      if (c?._cliffWall) { c._cliffWall = null; c._cliffRouteTravel = null; }
      return false;
    }
    if (climb.obstacleHop) {
      c._cliffWall = null; c._cliffRouteTravel = null;
      settleObstacleHop(c); // Low hops do not use cliff-face fall interpolation through solid cover.
      c._cliffClimbCooldownT = RETRY_COOLDOWN_S;
      debug.knockedOff++;
      debug.lastEvent = `${c.id || c.creatureKey} interrupted obstacle hop (${reason})`;
      return true;
    }
    return beginFall(c, reason, popupCredit);
  }

  // Continuous wall travel along a selected route: handhold nodes reset
  // the height budget, sliding catches a node or reaches the base.
  // Attempts are capped per route so a failed climb cannot loop forever.
  const WALL_BUDGET = 1.1, WALL_MAX_ATTEMPTS = 2, WALL_EXCLUDE_MS = 30000;
  const WALL_OFFSET = 0.24; // Body distance off the rock face, matching the baked holds.
  function wallExcluded(c, route) {
    const ex = c._cliffWallExclude;
    return !!(ex && ex.routeId === route?.id && nowMs() < ex.until);
  }
  function excludeWallRoute(c, route) {
    c._cliffWallExclude = { routeId: route?.id, until: nowMs() + WALL_EXCLUDE_MS };
    c._cliffWallAttempts = 0;
  }
  function beginWallTravel(c, travel) {
    const api = window.CliffWallTravel;
    if (!api?.createSession) return false;
    if (window.CliffRouteNetwork?.feasibleForBudget &&
        !window.CliffRouteNetwork.feasibleForBudget(travel.route, WALL_BUDGET)) return false;
    const route = travel.route;
    const baseNode = route.nodes[0];
    const exitNode = route.nodes[travel.exit];
    const startNode = route.nodes[travel.node];
    if (!baseNode || !exitNode || !startNode ||
        ![baseNode.x, baseNode.y, baseNode.z, exitNode.x, exitNode.y, exitNode.z].every(Number.isFinite))
      return false;
    // The actor must actually be at the entry/start node; blending in
    // from somewhere else would drag it across the map onto the face.
    if (Math.hypot(c.x / deps.TILE - startNode.x, c.y / deps.TILE - startNode.z) > 1)
      return false;
    const descending = travel.exit === 0;
    const resumed = travel.node !== travel.entry;
    // Entry geometry: keep the creature's exact lateral line and entry
    // point so mounting the face blends in instead of snapping to the
    // entry node's centerline.
    const geometry = api.entryGeometry?.(route, c.x / deps.TILE, c.y / deps.TILE,
      { budget: WALL_BUDGET, radius: 1e9 });
    const session = api.createSession(route, {
      budget: WALL_BUDGET, lateralPad: 0.6, wallOffset: WALL_OFFSET,
      fromTop: descending && !resumed,
      startS: resumed ? startNode.y - baseNode.y : undefined,
      anchorY: resumed ? startNode.y : undefined,
      lateral: Number.isFinite(geometry?.lateral) ? geometry.lateral : 0,
      entryX: c.x / deps.TILE, entryZ: c.y / deps.TILE,
    });
    if (!session) return false;
    c._cliffWall = { session, travel, descending, abandoned: false,
      attempts: c._cliffWallAttempts || 0, cycleAttempts: 0,
      bestAnchorY: session.anchorY, _pos: {} };
    // Full climb record, including the fall destination: descending, the
    // base node is where a knock-off lands. (This record previously had
    // no endX/endY/surfaceEndY, so a descending knock-off preserved
    // undefined and land() wrote it into the actor's position.)
    c._cliffClimb = { phase: 'climb', wall: true, t: 0, hops: 1,
      activeS: 0, pauseS: 0,
      startX: c.x, startY: c.y,
      endX: exitNode.x * deps.TILE, endY: exitNode.z * deps.TILE,
      surfaceStartY: session.baseY + session.s, surfaceEndY: exitNode.y,
      surfaceY: session.baseY + session.s,
      // Ascending knock-offs fall to the base node; descending ones keep
      // the base-node end above. Origin is the entry point only when
      // descending (where it is never the fall destination).
      originX: descending ? c.x : baseNode.x * deps.TILE,
      originY: descending ? c.y : baseNode.z * deps.TILE,
      originSurfaceY: descending ? session.baseY + session.s : session.baseY,
      descending };
    return true;
  }
  function advanceWallTravel(c, dt) {
    const wall = c._cliffWall, session = wall.session;
    const events = window.CliffWallTravel.step(session,
      wall.descending || wall.abandoned ? { back: 1 } : { forward: 1 }, dt);
    const pos = window.CliffWallTravel.position(session, wall._pos ||= {});
    // Continuous position: the face profile already ends on the plateau /
    // foot line, so exits keep this position instead of teleporting
    // across the wall tiles to the exit node.
    c.x = pos.x * deps.TILE; c.y = pos.z * deps.TILE;
    c.vx = 0; c.vy = 0;
    c.facing = Math.atan2(-session.plane.normal.z, -session.plane.normal.x);
    if (c._cliffClimb) { c._cliffClimb.surfaceY = pos.y; c._cliffClimb.pitchBlend = session.pitchBlend; }
    for (const e of events) {
      if (e.type === 'reset' || e.type === 'catch') {
        if (e.anchorY > wall.bestAnchorY + 1e-9) {
          wall.bestAnchorY = e.anchorY; // Progress breaks any slide-catch cycle.
          wall.cycleAttempts = 0;
        } else if (e.type === 'catch' && !wall.descending && !wall.abandoned) {
          // Slide -> catch at/below the best anchor reached, with no
          // progress: count the cycle. At the cap, give up on this route:
          // exclude it and climb back down to the base continuously
          // instead of looping slide-catch forever.
          wall.cycleAttempts++;
          if (wall.cycleAttempts >= WALL_MAX_ATTEMPTS) {
            wall.abandoned = true;
            excludeWallRoute(c, wall.travel.route);
            debug.lastEvent = `${c.id || c.creatureKey} abandons cliff route after repeated slide-catch cycles`;
          }
        }
        continue;
      }
      if (e.type === 'exitTop' || (wall.descending && !wall.abandoned && e.type === 'exitBase')) {
        c._cliffWall = null; c._cliffClimb = null; c._cliffRouteTravel = null;
        c._cliffWallAttempts = 0; c._cliffClimbCooldownT = 0.6; debug.completed++;
        return true;
      }
      if (e.type === 'exitBase') { // Slid (or climbed back) to the bottom: count, exclude, replan.
        if (wall.abandoned) excludeWallRoute(c, wall.travel.route);
        else {
          c._cliffWallAttempts = (c._cliffWallAttempts || 0) + 1;
          if (c._cliffWallAttempts >= WALL_MAX_ATTEMPTS) excludeWallRoute(c, wall.travel.route);
        }
        c._cliffWall = null; c._cliffClimb = null; c._cliffRouteTravel = null;
        c._cliffEntryPath = null; c._cliffEntryKey = null;
        c._cliffClimbCooldownT = RETRY_COOLDOWN_S;
        return true;
      }
    }
    return true;
  }
  function update(c, dt, target) {
    if (!deps || !c) return false;
    const stepDt = Math.max(0, Number(dt) || 0);
    if (c._cliffWall) {
      if (c.areaId !== deps.getCurrentArea()) {
        c._cliffWall = null; c._cliffClimb = null; c._cliffRouteTravel = null; return false;
      }
      // Prone/death/capture on the face fall (or hold for the carrier)
      // instead of clearing the record and foot-dropping to the tile below.
      if (c.tzatzulCapturedBy) { beginFall(c, 'captured on cliff', false, { noImpact: true, capturedHold: true }); return true; }
      if (c.prone || c.health <= 0) {
        beginFall(c, c.health <= 0 ? 'died on cliff' : 'knocked prone on cliff', false,
          { noImpact: c.health <= 0 });
        advance(c, stepDt);
        return true;
      }
      advanceWallTravel(c, stepDt);
      return true;
    }
    if (c._cliffClimb) {
      const climb = c._cliffClimb;
      if (climb.capturedHold) {
        if (c.tzatzulCapturedBy) return true; // Carrier owns movement; record preserves height.
        // Released: the carrier's native drop/return owns placement now.
        c._cliffClimb = null; c._cliffRouteTravel = null; return false;
      }
      if (c.areaId !== deps.getCurrentArea()) {
        if (climb.obstacleHop && !c.tzatzulCapturedBy) settleObstacleHop(c);
        else c._cliffClimb = null;
        c._cliffRouteTravel = null; return false;
      }
      if (c.tzatzulCapturedBy && !climb.obstacleHop) {
        if (climb.phase === 'climb') beginFall(c, 'captured on cliff', false, { noImpact: true, capturedHold: true });
        else { climb.capturedHold = true; climb.noImpact = true; }
        return true;
      }
      if (climb.obstacleHop) {
        if (c.tzatzulCapturedBy) { c._cliffClimb = null; c._cliffRouteTravel = null; return false; } // Carrier owns the new coordinates.
        if (c.health <= 0) { settleObstacleHop(c); c._cliffRouteTravel = null; return false; }
        if (c.prone || c.knockbackT > 0) { knockOff(c, 'interrupted by combat'); return false; }
        advance(c, stepDt);
        return true;
      }
      if (climb.phase === 'climb' && (c.prone || c.health <= 0)) {
        beginFall(c, c.health <= 0 ? 'died on cliff' : 'knocked prone on cliff', false,
          { noImpact: c.health <= 0 });
        advance(c, stepDt);
        return true;
      }
      advance(c, stepDt); // Falls advance even when prone/dead: the body still lands.
      return true;
    }
    if (c._cliffRouteTravel) {
      // Ownership persists until the wall session starts: main wildlife AI
      // must never move vertically through the cliff or select another
      // destination halfway.
      if (c.health <= 0 || c.prone || c.tzatzulCapturedBy || c.areaId !== deps.getCurrentArea()) {
        // Still grounded at the entry node: just drop the travel plan.
        c._cliffRouteTravel = null; c._cliffEntryPath = null; c._cliffEntryKey = null;
        return false;
      }
      const travel = c._cliffRouteTravel, route = travel.route;
      if (travel.node === travel.exit) {
        c._cliffRouteTravel = null; c._cliffClimbCooldownT = 0; return false;
      }
      if (beginWallTravel(c, travel)) { advanceWallTravel(c, 0); return true; }
      // No legacy node-hop fallback: hopping node to node would bypass
      // the height budget, grace and slide entirely. Exclude the route
      // and let ground navigation replan instead of looping on it.
      excludeWallRoute(c, route);
      c._cliffRouteTravel = null;
      c._cliffEntryPath = null; c._cliffEntryKey = null;
      c._cliffClimbCooldownT = RETRY_COOLDOWN_S;
      return false;
    }
    if (c._cliffClimbCooldownT > 0) { c._cliffClimbCooldownT = Math.max(0, c._cliffClimbCooldownT - dt); return false; }
    if (c.isCompanion || c.health <= 0 || c.state !== 'chase' || c.onBranch || c._branchDefense || c.prone) return false;
    if (!deps.isZoneArea(deps.getCurrentArea()) || c.areaId !== deps.getCurrentArea()) return false;
    if (!target || target.health <= 0) return false;
    // Route graph is authoritative for exterior climbs, including enemies
    // approaching a distant branch in the wall instead of their nearest face.
    if (navigate(c, target.x, target.y, c.def?.chaseSpeed || c.def?.moveSpeed || deps.TILE * 2, dt, false)) return true; // New obstacle hops wait for the actual locomotion target, not the pre-combat player probe.
    const network = networkForCurrentArea();
    if (network) return false; // Never fall back to an unrestricted legacy wall scan in wilderness.
    if (Math.hypot(target.x - c.x, target.y - c.y) > deps.TILE * MAX_TARGET_DIST_TILES) return false;
    if (window.Combat?.animalAttacks?.isBusy?.(c) || c.knockbackT > 0) return false;
    const wall = findClimbToward(c, target);
    if (!wall) return false;
    if (!beginClimb(c, wall)) return false; // Per-hop rise over budget: no legacy bypass.
    advance(c, 0);
    return true;
  }

  const entryDebug = { approaches: 0, hops: 0, failures: 0, retriesSkipped: 0, budgetDeferred: 0 }; // Mobile snapshot identifies chosen route and navigation stalls.

  function networkForCurrentArea() {
    if (!deps?.isZoneArea?.(deps.getCurrentArea())) return null;
    const active = grid();
    return active && window.CliffRouteNetwork?.forGrid?.(active, {
      area: deps.getCurrentArea(),
      blocked: tile => !tile || tile.incline || deps.isSolid(tile.type) || ['river', 'stream', 'trench'].includes(String(tile.type).toLowerCase()),
      isBoundary,
      tileY: tile => deps.tileSurfaceYInArea(tile, deps.getCurrentArea()),
    });
  }
  // Records a failed entry search. The same entry failing from the same tile again waits twice as long; anything else starts over.
  function failEntry(c, route, entry, col, row, now) {
    const last = c._cliffEntryFailure;
    const repeated = last?.route === route && last.entry === entry && last.col === col && last.row === row;
    const delay = repeated ? Math.min(ENTRY_PATH_MAX_RETRY_MS, last.delay * 2) : ENTRY_PATH_RETRY_MS;
    c._cliffEntryFailure = { route, entry, col, row, delay, retryAt: now + delay };
    entryDebug.failures++;
  }

  function walkToEntry(c, tx, ty, speed, dt, route, entry, net) {
    const node = route.nodes[entry];
    const targetX = node.x * deps.TILE, targetY = node.z * deps.TILE;
    const distance = Math.hypot(c.x - targetX, c.y - targetY);
    if (distance < deps.TILE * 0.36) {
      c._cliffRouteTravel = { route, entry, node: entry, exit: entry === 0 ? route.upperNode : 0 };
      c._cliffEntryPath = null;
      c._cliffEntryFailure = null;
      c._cliffClimbCooldownT = 0;
      c.vx = 0; c.vy = 0; // Route handoff has not moved the actor yet.
      entryDebug.approaches++;
      return true;
    }
    const entryKey = route.id + '|' + entry;
    if (c._cliffEntryKey !== entryKey || !c._cliffEntryPath?.length) {
      const startCol = Math.floor(c.x / deps.TILE), startRow = Math.floor(c.y / deps.TILE);
      const endCol = Math.floor(targetX / deps.TILE), endRow = Math.floor(targetY / deps.TILE);
      const failure = c._cliffEntryFailure; // Only an unchanged entry and start tile can reuse the failure.
      const now = nowMs(); // Monotonic time bounds the retry delay.
      if (failure?.route === route && failure.entry === entry &&
          failure.col === startCol && failure.row === startRow && now < failure.retryAt) {
        entryDebug.retriesSkipped++;
        return false;
      }
      if (deps.takeGroupCreatureSearchSlot?.(c, now) === false) { entryDebug.budgetDeferred++; return false; } // Share the ground planner's group budget.
      const component = window.CliffRouteNetwork.componentAt(net, startCol, startRow);
      const pathPerf = window.PerfProfiler?.begin('creature cliff entry search'); // Attributes collision-heavy searches in the in-game profiler.
      const path = window.TilePathfinding?.findPath?.(startCol, startRow, endCol, endRow, (col, row) => {
        const tile = grid()?.[row]?.[col];
        return !!tile && !tile.incline && !isBoundary(tile) && !deps.isSolid(tile.type) &&
          window.CliffRouteNetwork.componentAt(net, col, row) === component &&
          deps.creatureCanEnterTile(c.def, (col + 0.5) * deps.TILE, (row + 0.5) * deps.TILE, NaN, NaN, c, true);
      }, { bounds: window.TilePathfinding.boxAround(startCol, startRow, endCol, endRow, 10), maxNodes: 6500, cacheWalkability: true });
      window.PerfProfiler?.end(pathPerf);
      // The tile pathfinder correctly returns [] when already inside the
      // entrance's tile, but the creature may still be >0.36 tiles from
      // its exact sub-tile handhold coordinate. Walk to the tile center
      // instead of treating an empty successful route as an unreachable wall.
      const sameTile = startCol === endCol && startRow === endRow;
      c._cliffEntryPath = path?.length ? path : (sameTile ? [{ col: endCol, row: endRow }] : []);
      c._cliffEntryKey = entryKey;
      if (!c._cliffEntryPath.length) {
        failEntry(c, route, entry, startCol, startRow, now);
        return false;
      }
      c._cliffEntryFailure = null;
    }
    const waypoint = c._cliffEntryPath?.[0];
    if (!waypoint) return false;
    const lastWaypoint = c._cliffEntryPath.length === 1; // The final approach must reach the authored hold, not repeatedly stop at its tile center.
    const wx = lastWaypoint ? targetX : (waypoint.col + 0.5) * deps.TILE, wy = lastWaypoint ? targetY : (waypoint.row + 0.5) * deps.TILE;
    const dx = wx - c.x, dy = wy - c.y, length = Math.hypot(dx, dy);
    if (length <= deps.TILE * 0.19) { c._cliffEntryPath.shift(); c.vx = 0; c.vy = 0; return true; }
    const step = Math.min(length, Math.max(0, speed * dt));
    const x = c.x + dx / length * step, y = c.y + dy / length * step;
    if (!deps.creatureCanEnterTile(c.def, x, y, c.x, c.y, c)) {
      c._cliffEntryPath = null;
      failEntry(c, route, entry, Math.floor(c.x / deps.TILE), Math.floor(c.y / deps.TILE), nowMs()); // A route that fails during execution gets the same retry lease as an unreachable entry.
      c.vx = 0; c.vy = 0;
      return false;
    }
    c.x = x; c.y = y;
    c.vx = dx / length * speed; c.vy = dy / length * speed;
    c.facing = Math.atan2(dy, dx);
    return true;
  }

  // A companion whose master *jumped* down can leave by the adjacent real ledge
  // instead of first circling back to the network's designated climb handhold.
  // This is an optional short descent only: distant/blocked landings still use
  // the established CliffRouteNetwork paths, never a blind vertical snap.
  function planLedgeDrop(c, goalX, goalY, network, options = {}) {
    const tileSize = deps.TILE; // Both coordinate systems share the same route network.
    return window.CliffRouteNetwork?.findIntentionalDrop?.(network, grid(),
      c.x / tileSize, c.y / tileSize, goalX / tileSize, goalY / tileSize, {
        ...options,
        isBoundary,
        isSolid: deps.isSolid,
        canLand: (col, row, x, z) => deps.creatureCanEnterTile(c.def,
          x * tileSize, z * tileSize, NaN, NaN, c, true),
      });
  }

  function startLedgeDrop(c, drop) {
    c._cliffEntryPath = null; c._cliffEntryKey = null; c._cliffEntryFailure = null; // Replan from the lower shelf on landing.
    if (!beginClimb(c, drop, true)) return false; // Existing animated cliff descent owns position and surface height.
    advance(c, 0);
    return true;
  }

  function tryCompanionLedgeDrop(c, goalX, goalY, network) {
    if (!c.isCompanion || c.banditCompanion || (c.stableRole && c.stableRole !== 'companion') ||
        !c._followOwnerDownCliff) return false;
    const follow = c._companionGroundFollow; // Only current owner-follow intent can commit this special leap.
    if (!follow || Math.abs(Number(follow.destinationX) - goalX) > 1 ||
        Math.abs(Number(follow.destinationY) - goalY) > 1) return false;
    const drop = planLedgeDrop(c, goalX, goalY, network, {
      maxGoalDistance: FOLLOW_DROP_NEAR_TILES,
      maxLandingDistance: FOLLOW_DROP_LANDING_TILES,
    });
    return drop ? startLedgeDrop(c, drop) : false;
  }

  function tryIntentionalLedgeDrop(c, goalX, goalY, network = networkForCurrentArea()) {
    if (!c || c.health <= 0 || c.prone || c.onBranch || c.knockbackT > 0 ||
        c._cliffClimb || c._cliffRouteTravel || c._cliffClimbCooldownT > 0 || c._branchDefense ||
        !network || window.Combat?.animalAttacks?.isBusy?.(c)) return false;
    const drop = planLedgeDrop(c, goalX, goalY, network, { escape: ESCAPE_STATES.has(c.state) });
    return drop ? startLedgeDrop(c, drop) : false;
  }

  // Used both by chasing enemies and the shared moveCreatureToward choke
  // point (herds, prey, companions, returning animals). A higher/lower goal
  // is routed to a *selected* cliff path instead of teleporting in height.
  // Tribal travel may cross a low natural obstacle using a scripted version
  // of the player's ordinary unbuffed jump. No actor may finish on a solid tile:
  // a rock-top intermediate is accepted only with a proven onward ground hop.
  const obstacleDebug = { attempts: 0, started: 0, rockLandings: 0, completed: 0, blocked: 0, planningProbes: 0, budgetExhausted: 0, settleFallbacks: 0 }; // Mobile cliff snapshot.
  const OBSTACLE_RETRY_MS = 900; // Failed geometry probes are leased per actor.
  const OBSTACLE_PROBE_TILES = 0.62; // Only an imminent blocked tile warrants a jump search.
  const MOUNT_OBSTACLE_PROBE_TILES = 1.05; // Faster riding needs more advance notice.
  const OBSTACLE_MAX_TILES = 4.65; // Bounded straight crossing of a short contiguous rock patch.
  let nextObstaclePlanAt = 0; // One NPC geometry sweep per 250 ms; riding gets priority within the same planner.
  let nextMountedObstaclePlanAt = 0; // Reserve a bounded player attempt so busy NPCs cannot starve riding.
  const MAX_HOP_PLAN_PROBES = 256; // Hard cap on expensive height/volume probes per scheduled attempt.

  function naturalHopTile(tile) {
    if (!tile || tile.mapBoundary || isBoundary(tile) || tile.incline || tile._banditTentCollisionId) return false;
    const type = String(tile.type).toLowerCase();
    if (type === 'rock' && (tile.boulderId || tile.rockKind === 'undiggableBoulder')) return false;
    return !['void', 'pit', 'river', 'stream', 'trench'].includes(type) && (!deps.isSolid(tile.type) || type === 'rock');
  }
  function hopFeet(plan, t) {
    if (plan.surface) {
      if (t <= 0) return plan.from.y;
      if (t >= plan.duration) return plan.to.y;
      const index = t / plan.duration * (plan.heights.length - 1);
      // Conservative short envelope across a step boundary; never interpolate
      // below the adjacent support. Rendering smooths the small height change.
      return Math.max(plan.heights[Math.floor(index)], plan.heights[Math.ceil(index)]);
    }
    return t >= plan.duration ? plan.to.y : plan.from.y + plan.launch * t - 0.5 * plan.gravity * t * t;
  }
  function hopPoint(plan, t) {
    const p = Math.max(0, Math.min(1, (t - plan.delay) / (plan.duration - plan.delay)));
    return { x: plan.from.x + (plan.to.x - plan.from.x) * p, z: plan.from.z + (plan.to.z - plan.from.z) * p };
  }
  function obstacleBody(actor) {
    const ref = actor.avatarRef;
    const composite = ref?.riderMount?.root?.userData?.omgurkuComposite
      || ref?.handRigAvatarRoot?.userData?.omgurkuComposite;
    const width = Math.max(Number(actor.visualModelWidth) || Number(actor.def?.modelWidth) || 0.5,
      Number(ref?.modelWidth) || 0, Number(composite?.builtLowerWidth) || 0);
    const height = Math.max(Number(actor.halfHeight) * 2 || 0, (Number(ref?.modelHeight) || 0) + (Number(composite?.builtLowerHeight) || 0)) + (actor.stableRole === 'mount' ? 0.8 : 0);
    return { radius: Math.max(0.17, Math.min(0.45, width * 0.25 * (Number(actor.visualScaleX) || 1))),
      height: Math.max(1.25, height * (Number(actor.visualScaleY) || 1)) };
  }
  function hopClear(point, feetY, actor, body = obstacleBody(actor), budget = null) {
    const jump = window.PlayerJump, g = grid();
    if (!jump?.canOccupyNpcAir || !Number.isFinite(feetY) || !naturalHopTile(tileAtPx(g, point.x * deps.TILE, point.z * deps.TILE))) return false;
    if (budget) {
      if (budget.remaining <= 0) return false;
      budget.remaining--; obstacleDebug.planningProbes++;
    }
    // Tent/water/boundary footprints must not be crossed at any body corner.
    for (let r = Math.floor(point.z - body.radius); r <= Math.floor(point.z + body.radius); r++) {
      for (let q = Math.floor(point.x - body.radius); q <= Math.floor(point.x + body.radius); q++) {
        if (!naturalHopTile(g?.[r]?.[q])) return false;
      }
    }
    return jump.canOccupyNpcAir(point.x, point.z, feetY, body.radius, body.height);
  }
  function planHopLeg(actor, from, to, body, budget, rockEdge = false) {
    const config = window.PlayerJump?.config; // Base jump envelope, not the player's current potion buffs.
    const launch = Number(config?.launchSpeed), gravity = Number(config?.gravity), speed = Number(config?.airTilesPerSecond);
    if (!(launch > 0 && gravity > 0 && speed > 0)) return null;
    const rise = to.y - from.y, distance = Math.hypot(to.x - from.x, to.z - from.z);
    const limit = rockEdge ? launch * launch / (2 * gravity) - 0.025 : window.PlayerJump.easyJumpRise; // Small-rock edges may use the actual unbuffed apex, not the comfortable ledge-assist height.
    if (distance < 0.15 || rise > limit || rise < -limit) return null;
    const discriminant = launch * launch - 2 * gravity * rise;
    if (discriminant < 0) return null;
    const duration = (launch + Math.sqrt(discriminant)) / gravity;
    const spare = duration - distance / speed;
    if (spare < 0) return null;
    // Waiting briefly for vertical clearance is equivalent to the player
    // pressing jump before pushing forward. Sweep each candidate trajectory.
    for (const delay of [spare, spare * 0.5, 0]) {
      const plan = { from, to, launch, gravity, duration, delay };
      const steps = Math.max(1, Math.ceil(duration * 60), Math.ceil(distance / 0.05));
      // A small interior clearance margin covers different render-frame
      // sample times; exact endpoints retain their physical support height.
      // Reject obviously blocked trajectories cheaply before the fine sweep.
      let clear = true;
      for (let i = 1; i <= 8; i++) {
        const t = duration * i / 8;
        if (!hopClear(hopPoint(plan, t), hopFeet(plan, t) - (t < duration ? 0.035 : 0), actor, body, budget)) { clear = false; break; }
      }
      if (!clear) continue;
      for (let i = 1; i <= steps; i++) {
        const t = duration * i / steps;
        if (!hopClear(hopPoint(plan, t), hopFeet(plan, t) - (t < duration ? 0.035 : 0), actor, body, budget)) { clear = false; break; }
      }
      if (clear) return plan;
    }
    return null;
  }
  function groundHopPoint(c, x, z) {
    const jump = window.PlayerJump, tile = tileAtPx(grid(), x * deps.TILE, z * deps.TILE);
    if (!naturalHopTile(tile) || deps.isSolid(tile.type)) return null;
    if (!(c.stableRole === 'mount' ? (window.Mounts?.canOccupyRockGround?.(x * deps.TILE, z * deps.TILE) ?? false) : deps.creatureCanEnterTile(c.def, x * deps.TILE, z * deps.TILE, NaN, NaN, c))) return null;
    const nativeY = deps.tileSurfaceYInArea(tile, deps.getCurrentArea());
    if (!Number.isFinite(nativeY)) return null;
    const y = jump?.groundSupportYAt?.(x, z, nativeY + 0.1); // Never select a deck above normal creature footing.
    return Number.isFinite(y) && Math.abs(nativeY - y) <= 0.1 ? { x, z, y, kind: 'ground' } : null;
  }
  function rockHopPoint(c, x, z, from, body, budget) {
    const tile = tileAtPx(grid(), x * deps.TILE, z * deps.TILE);
    if (!naturalHopTile(tile) || String(tile.type).toLowerCase() !== 'rock') return null;
    const y = window.ProjectileTileCover?.coverTop?.(tile, Math.floor(x), Math.floor(z));
    if (!Number.isFinite(y) || y <= from.y + 0.1 || smallRockTop(tile, Math.floor(x), Math.floor(z), from.y) == null) return null;
    // The body must fit on the actual rock, rather than land on its edge.
    if (Math.min(x - Math.floor(x), 1 - (x - Math.floor(x)), z - Math.floor(z), 1 - (z - Math.floor(z))) < Math.max(0.2, body.radius)) return null;
    return hopClear({x,z}, y, c, body, budget) ? {x,z,y,kind:'rock'} : null;
  }
  function smallRockTop(tile, col, row, baseY) {
    if (!naturalHopTile(tile) || String(tile.type).toLowerCase() !== 'rock' || tile.boulderId || tile.rockKind === 'undiggableBoulder') return null;
    const top = window.ProjectileTileCover?.coverTop?.(tile, col, row);
    const config = window.PlayerJump?.config;
    const limit = config?.launchSpeed ** 2 / (2 * config?.gravity) - 0.025;
    return Number.isFinite(top) && top > baseY && top - baseY <= limit ? top : null;
  }
  function rockSurfaceAt(x, z, baseY, radius) {
    const g = grid(), col = Math.floor(x), row = Math.floor(z);
    let top = smallRockTop(g?.[row]?.[col], col, row, baseY);
    if (top == null) return null; // The center must remain on real small-rock support.
    for (let r = Math.floor(z-radius); r <= Math.floor(z+radius); r++) {
      for (let q = Math.floor(x-radius); q <= Math.floor(x+radius); q++) {
        const tile = g?.[r]?.[q];
        if (!naturalHopTile(tile)) return null;
        if (String(tile.type).toLowerCase() !== 'rock') continue;
        const cover = smallRockTop(tile,q,r,baseY);
        if (cover == null) return null;
        top = Math.max(top,cover);
      }
    }
    return top;
  }
  function rayCells(x, z, ux, uz, limit, visit) {
    // Exact tile boundary traversal; unlike fixed-distance sampling, even a
    // very short diagonal intersection with a cell cannot be skipped.
    let col = Math.floor(x), row = Math.floor(z), d = 0;
    const sx = Math.sign(ux), sz = Math.sign(uz);
    const dx = sx ? 1 / Math.abs(ux) : Infinity, dz = sz ? 1 / Math.abs(uz) : Infinity;
    let tx = sx ? ((sx > 0 ? col+1 : col)-x)/ux : Infinity;
    let tz = sz ? ((sz > 0 ? row+1 : row)-z)/uz : Infinity;
    while (d < limit) {
      const end = Math.min(limit, tx, tz);
      if (end > d && visit(col,row,d,end) === false) break;
      if (end >= limit) break;
      if (tx <= end) { col += sx; tx += dx; }
      if (tz <= end) { row += sz; tz += dz; }
      d = end;
    }
  }
  function planRockPatch(c, from, ux, uz, probe, maxDistance, body, budget, speed) {
    // Use a bounded ray to identify one contiguous patch. No flood-fill or
    // per-rock path search; every point still uses the real collision authority.
    let first = null, last = null, ground = null, invalid = false;
    const g = grid();
    rayCells(from.x,from.z,ux,uz,maxDistance,(col,row,enter,exit)=>{
      const tile=g?.[row]?.[col], top=smallRockTop(tile,col,row,from.y);
      if (top != null) {
        if (!first) first={d:enter,col,row};
        last={d:exit,col,row};
      } else if (!naturalHopTile(tile) || deps.isSolid(tile.type)) {
        invalid=true; return false;
      } else if (first) {
        ground={d:enter}; return false;
      }
    });
    if (invalid) return false;
    if (!first || !last || first.d > probe+0.1) return null;
    if (first.col===last.col && first.row===last.row && ground) return null;
    if (!ground) return false; // No verified exit in the bounded crossing.
    // The whole body must be over the patch before entering its continuous
    // top phase; and fully clear it before lowering to native ground.
    const inset = body.radius + 0.06;
    const aD = first.d + inset, bD = last.d - inset;
    if (bD <= aD) return false;
    const a = { x: from.x + ux * aD, z: from.z + uz * aD, kind:'rock' };
    const b = { x: from.x + ux * bD, z: from.z + uz * bD, kind:'rock' };
    a.y = rockSurfaceAt(a.x,a.z,from.y,body.radius);
    b.y = rockSurfaceAt(b.x,b.z,from.y,body.radius);
    if (!Number.isFinite(a.y) || !Number.isFinite(b.y)) return false;
    // Similar-height rock tiles form a continuous surface. Do not allow a
    // gap, tall boulder or independently blocked body volume.
    const endD = ground.d + inset + 0.10;
    if (endD > maxDistance) return false;
    const to = groundHopPoint(c, from.x + ux * endD, from.z + uz * endD);
    if (!to || !hopClear(to,to.y,c,body,budget)) return false;
    const up = planHopLeg(c, from, a, body, budget, true);
    if (!up) return false;
    const surface = {from:a,to:b,delay:0,duration:(bD-aD)/Math.max(0.5,Math.min(4,speed/deps.TILE)),surface:true,heights:[]};
    const n=Math.max(1,Math.ceil((bD-aD)/0.05));
    for (let i=0;i<=n;i++) {
      const p=hopPoint(surface,surface.duration*i/n);
      const top=rockSurfaceAt(p.x,p.z,from.y,body.radius);
      // Similar-height adjacent rocks are actual supported walking steps.
      // Larger discontinuities retain the normal detour behavior.
      if (top==null || (i>0 && Math.abs(top-surface.heights[i-1])>0.25) || !hopClear(p,top,c,body,budget)) return false;
      surface.heights.push(top);
    }
    const down = planHopLeg(c, b, to, body, budget, true);
    return down ? [up,surface,down] : false;
  }
  function planObstacleHop(c, goalX, goalY, speed) {
    if (!deps || !c || !deps.isZoneArea(deps.getCurrentArea()) || c.areaId !== deps.getCurrentArea() || c._mountHop || c._cliffClimb || c._cliffRouteTravel || c.health <= 0 || !Number.isFinite(goalX) || !Number.isFinite(goalY) || !Number.isFinite(c.x) || !Number.isFinite(c.y) || !Number.isFinite(speed)) return null;
    if (!(c.isTribeHunter || c.isPorakanekiHunter || c.isOmgurkuHunter || c.isBarbarian || c.stableRole === 'mount') || c.prone || c.knockbackT > 0 || c.onBranch || c._branchDefense
        || (c.stableRole !== 'mount' && c._cliffClimbCooldownT > 0) || c._banditLunging || c._banditAction || c._rangedAction
        || c.tzatzulCapturedBy || c._enemyDodge || c.dodging || c._attachment || c._downed || c._climbLeap
        || c._knockbackLedgeAir || c._knockbackLedgeFall || window.Combat?.animalAttacks?.isBusy?.(c) || !(speed > 0)) return false;
    const jump = window.PlayerJump;
    if (!jump?.groundSupportYAt || !jump.canOccupyNpcAir || !Number.isFinite(jump.easyJumpRise)) return false;
    const T = deps.TILE, dx = goalX - c.x, dz = goalY - c.y, dist = Math.hypot(dx, dz) / T;
    if (dist < 0.8) return false;
    const sx = c.x / T, sz = c.y / T, ux = dx / (dist * T), uz = dz / (dist * T);
    const mounted = c.stableRole === 'mount';
    const probe = Math.min(dist, mounted ? MOUNT_OBSTACLE_PROBE_TILES : OBSTACLE_PROBE_TILES);
    const g=grid(), startCol=Math.floor(sx), startRow=Math.floor(sz), startTile=g?.[startRow]?.[startCol];
    if (!naturalHopTile(startTile) || deps.isSolid(startTile.type)) return false;
    const startY=deps.tileSurfaceYInArea(startTile,deps.getCurrentArea());
    if (!Number.isFinite(startY)) return false;
    // Short tile-only scan precedes any expensive collision query. Look at
    // the first obstruction rather than a point potentially beyond it.
    let hit=null;
    rayCells(sx,sz,ux,uz,probe,(col,row,enter,exit)=>{
      if (col===startCol && row===startRow) return;
      const tile=g?.[row]?.[col];
      if (!naturalHopTile(tile) || deps.isSolid(tile.type)) {
        hit={tile,col,row,d:(enter+exit)*0.5}; return false;
      }
      if (!mounted && Math.abs(deps.tileSurfaceYInArea(tile,deps.getCurrentArea())-startY)>0.55) {
        hit={tile,col,row,d:(enter+exit)*0.5}; return false;
      }
    });
    if (!hit || !naturalHopTile(hit.tile)) return false;
    const tile=hit.tile, px=sx+ux*hit.d, pz=sz+uz*hit.d;
    const isRock=String(tile.type).toLowerCase()==='rock';
    if (isRock && smallRockTop(tile,hit.col,hit.row,startY)==null) return false;
    if (mounted && !isRock) return false;
    const now=nowMs(), failure=c._obstacleHopRetry;
    if (now < (mounted ? nextMountedObstaclePlanAt : nextObstaclePlanAt) ||
        (failure && failure.area===c.areaId && now<failure.until)) return false;
    if (!mounted && deps.creatureCanEnterTile(c.def,px*T,pz*T,c.x,c.y,c)) return false;
    if (!mounted && deps.takeGroupCreatureSearchSlot?.(c,now)===false) return false;
    if (mounted) nextMountedObstaclePlanAt=now+250;
    else nextObstaclePlanAt=now+250;
    c._obstacleHopRetry={area:c.areaId,until:now+(mounted?250:OBSTACLE_RETRY_MS)}; // Recheck sooner while the player approaches; NPCs retain their cheap failure lease.
    obstacleDebug.attempts++;
    const perf = window.PerfProfiler?.begin('shared small-obstacle hop plan');
    const body = obstacleBody(c), budget = { remaining: MAX_HOP_PLAN_PROBES }; // Shared by every candidate for this attempt.
    try {
      const from = groundHopPoint(c, sx, sz);
      if (!from || !hopClear(from, from.y, c, body, budget)) return false;
      const maxDistance = Math.min(dist, OBSTACLE_MAX_TILES);
      if (isRock) {
        const patch = planRockPatch(c, from, ux, uz, probe, maxDistance, body, budget, speed);
        if (patch) return obstacleRecord(c, patch, body);
        if (patch === false) return false;
        // Single-rock ballistic fallback remains useful for small isolated
        // obstacles. A multi-rock patch must never be crossed as a shortcut
        // without a verified continuous support.
      }
      // Find the nearest plausible ground landing once; don't run a full
      // trajectory search for every sampled destination along the bearing.
      let to = null;
      for (let d = Math.max(probe + 0.35, 1.0); d <= maxDistance + 0.001; d += 0.22) {
        const x = sx + ux * d, z = sz + uz * d;
        if (Math.hypot(x - px, z - pz) < 0.25) continue;
        // Keep a small interior landing margin: a wider body's last
        // horizontal slice must clear the rock before its feet descend.
        if (isRock && Math.min(x - Math.floor(x), 1 - (x - Math.floor(x)), z - Math.floor(z), 1 - (z - Math.floor(z))) < Math.min(0.48, body.radius + 0.08)) continue;
        const candidate = groundHopPoint(c, x, z);
        if (!candidate || !hopClear(candidate, candidate.y, c, body, budget)) continue;
        to = candidate; break;
      }
      if (!to) return false;
      // Prefer a single jump, then a proven rock-top intermediate.
      const direct = planHopLeg(c, from, to, body, budget);
      if (direct) return obstacleRecord(c, [direct], body);
      if (!isRock) return false;
      // Prefer the center projected onto the requested bearing. A sample
      // near the forward edge may clear ascent but fail the descent (or vice
      // versa), especially with the wider mounted footprint.
      const centerD = (Math.floor(px) + 0.5 - sx) * ux + (Math.floor(pz) + 0.5 - sz) * uz;
      const topDistances = [centerD, centerD + 0.12, centerD - 0.12, centerD + 0.24, centerD - 0.24];
      for (const d of topDistances) {
        if (budget.remaining <= 0) break;
        if (d < hit.d - 0.30 || d > Math.min(maxDistance, 1.5)) continue;
        const top = rockHopPoint(c, sx + ux * d, sz + uz * d, from, body, budget);
        if (!top) continue;
        const up = planHopLeg(c, from, top, body, budget, true);
        if (!up) continue;
        const onward = planHopLeg(c, top, to, body, budget, true);
        if (onward) return obstacleRecord(c, [up, onward], body);
        // Another interior support may work; the shared probe cap bounds retries.
      }
      return false;
    } finally {
      if (budget.remaining <= 0) obstacleDebug.budgetExhausted++;
      window.PerfProfiler?.end(perf);
    }
  }
  function obstacleRecord(c, legs, body) {
    const first = legs[0], last = legs[legs.length - 1];
    obstacleDebug.started++; // Counts both NPC and player mount accepted plans.
    return {
      phase: 'climb', obstacleHop: true, legs, body, legIndex: 0, t: 0,
      startX: first.from.x * deps.TILE, startY: first.from.z * deps.TILE,
      endX: last.to.x * deps.TILE, endY: last.to.z * deps.TILE,
      surfaceStartY: first.from.y, surfaceEndY: last.to.y, surfaceY: first.from.y,
      originX: c.x, originY: c.y, originSurfaceY: first.from.y,
      descending: last.to.y < first.from.y, feetY: first.from.y, safeGroundY: first.from.y,
    };
  }
  function tryObstacleHop(c, goalX, goalY, speed) {
    if (c.stableRole === 'mount') return false; // Summon/dismiss movement does not own mounted flight; the ride explicitly requests its own record.
    const plan = planObstacleHop(c, goalX, goalY, speed);
    if (!plan) return false;
    c._cliffClimb = plan; // Existing NPC climb rendering and movement ownership.
    c.vx = 0; c.vy = 0;
    c.facing = Math.atan2(plan.endY - c.y, plan.endX - c.x);
    c._travelPath = null; c._travelStuckT = 0;
    c._cliffEntryPath = null; c._cliffEntryFailure = null;
    c._travelPathFailure = null;
    return true;
  }
  function advanceObstacleRecord(c, climb, dt) {
    if (!deps || !climb?.obstacleHop || !c || c.areaId!==deps.getCurrentArea()) return 'blocked';
    if (!Number.isFinite(dt) || dt<=0) return 'moving';
    let remaining=dt; // Consume leftover time across at most three prechecked legs.
    while (remaining>1e-9) {
      const before=climb.t, leg=climb.legs[climb.legIndex];
      const result=advanceObstacleLeg(c,climb,remaining);
      if (result!=='moving') return result;
      const spent=climb.legs[climb.legIndex]===leg ? climb.t-before : leg.duration-before;
      remaining-=spent;
      if (climb.legs[climb.legIndex]===leg || !(spent>0)) break;
    }
    return 'moving';
  }
  function advanceObstacleLeg(c, climb, dt) {
    const leg = climb.legs[climb.legIndex];
    const end = Math.min(leg.duration, climb.t + dt);
    const horizontalSpeed = Math.hypot(leg.to.x - leg.from.x, leg.to.z - leg.from.z) / (leg.duration - leg.delay);
    const steps = Math.max(1, Math.ceil((end - climb.t) * Math.max(60, horizontalSpeed / 0.05))); // Same spatial resolution as the planned sweep.
    for (let i = 1; i <= steps; i++) {
      const t = climb.t + (end - climb.t) * i / steps, point = hopPoint(leg, t), plannedY = hopFeet(leg, t);
      const surfaceTop = leg.surface ? rockSurfaceAt(point.x,point.z,climb.originSurfaceY,climb.body.radius) : null;
      const y = leg.surface ? surfaceTop : plannedY;
      if ((leg.surface && (surfaceTop == null || Math.abs(surfaceTop-climb.feetY)>0.25+1e-8 || Math.abs(surfaceTop-plannedY)>0.25+1e-8)) || !hopClear(point, y, c, climb.body)) {
        // A changed collider invalidates the prechecked flight. Use safe
        // grounded recovery, never the old cliff-fall interpolation.
        obstacleDebug.blocked++;
        settleObstacleRecord(c, climb);
        return 'blocked';
      }
      c.x = point.x * deps.TILE; c.y = point.z * deps.TILE; climb.surfaceY = climb.feetY = y;
    }
    climb.t = end;
    if (end < leg.duration) return 'moving';
    // Removing a rock or raising a floor during flight must not leave a
    // floating intermediate or a final landing on a changed solid tile.
    const p = leg.to, tile = tileAtPx(grid(), p.x * deps.TILE, p.z * deps.TILE);
    const supportY = p.kind === 'rock' && String(tile?.type).toLowerCase() === 'rock'
      ? (climb.legs.some(l => l.surface) ? rockSurfaceAt(p.x,p.z,climb.originSurfaceY,climb.body.radius) : window.ProjectileTileCover?.coverTop?.(tile, Math.floor(p.x), Math.floor(p.z)))
      : p.kind === 'ground' ? groundHopPoint(c, p.x, p.z)?.y : null;
    if (!Number.isFinite(supportY) || Math.abs(supportY - p.y) > 0.045) {
      obstacleDebug.blocked++; settleObstacleRecord(c, climb); return 'blocked';
    }
    if (climb.legIndex + 1 < climb.legs.length) {
      climb.legIndex++; climb.t = 0; if (!leg.surface) obstacleDebug.rockLandings++;
      return 'moving'; // Next frame moves across the continuous top or takes off from its far edge.
    }
    obstacleDebug.completed++;
    c._obstacleHopRetry=null; // Successful traversal does not penalize the next distinct obstacle.
    return 'landed';
  }
  function advanceObstacleHop(c, dt) {
    const result = advanceObstacleRecord(c, c._cliffClimb, dt);
    if (result === 'landed') land(c, false);
    else if (result === 'blocked') { c._cliffClimb = null; c._cliffClimbCooldownT = RETRY_COOLDOWN_S; }
  }
  function settleObstacleRecord(c, climb) {
    if (!climb?.obstacleHop || c.tzatzulCapturedBy) return false;
    // Prefer the proven takeoff. If terrain changed, try the final landing,
    // then a bounded local ground recovery. Never inspect another area's grid.
    let x = climb.originX, y = climb.originY;
    if (deps && c.areaId === deps.getCurrentArea()) {
      const body = climb.body || obstacleBody(c);
      const safe = (px, py) => {
        const point = groundHopPoint(c, px / deps.TILE, py / deps.TILE);
        return point && hopClear(point, point.y, c, body);
      };
      if (!safe(x, y)) {
        if (safe(climb.endX, climb.endY)) { x = climb.endX; y = climb.endY; }
        else {
          let found = false;
          for (let radius = 0.5; radius <= 2 && !found; radius += 0.5) {
            for (let i = 0; i < 8; i++) {
              const angle = i * Math.PI / 4;
              const px = climb.originX + Math.cos(angle) * radius * deps.TILE;
              const py = climb.originY + Math.sin(angle) * radius * deps.TILE;
              if (safe(px, py)) { x = px; y = py; found = true; break; }
            }
          }
          if (!found) obstacleDebug.settleFallbacks++; // Entire local ground changed; retain original recovery coordinate for native unstuck handling.
        }
      }
    }
    c.x = x; c.y = y;
    const ground = deps && c.areaId === deps.getCurrentArea() ? groundHopPoint(c, x / deps.TILE, y / deps.TILE)?.y : null;
    climb.surfaceY = climb.feetY = Number.isFinite(ground) ? ground : climb.originSurfaceY;
    c.vx = 0; c.vy = 0;
    return true;
  }
  function settleObstacleHop(c) {
    const climb = c?._cliffClimb;
    if (!climb?.obstacleHop) return false;
    settleObstacleRecord(c, climb);
    c._cliffClimb = null; c._cliffRouteTravel = null;
    return true;
  }

  function navigate(c, goalX, goalY, speed, dt, allowObstacleHop = true) {
    if (!deps || !c || ![goalX, goalY, c.x, c.y].every(Number.isFinite)) return false;
    if (!deps.isZoneArea(deps.getCurrentArea()) || c.areaId !== deps.getCurrentArea()) return false;
    if (c._cliffClimb || c._cliffRouteTravel) {
      // Passive herds and companion animals use moveCreatureToward instead
      // of the hostile AI's dedicated update seam. Advance their climbs here
      // too, rather than leaving them frozen on the first marked hold.
      update(c, dt, null);
      return true;
    }
    if (c.health <= 0 || c.prone || c.knockbackT > 0 || c.onBranch) return false;
    if (allowObstacleHop && tryObstacleHop(c, goalX, goalY, speed)) return true; // Low obstacles precede costly cliff/ground detours.
    const net = networkForCurrentArea();
    if (!net) return false;
    if (tryCompanionLedgeDrop(c, goalX, goalY, net)) return true; // Mirrored falls outrank the longer return-to-climb route.
    if (tryIntentionalLedgeDrop(c, goalX, goalY, net)) return true; // Wildlife also chooses safe downhill shortcuts during travel or escape.
    const fromC = Math.floor(c.x / deps.TILE), fromR = Math.floor(c.y / deps.TILE);
    const goalC = Math.floor(goalX / deps.TILE), goalR = Math.floor(goalY / deps.TILE);
    const edge = window.CliffRouteNetwork.toward(net, fromC, fromR, goalC, goalR);
    if (edge && (wallExcluded(c, edge.route) ||
        (window.CliffRouteNetwork.feasibleForBudget &&
         !window.CliffRouteNetwork.feasibleForBudget(edge.route, WALL_BUDGET)))) {
      c._cliffEntryPath = null; c._cliffEntryKey = null;
      return false; // Infeasible/excluded route: ground replan picks an alternate.
    }
    if (!edge) {
      c._cliffEntryPath = null;
      c._cliffEntryKey = null;
      return false;
    }
    return walkToEntry(c, goalX, goalY, speed, dt, edge.route, edge.entry, net);
  }

  window.CreatureCliffClimb = {
    init,
    update,
    navigate,
    knockOff,
    isClimbing: c => !!(c?._cliffClimb || c?._cliffWall),
    isOnWall: c => window.CliffWallTravel?.isOnWall?.(c) ?? !!(c?._cliffWall && c?._cliffClimb?.wall),
    wallSession: c => c?._cliffWall?.session || null,
    wallExcluded,
    tryCompanionLedgeDrop, // Exposed for deterministic regression tests and mobile diagnostics.
    tryIntentionalLedgeDrop,
    settleObstacleHop,
    planObstacleHop, advanceObstacleRecord, settleObstacleRecord, // Shared with the player mount's own movement owner.
    get debug() { return { ...debug, ...entryDebug, obstacleHops: { ...obstacleDebug } }; },
  };
})();
