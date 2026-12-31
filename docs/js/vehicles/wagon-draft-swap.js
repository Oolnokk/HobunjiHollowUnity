// Draft-animal swap transition for the wagon reins menu: the current animal
// detaches and veers off forward-side (backward is into the shafts) while the
// selected mount runs in from the opposite front quadrant to the hitch slot,
// the way a summoned mount runs into its mounted position. This module owns
// only the transition math/state; wagon-prototype.js supplies the host
// (entity spawn/despawn/pose, hitch slot, wagon pose) so it stays testable
// without the renderer. Positions are tiles; the host converts to pixels.
(() => {
  'use strict';

  const RUN_OFF_DIST = 9;      // Tiles before a run-off animal despawns (mount precedent).
  const RUN_OFF_SECONDS = 3;   // ...or this long, whichever comes first.
  const SPAWN_DIST = 9;        // Run-in starts about this far out, offscreen.
  const TIMEOUT = 6;           // Mount rush-in timeout: snap to the slot after this.
  const HITCH_DIST = 0.35;     // Close enough to the slot to take the shafts.
  const RUSH_SPEED = 7;        // Tiles/second run-off and run-in pace.
  const MAX_RUN_OFFS = 2;      // Overlapping run-offs from repeat swaps.

  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  // Eligibility for a stable entry to pull: a non-stowed adult mount. `role`
  // is resolved by the caller (creature size trait), keeping this pure.
  function eligibility(entry, role) {
    if (!entry) return { ok: false, reason: 'No such mount.' };
    if (entry.stowed) return { ok: false, reason: 'Stowed in the stable.' };
    if (role !== 'mount') return { ok: false, reason: 'Too small to pull a wagon.' };
    if (entry.baby) return { ok: false, reason: 'Still a baby.' };
    return { ok: true };
  }

  // Spawn/run-off geometry around a wagon pose {x, z, heading}. The outgoing
  // animal veers to `side`, the incoming runs in from the opposite quadrant,
  // so the two never cross through the shafts or each other.
  function plan(pose, side = 1) {
    const fx = Math.cos(pose.heading), fz = Math.sin(pose.heading);
    const rx = -fz, rz = fx; // Right of heading.
    const at = (forward, right) => ({ x: pose.x + fx * forward + rx * right, z: pose.z + fz * forward + rz * right });
    return {
      side,
      runOffTarget: at(RUN_OFF_DIST * 0.8, side * RUN_OFF_DIST * 0.6),
      spawn: at(SPAWN_DIST * 0.75, -side * SPAWN_DIST * 0.66),
      staging: at(2.6, -side * 1.1),
    };
  }

  // Run-in spawn candidates in preference order: the planned quadrant, its
  // mirror, then nearer side spots. The host validates ground occupancy so
  // the incoming animal never materializes inside a building or cliff.
  function spawnCandidates(pose, side = 1) {
    return [plan(pose, side).spawn, plan(pose, -side).spawn,
      plan(pose, side).staging, plan(pose, -side).staging];
  }

  function createController(host) {
    let swap = null;        // { incoming, descriptor, phase, t, resumeCruise, side }
    const runOffs = [];     // { entity, id, target, t }

    const busy = () => !!swap;
    // Stable ids currently embodied by a transition entity (incoming or
    // running off): summoning/stowing any of them would duplicate the animal.
    const busyIds = () => [swap?.descriptor?.stableId, ...runOffs.map(run => run.id)].filter(Boolean);

    function startRunOff(entity, pose, side, id = null) {
      if (!entity) return;
      const { runOffTarget } = plan(pose, side);
      runOffs.push({ entity, id, target: runOffTarget, t: 0, from: host.positionOf(entity) });
      while (runOffs.length > MAX_RUN_OFFS) host.despawn(runOffs.shift().entity);
    }

    // Commit a swap. The caller has already preflighted eligibility and
    // created the incoming entity at plan().spawn; from here the outgoing
    // animal is detached and the wagon coasts/brakes under host control.
    function begin({ outgoing, outgoingId = null, incoming, descriptor, pose, resumeCruise, side = 1 }) {
      if (swap) return false;
      startRunOff(outgoing, pose, side, outgoingId);
      swap = { incoming, descriptor, phase: 'staging', t: 0, resumeCruise: !!resumeCruise, side };
      return true;
    }

    function moveToward(entity, target, dt, speed = RUSH_SPEED) {
      const at = host.positionOf(entity);
      const dx = target.x - at.x, dz = target.z - at.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 0.001) return 0;
      const step = Math.min(dist, speed * dt);
      const next = { x: at.x + dx / dist * step, z: at.z + dz / dist * step };
      host.moveEntity(entity, next, Math.atan2(dz, dx), dt);
      return dist - step;
    }

    // Advance run-offs and the run-in. `pose` is the live wagon pose; the
    // hitch slot is asked of the host each tick so a coasting wagon is met
    // where it stops. Returns 'hitched' on the tick the shafts are taken.
    function update(dt, pose) {
      if (!swap && !runOffs.length) return null; // Idle: no per-frame work after a swap settles.
      for (let i = runOffs.length - 1; i >= 0; i--) {
        const run = runOffs[i];
        run.t += dt;
        const left = moveToward(run.entity, run.target, dt);
        const at = host.positionOf(run.entity);
        const travelled = Math.hypot(at.x - run.from.x, at.z - run.from.z);
        if (left <= 0.05 || travelled >= RUN_OFF_DIST || run.t >= RUN_OFF_SECONDS) {
          host.despawn(run.entity);
          runOffs.splice(i, 1);
        }
      }
      if (!swap) return null;
      swap.t += dt;
      const slot = host.hitchSlot();
      if (swap.t >= TIMEOUT) { // Wagon is stopped by now; snap like a mount summon.
        host.moveEntity(swap.incoming, slot, pose.heading, dt);
        return finish();
      }
      if (swap.phase === 'staging') {
        const staging = plan(pose, swap.side).staging;
        if (moveToward(swap.incoming, staging, dt) <= 0.4) swap.phase = 'hitch';
        return null;
      }
      const at = host.positionOf(swap.incoming);
      const dist = Math.hypot(slot.x - at.x, slot.z - at.z);
      if (dist <= HITCH_DIST) {
        host.moveEntity(swap.incoming, slot, pose.heading, dt);
        return finish();
      }
      // Ease into the slot so the hitch does not pop at rush speed.
      moveToward(swap.incoming, slot, dt, clamp(dist * 2.2, 1.2, RUSH_SPEED));
      return null;
    }

    function finish() {
      const done = swap;
      swap = null;
      host.onHitch(done.incoming, done.descriptor, done.resumeCruise);
      return 'hitched';
    }

    // Lifecycle removal (unload/send-home/area change): nothing is left
    // running in the scene and no hitch is claimed afterwards.
    function cancel() {
      if (swap) { host.despawn(swap.incoming); swap = null; }
      while (runOffs.length) host.despawn(runOffs.pop().entity);
    }

    return {
      begin, update, cancel, busy, busyIds,
      get state() { return swap ? { phase: swap.phase, t: swap.t, descriptor: swap.descriptor } : null; },
      get runOffCount() { return runOffs.length; },
    };
  }

  const api = { RUN_OFF_DIST, RUN_OFF_SECONDS, SPAWN_DIST, TIMEOUT, HITCH_DIST, RUSH_SPEED, eligibility, plan, spawnCandidates, createController };
  if (typeof window !== 'undefined') window.WagonDraftSwap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
