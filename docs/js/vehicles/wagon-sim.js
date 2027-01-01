// Wagon motion: a draft animal (tractor) pulling a wagon (trailer). No THREE or DOM, so it runs in Node tests and,
// later, on a co-op host. Positions are world tiles; (x, z) is the hitch point. Driver input arrives as intents:
// { steer: -1..1, drive, brake, reverse, accelerate, jump, cruiseSpeed?, speedCap? }; accelerate and jump are one
// press each. An empty intent keeps whatever the wagon was doing (a passenger alone aboard).
//
// env: { blocked(x, z, r, fromX, fromZ, airY, rocksOk) -> bool, onRoad(x, z) -> bool, ground?(x, z) -> height,
//        rock?(x, z) -> height of a low rock a wheel can ride over }
(function (root) {
  'use strict';
  const STEP = 1 / 60;
  const AVOID_TURNS = [0.14, 0.28, 0.45, 0.65, 0.85, 1.05]; // Scan angles, ordered by deviation from the intended course.

  const wrap = a => Math.atan2(Math.sin(a), Math.cos(a));
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const approach = (v, target, rate) => v + clamp(target - v, -rate, rate);

  function create(x, z, heading, def, draft) {
    return {
      x, z, heading, wagonHeading: heading, speed: 0, cruising: false, onRoad: false,
      wheat: def.wheatMax, wheatClock: 0, boost: 0, cruise: 0, peak: 0,
      // Heights of the three hinged points; `wait` is the delay before that point takes off.
      lift: [0, 1, 2].map(() => ({ y: null, vy: 0, wait: -1, grounded: true })), air: false, jumps: 0, landings: 0,
      roll: 0, rockRoll: 0,                    // Squeezing onto its side; a wheel up on a rock.
      squeeze: 0, squeezeSide: 1, avoid: 0, ease: 0, rail: null, threading: false, lead: 0, ax: 0, az: 0, path: [], scanWait: 0, squeezes: 0,
      trail: [], // Recent forward poses, so reversing can always back out the way it came in.
      bump: 0, bumps: 0, travelled: 0, def, draft,
      drifting: false, sliding: false, slideVel: 0, steerHold: 0, drifts: 0, // sliding covers the drift and its fishtail.
    };
  }

  // Circle centres for the pose, animal first. `at` > 0 lies behind the hitch along the wagon.
  // A wagon rolled onto its side is narrower.
  function circles(def, x, z, heading, wagonHeading, roll = 0) {
    const k = Math.min(1, Math.abs(roll) / (Math.PI / 2));
    return def.body.map(c => {
      const h = c.at < 0 ? heading : wagonHeading;
      const r = c.at < 0 ? c.r : c.r - (c.r - def.assist.narrowRadius) * k;
      return { x: x - Math.cos(h) * c.at, z: z - Math.sin(h) * c.at, r };
    });
  }

  // Only the draft animal's one-tile footprint can stop the rig: the wagon tips, and failing that gives way and
  // passes through, so it can never wedge. An animal already overlapping something may always walk out.
  // Backing freely, the axle is the leading end, so it may not be driven into something solid either.
  function poseClear(state, env, x, z, heading, wagonHeading) {
    const airY = state.air ? state.lift[1].y : undefined;
    const now = circles(state.def, state.x, state.z, state.heading, state.wagonHeading, state.roll);
    const next = circles(state.def, x, z, heading, wagonHeading, state.roll);
    const open = (to, from, r, wheels) => !env.blocked(to.x, to.z, r, from.x, from.z, airY, wheels)
      || env.blocked(from.x, from.z, r, from.x, from.z, airY, wheels);
    // The map's edge is never crossed: no jump height, squeeze or walking-out exception applies to it. Checked on
    // the leading end only, so the tail swinging out over it cannot wedge the rig.
    if (crossesEdge(env, next[0], now[0]) || (state.speed < 0 && crossesEdge(env, next[2], now[2]))) return false;
    if (!open(next[0], now[0], next[0].r, false)) return false;
    return state.speed >= 0 || open(next[1], now[1], 0.1, true);
  }

  const crossesEdge = (env, to, from) => !!env.sealed?.(to.x, to.z, to.r) && !env.sealed(from.x, from.z, to.r);

  // A drift is only a flourish, so it does ask for room: the rear does not swing out through a wall.
  function swingClear(state, env, p) {
    const airY = state.air ? state.lift[1].y : undefined;
    const now = circles(state.def, state.x, state.z, state.heading, state.wagonHeading, state.roll);
    return circles(state.def, p.x, p.z, p.heading, p.wagonHeading, state.roll).every((c, i) => state.def.body[i].at < 0
      || !env.blocked(c.x, c.z, c.r, now[i].x, now[i].z, airY, true)
      || env.blocked(now[i].x, now[i].z, now[i].r, now[i].x, now[i].z, airY, true));
  }

  // `bend` (wagon heading minus animal heading) overrides the trailer rule while the wagon is sliding.
  function pose(state, turn, dt, bend, keep) {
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
      heading = wrap(wagonHeading + wrap(state.heading - state.wagonHeading) * (keep ? 1 : Math.exp(-4 * dt)));
      return {
        x: state.x + Math.cos(wagonHeading) * travel, z: state.z + Math.sin(wagonHeading) * travel,
        heading, wagonHeading,
      };
    }
    return { x, z, heading, wagonHeading };
  }

  const CRUMB = 0.12, TRAIL = 100; // About twelve tiles of way back.
  function breadcrumb(state) {
    if (state.air || state.speed <= 0) return;
    const last = state.trail[state.trail.length - 1];
    if (last && Math.hypot(state.x - last.x, state.z - last.z) < CRUMB) return;
    const c = state.trail.length >= TRAIL ? state.trail.shift() : {}; // Reused, so a long drive allocates nothing.
    c.x = state.x; c.z = state.z; c.heading = state.heading; c.wagonHeading = state.wagonHeading; c.roll = state.roll;
    state.trail.push(c);
  }

  // Back along the trail, `distance` tiles. False once there is no trail or something now stands on it.
  function retrace(state, env, distance) {
    let moved = false;
    while (distance > 1e-9 && state.trail.length) {
      const c = state.trail[state.trail.length - 1];
      const gap = Math.hypot(c.x - state.x, c.z - state.z);
      const k = gap <= distance ? 1 : distance / gap;
      const p = {
        x: state.x + (c.x - state.x) * k, z: state.z + (c.z - state.z) * k,
        heading: wrap(state.heading + wrap(c.heading - state.heading) * k),
        wagonHeading: wrap(state.wagonHeading + wrap(c.wagonHeading - state.wagonHeading) * k),
      };
      const roll = state.roll;
      state.roll += (c.roll - state.roll) * k; // Squeeze back out the same way it squeezed in.
      if (!poseClear(state, env, p.x, p.z, p.heading, p.wagonHeading)) { state.roll = roll; state.trail.length = 0; break; }
      commit(state, p);
      if (Math.abs(state.roll) > 0.5) { state.squeeze = Math.max(state.squeeze, 0.1); state.squeezeSide = Math.sign(state.roll); }
      moved = true;
      distance -= gap * k;
      if (k === 1) state.trail.pop();
    }
    return moved;
  }

  function commit(state, p) {
    state.travelled += Math.hypot(p.x - state.x, p.z - state.z);
    state.x = p.x; state.z = p.z; state.heading = p.heading; state.wagonHeading = p.wagonHeading;
    breadcrumb(state);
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
  }
  function jump(state) {
    const j = state.def.jump;
    if (state.air || !spendWheat(state)) return;
    state.jumps++;
    state.trail.length = 0; // It may land beyond something it cannot back through.
    state.air = true;
    state.lift[0].wait = 0; state.lift[1].wait = j.hitchDelay; state.lift[2].wait = j.axleDelay;
    if (state.speed >= 0) state.speed = Math.max(state.speed, Math.min(state.peak, state.speed + state.cruise * j.impulse));
  }

  // Is the lane ahead of the hitch clear for this half-width?
  function laneClear(state, env, heading, radius, fromAnimal = state.threading, distance = state.def.assist.reach) {
    const reach = fromAnimal ? distance : state.def.hitchToAnimal + distance;
    // When threading, only the animal leads; probing from the hitch can see
    // a wall the animal already passed and prevent any escape.
    const ox = state.threading ? state.ax : fromAnimal ? state.x + Math.cos(state.heading) * state.def.hitchToAnimal : state.x;
    const oz = state.threading ? state.az : fromAnimal ? state.z + Math.sin(state.heading) * state.def.hitchToAnimal : state.z;
    let px = ox, pz = oz;
    for (let s = fromAnimal ? 0.35 : 0.7; s <= reach; s += 0.35) {
      const x = ox + Math.cos(heading) * s, z = oz + Math.sin(heading) * s;
      if (env.blocked(x, z, radius, px, pz)) return false;
      px = x; pz = z;
    }
    return true;
  }

  // A one-tile gap ahead, read from tile data: an open tile with a blocked tile on both sides. The wagon is wider
  // than a tile and narrower on its side than one, so that is exactly when it has to tip.
  function findGap(state, env, base) {
    if (!env.wall) return null;
    const def = state.def, quarter = Math.round(base / (Math.PI / 2)), angle = quarter * Math.PI / 2;
    const alongX = quarter % 2 === 0, sign = Math.round(alongX ? Math.cos(angle) : Math.sin(angle));
    // Read from the animal's actual position, not the hitch behind it. A gap
    // one lane off-centre needs time to align before the animal hits the wall.
    const ax = state.threading ? state.ax : state.x + Math.cos(state.heading) * def.hitchToAnimal;
    const az = state.threading ? state.az : state.z + Math.sin(state.heading) * def.hitchToAnimal;
    const here = alongX ? ax : az, line = alongX ? az : ax;
    const wall = (a, c, fromC) => alongX ? env.wall(a, c, a, fromC) : env.wall(c, a, fromC, a);
    const lane = Math.floor(line), first = Math.floor(here);
    const reach = def.assist.reach + 1;
    for (let n = 0; n <= Math.ceil(reach); n++) {
      const a = first + sign * n;
      let best = null, bestOffset = Infinity;
      for (let c = lane - 1; c <= lane + 1; c++) {
        const offset = Math.abs(c + 0.5 - line);
        if (offset > 1.5 || offset >= bestOffset) continue;
        if (!wall(a, c, c) && wall(a, c - 1, c) && wall(a, c + 1, c)) {
          // Reject a closed pocket, including several narrow tiles in a row.
          // A side opening is a valid exit; longer corridors may continue
          // beyond the same bounded lookahead used for finding the mouth.
          let closed = false;
          for (let d = 1; d <= Math.ceil(reach); d++) {
            const next = a + sign * d, prev = next - sign;
            if (alongX ? env.wall(next, c, prev, c) : env.wall(c, next, c, prev)) { closed = true; break; }
            if (!wall(next, c - 1, c) || !wall(next, c + 1, c)) break;
          }
          if (closed) continue;
          const entry = a + (sign < 0 ? 1 : 0);
          const radius = def.body[0].r;
          // Do not capture a gap if the animal cannot reach its mouth. A tile
          // can look open down the grid but be hidden behind another obstacle.
          const mouth = here + sign * Math.max(0, (entry - here) * sign - radius - 0.03);
          const tx = alongX ? mouth : c + 0.5, tz = alongX ? c + 0.5 : mouth;
          const count = Math.max(1, Math.ceil(Math.hypot(tx - ax, tz - az) / 0.25));
          let px = ax, pz = az, clear = true;
          for (let i = 1; i <= count; i++) {
            const x = ax + (tx - ax) * i / count, z = az + (tz - az) * i / count;
            if (env.blocked(x, z, radius, px, pz)) { clear = false; break; }
            px = x; pz = z;
          }
          if (!clear) continue;
          best = { angle, alongX, centre: c + 0.5, entry, sign };
          bestOffset = offset;
        }
      }
      if (best) return best;
    }
    return null;
  }

  // Threading a gap, the rig stops being a trailer on a hinge: the animal leads, and the shafts and wagon sit on the
  // exact line it walked, like a second animal following just behind. Only the animal's footprint is tested.
  const PATH = 64, PACE = 0.08;
  function lay(state, x, z) {
    const path = state.path, p = path.length >= PATH ? path.shift() : {}; // Reused, so a long gap allocates nothing.
    p.x = x; p.z = z;
    path.push(p);
  }
  // The point `distance` back along the line from the animal; straight on past its oldest end.
  function back(state, distance, out) {
    const path = state.path;
    let x = state.ax, z = state.az;
    for (let i = path.length - 1; i >= 0; i--) {
      const gap = Math.hypot(path[i].x - x, path[i].z - z);
      if (gap >= distance && gap > 1e-9) { out.x = x + (path[i].x - x) * distance / gap; out.z = z + (path[i].z - z) * distance / gap; return out; }
      distance -= gap; x = path[i].x; z = path[i].z;
    }
    const tail = path.length > 1 ? Math.atan2(path[1].z - path[0].z, path[1].x - path[0].x) : state.heading;
    out.x = x - Math.cos(tail) * distance; out.z = z - Math.sin(tail) * distance;
    return out;
  }
  const hitchAt = {}, axleAt = {};
  function thread(state, env, turn, forced, dt) {
    const def = state.def, lead_ = def.hitchToAnimal, r = def.body[0].r;
    if (!state.threading) {
      state.threading = true;
      state.lead = state.heading;
      state.ax = state.x + Math.cos(state.heading) * lead_; state.az = state.z + Math.sin(state.heading) * lead_;
      state.path.length = 0; // Seeded with the rig as it stands, so nothing jumps.
      lay(state, state.x - Math.cos(state.wagonHeading) * def.hitchToAxle, state.z - Math.sin(state.wagonHeading) * def.hitchToAxle);
      lay(state, state.x, state.z);
      lay(state, state.ax, state.az);
    }
    state.lead = wrap(state.lead + turn);
    const rail = forced ? null : state.rail; // A hard stick takes the reins back.
    let shift = 0;
    if (rail) { // Ease the animal square to the gap and down its middle.
      state.lead = wrap(state.lead + clamp(wrap(rail.angle - state.lead), -4 * dt, 4 * dt));
      const off = rail.centre - (rail.alongX ? state.az : state.ax);
      shift = clamp(off, -2.5 * dt, 2.5 * dt);
    }
    let travel = state.speed * dt;
    if (rail && Math.abs(rail.centre - (rail.alongX ? state.az : state.ax)) > 0.12) {
      // Align laterally before the animal reaches the mouth. This matters even
      // more when wheat or gearing makes forward travel faster than the shift.
      const room = (rail.entry - (rail.alongX ? state.ax : state.az)) * rail.sign - r - 0.03;
      travel = Math.min(travel, Math.max(0, room));
    }
    const airY = state.air ? state.lift[0].y : undefined;
    const stuck = env.blocked(state.ax, state.az, r, state.ax, state.az, airY);
    let moved = false;
    for (const deflect of [0, 0.05, -0.05, 0.11, -0.11, 0.2, -0.2, 0.4, -0.4, 0.65, -0.65]) {
      const x = state.ax + Math.cos(state.lead + deflect) * travel + (rail && !rail.alongX ? shift : 0);
      const z = state.az + Math.sin(state.lead + deflect) * travel + (rail?.alongX ? shift : 0);
      if (crossesEdge(env, { x, z, r }, { x: state.ax, z: state.az })) continue;
      if (!stuck && env.blocked(x, z, r, state.ax, state.az, airY)) continue;
      state.lead = wrap(state.lead + clamp(deflect, -5 * dt, 5 * dt)); // Slides past; turns into it gradually.
      state.ax = x; state.az = z;
      moved = true;
      break;
    }
    if (!moved) {
      halt(state, dt);
      return;
    }
    const last = state.path[state.path.length - 1];
    if (Math.hypot(state.ax - last.x, state.az - last.z) >= PACE) lay(state, state.ax, state.az);
    back(state, lead_, hitchAt);
    back(state, lead_ + def.hitchToAxle, axleAt);
    const heading = Math.atan2(state.az - hitchAt.z, state.ax - hitchAt.x);
    commit(state, {
      x: state.ax - Math.cos(heading) * lead_, z: state.az - Math.sin(heading) * lead_, heading,
      wagonHeading: Math.atan2(hitchAt.z - axleAt.z, hitchAt.x - axleAt.x),
    });
  }

  // Head for a gap if there is one; otherwise, if something is in the way, swerve as little as will do.
  function scan(state, env, base) {
    const full = Math.max(...state.def.body.map(c => c.r));
    const threading = state.squeeze > 0 || Math.abs(state.roll) > 0.5;
    // A clear lane should never be pulled sideways into a nearby gap.
    if (!threading && laneClear(state, env, base, full)) return { avoid: 0, squeeze: false };
    const gap = findGap(state, env, base);
    if (gap) return { avoid: 0, rail: gap, squeeze: true };
    // Once the animal is beyond the gap, the rear can still be pinched for
    // several tiles. Do not disable its steering while the rear is on its side.
    const radius = threading ? state.def.body[0].r : full;
    if (threading && laneClear(state, env, base, radius)) return { avoid: 0, squeeze: false };
    // Prefer the side of the current detour rather than zigzagging when two
    // adjacent candidates trade places. Try wider turns only if needed.
    const side = Math.sign(state.avoid);
    if (side) {
      for (const turn of AVOID_TURNS) if (laneClear(state, env, base + side * turn, radius)) return { avoid: side * turn, squeeze: false };
    }
    for (const turn of AVOID_TURNS) {
      for (let sign = -1; sign <= 1; sign += 2) {
        if (sign !== side && laneClear(state, env, base + sign * turn, radius)) return { avoid: sign * turn, squeeze: false };
      }
    }
    // If the animal has nosed into a corner, the full-width trailer probes
    // are no longer useful. Let the animal lead a short, passable detour,
    // just as it does when threading a gap. Do not turn back down the road.
    if (state.cruising && state.speed < 0.6) {
      const narrow = state.def.body[0].r;
      for (const turn of [0, 0.35, -0.35, 0.65, -0.65, 0.95, -0.95, 1.3, -1.3, 1.5, -1.5, Math.PI / 2, -Math.PI / 2]) {
        if (laneClear(state, env, base + turn, narrow, true, 1.4)) return { avoid: turn, squeeze: true };
      }
    }
    return { avoid: 0, squeeze: false };
  }

  function steerAssist(state, env, dt, tip, base, forced) {
    const a = state.def.assist;
    state.scanWait -= dt;
    state.squeeze = Math.max(0, state.squeeze - dt);
    // Also look while stopped with the stick held: that is when it has nosed up against a gap.
    if (forced || (state.speed < 0.3 && !state.cruising) || state.speed < 0 || state.air || state.drifting) {
      state.avoid = 0;
      // A rail is a ground-navigation target, not a constraint on a jump,
      // reverse or deliberate rein pull. Reacquire fresh on the next scan.
      state.rail = null;
      state.scanWait = 0;
    }
    else if (state.scanWait <= 0) {
      state.scanWait = 0.1;
      const found = scan(state, env, base);
      state.avoid = found.avoid;
      state.rail = found.rail || null; // Past the gap, the driver steers again.
      if (found.squeeze) {
        if (state.squeeze <= 0 && Math.abs(state.roll) < 0.2) {
          state.squeezes++;
          const side = state.heading + Math.PI / 2; // Lean away from whichever side is crowding it.
          state.squeezeSide = env.blocked(state.x + Math.cos(side), state.z + Math.sin(side), 0.3, state.x, state.z) ? -1 : 1;
        }
        state.squeeze = a.hold;
      }
    }
    // Something solid on both sides of the wagon right now: tip, and stay tipped until there is room again. One
    // side only is a clipped corner, which it just rides through.
    const flank = Math.max(...state.def.body.map(c => c.r));
    const sx = -Math.sin(state.wagonHeading) * flank, sz = Math.cos(state.wagonHeading) * flank;
    const pinched = circles(state.def, state.x, state.z, state.heading, state.wagonHeading, 0).some((c, i) => state.def.body[i].at > 0
      && env.blocked(c.x + sx, c.z + sz, 0.02, c.x, c.z, undefined, true)
      && env.blocked(c.x - sx, c.z - sz, 0.02, c.x, c.z, undefined, true));
    const want = tip || state.squeeze > 0 || pinched ? state.squeezeSide * Math.PI / 2 : 0;
    state.roll = approach(state.roll, want, a.rollSpeed * dt);
  }

  function heights(state, env, dt) {
    const def = state.def, j = def.jump;
    const along = (dist, h) => ({ x: state.x + Math.cos(h) * dist, z: state.z + Math.sin(h) * dist });
    const points = [along(def.hitchToAnimal, state.heading), along(0, 0), along(-def.hitchToAxle, state.wagonHeading)];
    let air = false;
    state.lift.forEach((p, i) => {
      let ground = env.ground?.(points[i].x, points[i].z) || 0;
      if (i === 2) { // The axle rides on its two wheels, either of which may be up on a rock.
        const sx = -Math.sin(state.wagonHeading) * def.wheelTrack / 2, sz = Math.cos(state.wagonHeading) * def.wheelTrack / 2;
        const right = env.rock?.(points[i].x + sx, points[i].z + sz) || 0;
        const left = env.rock?.(points[i].x - sx, points[i].z - sz) || 0;
        ground += (left + right) / 2;
        const tip = state.air || Math.abs(state.roll) > 0.1 ? 0 : -Math.atan2(right - left, def.wheelTrack);
        state.rockRoll += (tip - state.rockRoll) * Math.min(1, dt * 18);
      }
      if (p.y === null) p.y = ground;
      if (p.wait >= 0) {
        air = true;
        p.wait -= dt;
        if (p.wait >= 0) { p.y = ground; p.grounded = true; return; }
        p.vy = j.speed;
      }
      if (p.vy === 0 && p.y - ground < 0.25) { p.y += (ground - p.y) * Math.min(1, dt * 16); p.grounded = true; return; } // Rolling: ease over slopes and steps.
      p.grounded = false; // Airborne even at the instant vertical velocity is zero at the apex.
      p.vy -= j.gravity * dt;
      p.y += p.vy * dt;
      if (p.y <= ground) {
        if (i === 2 && p.vy < -2) state.landings++;
        p.y = ground;
        p.vy = p.vy < -1.6 ? -p.vy * j.bounce : 0;
        p.grounded = p.vy === 0; // A bouncing axle is immediately airborne again.
      }
      if (p.vy !== 0) air = true;
    });
    state.air = air;
  }

  // Walls take the speed off quickly but leave the autorun on, so it sets off again as soon as it is turned away.
  function halt(state, dt) {
    if (Math.abs(state.speed) > 0.6) { state.bump = 0.35; state.bumps++; state.speed *= 0.3; }
    state.speed *= Math.exp(-20 * dt);
    state.boost = 0;
  }

  // A held course is not a hard rein pull just because the animal swerved.
  // Keep the assist in control until the driver chooses a different bearing.
  function courseReins(state, course, previousCourse, out) {
    out.course = course;
    const detouring = state.threading || state.squeeze > 0 || Math.abs(state.avoid) > 0.001 || Math.abs(state.ease) > 0.05;
    if (detouring && Math.abs(wrap(course - previousCourse)) < 0.08) {
      out.hands = false;
      out.steer = 0;
    } else {
      const diff = wrap(course - state.heading);
      out.steer = Math.abs(diff) < 0.02 ? 0 : clamp(diff / 0.3, -1, 1);
    }
    return out;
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
    else if (input.drive) state.cruising = true; // Autorun: it keeps going until braked. It starts braked.
    let target = state.boost > 0 ? state.peak : state.cruising ? state.cruise : 0;
    if (input.reverse && state.speed <= 0.01) target = -def.reverseSpeed;
    if (state.drifting) target *= def.drift.speed;
    if (input.speedCap) target = Math.min(target, input.speedCap);
    let rate = def.accel * draft.accel;
    if (input.brake) rate = def.brake;
    else if (target >= 0 && state.speed > target) rate = state.cruising ? def.coast * 0.25 : def.coast; // Surges fade gently.
    if (!state.air || input.brake) state.speed = approach(state.speed, target, rate * dt);

    const fast = clamp(Math.abs(state.speed) / def.cruiseSpeed, 0, 1);
    const turnRate = (def.turnRateStill + (def.turnRateFast - def.turnRateStill) * fast) * draft.turn;
    const steer = clamp(input.steer || 0, -1, 1);
    // `course` is where the driver wants to go; detours steer away from it and come back, as a mount does.
    const course = input.course;
    const forced = input.hands !== false && Math.abs(steer) >= 0.7;
    steerAssist(state, env, dt, !!input.tip, course ?? state.heading, forced);
    state.ease = approach(state.ease, forced ? 0 : state.avoid, 4 * dt);
    let turn = course === undefined ? steer * turnRate * dt + clamp(state.ease * 4, -1, 1) * def.assist.rate * dt
      : clamp(wrap(course + state.ease - (state.threading ? state.lead : state.heading)) / 0.3, -1, 1) * turnRate * dt;

    if (Math.abs(state.speed) < 1e-5 && !turn && !state.cruising) { endSlide(state); heights(state, env, dt); return; }
    if ((state.squeeze > 0 || Math.abs(state.roll) > 0.5) && (state.speed > 0 || (state.speed === 0 && state.cruising))) {
      endSlide(state);
      thread(state, env, state.rail && !forced ? 0 : turn, forced, dt);
      heights(state, env, dt);
      return;
    }
    state.threading = false;
    // Reverse with the stick straight rewinds the way in; steering backs freely, where there is room.
    if (state.speed < 0 && state.trail.length) {
      const free = Math.abs(steer) > 0.05 && pose(state, turn, dt);
      if (!(free && poseClear(state, env, free.x, free.z, free.heading, free.wagonHeading))
          && retrace(state, env, -state.speed * dt)) { heights(state, env, dt); return; }
      state.trail.length = 0; // Leaving the trail makes the rest of it unreachable.
    }
    const bend = slide(state, steer, dt);
    if (state.drifting) turn *= def.drift.turnBoost;
    if (bend !== undefined) {
      const swung = pose(state, turn, dt, bend);
      if (poseClear(state, env, swung.x, swung.z, swung.heading, swung.wagonHeading) && swingClear(state, env, swung)) { commit(state, swung); heights(state, env, dt); return; }
      endSlide(state); // No room for the rear to swing: grip again and carry on as an ordinary turn.
      state.steerHold = 0;
    }
    const wanted = pose(state, turn, dt);
    if (poseClear(state, env, wanted.x, wanted.z, wanted.heading, wanted.wagonHeading)) { commit(state, wanted); heights(state, env, dt); return; }
    // Backing out: if the animal has no room to line up, keep the bend, then try either side.
    if (state.speed < 0) {
      for (const deflect of [0, 0.03, -0.03, 0.07, -0.07]) {
        const p = pose(state, turn + deflect, dt, undefined, true);
        if (!poseClear(state, env, p.x, p.z, p.heading, p.wagonHeading)) continue;
        commit(state, p);
        heights(state, env, dt);
        return;
      }
    }
    // Nudge round near misses before calling it a collision, so corners do not snag.
    if (state.speed > 0) {
      for (const deflect of [0.05, -0.05, 0.11, -0.11, 0.2, -0.2, 0.4, -0.4, 0.65, -0.65]) {
        const p = pose(state, turn, dt), travel = state.speed * dt, along = state.heading + turn + deflect;
        p.x = state.x + Math.cos(along) * travel; p.z = state.z + Math.sin(along) * travel;
        p.heading = wrap(p.heading + clamp(deflect, -5 * dt, 5 * dt)); // Slides past; turns into it gradually.
        if (!poseClear(state, env, p.x, p.z, p.heading, p.wagonHeading)) continue;
        commit(state, p);
        state.speed *= Math.exp(-0.3 * dt);
        heights(state, env, dt);
        return;
      }
    }
    halt(state, dt);
    endSlide(state);
    heights(state, env, dt);
  }

  // Moves on every frame by exactly the frame's time, split so no step exceeds STEP: handling stays the same at any
  // frame rate and nothing stutters between two clocks. Press intents apply after the first step.
  // `slice` is the longest single tick. A wagon nobody is riding can take longer ones: each tick asks the world for
  // ground a dozen times or more.
  function step(state, input, env, dt, slice = STEP) {
    const span = Math.min(dt, 0.25);
    const count = Math.max(1, Math.ceil(span / slice - 1e-6));
    for (let i = 0; i < count; i++) {
      tick(state, input, env, span / count);
      if (i > 0) continue;
      if (input.accelerate) accelerate(state); // After the tick: cruise and peak speeds are current.
      if (input.jump) jump(state);
    }
    return state;
  }

  const api = Object.freeze({ create, step, circles, courseReins });
  root.WagonSim = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
