// Wagon motion: a draft animal (tractor) pulling a wagon (trailer). No THREE or DOM, so it runs in Node tests and,
// later, on a co-op host. Positions are world tiles; (x, z) is the hitch point. Driver input arrives as intents:
// { steer: -1..1, drive, brake, reverse, accelerate, jump, cruiseSpeed?, speedCap? }; accelerate and jump are one
// press each. An empty intent keeps whatever the wagon was doing (a passenger alone aboard).
//
// env: { blocked(x, z, r, fromX, fromZ, airY) -> bool, onRoad(x, z) -> bool, ground?(x, z) -> height }
(function (root) {
  'use strict';
  const STEP = 1 / 60;

  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const approach = (v, target, rate) => v + clamp(target - v, -rate, rate);

  function create(x, z, heading, def, draft) {
    return {
      x, z, heading, wagonHeading: heading, speed: 0, cruising: false, onRoad: false,
      wheat: def.wheatMax, wheatClock: 0, boost: 0, cruise: 0, peak: 0,
      // Heights of the three hinged points; `wait` is the delay before that point takes off.
      lift: [0, 1, 2].map(() => ({ y: null, vy: 0, wait: -1 })), air: false, jumps: 0, landings: 0,
      bump: 0, bumps: 0, travelled: 0, acc: 0, def, draft,
      drifting: false, sliding: false, slideVel: 0, steerHold: 0, drifts: 0, // sliding covers the drift and its fishtail.
    };
  }

  // Circle centres for the pose, animal first. `at` > 0 lies behind the hitch along the wagon.
  function circles(def, x, z, heading, wagonHeading) {
    return def.body.map(c => {
      const h = c.at < 0 ? heading : wagonHeading;
      return { x: x - Math.cos(h) * c.at, z: z - Math.sin(h) * c.at, r: c.r };
    });
  }

  // A pose is accepted if no circle that is currently clear becomes blocked. Circles already overlapping
  // (bad spawn, something placed on top of us) may move freely, so the wagon can always work its way out.
  function poseClear(state, env, x, z, heading, wagonHeading) {
    const airY = state.air ? state.lift[1].y : undefined;
    const now = circles(state.def, state.x, state.z, state.heading, state.wagonHeading);
    const next = circles(state.def, x, z, heading, wagonHeading);
    return next.every((c, i) => !env.blocked(c.x, c.z, c.r, now[i].x, now[i].z, airY)
      || env.blocked(now[i].x, now[i].z, now[i].r, now[i].x, now[i].z, airY));
  }

  // `bend` (wagon heading minus animal heading) overrides the trailer rule while the wagon is sliding.
  function pose(state, turn, dt, bend) {
    const def = state.def, travel = state.speed * dt;
    let heading = wrap(state.heading + turn);
    const x = state.x + Math.cos(heading) * travel;
    const z = state.z + Math.sin(heading) * travel;
    let wagonHeading = state.wagonHeading;
    if (bend !== undefined) {
      wagonHeading = wrap(heading + bend);
    } else if (state.speed >= 0) {
      wagonHeading = wrap(wagonHeading + (travel / def.hitchToAxle) * Math.sin(wrap(heading - wagonHeading)));
      const bend = wrap(heading - wagonHeading);
      if (Math.abs(bend) > def.maxArticulation) {
        // Standing still, the animal cannot turn past the shafts; moving, the wagon is dragged round.
        if (travel > 1e-6) wagonHeading = wrap(heading - Math.sign(bend) * def.maxArticulation);
        else heading = wrap(wagonHeading + Math.sign(bend) * def.maxArticulation);
      }
    } else {
      // Backing a trailer for real is fiddly and not fun: steer the wagon directly and let the animal follow.
      wagonHeading = wrap(wagonHeading + turn);
      heading = wrap(wagonHeading + wrap(state.heading - state.wagonHeading) * Math.exp(-4 * dt));
      return {
        x: state.x + Math.cos(wagonHeading) * travel, z: state.z + Math.sin(wagonHeading) * travel,
        heading, wagonHeading,
      };
    }
    return { x, z, heading, wagonHeading };
  }

  function commit(state, p) {
    state.travelled += Math.hypot(p.x - state.x, p.z - state.z);
    state.x = p.x; state.z = p.z; state.heading = p.heading; state.wagonHeading = p.wagonHeading;
  }

  function endSlide(state) { state.drifting = false; state.sliding = false; state.slideVel = 0; }

  // Returns the wagon's bend while it is sliding, or undefined when the ordinary trailer rule applies. Positive
  // bend for a positive turn: the wagon points further into the corner than the animal, so its rear is outside.
  function slide(state, steer, dt) {
    const def = state.def, d = def.drift;
    const fast = !state.air && state.speed >= state.cruise * d.minSpeed;
    state.steerHold = fast && Math.abs(steer) >= d.steer ? state.steerHold + dt : 0;
    if (!state.drifting && state.steerHold >= d.hold) {
      state.drifting = true;
      state.drifts++;
      if (!state.sliding) state.slideVel = 0;
      state.sliding = true;
    } else if (state.drifting && (!fast || Math.abs(steer) < d.keepSteer)) {
      state.drifting = false;
    }
    if (!state.sliding) return undefined;
    if (state.speed <= 0.3) { endSlide(state); return undefined; }
    const bend = wrap(state.wagonHeading - state.heading);
    const target = state.drifting ? Math.sign(steer) * d.angle : 0;
    state.slideVel += ((target - bend) * d.stiffness - state.slideVel * (state.drifting ? d.grip : d.recover)) * dt;
    const next = clamp(bend + state.slideVel * dt, -def.maxArticulation, def.maxArticulation);
    if (!state.drifting && Math.abs(next) < 0.05 && Math.abs(state.slideVel) < 0.3) { endSlide(state); return undefined; }
    return next;
  }

  // Wheat urges the animal on, exactly as it does a mount.
  function spendWheat(state) {
    if (state.wheat <= 0) return false;
    state.wheat--;
    state.wheatClock = 0;
    return true;
  }
  function accelerate(state) {
    if (!spendWheat(state)) return;
    state.speed += Math.max(0, state.peak - state.speed) * state.def.boostKick;
    state.boost = state.def.boostSeconds;
    state.cruising = true;
  }
  function jump(state) {
    const j = state.def.jump;
    if (state.air || !spendWheat(state)) return;
    state.jumps++;
    state.air = true;
    state.lift[0].wait = 0; state.lift[1].wait = j.hitchDelay; state.lift[2].wait = j.axleDelay;
    if (state.speed >= 0) state.speed = Math.max(state.speed, Math.min(state.peak, state.speed + state.cruise * j.impulse));
    state.cruising = true;
  }

  function heights(state, env, dt) {
    const def = state.def, j = def.jump;
    const along = (dist, h) => ({ x: state.x + Math.cos(h) * dist, z: state.z + Math.sin(h) * dist });
    const points = [along(def.hitchToAnimal, state.heading), along(0, 0), along(-def.hitchToAxle, state.wagonHeading)];
    let air = false;
    state.lift.forEach((p, i) => {
      const ground = env.ground?.(points[i].x, points[i].z) || 0;
      if (p.y === null) p.y = ground;
      if (p.wait >= 0) {
        air = true;
        p.wait -= dt;
        if (p.wait >= 0) { p.y = ground; return; }
        p.vy = j.speed;
      }
      if (p.vy === 0 && p.y - ground < 0.25) { p.y = ground; return; } // Rolling: follow slopes and steps.
      p.vy -= j.gravity * dt;
      p.y += p.vy * dt;
      if (p.y <= ground) {
        if (i === 2 && p.vy < -2) state.landings++;
        p.y = ground;
        p.vy = p.vy < -1.6 ? -p.vy * j.bounce : 0;
      }
      if (p.vy !== 0) air = true;
    });
    state.air = air;
  }

  function tick(state, input, env, dt) {
    const def = state.def, draft = state.draft;
    state.onRoad = !!env.onRoad?.(state.x, state.z);
    state.bump = Math.max(0, state.bump - dt);
    state.cruise = (input.cruiseSpeed || def.cruiseSpeed) * draft.speed * (state.onRoad ? 1 : def.offRoadSpeed);
    state.peak = state.cruise * def.boostRatio;
    state.boost = Math.max(0, state.boost - dt);
    if (state.boost <= 0 && !state.air && state.wheat < def.wheatMax) {
      state.wheatClock += dt;
      if (state.wheatClock >= def.wheatRecoverSeconds) { state.wheatClock -= def.wheatRecoverSeconds; state.wheat++; }
    }

    if (input.brake || input.reverse) { state.cruising = false; state.boost = 0; }
    else if (input.drive) state.cruising = true;
    let target = state.cruising ? (state.boost > 0 ? state.peak : state.cruise) : 0;
    if (input.reverse && state.speed <= 0.01) target = -def.reverseSpeed;
    if (state.drifting) target *= def.drift.speed;
    if (input.speedCap) target = Math.min(target, input.speedCap);
    let rate = def.accel * draft.accel;
    if (input.brake) rate = def.brake;
    else if (target >= 0 && state.speed > target) rate = state.cruising ? def.coast * 0.5 : def.coast; // Surges fade gently.
    if (!state.air || input.brake) state.speed = approach(state.speed, target, rate * dt);

    const fast = clamp(Math.abs(state.speed) / def.cruiseSpeed, 0, 1);
    const turnRate = (def.turnRateStill + (def.turnRateFast - def.turnRateStill) * fast) * draft.turn;
    const steer = clamp(input.steer || 0, -1, 1);
    let turn = steer * turnRate * dt;

    if (Math.abs(state.speed) < 1e-5 && !turn) { endSlide(state); heights(state, env, dt); return; }
    const bend = slide(state, steer, dt);
    if (state.drifting) turn *= def.drift.turnBoost;
    if (bend !== undefined) {
      const swung = pose(state, turn, dt, bend);
      if (poseClear(state, env, swung.x, swung.z, swung.heading, swung.wagonHeading)) { commit(state, swung); heights(state, env, dt); return; }
      endSlide(state); // No room for the rear to swing: grip again and carry on as an ordinary turn.
      state.steerHold = 0;
    }
    const wanted = pose(state, turn, dt);
    if (poseClear(state, env, wanted.x, wanted.z, wanted.heading, wanted.wagonHeading)) { commit(state, wanted); heights(state, env, dt); return; }
    // Nudge round near misses before calling it a collision, so corners do not snag.
    if (state.speed > 0) {
      for (const deflect of [0.05, -0.05, 0.11, -0.11, 0.2, -0.2]) {
        const p = pose(state, turn + deflect, dt);
        if (!poseClear(state, env, p.x, p.z, p.heading, p.wagonHeading)) continue;
        commit(state, p);
        state.speed *= 0.995;
        heights(state, env, dt);
        return;
      }
    }
    if (Math.abs(state.speed) > 0.6) { state.bump = 0.35; state.bumps++; }
    state.speed = 0;
    state.cruising = false;
    state.boost = 0;
    endSlide(state);
    heights(state, env, dt);
  }

  // Runs whole fixed steps so handling is the same at any frame rate. Press intents apply on the first step only;
  // if a frame is too short for a step they are kept for the next one.
  function step(state, input, env, dt) {
    if (input.accelerate) state.pendingBoost = true;
    if (input.jump) state.pendingJump = true;
    state.acc = Math.min(state.acc + dt, 0.25);
    while (state.acc >= STEP) {
      state.acc -= STEP;
      tick(state, input, env, STEP);
      if (state.pendingBoost) accelerate(state); // After tick: cruise and peak speeds are current.
      if (state.pendingJump) jump(state);
      state.pendingBoost = state.pendingJump = false;
    }
    return state;
  }

  const api = Object.freeze({ create, step, circles });
  root.WagonSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
