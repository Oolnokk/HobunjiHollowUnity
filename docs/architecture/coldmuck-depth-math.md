# Coldmuck depth-update math and hitch attribution

Independent of #2556. Branched from main bbb9893511c852f00c280a9390ffe66d2bd97c36 (#2554), retaining opaque-water behavior.

For the two vertex families (rooted h; raised h + delta), store their min/max once while building each footprint. Then min = min(rootMin, raisedMin + delta), max = max(rootMax, raisedMax + delta). Exact Float32 output for finite production samples; dry holes remain NaN, invalid wet maxima remain conservative Infinity. Rebuilt chunks recreate extrema; original build depth remains the reference. Cost: 16 extra bytes per tile (about 625 KiB for a 200x200 fully covered zone), one initial classification, one O(tiles) depth refresh rather than O(samples). No additional frame callback.

Synthetic isolated V8 timing of actual legacy vs changed refresh on 256 cells with 16/25 samples, 3,000 depth refreshes after warmup: legacy 1537/1493/1491 ms, new 161/161/162 ms. This excludes construction, GPU uploads, and whole-game work. Not a device FPS claim.

Retain actual CPU position updates: depth overrides, wet replay, camera/raycast consumers and both shader backends need verified parity before introducing GPU displacement. Grass sweep still runs on its existing cadence; skip redundant visible=false writes, timestamp the traversal. Future producer-driven grass visibility would need to preserve settings and streaming lifecycle.

Relative hitch recorder includes constant-size seasonal surface and precipitation snapshots on outliers only, most recent build/depth/grass intervals and intersection durations, actual changed vertex/cell counts, precipitation family and row-reassignment counters. Last-operation intervals are correlations, not exclusive CPU attribution; multiple operations may be represented only by the last. No forced forecasts or scene traversal in the hitch context.

Regression: randomized 16/25-sample mixed/rooted/raised, signed-coordinate and dry/invalid footprint parity across depth changes. Hitch fixture asserts exact overlaps and different-area exclusion. Full Node CI, browser and device measurements still required.

### Deep hitch timeline

The session-only hitch recorder retains 16 completed pre-trigger scheduler frames and six frames beginning with the trigger frame. Each row preserves inclusive named CPU timings, input-side and completed player state, actual render camera and draw counts, and constant-size farm-batch/surface/autosave counters. The existing timing observer owns the ring; no new scheduler callback or scene/storage census is added. Terrain/vegetation producer events and synchronous folder-save stages are timestamped and bounded; browser attribution remains interval-based. Recovery may terminate on scene transitions or another diagnostic taking the observer lease. No GPU execution time is inferred. The recorder itself has a cost while armed.

### 8 Dec: weaving and sprite work outside the scheduler

The player's dry Cloud Forest trace attributed long browser tasks to clothing-weaving-system.js and pixel-work-yield.js. Preserve the original transforms, cache identity, in-flight deduplication and synchronous editor API. The existing sprite pixel worker now handles source motif island separation/morphology and final garment mask sampling, fusion, shading and outline. A raster preparation queue serializes large mask preparations. Small jobs (under 128 KiB RGBA or 32K motif pixels), unavailable workers and worker failures retain the local implementation. Weaving waits for the shared worker slot rather than falling back when busy. Private typed-array copies and replies are sliced. Canvas readback, stamping and final upload stay on the main thread; large stamp loops yield periodically. No additional worker or frame callback. The hitch export includes per-stage cumulative submitted/completed/fallback counts and current worker slot. These counters do not count small/unavailable-worker jobs that never submit and are not GPU timings.

Isolated V8: 48 deterministic cases matched the original compositor and motif morphology byte-for-byte, for both worker math and streaming fallback. Native browser canvas output and device FPS remain unverified.
