// Vehicle data only: dimensions, seats, gait speeds and draft profiles (docs/architecture/vehicles-wagon.md).
// Lengths are world tiles, speeds tiles/second, angles radians. These are the numbers to tune for feel.
(function (root) {
  'use strict';
  const RUN = 238 / 55; // Player full run (game.js MOVE_SPEED / TILE).

  const wagon = {
    hitchToAxle: 1.3,      // Trailer length: larger swings wider and reacts later.
    hitchToAnimal: 1.05,   // Animal centre ahead of the hitch.
    maxArticulation: 70 * Math.PI / 180, // Jackknife stop.
    // Riding follows the mount rules (js/mount-system.js): it cruises hands-free, wheat surges it, back brakes.
    // Ownership: ordered at the carpenter, built from the buyer's gold and materials; wagons belong to the world.
    // `wood` is the shared Pine/Shadewood log pool.
    cost: { gold: 1500, wood: 40, bar_nativeCopper: 4 },
    maxOwned: 4,
    cruiseSpeed: RUN * 1.1, // Fallback; in game the live mounted top speed (player run, buffs, training) is used.
    boostRatio: 1.85,      // Peak speed on wheat.
    boostKick: 0.65,       // Share of the missing speed granted on the press.
    boostSeconds: 3.6,
    wheatMax: 6,
    wheatRecoverSeconds: 3.3,
    reverseSpeed: RUN * 0.3,
    // Self-steering round things in the way, and rolling onto its side to slip through gaps.
    assist: { reach: 2.6, rate: 2.2, narrowRadius: 0.36, rollSpeed: 7, hold: 0.45 },
    // Wheels are sized to the draft animal (radius per tile of its standing height), and the whole cart sits that
    // much lower, so a short animal is not dwarfed by it. `radius` is full size.
    wheel: { radius: 0.42, min: 0.2, perHeight: 0.29 },
    wheelTrack: 1.52,      // Between the wheels; a low rock under one of them tips the wagon.
    beamHeight: 0.55,      // The drawbar the wagon rolls around.
    // Jump: animal, hitch and axle each leave the ground in turn and fall on their own, so both hinges see-saw.
    jump: { speed: 5.2, gravity: 11.8, hitchDelay: 0.09, axleDelay: 0.22, bounce: 0.34, impulse: 0.6 },
    accel: 6,
    coast: 5,              // Letting go of the stick.
    brake: 11,
    turnRateStill: 10.5,    // Animal turn rate at rest...
    turnRateFast: 4.4,      // ...and at cruise speed.
    offRoadSpeed: 0.75,
    maxStep: 0.42,         // Same step limit as walking.
    // Drift: hold the reins hard over at speed and the rear swings out past the animal's line.
    drift: {
      steer: 0.8,          // Stick needed to break loose...
      hold: 0.35,          // ...held this long, so a quick turn is still an ordinary one.
      keepSteer: 0.5,      // Ease below this to recover.
      minSpeed: 0.7,       // Share of cruise speed needed.
      angle: 52 * Math.PI / 180,
      stiffness: 49,       // Spring driving the swing.
      grip: 8.4,           // Damping while drifting...
      recover: 4.6,        // ...and after, lower so the wagon fishtails once as it catches.
      turnBoost: 1.15,     // The animal cuts tighter while drifting.
      speed: 0.93,         // A little speed scrubbed off.
    },
    // Collision circles. `at` is distance behind the hitch (negative = ahead). Narrower than the art on purpose.
    body: [{ at: -1.05, r: 0.36 }, { at: 0.85, r: 0.62 }, { at: 2.15, r: 0.62 }],
    // Seat offsets from the axle: forward, right, top of seat above ground.
    seats: [
      { id: 'driver', label: 'Driver', fwd: 0.75, right: -0.36, height: 0.92, drives: true },
      { id: 'partner', label: 'Front bench', fwd: 0.75, right: 0.36, height: 0.92 },
      { id: 'bedLeft', label: 'Bed left', fwd: -0.45, right: -0.36, height: 0.62 },
      { id: 'bedRight', label: 'Bed right', fwd: -0.45, right: 0.36, height: 0.62 },
    ],
  };

  // Any Large mountable animal can pull (wagon-garage.js decides who); these are only the species tuned apart from
  // the ordinary draft profile.
  const draft = { speed: 1, accel: 1, stamina: 1, turn: 1 };
  const drafts = {
    uumkaoii: { label: "Uumkao'ii", speed: 0.88, accel: 0.8, stamina: 1.1, turn: 0.9 },
    nelk: { label: 'Nelk', speed: 1.12, accel: 1.25, stamina: 0.8, turn: 1.2 },
    grehlr: { label: 'Grehlr', speed: 0.96, accel: 1.1, stamina: 1.25, turn: 0.85 },
  };

  const draftFor = (kind, label) => drafts[kind] || { label: label || kind, ...draft };

  const api = Object.freeze({ wagon, drafts, draftFor });
  root.VehicleDefs = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
