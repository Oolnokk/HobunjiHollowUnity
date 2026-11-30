(() => {
  'use strict';

  // The shoulder camera follows a ridden mount's TURNS.
  //
  // A mount can only ever travel along its own heading (js/mount-system.js
  // moves it by cos/sin(heading) and nothing else), so it cannot strafe. What
  // looked like strafing was the view: the camera stayed put while the mount
  // turned or auto-pathed around an obstacle, so the world slid sideways past
  // a camera that never rotated. Here the camera yaw is advanced by exactly the
  // mount's heading change, so a turn is seen as a turn.
  //
  // * Reads the LOGICAL heading (Mounts.heading), never pngRot/groupRot, so the
  //   billboard deadzone can never rotate the view.
  // * Adds only the heading DELTA, so manual free-look/orbit and pitch keep
  //   their offset from the mount.
  // * Never recenters on boarding, and ignores heading snaps the camera already
  //   matches (Mounts.consumeHeadingRebase(): committed camera-aimed vaults).
  // * Eased (FOLLOW_RATE_PER_S) so a turn in place at its fastest does not whip
  //   the view; the remainder is dropped on dismount, a scripted camera, or any
  //   other camera owner, so nothing "catches up" afterwards.
  //
  // game.js hands in the few camera variables this needs through init(); it
  // owns the camera, this module owns only the follow decision.
  let deps = null;
  let entity = null;       // The carrier the follow is currently tracking.
  let lastHeading = null;  // Heading sampled on the previous sync, null while the camera is not ours.
  let pendingRad = 0;      // Heading change not yet applied to the camera yaw.
  const FOLLOW_RATE_PER_S = 14; // ~70ms time constant: reads as locked to the mount, without a one-frame whip.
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
    if (!deps || !mounts) return;
    const riding = mounts.rideState === 'mounted' || mounts.rideState === 'climbLeap';
    const carrier = riding ? mounts.rideEntity : null;
    if (!carrier) { if (entity) reset('dismounted'); return; }
    const heading = mounts.heading; // Logical carrier heading.
    if (!Number.isFinite(heading)) { lastHeading = null; pendingRad = 0; return; }
    if (!deps.isGameplayCamera()) { entity = carrier; lastHeading = null; pendingRad = 0; debug.active = false; debug.lastReason = 'camera-owned'; return; }
    if (mounts.consumeHeadingRebase?.()) { // The camera already looks along this heading.
      entity = carrier; lastHeading = heading; pendingRad = 0; debug.rebases++; debug.lastReason = 'rebase';
      return;
    }
    if (entity === carrier && lastHeading !== null) {
      pendingRad += deps.angleDiff(heading, lastHeading); // Shortest carrier turn since the last sample; survives the +-PI seam.
    } else {
      pendingRad = 0; // First sample of this ride (or after a camera handoff) establishes the baseline only.
    }
    entity = carrier; lastHeading = heading;
    debug.active = true;
    const step = pendingRad === 0 ? 0 : pendingRad * (1 - Math.exp(-FOLLOW_RATE_PER_S * Math.max(0, Number(dt) || 0)));
    if (step !== 0) {
      pendingRad -= step;
      // World-facing yaw is the negative of the camera's orbit azimuth.
      deps.setAzimuthOffsetDeg(deps.wrapAzimuthDeg(deps.getAzimuthOffsetDeg() - step * 180 / Math.PI));
      deps.invalidatePerspective?.();
      debug.appliedDeg += step * 180 / Math.PI;
      debug.lastReason = 'following';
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
