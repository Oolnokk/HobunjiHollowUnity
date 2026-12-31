// Going over a low wall you have climbed up to look over (window.WallTumble): the back ramp of a barricade
// (js/combat/battle-barricades.js). Wagon side boards are climbed from inside the bed, and the wagon throws a
// rider over them itself for a peek/vertical lunge or a prone launch (js/vehicles/wagon-prototype.js), so they are not a perch here.
//
// Walking and dodging stop at the top of the climb. Only three things carry the player over: a knockback, a melee
// attack's lunge, or an intentional jump. Jumps are ordinary free jumps (js/player-jump.js); this file turns the
// other two, when they head into the wall, into a short tumbling flight over it.
// Local player only; a co-op guest's body is moved by its own client.
(() => {
  'use strict';
  const TOWARD = 0.5;      // cos 60°: the shove or lunge has to head into the wall, not along it.
  const OVER = 0.03;       // Start just above the top, so the wall's own collider is already cleared.
  const HOP = 2.6;         // Upward speed of the tumble.
  const CLEAR_S = 0.38;    // Past the wall before the arc drops back below its top.
  let deps = null;
  const debug = { tumbles: 0, last: null };

  // `wall`: { dirX, dirZ } unit vector into the wall, topY, landY, across (tiles to land), clear (tiles to get past).
  // opts.hop overrides the upward speed (a prone launch off a wagon bed adds vertical movement);
  // opts.prone marks the flight a prone fall without PlayerJump.knockProne zeroing that added rise.
  function launch(wall, cause, carryX = 0, carryZ = 0, opts = {}) {
    const p = deps?.player, T = deps?.TILE;
    if (!p || !window.PlayerJump?.beginFlight) return false;
    const gravity = window.PlayerJump.config.gravity;
    const hop = Number.isFinite(opts.hop) && opts.hop > 0 ? opts.hop : HOP;
    const feet = Number.isFinite(p.physicalFeetY) ? p.physicalFeetY : wall.landY;
    const y = Math.max(feet, wall.topY + OVER);
    const airtime = (hop + Math.sqrt(hop * hop + 2 * gravity * Math.max(0, y - wall.landY))) / gravity;
    const speed = Math.max(wall.across / airtime, wall.clear / CLEAR_S);
    const x = p.x / T, z = p.y / T;
    if (!window.PlayerJump.beginFlight({
      x, z, y, vy: hop, safeX: x, safeZ: z, vx: wall.dirX * speed + carryX, vz: wall.dirZ * speed + carryZ,
      ...(opts.prone ? { proneFall: true, proneFallStartY: y, noGrab: true } : null),
    }, { source: 'tumbled over a wall', deliberate: !opts.prone })) return false;
    // The flight is the new movement owner: whatever threw the player is spent.
    p.lunging = false; p.lungeHopCurrent = 0; p.lungeFlightWorldY = null; p.lungeLandingPending = false;
    p.knockbackT = 0; p.knockbackVX = 0; p.knockbackVY = 0;
    p.proneThrowT = 0; p.proneThrowVX = 0; p.proneThrowVY = 0;
    window.KnockbackCollisionImpact?.cancel?.(p);
    debug.tumbles++; debug.last = cause;
    return true;
  }

  // What is throwing the player right now: { x, y (unit), distance (tiles left to travel), cause }, or null.
  function impulse(p, tile) {
    let vx = 0, vy = 0, seconds = 0, cause = 'knockback';
    if (p.knockbackT > 0) { vx = p.knockbackVX; vy = p.knockbackVY; seconds = p.knockbackT; }
    else if (p.proneThrowT > 0) { vx = p.proneThrowVX; vy = p.proneThrowVY; seconds = p.proneThrowT; }
    else if (p.lunging) { vx = p.lungeDirX; vy = p.lungeDirY; cause = 'lunge'; }
    const length = Math.hypot(vx, vy);
    if (!(length > 1e-6)) return null;
    const distance = cause === 'lunge'
      ? (p.lungeDistancePx || 0) * (p.lungeDur > 0 ? p.lungeT / p.lungeDur : 1) / tile
      : length * seconds / tile;
    return { x: vx / length, y: vy / length, distance, cause };
  }

  // Before the game moves the player: is a shove or lunge about to run into the wall they are looking over?
  function tick() {
    const p = deps?.player;
    if (!p || !(p.health > 0) || p._freeJump?.phase === 'air') return false;
    const push = impulse(p, deps.TILE);
    if (!push) return false;
    const x = p.x / deps.TILE, z = p.y / deps.TILE;
    const wall = window.BattleBarricades?.perchAt?.(deps.getCurrentArea(), x, z);
    if (!wall || push.x * wall.dirX + push.y * wall.dirZ < TOWARD) return false;
    return launch(wall, push.cause);
  }

  window.WallTumble = {
    init(injected) { deps = injected; },
    tick, launch, impulse, debugSnapshot: () => ({ ...debug }),
  };
})();
