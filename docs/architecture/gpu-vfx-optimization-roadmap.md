# Deferred GPU VFX optimization roadmap

Status: design notes only; finish the current planar status cues before undertaking this work.

## Goal
Keep gameplay and world simulation CPU budget available by moving cosmetic animation, geometry generation and blending onto the GPU, while retaining authored visual identity. GPU work is not free: measure CPU submission time, GPU frame time, bandwidth, transparent overdraw and draw calls separately. No gameplay mechanics, collisions or gameplay RNG move into a cosmetic shader.

| Candidate | Current owner / observed CPU work | Proposed replacement |
|---|---|---|
| Combat afterimages | `docs/js/combat/combat-blink-dodge.js`: decimated skinned portrait snapshots, pooled mesh/material/texture records and sampling at short intervals | Bounded GPU history of actor pose/silhouette; preserve portrait/pants alpha, hand/foot geometry and historical pose. Compare pose-buffer instancing vs localized render-to-texture history. Optional refractive or dissolving echoes. |
| Weapon enchantments | `docs/js/combat/weapon-enchantment-vfx.js`: per-particle motion, opacity, scale, quad vertex writes, bounds recomputation and position/UV/color uploads | Static seeded instance IDs, GPU lifetime and motion; upload immutable authored legal metal-pixel origins once per asset, and only emitter parameters/transform changes. Preserve dual wield, assembly masks and held-object replay bounds. |
| Weapon swing trails | `docs/js/combat/combat-counter-shield.js`: pooled weapon-shaped ghost meshes | Small bounded ring of sampled weapon poses; GPU interpolate a ribbon or weapon silhouette echoes. Keep hit collision independent and preserve authored geometry. Optional charged distortion. |
| Ambient fire/furniture | `docs/js/authored-furniture-runtime.js`: canonical emitter owns spawn arrays, per-particle gravity, color gradients and uploads even when native instanced draw is used | Add an analytic GPU backend to the existing canonical emitter (not a second flame style). Use authored rate, lifetime, radius, speed, spread, gravity and palette. Seed from emitter identity; preserve extinguishing, drain-out and multi-wick emission. |
| General compositor | `docs/js/particle-compositor.js`: CPU pools, births, motion, curves, ribbon vertex writes and per-frame instance uploads | Add GPU analytic emitter types with shared recipe fields; send transform, clock, seed and parameters only. Keep CPU fallback for bouncing, collision-like motion and true sampled trails when GPU parity is not proven. |
| Fake lighting / fog | `docs/js/cloud-forest-fog.js`, `docs/js/weather-fx.js`: throttled canvas lighting masks, gradients, clipping and some texture uploads | Batched GPU light masks and screen-space compositing using existing depth/lighting passes. Preserve Kanthic darkness, glyph/portrait replay, room clips, door occlusion and window colors; avoid redundant full-screen copies. |

## Suggested sequence
1. Weapon enchantment GPU particles and afterimages (independent experimental branches).
2. Weapon pose-history ribbons and common particle backend, reusing proven mechanisms.
3. Canonical fire analytic backend; then extend to ambient emitter types.
4. Lighting/fog only after recording baseline and documenting existing render-pass invariants.

## Acceptance gates
- Baseline versus candidate, same save/camera/scene and device settings; compare p50/p95 CPU and GPU frame time, long tasks, memory, allocations, buffer uploads, draw count, shader compilation stalls and offscreen behavior. Use Pixel Probe / PerfProfiler and native GPU timestamps when available; provide mobile-readable diagnostics.
- Stress scenes: crowded melee with multiple enchanted actors, repeated dodge/lunge, town torches and fires, dense dungeon darkness, scene transitions, paused/resumed preview and low GPU tier. Repeat with WebGPU and supported fallback; no assumptions from shader compilation alone.
- Keep caps, active-scene culling, deterministic visual seeds separate from gameplay RNG, no CPU readback, no frame-by-frame creation of geometries or textures. Share one capture for simultaneous refraction where feasible.
- Authoring parity: the particle editor and gameplay must use the same recipe and renderer mechanism; preserve existing fire and outline authority in visual-authoring.md. Add targeted lifecycle and visual tests; report measured results and fallback tradeoffs.
- No whole-suite conversion in the current status-cue PR. No merge to main without human approval.

These priorities are code-inspection estimates, not measured profiling results. Some rain/water/foliage paths already use GPU shaders; audit actual bottlenecks rather than reimplementing them blindly.
