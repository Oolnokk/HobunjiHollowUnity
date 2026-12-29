// Sub-tile movement blockers for areas whose solid props do not line up with
// the 1x1 tile grid. game.js's canOccupyAt() (player, creatures, knockback,
// projectile terrain sweeps) and furnitureBlocksMovementAt() (NPC pathing)
// consult every enabled provider registered here, so a provider only has to
// answer "does this square footprint overlap anything solid?" in tile/world
// units. Providers own their own geometry and spatial indexing. Projectile
// sweeps also pass the shot's world Y so providers can let shots clear
// props lower than (or overhangs higher than) the projectile.
(() => {
  'use strict';

  const providers = new Map(); // id -> { area, blocksBox(x, z, half), enabled() }

  function register(id, provider) {
    if (!id || typeof provider?.blocksBox !== 'function') return () => {};
    const key = String(id); // Stale cleanup must not remove a replacement provider.
    providers.set(key, provider);
    return () => { if (providers.get(key) === provider) providers.delete(key); };
  }

  function remove(id) {
    providers.delete(String(id));
  }

  // x/z are tile units (world units); half is the half-width of the mover's
  // axis-aligned square footprint in the same units (0 for a point sample).
  // worldY is null for walkers (full-height blocking).
  function blocksBox(area, x, z, half = 0, worldY = null) {
    if (!providers.size) return false;
    for (const provider of providers.values()) {
      if (provider.area != null && provider.area !== area) continue;
      if (provider.enabled && !provider.enabled()) continue;
      if (provider.blocksBox(x, z, Math.max(0, Number(half) || 0), Number.isFinite(worldY) ? worldY : null)) return true;
    }
    return false;
  }

  // Descending wall recovery uses the actor's actual feet. Legacy providers retain
  // their original foot-level probe; finite-volume providers can translate it
  // to their own collision shape without changing projectile or walking queries.
  function wallRecoveryBlocks(area, x, z, half, feetY) {
    if (!Number.isFinite(feetY)) return false;
    const radius = Math.max(0, Number(half) || 0); // Normalize once for every recovery provider.
    for (const provider of providers.values()) {
      if (provider.area != null && provider.area !== area) continue;
      if (provider.enabled && !provider.enabled()) continue;
      if (typeof provider.wallRecoveryBlocks === 'function') {
        if (provider.wallRecoveryBlocks(x, z, radius, feetY)) return true;
      } else if (provider.blocksBox(x, z, radius, feetY + 0.05)) return true;
    }
    return false;
  }

  // Only the providers' railings (railBlocks(x, z, half, feetY)): what a lunge
  // begun on that floor stops at however high it has risen since.
  function railBlocks(area, x, z, half, feetY) {
    for (const provider of providers.values()) {
      if (typeof provider.railBlocks !== 'function' || (provider.area != null && provider.area !== area)) continue;
      if (provider.enabled && !provider.enabled()) continue;
      if (provider.railBlocks(x, z, half, feetY)) return true;
    }
    return false;
  }

  // Optional true-floor heights for areas whose grid tiles are flat but whose
  // walkable floor is not (the Random Test Ruin's basins/plateaus). Only
  // projectile ground hits consult this; grid-height readers are unchanged.
  const surfaceProviders = new Map(); // id -> { area, surfaceYAt(x, z), enabled() }
  function registerSurface(id, provider) {
    if (!id || typeof provider?.surfaceYAt !== 'function') return () => {};
    const key = String(id); // Same identity-safe lifecycle as blockers.
    surfaceProviders.set(key, provider);
    return () => { if (surfaceProviders.get(key) === provider) surfaceProviders.delete(key); };
  }
  // Continuous floor overrides cannot be represented by one height per tile.
  function hasSurfaceProvider(area) {
    for (const provider of surfaceProviders.values()) {
      if (provider.area != null && provider.area !== area) continue;
      if (!provider.enabled || provider.enabled()) return true;
    }
    return false;
  }

  function surfaceYAt(area, x, z) {
    for (const provider of surfaceProviders.values()) {
      if (provider.area != null && provider.area !== area) continue;
      if (provider.enabled && !provider.enabled()) continue;
      const y = provider.surfaceYAt(x, z);
      if (Number.isFinite(y)) return y;
    }
    return null;
  }

  // Raised cover uses the same registered geometry as movement, with no per-frame
  // scene traversal or independent landing approximation. Providers may expose
  // supportAt(x, z, maxY) -> {y, kind, id}; a footprint too narrow to stand on
  // should return null. This is intentionally separate from ground surfaceYAt.
  function supportAt(area, x, z, maxY = Infinity) {
    if (!Number.isFinite(x) || !Number.isFinite(z) || Number.isNaN(maxY)) return null;
    let best = null; // Highest actual standable top reached by the descending feet.
    for (const provider of providers.values()) {
      if (typeof provider.supportAt !== 'function') continue;
      if (provider.area != null && provider.area !== area) continue;
      if (provider.enabled && !provider.enabled()) continue;
      const support = provider.supportAt(x, z, maxY);
      if (!support || !Number.isFinite(support.y) || support.y > maxY) continue;
      if (!best || support.y > best.y) best = support;
    }
    return best;
  }

  // Debug: ids of every enabled provider that blocks this box (blocksBox only says yes/no).
  function explain(area, x, z, half = 0, worldY = null) {
    const ids = [];
    for (const [id, provider] of providers) {
      if (provider.area != null && provider.area !== area) continue;
      if (provider.enabled && !provider.enabled()) continue;
      if (provider.blocksBox(x, z, Math.max(0, Number(half) || 0), Number.isFinite(worldY) ? worldY : null)) ids.push(id);
    }
    return ids;
  }

  window.AreaFootprintBlockers = Object.freeze({
    explain,
    register,
    remove,
    registerSurface,
    surfaceYAt,
    hasSurfaceProvider,
    supportAt,
    railBlocks,
    wallRecoveryBlocks,
    blocksBox,
    blocksPoint:(area, x, z) => blocksBox(area, x, z, 0),
    providerIds:() => [...providers.keys()],
  });
})();
