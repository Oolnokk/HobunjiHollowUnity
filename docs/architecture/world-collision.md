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

Dev settings → Inspect → Collision inspector opens a one-shot 9×9 tile-center map around the player. Red = blocked, blue = support, green = clear, dot = player tile. Tap a cell for sampled reasons. Refresh re-samples; no frame subscriber. Pixel Probe reports declaration counts, native provider IDs and query counters via the domain-owned `debugReportLines`. Its existing opt-in performance window now includes static candidates per static query, maximum candidate visits per observed scheduler frame and aggregate/worst static-query wall-clock time. Timing is armed only during the bounded capture and stops on finish/cancel. This measures the declared static broad phase, not native provider or full collision time. Lifetime averages include empty queries; capture deltas include warmup and interrupted frames. Candidate visits may include repeated multi-bucket records. To see a bounded sample on mobile, arm Pixel Probe, play through the scene, then tap the game view. The copied report includes a **Static collision capture** line alongside the active area’s declared count, with the capture’s query count, visits per query, peak visits per sampled frame, and aggregate and worst query times.

The map is a sampled occupancy diagnostic, not a complete scene-asset census or 3D collider overlay. Native geometry does not have to be converted into duplicate static boxes. Deliberately cosmetic Koma hedges, grass, decals, particle effects, and environmental overlays remain pass-through. New physical props should declare an explicit role or register with a native provider that supplies equivalent semantic geometry.

## Validation and follow-ups

Run `node scripts/benchmark-world-collision.js <baseline-ref> [candidate-ref-or-file]` to compare the production box API across empty, single-bucket, early-hit, boundary-miss and mixed workloads. Each implementation is checked against the same queries and reports median and interquartile latency plus candidate visits. Timing is informational and runs outside CI. The segment hit/miss workloads report latency separately because segment traversal is not counted by static box counters.

To reconstruct the rejected visit-stamp experiment against the historical baseline, run:

`node scripts/benchmark-world-collision.js e8b1e39890062d24e3b3d8fe3ab59d0a9f4c9c80 --visit-stamp`

The prototype is constructed in memory using exact source anchors and fails if those anchors change; it is not loaded by the game. The original uncommitted prototype is unavailable, so this reproduces its described algorithm, not its exact historical source.

Remaining performance validation: compare matched pre-/post-consolidation revisions using the same save, camera, area, settings and capture duration. Collect repeated Pixel Probe captures in dense camps, wilderness combat, and native ruin collision scenes. Compare frame intervals, CPU subsystem timing, render counts and allocation/GC indicators where available; distinguish native-provider cost from the declared static-box capture. Do not infer native or GPU cost from synthetic query latency.

`scripts/test-world-collision.js` covers area isolation, declared collision channels, height-aware flight and support, native provider delegation, cleanup identity and script wiring. Existing integrated ruin/browser checks exercise native geometry. The existing [asset census](world-collision-asset-census.md) covers indexed maps/locales and reviewed producers. An absent declaration does not by itself mean absent collision; review new asset families before assigning geometry. Do not convert name-based ruin exclusions blindly, since many already have a voxel or dynamic owner. Tzatzul-specific curved terrain profiles, dynamic gate state transitions, camera and trigger semantics retain their specialized solvers.

## Player furniture refinement

`WorldCollision.playerBlocksBox` is an explicit local-player channel. The existing furniture spatial buckets are reused, and only nearby candidates prepare transformed authored part bounds. Bounds are separating-axis-tested against the player body; unchanged matrices reuse cached shapes. Unsupported assets (including unresolved GLB geometry) fall back to the existing footprint. NPC/projectile channels remain coarse. Generated interior furniture tiles may be traversed by the player only when every owning placement has live precision geometry; manual walls and jail bars remain solid. Airborne and elevated player movement use the same part bounds, and landing support is sampled against the nearby oriented part's top face rather than the aggregate furniture cover envelope. Unrefined pieces keep their old semantic collision and support. Mobile furniture collision counters include player queries, near candidates, preparations, and part-test opportunities. Part bounds are conservative rather than triangle-level; hollow/rounded parts may retain a little empty collision volume.
