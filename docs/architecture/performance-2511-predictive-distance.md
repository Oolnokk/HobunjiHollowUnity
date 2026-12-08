# #2511 — predictive wilderness distance decisions

Base: `b7bc57e3154d1d285e70601bb1ac37a491d5ac8f`, includes merged #2509 measurement baseline (#2519). No dependency on #2510 or #2512. This separate investigation-log entry avoids appending to the shared log in parallel branches.

## Contract

Default off. Only real ZonePropRenderBatches-owned non-instanced leaf proxies with identity local/world transforms are eligible. The producer piggybacks geometry/attribute identity/version, bounds, visibility, render-hook and transform guards on its mandatory settled-batch loop. Full collections, repairs, unknown or modified proxy bounds, or missing ownership/scene-observer proof use legacy. The topology epoch, residency revision and batch revision invalidate group state. Intervening render scopes were inspected: tree/dense-wall/actor/grass/brick/instanced and backdrop cullers own different objects. Arbitrary terrain buckets, chunk geometry and instanced spheres are intentionally legacy until their producer and ancestor writers are proven.

At most 16 owned candidates share minimum absolute expiry counters. A hidden decision needs both centers outside the next wake threshold; visible needs one inside the next hide threshold. Measured XZ path length plus outward rounding bounds displacement. Expire strictly at the boundary; large snaps, invalid centers, counter rebase, camera/scene/revision/toggle/threshold changes retire state. Smaller discontinuities are covered by measured travel. The legacy hidden history is not reset when changing predictor mode. O(hidden) visibility application/restoration is still necessary. Shadow mode evaluates real legacy decisions on certificate hits and counts mismatches rather than trusting the cache.

## Tests and capture

- `scripts/test-wilderness-distance-cull.js`: 4,000 deterministic paired frames, per-frame visibility and history, camera-only/player-only motion, discontinuities, residency/membership, unknown/unowned bounds, invalid centers, thresholds/toggles, shadow and restore.
- `scripts/test-zone-prop-render-batches.js`: actual producer ownership, scope/epoch expiry and same-identity attribute-version change.
- Mobile: Predictive Distance button in the wilderness debug pane. For independent shadow checks use setPredictiveShadowEnabled(true); do not measure shadow mode as an optimization.
- Capture #2509 Pixel Probe performance windows off/on on the same Southern Cloud Forest save, matching route, camera, backend, resolution and settings, warm alternating windows. Compare identical-frame exact pixels and state, not screenshots at different times. Report `wildernessCull.predictiveSkipped`, group checks/hits/expiries/fallback, schedule/certificate time, ancestor/bounds/distance/decision time, hide/restore milliseconds and writes, and `propBatches.predictiveGuardMs`/guards. Include guard time in any net CPU claim. Use frame median/p90/p95 and renderer CPU. Counts alone do not establish FPS improvement.
- Isolated JavaScript execution of the committed culler and its 4,000-frame oracle passed: 355,653 avoided evaluations, zero visibility/history mismatches, 137,115 hide and 137,115 restore writes in each variant. The Node suite and actual browser were not available locally.
- `scripts/test-wilderness-predictive-pixels-browser.js`: real producer and culler with r128 WebGL, paired deterministic color/packed-depth bytes, nonvacuous skip assertion, and restore parity; registered in regression CI. Browser result not yet verified.
- CI and native-device evidence are separate. Matched native WebGPU pixel, CPU and median/p95 capture is outstanding. Keep default off until acceptance.

## Follow-up audit

Shadow now retains each original certificate across its full travel budget, counts rejected/unknown cases, and automatically disables prediction on a mismatch while applying the legacy result. An optional proof/scheduler error falls back to the ordinary evaluator. Restore callbacks are unique to their owning suspension: stale or duplicate cleanup cannot release a later scope. Producer proof is disabled when master distance culling is off, and retired proxies leave membership immediately. The mobile pane exposes shadow mode and a fault diagnostic. Added exact hide/wake threshold, lifetime, deliberate broken proof, interrupted-scope, mobile toggle and real producer transform/visibility regressions. The WebGL fixture now uses the actual shared topology observer rather than a mocked revision. All earlier results are historical until the updated commit's tests complete; native WebGPU and net CPU acceptance still require device captures.

The exact-boundary fixture accounts for the conservative outward guard: the first 112-tile budget expires just before equality, then the zero-margin boundary also reevaluates. This is deliberately conservative, not an off-by-one in the legacy decision.
