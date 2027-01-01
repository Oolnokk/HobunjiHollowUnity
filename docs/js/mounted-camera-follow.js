(() => {
  'use strict';

  // The shoulder camera follows the mount's INTENDED heading.
  //
  // The intended heading (Mounts.intendedHeading) is where the mount is trying to
  // go: left/right reins rotate it, and the obstacle pathing steers the body
  // toward it. Camera yaw follows deliberate rein turns only. Automatic
  // route bends and obstacle detours never rotate the player's view.
  //
  // * Never reads pngRot/groupRot or the body's own angle, so neither the
  //   billboard deadzone nor a detour can rotate the view.
  // * Adds only the heading DELTA, so manual free-look/orbit and pitch keep their
  //   offset from the heading: the camera is relative to the heading, and free
  //   to inspect the world or aim while the mount keeps its course.
  // * Never recenters on boarding, and ignores intent snaps the camera already
  //   matches (Mounts.consumeHeadingRebase(): forward alignment or camera-aimed vaults).
  // * Eased (FOLLOW_RATE_PER_S) so a fast turn does not whip the view; the
  //   remainder is dropped on dismount, a scripted camera, or any other camera
  //   owner, so nothing "catches up" afterwards.
  //
  // game.js hands in the few camera variables this needs through init(); it
  // owns the camera, this module owns only the follow decision.
  let deps = null;
  let entity = null;       // The carrier the follow is currently tracking.
  let lastHeading = null;  // Intended heading sampled on the previous sync, null while the camera is not ours.
  let pendingRad = 0;      // Heading change not yet applied to the camera yaw.
  const FOLLOW_RATE_PER_S = 14; // ~70ms time constant: reads as locked to the mount, without a one-frame whip.
  const SETTLE_RAD = 0.01 * Math.PI / 180;
  const debug = { active: false, appliedDeg: 0, pendingDeg: 0, rebases: 0, lastReason: 'idle' };

  function init(injected) {
    deps = { ...deps, ...injected };
  }

  function reset(reason) {
    entity = null; lastHeading = null; pendingRad = 0;
    debug.active = false; debug.pendingDeg = 0; debug.lastReason = reason;
  }

  // Call once per frame after the mount has moved. dt is the frame step in seconds.
  function sync(dt) {
    const mounts = window.Mounts;
    const wagon = window.WagonPrototype?.cameraSource?.() || null; // A driven wagon follows by the same rules.
    if (!deps || (!mounts && !wagon)) return;
    const riding = mounts?.rideState === 'mounted' || mounts?.rideState === 'climbLeap';
    const carrier = wagon ? wagon.carrier : riding ? mounts.rideEntity : null;
    if (!carrier) { if (entity) reset('dismounted'); return; }
    const heading = wagon ? wagon.heading : mounts.intendedHeading; // Where the mount is trying to go, not where its body currently points.
    if (!Number.isFinite(heading)) { lastHeading = null; pendingRad = 0; return; }
    const rebased = wagon ? wagon.consumeRebase() : mounts.consumeHeadingRebase?.(); // Consume even under other camera owners; never replay an old alignment on return.
    if (!deps.isGameplayCamera()) { entity = carrier; lastHeading = null; pendingRad = 0; debug.active = false; debug.pendingDeg = 0; debug.lastReason = 'camera-owned'; return; }
    if (rebased) { // The camera already looks along this heading.
      entity = carrier; lastHeading = heading; pendingRad = 0;
      debug.active = true; debug.pendingDeg = 0; debug.rebases++; debug.lastReason = 'rebase';
      return;
    }
    if (entity === carrier && lastHeading !== null) {
      if (wagon || mounts.cameraFollowManualSteering !== false) {
        pendingRad += deps.angleDiff(heading, lastHeading); // Only rider-directed turns enter the camera easing queue.
      } // Always sample the new heading below so autonomous turns never catch up later.
    } else {
      pendingRad = 0; // First sample of this ride (or after a camera handoff) establishes the baseline only.
    }
    entity = carrier; lastHeading = heading;
    debug.active = true;
    if (pendingRad === 0) { debug.pendingDeg = 0; return; }
    const elapsed = Math.max(0, Number(dt) || 0);
    if (elapsed > 0) {
      // Apply the whole subvisual tail instead of invalidating perspective forever
      // or dropping small angles that would accumulate across repeated turns.
      const step = Math.abs(pendingRad) <= SETTLE_RAD ? pendingRad : pendingRad * -Math.expm1(-(wagon?.followRate || FOLLOW_RATE_PER_S) * elapsed);
      if (step !== 0) {
        pendingRad -= step;
        const stepDeg = step * 180 / Math.PI;
        // World-facing yaw is the negative of the camera's orbit azimuth.
        const previous = deps.getAzimuthOffsetDeg();
        const next = deps.wrapAzimuthDeg(previous - stepDeg);
        if (next !== previous) {
          deps.setAzimuthOffsetDeg(next);
          deps.invalidatePerspective?.();
        }
        debug.appliedDeg += stepDeg;
        debug.lastReason = 'following';
      }
    }
    debug.pendingDeg = pendingRad * 180 / Math.PI;
  }

  window.MountedCameraFollow = {
    init,
    sync,
    reset: () => reset('manual'),
    debug: () => ({ ...debug }),
  };
})();
