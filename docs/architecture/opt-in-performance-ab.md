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

### Slush coverage diagnostics

The slush row includes OFF and ON wet replay transaction totals, successful combined submissions, rejection counts by reason, optimized percentage, and eligibility-proof CPU time. Counters are sampled after warmup and at the end of each window; they describe replay transactions, not unique frames or GPU draws. `wet replay rejected` means the wet path ran but the single-pass proof rejected it. Zero wet transactions means this renderer path was absent. A rejected replay can contain water rather than slush; the reason distinguishes non-slush covers from unsupported slush geometry. Missing or inconsistent counters invalidate the coverage evidence. Each pair needs successful combined work on ON and wet work on OFF before a speed claim is screened. Certified fully covered planar chunks can now bypass individual tile checks inside the local proof; uneven, mixed, unbounded and uncertain covers still use the original passes. No default changes.

The local slush proof reuses the conservative stencil participant projection even if the hardware scissor is disabled; unknown projection bounds still reject. The altitude slab may extend above the camera if all corner lines have the same vertical direction. Mixed-water pruning stops at 512 visited nodes, with no visibility changes on budget failure, and skips its extra traversal for a combined slush draw. Its report includes visited nodes, hidden branches, budget fallbacks and measured preparation CPU time.
