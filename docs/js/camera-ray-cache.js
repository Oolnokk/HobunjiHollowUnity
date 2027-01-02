// Reuses the camera boom's wall raycast while the ray and obstacle list are unchanged.
//
// occlusionSafeCameraPosition (game.js) cast the same ray against every tree chunk, wall and building on every frame, including
// while the player stood still. In a Cloud Forest profile that was about 1.7 ms of each frame. The ray is quantised to a few
// millimetres, and a result is never older than MAX_AGE_MS, so an obstacle that moves into a still ray is found within that time.
(() => {
  'use strict';
  if (window.CameraRayCache) return;

  const MAX_AGE_MS = 200;
  const last = { key: '', at: 0, distance: Infinity };
  const stats = { casts: 0, reuses: 0 };

  // The raycaster must already be set up (origin, direction, near, far).
  function distance(raycaster, obstacles) {
    const o = raycaster.ray.origin, d = raycaster.ray.direction;
    let ids = 0; // Order-sensitive, so a swapped obstacle changes the key even at the same count.
    for (let i = 0; i < obstacles.length; i++) ids = (ids * 31 + (obstacles[i]?.id || 0)) | 0;
    const key = `${Math.round(o.x * 200)},${Math.round(o.y * 200)},${Math.round(o.z * 200)},`
      + `${Math.round(d.x * 1000)},${Math.round(d.y * 1000)},${Math.round(d.z * 1000)},`
      + `${Math.round(raycaster.far * 100)},${raycaster.near},${obstacles.length},${ids}`;
    const now = performance.now();
    if (key === last.key && now - last.at < MAX_AGE_MS) { stats.reuses++; return last.distance; }
    stats.casts++;
    last.key = key;
    last.at = now;
    last.distance = raycaster.intersectObjects(obstacles, true)[0]?.distance ?? Infinity;
    return last.distance;
  }

  window.CameraRayCache = Object.freeze({ distance, snapshot: () => ({ maxAgeMs: MAX_AGE_MS, ...stats }) });
})();
