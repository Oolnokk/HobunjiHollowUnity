// Walking about in the wagon bed. The walker's position and footholds are kept in the wagon's own frame, so planted
// feet ride its pitch and roll; the leg IK reaches them while the upper body stays upright in the world, which leaves
// aiming and attacks exactly as they are on the ground. Purely presentation apart from where the player stands.
(() => {
  'use strict';
  const BED = { minU: -0.78, maxU: 0.5, halfW: 0.42 }; // Walkable rectangle, wagon-local (+u forward, +w right).
  let TOP = 0.62;              // Bed surface above the wagon group's origin. Both follow the authored chassis: fit().
  const WALK = 1.7;            // Tiles per second; a bed is no place to run.
  const BODY = 0.18, CARGO = 0.2;
  const STRIDE = 0.17;         // A foot steps once its resting spot has drifted this far.
  const STEP_SECONDS = 0.16, LIFT = 0.11;

  let scratch = null;
  function tools() {
    const T = window.THREE;
    scratch ||= { a: new T.Vector3(), b: new T.Vector3(), q: new T.Quaternion(), yaw: new T.Quaternion(), up: new T.Vector3(0, 1, 0), euler: new T.Euler(), targets: { left: new T.Vector3(), right: new T.Vector3() } };
    return scratch;
  }

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function create(u, w) {
    return { u: clamp(u, BED.minU, BED.maxU), w: clamp(w, -BED.halfW, BED.halfW), vu: 0, vw: 0, walkX: 0, walkZ: 0, feet: null, legs: null, anatomy: null };
  }

  // Move by a world-space intent {x, y, strength}; `heading` is the wagon's, `loads` are occupied cargo spots.
  function walk(state, intent, heading, dt, loads) {
    const speed = WALK * (intent?.strength || 0);
    const x = (intent?.x || 0) * speed, z = (intent?.y || 0) * speed;
    const cos = Math.cos(heading), sin = Math.sin(heading);
    state.vu = x * cos + z * sin;
    state.vw = -x * sin + z * cos;
    const wasU = state.u, wasW = state.w;
    let u = state.u + state.vu * dt, w = state.w + state.vw * dt;
    for (const load of loads) { // Step round what is stacked there.
      const du = u - load.u, dw = w - load.w, d = Math.hypot(du, dw), room = BODY + CARGO;
      if (d < room && d > 1e-5) { u = load.u + du / d * room; w = load.w + dw / d * room; }
    }
    state.u = clamp(u, BED.minU, BED.maxU);
    state.w = clamp(w, -BED.halfW, BED.halfW);
    // Walking actually achieved, in world axes: a jump's momentum must not count it (steering adds it again).
    const du = dt > 0 ? (state.u - wasU) / dt : 0, dw = dt > 0 ? (state.w - wasW) / dt : 0;
    state.walkX = du * cos - dw * sin;
    state.walkZ = du * sin + dw * cos;
  }

  // World position of a bed point. The wagon group must have current matrices.
  function point(wagon, u, w, out) { return out.set(u, TOP, w).applyMatrix4(wagon.matrixWorld); }

  // Where the body stands: low enough for the lower foot to reach, so the higher one bends its knee.
  function stance(state, wagon, out) {
    const t = tools();
    wagon.updateWorldMatrix(true, false);
    const at = point(wagon, state.u, state.w, t.b);
    out.x = at.x; out.y = at.y; out.z = at.z; // `out` is any {x, y, z}.
    for (const foot of state.feet || []) out.y = Math.min(out.y, point(wagon, foot.u, foot.w, t.b).y);
    return out;
  }

  // Put both feet on the bed with the existing two-bone leg IK. Call after the body has been placed and turned.
  function poseFeet(state, legs, wagon, bodyYaw, dt) {
    if (!legs?.applyWorldFootTargets || !legs.group) return;
    const t = tools();
    if (state.legs !== legs) { state.legs = legs; state.anatomy = legs.motionAnatomy(); state.feet = null; } // Rebuilt avatar, new bones.
    const root = legs.group;
    root.updateWorldMatrix(true, false);
    wagon.updateWorldMatrix(true, false);
    const rest = state.anatomy.map(leg => { // Where each foot would stand on flat ground, in the wagon's frame.
      wagon.worldToLocal(t.a.copy(leg.ankle).applyMatrix4(root.matrixWorld));
      return { u: t.a.x, w: t.a.z };
    });
    state.feet ||= rest.map(spot => ({ u: spot.u, w: spot.w, fromU: 0, fromW: 0, toU: 0, toW: 0, t: 1 }));

    // Ankle height above the sole, plus the leg group's stance sink (the body is lowered by the same amount afterwards).
    const scaleY = root.getWorldScale(t.a).y;
    const parentScaleY = root.parent ? root.parent.getWorldScale(t.b).y : 1;
    const sink = root.position.y * parentScaleY;
    wagon.getWorldQuaternion(t.q);
    t.euler.setFromQuaternion(t.q, 'YXZ');
    t.yaw.setFromAxisAngle(t.up, t.euler.y);
    t.q.multiply(t.yaw.invert()); // The bed's tilt alone...
    t.q.multiply(t.yaw.setFromAxisAngle(t.up, bodyYaw)); // ...under feet that face the way the body does.

    for (let i = 0; i < 2; i++) {
      const foot = state.feet[i], spot = rest[i], other = state.feet[1 - i];
      let lift = 0;
      if (foot.t < 1) {
        foot.t = Math.min(1, foot.t + dt / STEP_SECONDS);
        foot.u = foot.fromU + (foot.toU - foot.fromU) * foot.t;
        foot.w = foot.fromW + (foot.toW - foot.fromW) * foot.t;
        lift = Math.sin(Math.PI * foot.t) * LIFT;
      } else {
        const drift = Math.hypot(foot.u - spot.u, foot.w - spot.w);
        if (drift > 0.6) { foot.u = spot.u; foot.w = spot.w; } // Teleport or sharp turn: no long glide.
        else if (drift > STRIDE && other.t >= 1) { // One foot stays planted while the other swings.
          foot.fromU = foot.u; foot.fromW = foot.w;
          foot.toU = spot.u + state.vu * STEP_SECONDS * 0.6; foot.toW = spot.w + state.vw * STEP_SECONDS * 0.6;
          foot.t = 0;
        }
      }
      const side = state.anatomy[i].side, target = t.targets[side];
      point(wagon, foot.u, foot.w, target);
      target.y += state.anatomy[i].ankle.y * scaleY + sink + lift;
    }
    legs.applyWorldFootTargets(t.targets, t.q, false, true);
    legs.pants?.update?.();
  }

  function fit({ top, minU, maxU, halfW }) {
    TOP = top;
    BED.minU = minU; BED.maxU = Math.max(minU, maxU); BED.halfW = Math.max(0, halfW);
  }

  window.WagonDeck = { BED, get TOP() { return TOP; }, fit, create, walk, point, stance, poseFeet };
})();
