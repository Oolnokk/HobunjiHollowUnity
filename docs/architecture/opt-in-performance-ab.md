# Testing opt-in performance settings

In a single-player game, stand in the scene you want to measure, then choose **Settings → Dev Tools → Opt-in performance A/B → Run**. The menu closes. Leave the camera and character in place and keep the game visible. The benchmark copies the completed report when clipboard access is allowed and also writes it to the Debug log. Reopen Settings and press **Cancel** to stop. If you leave the scene or hide the tab, it stops and restores the settings.

The tool reads default-off switches from the live Render Optimization Settings catalog, plus the live portions of Optimized Geometry and coarse off-area NPC movement. It compares each switch OFF versus ON with other user choices fixed, alternating AB then BA, skipping warmup frames, and using unchanged A/A measurements before and after the sweep to estimate noise. Adaptive quality is suspended during the run. It includes backend, initial settings, paired median and p95 frame intervals, and gameplay driver CPU wall time. It does not measure GPU time or assert pixel parity. No choices are written to disk. With console access, use `RenderABBenchmark.runOptIns({ ids: ['slushSinglePass'], pairs: 6 })` for a repeat of a specific candidate.

## Useful scenes

- Southern Cloud Forest with the tree wall visible: tree instancing and static matrix caching.
- Flat Coldmuck slush, and separately mixed water with held gear and nearby portraits: slush and replay experiments. Watch the report for **not exercised**; a toggle can turn on without actually changing a draw.
- Busy town or camp: off-area NPC movement and NPC X-ray cost. Coarse movement replaces the currently active logical scheduling path for eligible residents; performance results do not establish gameplay parity.
- Screen-space outlines and shadow casters are needed for the relevant visual switches. These timings are quality tradeoffs, not pixel-equivalent wins.
- The tool uses longer windows for held-object repair-scan cadence, coarse movement, and live geometry preparation. Treat the default sweep as screening; repeat promising rows and compare against unchanged drift.

Separate comparisons are needed for pre-baked GLB choices at asset load, startup renderer context flags, and controlled cooperative simulation. Live Optimized Geometry only measures the runtime swap/cache path; it does not remove already loaded prebaked assets. Do not infer benefit from skipped or unexercised rows, or turn anything on by default from this report alone.

## Simulation experiments

`hostileAreaIndex` indexes factory-owned ordinary wildlife by its literal area while preserving the full hostile Set, update order, and existing combat rules. It falls back for small/local-heavy rosters, unknown producers, special actors, and remote-area simulation. For a meaningful sample, first visit several wilderness zones, then return to a zone with relatively few active wildlife while other zones remain cached. `hostileAreaIndex.stableExcluded` counts omitted entries on completed stable candidate passes, not CPU milliseconds; mutation fallbacks are not counted as stable savings. `activityGatedWildlife` defers some new distant ambient hunts and intentionally changes future ecology; do not treat the live sweep as deterministic gameplay parity or undoing the encounters already deferred. Both controls are transient and default off. The ambient-hunt experiment runs last to avoid contaminating other feature comparisons. Final A/A drift can still reflect changed ecology; separate matched saves/reloads are needed for a definitive ambient-hunt comparison.
