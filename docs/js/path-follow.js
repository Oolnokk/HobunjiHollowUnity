// Path following for mounts and wagons (window.PathFollow).
//
// A carrier that is moving along a path "catches on" to it: while the driver
// gives no steering input it follows the path round its bends, keeping to the
// middle. Any manual input takes over at once (the caller resets the follower).
// Crossing a path does not catch: the path has to run well ahead in roughly the
// direction already being travelled. Positions are world tiles, angles radians
// (atan2(z, x)). No THREE or DOM, so it runs in Node tests.
(function (root) {
  'use strict';

  const CATCH_ANGLE = 35 * Math.PI / 180; // How far off the path's line a carrier can be and still catch it.
  const BEND_ANGLE = 100 * Math.PI / 180; // Once caught, how sharp a bend it will take.
  const FAN_STEP = 10 * Math.PI / 180;
  const CATCH_RUN = 6;                    // Tiles of path needed ahead to catch.
  const AXIS_RUN = 8;                     // How far to look when working out which way a path runs.
  const KEEP_RUN = 1.5;                   // Less than this ahead and the path has ended.
  const TURN_COST = 0.8;                  // Tiles of run a radian of turning is worth: straight on at junctions.
  const MAX_ROAD_WIDTH = 6;               // Wider than this is a plaza: no middle to steer for.
  const PROBE = 0.25;

  function create() { return { caught: false }; }
  function reset(state) { state.caught = false; }

  // Grid lookup shared by both carriers: paved tiles, and the ramps roads climb by.
  function isPathTile(tile) { return tile?.type === 'path' || tile?.type === 'ramp'; }

  function runLength(onPath, x, z, angle, limit) {
    const dx = Math.cos(angle), dz = Math.sin(angle);
    let run = 0;
    while (run < limit && onPath(x + dx * (run + PROBE), z + dz * (run + PROBE))) run += PROBE;
    return run;
  }

  // The path's own line here: the direction it runs furthest, nearest the
  // heading on a tie. A carrier crossing a road finds the road's line far off
  // its heading, so does not catch.
  function alongPath(onPath, x, z, heading) {
    let bestRun = 0, bestTurn = Infinity;
    for (let turn = 0; turn <= Math.PI / 2 + 1e-6; turn += FAN_STEP) {
      for (const angle of turn ? [heading + turn, heading - turn] : [heading]) {
        const run = runLength(onPath, x, z, angle, AXIS_RUN);
        if (run > bestRun) { bestRun = run; bestTurn = turn; }
      }
    }
    return bestRun >= CATCH_RUN && bestTurn <= CATCH_ANGLE + 1e-6;
  }

  // Returns the angle to steer, or null to leave the carrier to itself.
  // `onPath(x, z)` says whether that world position is path.
  function course(state, onPath, x, z, heading, lookahead = 3.5) {
    if (!onPath(x, z)) { state.caught = false; return null; }
    if (!state.caught && !alongPath(onPath, x, z, heading)) return null;
    const look = Math.max(state.caught ? lookahead : CATCH_RUN, lookahead);
    const spread = state.caught ? BEND_ANGLE : CATCH_ANGLE;
    let best = null;
    for (let turn = 0; turn <= spread + 1e-6; turn += FAN_STEP) {
      for (const angle of turn ? [heading + turn, heading - turn] : [heading]) {
        const run = runLength(onPath, x, z, angle, look);
        const score = run - turn * TURN_COST;
        if (!best || score > best.score) best = { angle, run, score };
      }
    }
    if (best.run < (state.caught ? KEEP_RUN : CATCH_RUN)) { state.caught = false; return null; }
    state.caught = true;
    // Aim for the middle of the path a little way ahead.
    const reach = Math.min(best.run, lookahead * 0.75);
    const ax = x + Math.cos(best.angle) * reach, az = z + Math.sin(best.angle) * reach;
    const sx = -Math.sin(best.angle), sz = Math.cos(best.angle);
    const right = runLength(onPath, ax, az, best.angle + Math.PI / 2, MAX_ROAD_WIDTH);
    const left = runLength(onPath, ax, az, best.angle - Math.PI / 2, MAX_ROAD_WIDTH);
    const shift = right + left < MAX_ROAD_WIDTH ? (right - left) / 2 : 0;
    const angle = Math.atan2(az + sz * shift - z, ax + sx * shift - x);
    return Math.atan2(Math.sin(angle), Math.cos(angle));
  }

  root.PathFollow = { create, reset, course, isPathTile };
})(typeof window !== 'undefined' ? window : globalThis);
