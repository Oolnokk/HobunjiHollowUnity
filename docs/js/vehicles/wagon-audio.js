// Wagon sound lifecycle. The existing AudioSystem owns decoding, crossfades and spatial mixing.
(function (root) {
  'use strict';

  function create(areaId, tileSize) {
    // Stable actor-shaped emitter: the shared directional route samples this at its existing 80ms cadence.
    const source = { name: 'wagon wheels', x: 0, y: 0, worldY: 0, areaId };
    let positioned = false; // Prevent a newly spawned wagon from sounding as if it moved from the origin.
    let loop = null; // One pending or playing half-overlap loop per wagon.
    let retry = 0; // Throttle start attempts while the audio mixer is asleep or disabled.
    let landings = 0; // Last rear-axle impact count consumed by the landing one-shot.
    let rolling = false; // Exposed in the existing wagon debug snapshot.
    let movementFrame = null; // Last positive-dt update, compared by AudioSystem's existing post-game tick.
    source.isLoopActive = () => {
      const frame = root.RuntimeFrameScheduler?.frameId?.();
      if (frame != null && movementFrame !== frame) {
        // Menus, dialogue and other movement owners can skip wagon physics entirely.
        // Do not leave a sound playing on a frozen rig, even if its last speed was nonzero.
        rolling = false;
        retry = 0;
      }
      return rolling;
    };

    function stop() {
      loop?.stop();
      loop = null;
      retry = 0;
      rolling = false;
      positioned = false;
      movementFrame = null;
    }

    function update(sim, x, z, worldY, dt) {
      const px = x * tileSize, py = z * tileSize; // AudioSystem's horizontal coordinates are gameplay pixels.
      const dx = px - source.x, dy = py - source.y;
      // Test actual axle displacement, not requested throttle or residual speed against a wall.
      const minDistance = tileSize * dt * 0.01;
      const moved = positioned && dt > 0 && dx * dx + dy * dy > minDistance * minDistance;
      source.x = px; source.y = py; source.worldY = worldY;
      positioned = true;
      if (sim.landings !== landings) {
        landings = sim.landings;
        root.AudioSystem?.playObjectSfxKeyAt?.('wagonLanding', x, z, areaId, worldY);
      }
      if (dt <= 0) return; // Spawn and cosmetic rebuilds only update the emitter pose.
      movementFrame = root.RuntimeFrameScheduler?.frameId?.() ?? null;
      // The animal takes off before the axle; the wagon wheels stop sounding only when they leave ground.
      rolling = moved && sim.lift[2].grounded;
      if (!rolling) {
        loop?.stop();
        loop = null;
        retry = 0;
        return;
      }
      if (loop && loop.state !== 'stopped') return;
      retry -= dt;
      if (retry > 0) return;
      retry = 0.5;
      loop = root.AudioSystem?.startObjectSfxCrossfadeLoop?.('wagonWheels', source) ?? null;
    }

    return { update, stop, debugSnapshot: () => ({
      rolling, loop: loop?.state ?? 'idle', backend: loop?.backend ?? null, landings, source: positioned ? { name: source.name, x: source.x, y: source.y, worldY: source.worldY, areaId } : null,
    }) };
  }

  const api = { create };
  root.WagonAudio = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
