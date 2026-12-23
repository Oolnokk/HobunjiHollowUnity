// Companion AoE dodge — animal companions roll out of announced area effects.
// Each throwable owner reports where its own blast is going to land
// (AlchemyFlasks.pendingSplashes, Shattercasks.pendingBlasts,
// HronalWitchBombs.pendingBlasts); this module only decides when a companion
// reacts and moves it. A flask or Shattercask thrown by the companion's own
// master is known the instant the throw is committed: no reaction delay and no
// Stamina gate. Anything else needs REACTION_S and enough Stamina.
// Enemy (Beastmaster) pets only get the own-master case.
(() => {
  'use strict';

  const SPEED_PX_S = 600; // Same travel speed as the enemy dodge roll.
  const ROLL_PX = 132; // One full body roll per enemy-dodge-length of travel.
  const REACTION_S = 0.25; // Delay before noticing a blast nobody "told" the animal about.
  const STAMINA_COST = 18;
  const IFRAME_MS = 380;
  const BODY_TILES = 0.45; // Clearance beyond the blast edge for the animal's own width.
  const DIRECTIONS = 16;

  let deps = null; // { TILE, canOccupy(x,y,radiusPx), sweptMove, tickFootsteps, random }
  let lastEvent = null;
  let escapeCount = 0;

  function init(injected) { deps = injected; }

  function pendingThreats() {
    return [window.AlchemyFlasks?.pendingSplashes?.(), window.Shattercasks?.pendingBlasts?.(), window.HronalWitchBombs?.pendingBlasts?.()];
  }

  // Fire counts only while the animal is standing in it; keepOut stops it walking back.
  const fireUnder = c => window.PersistentGroundFire?.patchesAt?.(c.areaId, c.x / deps.TILE, c.y / deps.TILE);

  // Threats this companion is currently allowed to act on, as pixel circles.
  function knownThreats(c, dt, master) {
    const known = [];
    let seen = null;
    for (const list of [...pendingThreats(), fireUnder(c)]) {
      for (const threat of list || []) {
        if (threat.area !== c.areaId) continue;
        const fromMaster = threat.masterThrow === true && threat.source === master;
        if (!fromMaster) {
          if (c.banditCompanion && !threat.hazard) continue;
          seen ||= {};
          seen[threat.id] = (c._aoeSeen?.[threat.id] || 0) + dt;
          if (seen[threat.id] < REACTION_S) continue;
        }
        known.push({ id: threat.id, x: threat.x * deps.TILE, y: threat.z * deps.TILE, r: (threat.radius + BODY_TILES) * deps.TILE, fromMaster, hazard: threat.hazard === true });
      }
    }
    c._aoeSeen = seen;
    return known;
  }

  const inside = (t, x, y) => Math.hypot(x - t.x, y - t.y) < t.r;
  const depth = (threats, x, y) => threats.reduce((sum, t) => sum + Math.max(0, t.r - Math.hypot(x - t.x, y - t.y)), 0);

  // Travel along (dx,dy) needed to leave every circle, including ones entered on the way.
  function exitDistance(threats, x, y, dx, dy) {
    let s = 0;
    for (let pass = 0; pass <= threats.length; pass++) {
      let next = s;
      for (const t of threats) {
        const px = x + dx * s, py = y + dy * s;
        if (!inside(t, px, py)) continue;
        const ox = px - t.x, oy = py - t.y, along = ox * dx + oy * dy;
        next = Math.max(next, s - along + Math.sqrt(Math.max(0, along * along - (ox * ox + oy * oy - t.r * t.r))) + 2);
      }
      if (next === s) break;
      s = next;
    }
    return s;
  }

  const occupy = (x, y) => deps.canOccupy(x, y, deps.TILE * 0.32);

  // Shortest reachable way out; if terrain blocks every exit, the least exposed spot.
  function plan(c, threats) {
    let best = null;
    for (let i = 0; i < DIRECTIONS; i++) {
      const angle = i / DIRECTIONS * Math.PI * 2, dx = Math.cos(angle), dy = Math.sin(angle);
      const distance = exitDistance(threats, c.x, c.y, dx, dy);
      const end = deps.sweptMove(c.x, c.y, c.x + dx * distance, c.y + dy * distance, occupy);
      const left = depth(threats, end.x, end.y);
      if (!best || left < best.left - 1 || (left <= best.left + 1 && distance < best.distance)) best = { x: end.x, y: end.y, distance, left };
    }
    return best && best.left < depth(threats, c.x, c.y) - 1 ? best : null;
  }

  function finish(c) {
    const state = c._aoeEscape;
    if (!state) return;
    c._aoeEscape = null;
    c.vx = 0; c.vy = 0;
    const rotation = c.avatarRef?.group?.rotation;
    if (rotation) {
      rotation.x = 0;
      if (state.rotationOrder) rotation.order = state.rotationOrder;
    }
  }

  function blocked(c) {
    return c.health <= 0 || c._downed || c.prone || c.knockbackT > 0 || c._knockbackLedgeAir || c._knockbackLedgeFall
      || c._cliffClimb || c._cliffRouteTravel || c.onBranch || c.tzatzulCapturedBy || c._attachment || c._battleTrapHeld
      || window.Combat?.isStaggered?.(c) === true || window.ResourceSystem?.hasTimedDebuff?.(c, 'knockdown');
  }

  function begin(c, threats) {
    const urgent = threats.some(t => t.fromMaster);
    const free = urgent || threats.some(t => t.hazard); // A burning animal runs whether or not it has the Stamina.
    if (!free && Number.isFinite(c.stamina) && c.stamina < STAMINA_COST) return null;
    window.Combat?.animalAttacks?.cancel?.(c); // Getting out beats finishing a lunge or bite.
    window.Combat?.telegraph?.cancel?.(c);
    window.ResourceSystem?.spendStamina?.(c, STAMINA_COST, 'companion dodge');
    c.invulnUntil = performance.now() + IFRAME_MS;
    const rotation = c.avatarRef?.group?.rotation;
    const state = c._aoeEscape = { rolledPx: 0, target: null, rotationOrder: rotation?.order || null };
    if (rotation?.order) rotation.order = 'YXZ'; // Pitch the roll headward, as enemy animal dodges do.
    escapeCount++;
    lastEvent = { companion: c.id, threat: threats[0].id, informed: urgent };
    window.CombatVocalizations?.playDodge?.(c);
    return state;
  }

  // Movement owner for this frame while the companion is inside a known blast.
  function update(c, dt, master) {
    if (!deps) return null;
    const threats = knownThreats(c, dt, master);
    c._aoeThreats = threats;
    if (blocked(c) || !threats.some(t => inside(t, c.x, c.y))) { finish(c); return null; }
    const fresh = !c._aoeEscape;
    const current = c._aoeEscape?.target;
    const stale = !current || threats.some(t => inside(t, current.x, current.y)) || Math.hypot(current.x - c.x, current.y - c.y) < 1;
    const target = stale ? plan(c, threats) : current;
    if (!target) { finish(c); return null; } // Cornered: leave the animal to its ordinary behaviour.
    const state = fresh ? begin(c, threats) : c._aoeEscape;
    if (!state) return null;
    state.target = target;
    const remaining = Math.hypot(target.x - c.x, target.y - c.y);
    const heavy = window.ResourceSystem?.timedDebuffModifier?.(c, 'dodgeLungeDistance') ?? 1;
    const step = Math.min(remaining, SPEED_PX_S * heavy * Math.max(0, dt));
    const angle = Math.atan2(target.y - c.y, target.x - c.x);
    const moved = deps.sweptMove(c.x, c.y, c.x + Math.cos(angle) * step, c.y + Math.sin(angle) * step, occupy);
    const travelled = Math.hypot(moved.x - c.x, moved.y - c.y);
    c.vx = dt > 0 ? (moved.x - c.x) / dt : 0;
    c.vy = dt > 0 ? (moved.y - c.y) / dt : 0;
    c.x = moved.x; c.y = moved.y; c.facing = angle;
    state.rolledPx += travelled;
    deps.tickFootsteps?.(c, travelled);
    const rotation = c.avatarRef?.group?.rotation;
    if (rotation) rotation.x = state.rolledPx / ROLL_PX * Math.PI * 2;
    if (step > 0.01 && travelled < 0.01) state.target = null; // Something moved into the lane; replan.
    return { handled: true, moving: true, aimAngle: angle };
  }

  const burning = (area, x, y) => window.PersistentGroundFire?.intersects?.(area, x / deps.TILE, y / deps.TILE) === true;

  // Ordinary follow/chase/lunge movement must not carry the animal back into a blast it knows about.
  function keepOut(c, fromX, fromY) {
    if (c.x === fromX && c.y === fromY) return false;
    const blast = c._aoeThreats?.some(t => inside(t, c.x, c.y) && !inside(t, fromX, fromY));
    // Nor step into ground a Fire Flask or Flame Shattercask left burning.
    if (!blast && !(burning(c.areaId, c.x, c.y) && !burning(c.areaId, fromX, fromY))) return false;
    c.x = fromX; c.y = fromY; c.vx = 0; c.vy = 0;
    return true;
  }

  function debugSnapshot() { return { ready: !!deps, escapeCount, lastEvent, pending: pendingThreats().flatMap(list => list || []).map(t => ({ id: t.id, radius: t.radius, masterThrow: t.masterThrow === true })) }; }

  window.CompanionAoeDodge = Object.freeze({ init, update, keepOut, debugSnapshot });
})();
