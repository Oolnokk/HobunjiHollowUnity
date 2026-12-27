// Combat lunges that start off the ground: from a fort roof, deck or prop, or
// from a jump above one. js/player-jump.js owns the body's height before and
// after; this owns it while the lunge flies and until it is back on something.
// Two rules: a lunge begun standing never crosses a railing (only a jump does),
// and the body is never tested against, or dropped to, the ground beneath a
// building it is on top of.
//   player._lungeFromSupport   this lunge is one of these
//   player.lungeFlightWorldY   its feet, until it lands
//   player._lungeDeckY         the floor whose railings still hold it, or null
(() => {
  'use strict';

  const ON_FLOOR = 0.05; // Feet this close to a floor are standing on it.
  let deps = null; // { TILE }

  const jump = () => window.PlayerJump;
  const step = () => jump().config.maxStepUp; // A tilted roof climbs under a level lunge, as it does under a walker.
  const floorAt = (x, y, maxY) => jump().lungeSupportAt(x / deps.TILE, y / deps.TILE, maxY);
  const clearAt = (x, y, feetY) => jump().canOccupyNpcAir(x / deps.TILE, y / deps.TILE, feetY, jump().config.radius, 1.25);

  // The floor at (x, y) that continues `deckY`, or null past its edge. Railing tops are too high to count.
  function deckAt(x, y, deckY) {
    const floor = floorAt(x, y, deckY + step());
    return floor && floor.y >= deckY - step() ? floor.y : null;
  }
  // The same for the whole body: it is off the edge only once no part of it is over the floor.
  function deckUnder(x, y, deckY) {
    const r = jump().config.radius * deps.TILE * 1.2;
    return deckAt(x, y, deckY) ?? deckAt(x - r, y, deckY) ?? deckAt(x + r, y, deckY) ?? deckAt(x, y - r, deckY) ?? deckAt(x, y + r, deckY);
  }
  const railed = (x, y, deckY) => jump().railingBlocks(x / deps.TILE, y / deps.TILE, deckAt(x, y, deckY) ?? deckY);

  // The floor under a lunge at (x, y) whose feet are at or below `feetY`. While
  // railings hold it, their tops (standable, and wider than the bricks) are not it.
  function floorUnder(player, x, y, feetY) {
    const deckY = Number.isFinite(player._lungeDeckY) ? deckAt(x, y, player._lungeDeckY) : null;
    return deckY !== null && deckY <= feetY + step() ? floorAt(x, y, deckY + 0.005) : floorAt(x, y, feetY + step());
  }

  // Where the feet are as a lunge begins, or null when it begins on ordinary ground.
  function startFeetY(player) {
    const flight = player._freeJump;
    if (flight?.phase === 'supported') return flight.feetY;
    if (flight?.phase === 'air' && !flight.external && jump()?.lungeSupportAt) {
      const floor = floorAt(player.x, player.y, flight.feetY + ON_FLOOR);
      return !floor || floor.kind !== 'ground' || flight.launchGround > floor.y + 0.5 ? flight.feetY : null; // Over a roof, or just off one.
    }
    return !flight && player._lungeFromSupport && Number.isFinite(player.lungeFlightWorldY) ? player.lungeFlightWorldY : null; // Chained in the air.
  }

  function begin(player, feetY) {
    const standing = player._freeJump?.phase === 'supported';
    const chained = !player._freeJump && player._lungeFromSupport;
    player._lungeFromSupport = Number.isFinite(feetY);
    player._lungeDeckY = !player._lungeFromSupport ? null : standing ? feetY : chained ? player._lungeDeckY ?? null : null;
    player._lungeRailed = false;
  }

  // The occupancy test for one frame's sweep toward (toX, toY), ending at height endY.
  function sweep(player, toX, toY, endY) {
    const fromX = player.x, fromY = player.y, startY = player.lungeFlightWorldY;
    const dx = toX - fromX, dy = toY - fromY, distSq = dx * dx + dy * dy;
    let feet = startY;
    return (x, y) => {
      const t = distSq > 0 ? Math.max(0, Math.min(1, ((x - fromX) * dx + (y - fromY) * dy) / distSq)) : 1;
      const line = startY + (endY - startY) * t, floor = floorUnder(player, x, y, Math.max(line, feet));
      const at = floor ? Math.max(line, floor.y) : line, deckY = player._lungeDeckY;
      if (Number.isFinite(deckY) && railed(x, y, deckY)) { player._lungeRailed = true; return false; }
      if (!clearAt(x, y, at)) return false;
      feet = at;
      if (Number.isFinite(deckY)) player._lungeDeckY = deckUnder(x, y, deckY);
      return true;
    };
  }

  // After the sweep: feet at `lineY` of the authored flight, but never under the floor
  // there. `priorY` is where they were before it.
  function follow(player, lineY, priorY) {
    const level = Math.abs(player.lungeVerticalTravelUnits) < 0.01 && !(player.lungeHopUnits > 0.01);
    const floor = floorUnder(player, player.x, player.y, Math.max(lineY, priorY));
    player.lungeFlightWorldY = level && Number.isFinite(player._lungeDeckY) ? player._lungeDeckY // Runs down a sloping roof as well as up it.
      : Number.isFinite(floor?.y) ? Math.max(floor.y, lineY) : lineY;
    player.physicalFeetY = player.lungeFlightWorldY;
  }

  // The lunge has ended, however it did. Returns 'supported' once PlayerJump has
  // the body standing again, 'air' while it still has to come down, or null
  // when this was no raised lunge.
  function settle(player) {
    if (!player?._lungeFromSupport || !Number.isFinite(player.lungeFlightWorldY)) return null;
    const feet = player.lungeFlightWorldY, floor = floorUnder(player, player.x, player.y, feet);
    if (floor && feet - floor.y <= ON_FLOOR && feet > floor.y - ON_FLOOR * 3 && !window.BattleTactics?.activeLungeReceipt?.(player)) { // A paid dive lands through its own receipt.
      clear(player);
      if (jump().acceptLungeLanding(floor)) return 'supported';
    }
    player.lungeLandingPending = true;
    return 'air';
  }

  // Feet height between a lunge's end and its landing, else null.
  const aloftY = player => (player._lungeFromSupport && !player.lunging && !player._freeJump && Number.isFinite(player.lungeFlightWorldY) ? player.lungeFlightWorldY : null);

  // Walking, dodging and being shoved in that time: at the height of the feet, not on the ground below.
  function canOccupyAloft(player, x, y) {
    if (Number.isFinite(player._lungeDeckY) && deckUnder(player.x, player.y, player._lungeDeckY) !== null && railed(x, y, player._lungeDeckY)) return false;
    return clearAt(x, y, aloftY(player));
  }

  // What a lunge that ended in the air comes down on: a support as lungeSupportAt gives it, or null.
  const landingFloor = player => floorUnder(player, player.x, player.y, player.lungeFlightWorldY - step() + 0.15);

  // Its fall this frame, down to `floorY` at the lowest.
  function sink(player, floorY, drop) {
    player.lungeFlightWorldY = Math.max(floorY, player.lungeFlightWorldY - drop);
    jump().easeOutOfWall(player.lungeFlightWorldY);
    player.physicalFeetY = player.lungeFlightWorldY;
  }

  function clear(player) {
    if (!player._lungeFromSupport) return;
    player._lungeFromSupport = false;
    player._lungeDeckY = null;
    player.lungeFlightWorldY = null;
    player.lungeLandingPending = false;
    player.lungeFallSpeedUnits = 0;
    player.midairLungeWindowUntilMs = 0;
  }

  window.SupportLunge = Object.freeze({ init(injected) { deps = injected; }, startFeetY, begin, sweep, follow, settle, aloftY, canOccupyAloft, landingFloor, sink, clear });
})();
