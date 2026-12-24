// Dramatic attack windups: every windup drifts its actor half a tile toward the camera.
//
// It behaves like a little extra Windblown blowing at the camera, added by
// ResourceSystem.composeMovement, but with none of Windblown's other effects: no
// Affliction, lean, Footing cost, ledge fall or alternate jump. Walking against it
// is only slowed, never reversed.
//
// Gameplay reach is preserved: whatever the drift moves an actor away from where
// they face is given back to the attack's lunge (takeForLunge) or, for attacks
// that do not lunge, to the strike's range (reachBonusPx).
(() => {
  'use strict';
  const TILES_PER_WINDUP = 0.5; // The whole drift of one windup.
  const MIN_DRIFT_S = 0.15; // Near-instant windups still read as a shove rather than a teleport.
  const LINGER_S = 1; // How long the reach bonus outlives the windup, covering the strike.
  const STALE_S = 0.25; // Longer than any one gameplay frame.
  const records = new WeakMap(); // entity -> the one live windup.
  const view = { x: 0, y: 0, z: 0 }; // Scratch target for the camera's forward vector.
  let deps = null;

  const clock = () => window.ResourceSystem.movementClockSeconds(); // Pauses with gameplay.
  const eased = t => Math.sin(Math.min(1, Math.max(0, t)) * Math.PI / 2); // Jolts early, settles into the strike.

  // Ground-plane unit vector from the scene toward the camera: the same for every actor, like wind.
  function towardCamera() {
    const camera = deps?.getCamera?.();
    if (!camera) return null;
    const e = camera.matrixWorld.elements; // Column 2 is the camera's backward axis.
    view.x = e[8]; view.z = e[10];
    const length = Math.hypot(view.x, view.z);
    return length > 1e-4 ? { x: view.x / length, y: view.z / length } : null;
  }

  // durationS: length of the windup. live(): false once that attack is over or cancelled.
  function begin(entity, { durationS, live = null } = {}) {
    if (!entity || !(durationS > 0)) return;
    records.set(entity, { start: clock(), duration: Math.max(MIN_DRIFT_S, durationS), done: 0, lostPx: 0, seen: clock(), live });
  }

  function current(entity) {
    const record = records.get(entity);
    if (!record) return null;
    if ((record.live && !record.live()) || entity.prone || entity.health <= 0 || entity.knockbackT > 0 || entity.dodging ||
        clock() - record.start > record.duration + LINGER_S) {
      records.delete(entity);
      return null;
    }
    return record;
  }

  // True while there is still drift to apply, so idle and rooted actors get a movement pass.
  function pending(entity) {
    const record = current(entity);
    return !!record && record.done < 1 && !entity.lunging && !entity._banditLunging;
  }

  // This frame's displacement in game pixels, added to the caller's own vector (x, y).
  function step(entity, x, y, dt) {
    if (!pending(entity)) return null;
    const record = records.get(entity);
    const elapsed = clock() - record.start;
    const to = eased(elapsed / record.duration);
    // A movement owner that was away for a while gets this frame's share only, never a catch-up jump.
    const away = clock() - record.seen > STALE_S;
    const from = away ? Math.max(record.done, eased((elapsed - Math.max(0, Number(dt) || 0)) / record.duration)) : record.done;
    record.seen = clock();
    record.done = to;
    const direction = towardCamera();
    if (!direction || !(to > from)) return null;
    let distance = (to - from) * TILES_PER_WINDUP * deps.tile;
    const against = -(x * direction.x + y * direction.y); // How far the actor's own movement opposes the drift.
    if (against > 1e-6) distance = Math.min(distance, against);
    const facing = Number(entity === deps.getPlayer?.() ? entity.angle : entity.facing) || 0;
    record.lostPx += distance * Math.max(0, -(direction.x * Math.cos(facing) + direction.y * Math.sin(facing)));
    return { x: direction.x * distance, y: direction.y * distance };
  }

  function reachBonusPx(entity) { return current(entity)?.lostPx || 0; }

  // A lunge starting from the drifted position travels the lost ground itself.
  function takeForLunge(entity) {
    const lost = records.get(entity)?.lostPx || 0;
    records.delete(entity);
    return lost;
  }

  window.WindupRecoil = Object.freeze({
    init: injected => { deps = injected; },
    begin, pending, step, reachBonusPx, takeForLunge,
  });
})();
