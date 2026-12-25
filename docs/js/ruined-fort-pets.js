// Companions on a ruined fort's roofs: they climb the same ladders the player
// does, walk the roof decks, and bite enemies up there, including the ones the
// player is shooting from another roof. The layout comes from
// RuinedForts.petMap; game.js's updateCompanions() calls involves()/drive()
// and keeps ordinary ground movement for everything else.
(function (root) {
  'use strict';
  let deps = null; // { TILE, getCurrentArea, hostileObjects }
  const GROUND = -1;
  const CLIMB_UNITS_PER_S = 2.2;
  const HATCH_DELAY_S = 1.2;   // Time spent indoors between the keep door and a roof hatch.
  const RANGED_FOCUS_MS = 9000;
  const FOLLOW_TILES = 1.2;
  const shots = new WeakMap(); // shooter -> { enemy, at }: each owner's pet follows its own owner's aim.

  function init(injected) { deps = injected; }
  function noteRangedHit(enemy, shooter) { if (enemy && shooter) shots.set(shooter, { enemy, at: performance.now() }); }

  const map = () => deps && root.RuinedForts?.petMap?.(deps.getCurrentArea());

  // Which roof run something at (tile x, tile z, foot height) is standing on.
  function levelAt(m, x, z, feetY) {
    const tile = m.tiles.get(Math.floor(x - m.x0) + ',' + Math.floor(z - m.z0));
    return tile && feetY > tile.y - 0.6 && feetY > m.elevationY + 0.8 ? tile.run : GROUND;
  }

  function levelOf(m, actor) {
    if (!actor) return GROUND;
    if (actor._fortRoof) return actor._fortRoof.level;
    const feetY = actor.rampartPost?.surfaceY
      ?? (actor._freeJump || actor.climbing ? actor.physicalFeetY ?? actor.climbSurfaceY : actor.lungeFlightWorldY);
    return Number.isFinite(feetY) ? levelAt(m, actor.x / deps.TILE, actor.y / deps.TILE, feetY) : GROUND;
  }

  // The enemy the pet's owner last shot, while it stands on a roof of this fort.
  function rangedFocus(pet) {
    const shot = shots.get(pet.master), enemy = shot?.enemy, m = map();
    if (!m || !enemy || performance.now() - shot.at > RANGED_FOCUS_MS) return null;
    if (!(enemy.health > 0) || enemy._downed || enemy.areaId !== deps.getCurrentArea() || !deps.hostileObjects.has(enemy)) return null;
    return levelOf(m, enemy) !== GROUND || pet._fortRoof ? enemy : null;
  }

  // Drops the roof state of a pet that was moved by something else (a whistle
  // recall, an area change) or whose fort was rebuilt.
  function current(pet, m) {
    const state = pet._fortRoof;
    if (state && (!m || state.key !== m.key || Math.hypot(pet.x - state.x, pet.y - state.y) > deps.TILE * 1.5)) release(pet);
    return pet._fortRoof;
  }
  function release(pet) {
    pet._fortRoof = null;
    delete pet.surfaceYOverride;
  }

  function involves(pet, master) {
    if (!pet.stableRole || pet.stableRole !== 'companion' || pet.banditCompanion) return false;
    const m = map();
    if (current(pet, m)) return true;
    return !!m && (levelOf(m, master) !== GROUND || rangedFocus(pet) !== null);
  }

  // The first link of the shortest way from one level to another.
  function nextLink(m, from, to) {
    const queue = [{ level: from, first: null }], seen = new Set([from]);
    for (let i = 0; i < queue.length; i++) {
      const { level, first } = queue[i];
      for (const link of m.links) {
        const up = link.from === level;
        if (!up && link.to !== level) continue;
        const next = up ? link.to : link.from, step = first || { link, up };
        if (next === to) return step;
        if (!seen.has(next)) { seen.add(next); queue.push({ level: next, first: step }); }
      }
    }
    return null;
  }

  // Next tile centre (world tiles) walking the roof run from the pet toward a point.
  function waypoint(m, level, x, z, tx, tz) {
    const key = (a, b) => Math.floor(a - m.x0) + ',' + Math.floor(b - m.z0);
    const start = key(x, z), goal = key(tx, tz);
    if (start === goal) return { x: tx, z: tz };
    const came = new Map([[start, null]]), queue = [start];
    for (let i = 0; i < queue.length && !came.has(goal); i++) {
      const [c, r] = queue[i].split(',').map(Number);
      for (const next of [(c + 1) + ',' + r, (c - 1) + ',' + r, c + ',' + (r + 1), c + ',' + (r - 1)]) {
        if (!came.has(next) && m.tiles.get(next)?.run === level) { came.set(next, queue[i]); queue.push(next); }
      }
    }
    if (!came.has(goal)) return null;
    let step = goal;
    while (came.get(step) !== start) step = came.get(step);
    const [c, r] = step.split(',').map(Number);
    return step === goal ? { x: tx, z: tz } : { x: m.x0 + c + 0.5, z: m.z0 + r + 0.5 };
  }

  function stepToward(pet, x, z, speed, dt) {
    const dx = x * deps.TILE - pet.x, dy = z * deps.TILE - pet.y, distance = Math.hypot(dx, dy);
    if (distance < 1) return false;
    const step = Math.min(distance, speed * dt);
    pet.x += dx / distance * step; pet.y += dy / distance * step;
    pet.vx = dx / distance * speed; pet.vy = dy / distance * speed;
    return true;
  }

  function enter(pet, m, level, surfaceY) {
    const state = pet._fortRoof || (pet._fortRoof = { key: m.key, x: pet.x, y: pet.y, climb: null });
    state.level = level; state.surfaceY = surfaceY;
    pet.surfaceYOverride = () => pet._fortRoof?.surfaceY;
    return state;
  }

  function climb(pet, m, state, dt) {
    const c = state.climb, goal = c.points[c.index];
    pet.vx = 0; pet.vy = 0;
    if (c.wait > 0) { c.wait -= dt; return false; }
    if (c.hidden) { pet.x = goal.x * deps.TILE; pet.y = goal.z * deps.TILE; state.surfaceY = goal.y; c.index++; }
    else {
      const dx = goal.x - pet.x / deps.TILE, dy = goal.y - state.surfaceY, dz = goal.z - pet.y / deps.TILE;
      const distance = Math.hypot(dx, dy, dz), step = CLIMB_UNITS_PER_S * dt;
      const t = distance > step ? step / distance : 1;
      pet.x += dx * t * deps.TILE; pet.y += dz * t * deps.TILE; state.surfaceY += dy * t;
      if (t === 1) c.index++;
    }
    if (c.index >= c.points.length) {
      state.climb = null; state.level = c.to;
      if (c.to === GROUND) release(pet);
    }
    return true;
  }

  // Returns { moving, aim } while the fort owns this pet's movement, else null.
  function drive(pet, master, target, dt, walkGround, bite) {
    const m = map();
    let state = current(pet, m);
    if (!m) return null;
    const def = pet.def, T = deps.TILE, speed = def.chaseSpeed || def.moveSpeed;
    const aimAt = actor => Math.atan2(actor.y - pet.y, actor.x - pet.x);
    const result = (moving, aim) => {
      if (pet._fortRoof) { pet._fortRoof.x = pet.x; pet._fortRoof.y = pet.y; }
      return { moving, aim: aim ?? (moving && (pet.vx || pet.vy) ? Math.atan2(pet.vy, pet.vx) : pet.facing) };
    };
    if (state?.climb) return result(climb(pet, m, state, dt));
    const level = state ? state.level : GROUND;
    const prey = target && target.health > 0 ? target : null;
    const goal = prey || master;
    const goalLevel = levelOf(m, goal);
    if (level === GROUND && goalLevel === GROUND) return null;
    if (root.Combat?.animalAttacks?.isBusy(pet)) root.Combat.animalAttacks.cancel(pet); // Their lunges use ground collision.
    if (root.Combat?.telegraph?.isBusy(pet)) { root.Combat.telegraph.update(pet, dt); pet.vx = 0; pet.vy = 0; return result(false, prey && aimAt(prey)); }

    if (level !== goalLevel) {
      const step = nextLink(m, level, goalLevel);
      if (!step) return level === GROUND ? null : result(false, aimAt(goal));
      const points = step.up ? step.link.points : step.link.points.slice().reverse();
      const foot = points[0];
      if (Math.hypot(pet.x / T - foot.x, pet.y / T - foot.z) < 0.6) {
        state = enter(pet, m, level, level === GROUND ? foot.y : state.surfaceY);
        state.climb = { points, index: 0, to: step.up ? step.link.to : step.link.from, hidden: !!step.link.hidden, wait: step.link.hidden ? HATCH_DELAY_S : 0 };
        return result(climb(pet, m, state, dt));
      }
      if (level === GROUND) return result(walkGround(pet, foot.x * T, foot.z * T, speed, dt));
      const next = waypoint(m, level, pet.x / T, pet.y / T, foot.x, foot.z);
      const moving = !!next && stepToward(pet, next.x, next.z, speed, dt);
      const tile = m.tiles.get(Math.floor(pet.x / T - m.x0) + ',' + Math.floor(pet.y / T - m.z0));
      if (tile?.run === level) state.surfaceY = tile.y;
      return result(moving);
    }

    // Same roof as the goal: close in, and bite what is in reach.
    const distance = Math.hypot(goal.x - pet.x, goal.y - pet.y);
    const reach = prey ? def.attackRangePx * 0.85 : FOLLOW_TILES * T;
    if (distance <= reach) {
      pet.vx = 0; pet.vy = 0;
      if (prey && !(pet.attackCooldownT > 0)) { pet.attackCooldownT = def.attackCooldownS; bite(pet, prey, def); }
      return result(false, aimAt(goal));
    }
    const next = waypoint(m, level, pet.x / T, pet.y / T, goal.x / T, goal.y / T);
    const moving = !!next && stepToward(pet, next.x, next.z, speed, dt);
    const tile = m.tiles.get(Math.floor(pet.x / T - m.x0) + ',' + Math.floor(pet.y / T - m.z0));
    if (tile?.run === level) state.surfaceY = tile.y;
    return result(moving);
  }

  root.RuinedFortPets = Object.freeze({ init, noteRangedHit, rangedFocus, involves, drive });
})(window);
