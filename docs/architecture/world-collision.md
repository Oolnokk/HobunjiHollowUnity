# World collision

`WorldCollision` is the common query entry point. Native tile, footprint, furniture, voxel, and dynamic-surface owners retain their geometry. Coordinates supplied to it are world tiles (X/Z horizontal, Y vertical). The game's pixel-coordinate occupancy adapter converts units once.

## Ownership and channels

- `blocksBox(area,x,z,half,worldY,channel)`: static declarations plus native footprint and furniture providers. A null Y retains the established grounded query. Projectile callers explicitly pass the projectile channel; height alone does not identify the channel.
- `sampleSupport` and `supportAt`: dynamic decks and declared standable surfaces; native landmark support remains separate from dynamic planes.
- `groundSurfaceAt`, `doorBlocks`, `shaftSegmentHit`, `dynamicBlockerAt`: adapters to their existing authorities, rather than duplicate collision geometry.
- `flightClear`: finite clearance sweep. The ruin's native voxel/shell/occupancy sweep remains authoritative there, supplemented by explicit static declarations. Outdoor committed flight uses native prop queries; species retain terrain profiles and their own target/landing rules.
- `registerCollider`: finite static box declared once with a stable area/id and explicit solid/support/trigger/visual role. Trigger/visual declarations never block movement. Keep the returned disposer with the object, and call it when its owning layout or scene is retired. Moving objects remain in their native dynamic registry, unless a producer explicitly updates its declaration when geometry changes.

Mount walking delegates to the player occupancy adapter; manual vaults delegate to PlayerJump, so both inherit the shared query. The ledge-knockback path uses its actual fixed transit height for registered prop queries. Ranged and thrown cover use the same shaft and elevated support adapters. Skeeri and Pingdort flight preflights use the shared flight query. The blossom trunk is the first producer directly migrated to explicit static declarations (its foliage does not block).

## Adding a physical prop

For authored static solids, use `registerPhysicalProp({area,id,owner,mesh})` or explicit `bounds`. The adapter validates finite geometry and defaults to standable, projectile-blocking solids; override these flags explicitly when needed. It returns `{dispose,bounds}` or null for missing/invalid geometry. Update the transform before registration; keep the disposer with the owning instance and call it on removal or replacement. Set `managedCover` only when replacing legacy cover completely; call `markManagedCover(owner)` once per state change for multi-part or now-empty props. Do not duplicate native geometry or register visual meshes blindly. All known direct authored-solid producers now use this adapter: crate piles, tribal crate stacks, seat proxies, cave chests, buried and bandit chests, and blossom trunks. Blossom trunks explicitly set `standable:false`. The surface and buried treasure envelope is declared once by `WildTreasure.registerChestCollision(area,id,mesh)`. Native dynamic geometry and non-solid roles retain their own authorities.

## Diagnostics

Dev settings → Inspect → Collision inspector opens a one-shot 9×9 tile-center map around the player. Red = blocked, blue = support, green = clear, dot = player tile. Tap a cell for sampled reasons. Refresh re-samples; no frame subscriber. Pixel Probe reports declaration counts, native provider IDs and query counters via the domain-owned `debugReportLines`. Its existing opt-in performance window now includes static candidates per static query, maximum candidate visits per observed scheduler frame and aggregate/worst static-query wall-clock time. Timing is armed only during the bounded capture and stops on finish/cancel. This measures the declared static broad phase, not native provider or full collision time. Lifetime averages include empty queries; capture deltas include warmup and interrupted frames. Candidate visits may include repeated multi-bucket records; use the synthetic benchmark before altering traversal.

The map is a sampled occupancy diagnostic, not a complete scene-asset census or 3D collider overlay. Native geometry does not have to be converted into duplicate static boxes. Deliberately cosmetic Koma hedges, grass, decals, particle effects, and environmental overlays remain pass-through. New physical props should declare an explicit role or register with a native provider that supplies equivalent semantic geometry.

## Validation and follow-ups

`scripts/test-world-collision.js` covers area isolation, declared collision channels, height-aware flight and support, native provider delegation, cleanup identity and script wiring. Existing integrated ruin/browser checks exercise native geometry. The existing [asset census](world-collision-asset-census.md) covers indexed maps/locales and reviewed producers. An absent declaration does not by itself mean absent collision; review new asset families before assigning geometry. Do not convert name-based ruin exclusions blindly, since many already have a voxel or dynamic owner. Tzatzul-specific curved terrain profiles, dynamic gate state transitions, camera and trigger semantics retain their specialized solvers.
