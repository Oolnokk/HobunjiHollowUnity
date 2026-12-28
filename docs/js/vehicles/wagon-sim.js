// Wagon motion: a draft animal (tractor) pulling a wagon (trailer). No THREE or DOM, so it runs in Node tests and,
// later, on a co-op host. Positions are world tiles; (x, z) is the hitch point. Driver input arrives as intents:
// { steer: -1..1, gaitUp: bool, gaitDown: bool, brake: bool }, gaitUp/gaitDown true for one step per press.
//
// env: { blocked(x, z, r, fromX, fromZ) -> bool, onRoad(x, z) -> bool }
(function (root) {
  'use strict';
  const STEP = 1 / 60;
  const REVERSE = -1; // gait index; 0 halt, 1 walk, 2 trot, 3 canter

  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const approach = (v, target, rate) => v + clamp(target - v, -rate, rate);

  function create(x, z, heading, def, draft) {
    return {
      x, z, heading, wagonHeading: heading, speed: 0, gait: 0, stamina: 1, onRoad: false,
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
    const now = circles(state.def, state.x, state.z, state.heading, state.wagonHeading);
    const next = circles(state.def, x, z, heading, wagonHeading);
    return next.every((c, i) => !env.blocked(c.x, c.z, c.r, now[i].x, now[i].z)
      || env.blocked(now[i].x, now[i].z, now[i].r, now[i].x, now[i].z));
  }

  function topSpeed(state, gait) {
    if (gait === REVERSE) return -state.def.reverseSpeed;
    return state.def.gaitSpeed[gait] * state.draft.speed * (state.onRoad ? 1 : state.def.offRoadSpeed);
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
    const fast = state.gait === 3 && state.speed >= def.gaitSpeed[3] * state.draft.speed * def.offRoadSpeed * d.minSpeed;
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

  function changeGait(state, input) {
    if (input.gaitUp) {
      if (state.gait === REVERSE) state.gait = 0;
      else if (state.gait < 3 && !(state.gait === 2 && state.stamina < 0.15)) state.gait++;
    } else if (input.gaitDown) {
      if (state.gait > 0) state.gait--;
      else if (state.gait === 0 && Math.abs(state.speed) < 0.05) state.gait = REVERSE;
    }
  }

  function tick(state, input, env, dt) {
    const def = state.def, draft = state.draft;
    state.onRoad = !!env.onRoad?.(state.x, state.z);
    state.bump = Math.max(0, state.bump - dt);

    if (state.gait === 3) {
      state.stamina = Math.max(0, state.stamina - dt / (def.canterSeconds * draft.stamina));
      if (state.stamina === 0) state.gait = 2;
    } else if (state.gait <= 1) {
      state.stamina = Math.min(1, state.stamina + dt / def.recoverSeconds);
    }

    const braking = !!input.brake && state.gait >= 0 && state.speed > 0.05;
    if (braking) state.gait = 0;
    const target = topSpeed(state, state.gait) * (state.drifting ? def.drift.speed : 1);
    const rate = braking ? def.brake : (Math.abs(target) > Math.abs(state.speed) ? def.accel * draft.accel : def.coast);
    state.speed = approach(state.speed, target, rate * dt);

    const fast = clamp(Math.abs(state.speed) / def.gaitSpeed[3], 0, 1);
    const turnRate = (def.turnRateStill + (def.turnRateFast - def.turnRateStill) * fast) * draft.turn;
    const steer = clamp(input.steer || 0, -1, 1);
    let turn = steer * turnRate * dt;

    if (Math.abs(state.speed) < 1e-5 && !turn) { endSlide(state); return; }
    const bend = slide(state, steer, dt);
    if (state.drifting) turn *= def.drift.turnBoost;
    if (bend !== undefined) {
      const swung = pose(state, turn, dt, bend);
      if (poseClear(state, env, swung.x, swung.z, swung.heading, swung.wagonHeading)) { commit(state, swung); return; }
      endSlide(state); // No room for the rear to swing: grip again and carry on as an ordinary turn.
      state.steerHold = 0;
    }
    const wanted = pose(state, turn, dt);
    if (poseClear(state, env, wanted.x, wanted.z, wanted.heading, wanted.wagonHeading)) { commit(state, wanted); return; }
    // Nudge round near misses before calling it a collision, so corners do not snag.
    if (state.speed > 0) {
      for (const deflect of [0.05, -0.05, 0.11, -0.11, 0.2, -0.2]) {
        const p = pose(state, turn + deflect, dt);
        if (!poseClear(state, env, p.x, p.z, p.heading, p.wagonHeading)) continue;
        commit(state, p);
        state.speed *= 0.995;
        return;
      }
    }
    if (Math.abs(state.speed) > 0.6) { state.bump = 0.35; state.bumps++; }
    state.speed = 0;
    state.gait = 0;
    endSlide(state);
  }

  // Runs whole fixed steps so handling is the same at any frame rate. Press intents apply on the first step only;
  // if a frame is too short for a step they are kept for the next one.
  function step(state, input, env, dt) {
    if (input.gaitUp) state.pendingUp = true;
    if (input.gaitDown) state.pendingDown = true;
    state.acc = Math.min(state.acc + dt, 0.25);
    while (state.acc >= STEP) {
      state.acc -= STEP;
      changeGait(state, { gaitUp: state.pendingUp, gaitDown: state.pendingDown });
      state.pendingUp = state.pendingDown = false;
      tick(state, input, env, STEP);
    }
    return state;
  }

  const api = Object.freeze({ create, step, circles, REVERSE });
  root.WagonSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
