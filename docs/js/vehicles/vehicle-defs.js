// Vehicle data only: dimensions, seats, gait speeds and draft profiles (docs/architecture/vehicles-wagon.md).
// Lengths are world tiles, speeds tiles/second, angles radians. These are the numbers to tune for feel.
(function (root) {
  'use strict';
  const RUN = 238 / 55; // Player full run (game.js MOVE_SPEED / TILE).

  const wagon = {
    hitchToAxle: 1.6,      // Trailer length: larger swings wider and reacts later.
    hitchToAnimal: 1.05,   // Animal centre ahead of the hitch.
    maxArticulation: 70 * Math.PI / 180, // Jackknife stop.
    gaitSpeed: [0, RUN * 0.55, RUN, RUN * 1.25], // halt, walk, trot, canter
    reverseSpeed: RUN * 0.3,
    accel: 2.6,
    coast: 2.2,            // Slowing to a lower gait.
    brake: 6,
    turnRateStill: 2.4,    // Animal turn rate at rest...
    turnRateFast: 1.0,     // ...and at canter.
    offRoadSpeed: 0.75,
    canterSeconds: 12,     // Full stamina at canter.
    recoverSeconds: 16,    // Empty to full at walk or halt.
    maxStep: 0.42,         // Same step limit as walking.
    // Drift: hold the reins hard over at a canter and the rear swings out past the animal's line.
    drift: {
      steer: 0.8,          // Stick needed to break loose...
      hold: 0.22,          // ...held this long, so a tap is still an ordinary turn.
      keepSteer: 0.5,      // Ease below this to recover.
      minSpeed: 0.7,       // Share of canter speed needed.
      angle: 52 * Math.PI / 180,
      stiffness: 49,       // Spring driving the swing.
      grip: 8.4,           // Damping while drifting...
      recover: 4.6,        // ...and after, lower so the wagon fishtails once as it catches.
      turnBoost: 1.45,     // The animal cuts tighter while drifting.
      speed: 0.93,         // A little speed scrubbed off.
    },
    // Collision circles. `at` is distance behind the hitch (negative = ahead). Narrower than the art on purpose.
    body: [{ at: -1.05, r: 0.45 }, { at: 0.85, r: 0.62 }, { at: 1.9, r: 0.62 }],
    // Seat offsets from the axle: forward, right, top of seat above ground.
    seats: [
      { id: 'driver', label: 'Driver', fwd: 0.75, right: -0.36, height: 0.92, drives: true },
      { id: 'partner', label: 'Bench', fwd: 0.75, right: 0.36, height: 0.92 },
      { id: 'bedLeft', label: 'Bed left', fwd: -0.45, right: -0.36, height: 0.62 },
      { id: 'bedRight', label: 'Bed right', fwd: -0.45, right: 0.36, height: 0.62 },
    ],
  };

  const drafts = {
    uumkaoii: { label: "Uumkao'ii", speed: 0.88, accel: 0.8, stamina: 1.1, turn: 0.9 },
    nelk: { label: 'Nelk', speed: 1.12, accel: 1.25, stamina: 0.8, turn: 1.2 },
    grehlr: { label: 'Grehlr', speed: 0.96, accel: 1.1, stamina: 1.25, turn: 0.85 },
  };

  const api = Object.freeze({ wagon, drafts });
  root.VehicleDefs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
