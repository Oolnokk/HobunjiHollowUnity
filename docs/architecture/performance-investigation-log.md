# Performance investigation log

## 1 Jan 2027: crowds and the Key Statue defence chamber

Headless WebGPU, draws no-ops (CPU only), Puzzle Lab `statueDefense` and the dev arena, CPU profiler attached, one run each. Frames over 45 ms came at wave spawns (130-140 ms: four skeletons built within 50 ms, cost spread over three.js first draws, no single function). The arena with 8 grunts and 12 animals ran 19.6 ms busy a frame: render passes ~7, `updateHostiles` 2.2, hand/weapon rig posing ~3, PNG depth 1.1.

- `EnemyWeaponStances.stanceClassFor` re-augmented **every tool definition** twice per enemy per frame for a weapon with no Light/Heavy class (all the chamber's skeletons). Asked once per weapon now, again after 5 s.
- `RuinEncounters` builds wave skeletons 15 frames apart.

Neither was re-measured afterwards. **Still open:** per-character hand and weapon posing for distant or off-screen enemies; first-draw pipeline cost on a real GPU, which headless runs with no-op draws do not show.

## 31 Dec 2026: Several wagons driving at once

Four self-driven wagons circling the player in town (headless WebGPU, GPU draws no-ops, CPU profiler attached, 12 s, one run each): `tickDriven` 8.4 ms a frame, 7.4 of it `WagonSim.step`, nearly all ground checks (`blocked` -> `canOccupyAt`).

- `WagonSim.step` splits a frame into 1/60 s ticks, so slow frames run several. Driven wagons use 1/30 s ticks; the player's own wagon is unchanged.
- A wagon's solid body rejects footprints by distance before testing its pieces. 40,000 random footprints gave the same answers with and without.

After: 5.4 ms, `WagonSim.step` 3.9. The two runs drove different routes, so read it as a rough third off. About 1.3 ms per moving wagon remains, still mostly ground checks. Skid effects (118 meshes) are now made at a wagon's first drift.

## 31 Dec 2026: wagons batched for more than one on screen; gaze sight checks held

**Wagon.** A plain wagon was 72 meshes with 72 materials but 6 looks. `js/vehicles/wagon-batches.js` bakes each rigid piece (bed, wheel, shafts) with `HousePieceGen.mergeStaticMeshes`, one mesh per look. Finished materials are shared by every wagon in the session, and a wagon's plain wheels share one geometry.

Headless WebGPU, Southern Cloud Forest, GPU draw calls replaced by no-ops (CPU time only), same page and camera, five alternating rounds:

| five plain wagons in view | separate parts | batched | no wagons |
|---|---|---|---|
| draws per frame | 724-748 | 439-442 | 363-365 |
| median frame, ms | 24.6-32.5 | 22.5-27.7 | 21.8-28.8 |
| building all five, ms (one sample) | 79 | 27 | |

Separate parts cost about 4 ms a frame over no wagons; batched wagons were within noise. In the wagon's bed area, batched against separate differed by no more pixels than two shots of the same model (plain and painted).

Painted patterns are still one overlay mesh per board or wheel part: sides, wheels and both overpasses painted is 136 -> 79 meshes. That is the next thing to merge if enemy wagons wear liveries. Chassis boards stay in the bed undrawn (`material.visible = false`), because the camera boom raycasts them.

**Gaze.** Head aim (`lookAtTarget`, and the creature branch in game.js) called `RangedWeapons.hasLineOfSight` every frame for every visible enemy in combat. Its cache lasts until either actor moves 0.08 tiles, so a chase rarely hit it. `EnemyTargetGaze.seesTarget` holds one verdict for 250-325 ms per enemy and target; attacks and detection still ask directly. Eight grunts in the open arena, alternating: 0.17-0.23 -> 0.04-0.11 ms a frame. Not measured at a fort, where each trace costs more.

## 29 Dec 2026: garbage collection pauses at festivals and in forts

**Method.** Default WebGPU renderer (SwiftShader, draw calls no-ops), Chromium started with `--js-flags=--trace-gc`, no profiler attached while timing. Two runs per build, 60 s at the Gorkunash gathering, then 60 s in a fort in the same session. "Surviving garbage" is CDP heap sampling with `includeObjectsCollectedByMajorGC` only: what outlives a young collection and so brings on the next major one. Live memory by allocation site is the same sampler started before page load; a heap snapshot of this game runs an 8 GB machine out of memory.

| | before (2 runs) | after (2 runs) |
|---|---|---|
| festival: surviving garbage per frame | 143 / 146 KB | 32 / 31 KB |
| festival: frames in 60 s | 1056 / 899 | 1902 / 1502 |
| festival: JS heap after a major collection | 218-219 / 217-219 MB | 187-196 / 191-193 MB |
| fort: JS heap after a major collection | 358-386 / 402 MB | 285-309 / 331 MB |
| fort: major pauses | 262, 88 / 133 ms | 153, 95 / 91 ms |

There are only one to four major collections a minute, so the pause rows are a handful of samples. Festival major pauses (36-68 ms) did not get measurably shorter, and surviving garbage in the fort did not change (about 30-50 KB a frame).

**Changed.**
- **`cloud-forest-avatar-depth-occluder.js` rebuilt a mesh and its materials for every town NPC on every frame.** The view cull hides off-camera characters while the frame renders; the clear-water sync ran inside that window, took them for departed and disposed their helpers, and the next frame built them again. A character that is still in the scene now keeps its helper, undrawn.
- **`makeTerrainHeightSampler`** kept each terrain triangle as four arrays/objects plus string-keyed lists: 47 MB for one zone. Flat typed arrays now; 2.4 million random queries gave identical answers, slightly faster.
- **The map generator** kept the last zone's working tiles (about 17 MB) for the session.
- **The tribes' zone views** store only what differs from plain ground.
- Shoulder sampling and NPC walk sweeps cleared a `Set`/`Map` per call. `clear()` drops the storage, so each call regrew it; both reuse fixed storage now.

**Correction.** The entry below gave 70-260 ms for major collections. That was with the CPU profiler attached, which makes them several times slower at a festival.

**Seen, not changed.** Frames of 0.8-1.2 s in the first minute at a festival and 1.4-1.8 s after entering a fort appear on both builds and are not garbage collection; not attributed yet. Largest live structures left in a fort session: the tribes' zone views, the merged zone grids, the exported zone layouts, three.js materials. three.js' own uniform updates are now the largest source of surviving garbage.

## 29 Dec 2026: character simulation inside forts and at town festivals

Two paired headless runs per build (main a1f0675 against this change): Gorkunash gathering on a rainy afternoon with 16-17 guests in town, then a fight inside a ruined fort. WebGL renderer with the GL draw calls replaced by no-ops, so the numbers are CPU time only and frame-throttled work runs at a realistic rate. Worlds and garrisons differ per run; whole-frame totals are noisy, the per-system rows are not.

| ms per frame | before (2 runs) | after (2 runs) |
|---|---|---|
| **fort** `gameLoop` | 25.1 / 22.0 | 21.5 / 13.8 |
| fort floor heights (`floorHeightAt`) | 4.68 / 4.65 | 0.03 / 0.03 |
| **festival** `gameLoop` | 33.3 / 32.4 | 35.1 / 24.8 |
| guests' walk checks (`canNpcTraverse`) | 2.99 / 2.68 | 0.98 / 0.66 |
| greeting scan (`tryGreeting`, includes some of the row above) | 1.64 / 1.55 | 0.09 / 0.06 |

The festival's whole frame is **not** shown to be faster: rendering varied by more between runs than the simulation saved.

Same inputs, same page, seeded town queries, identical results before and after (hash of all paths / answers): 120 wide A* searches 1100-1273 -> 675-757 ms; 120 straight-walk checks 23-25 -> 8-9 ms; 12,000 standing checks 40-46 -> 26-30 ms.

**Fort: every height query laid out the whole fort again.** `floorHeightAt` -> `liesFor` -> `planForMap` rebuilt the exterior plan (0.25 ms) for the camera, the player, each bandit and the ceiling test, about 20 times a frame. The tilt of the rooms is now kept per map id until the saved size or damage changes.

**Fort (and anywhere else): one NPC's trip built nine town interiors.** `findNpcAreaLink` warmed every building it passed while searching. When Father Hunundi (who cannot be parked) set out while the player was in a fort, the inn, smithy, store, mine and five more were built in a row, 0.3-0.7 s each. Door metadata already routes through unbuilt rooms, so only the room about to be entered is built; `arrivalSpot` re-reads its real entrance at the door. A search that finds no route still warms as before.

**Everywhere: weather changes repainted the clouds in one ~150 ms frame,** underground too. One band per frame now (three frames of ~40 ms), swapped in together; the mask bake skips clear texels.

**Festival.**
- `tryGreeting` swept a walking path between every guest and each friend in town, five times a second, before checking they were within greeting range: 25-32 ms spikes. Range is checked first.
- Walk sweeps remember tiles within one sweep; tile keys are numbers; building footprints reject by bounds; nine furniture point probes are skipped when nothing touches the body's box.
- A walking guest's head aim refreshed the matrices of the whole body; the skinned-face sampler already refreshes what it reads (checked: 0 difference on 12 live guests after moving and turning them).
- Species names are normalized once instead of on every hand and foot matrix update.
- The Boney Shinjimi house search retried a failed 420-tile search every frame; once a second now.

**Seen, not changed.** Guests' pants and legs (`updateWithPants`, 2-3 ms with a crowd) are the largest remaining simulation cost. A single wide path search can still take 15-30 ms: the 4 ms budget only decides whether another may start. Major garbage collections remain among the worst single frames; the 70-260 ms seen here were inflated by the CPU profiler (see the entry above).

**Trap.** Headless Chromium stalls every fetch once six audio elements hold the connection pool; the fort loading screen then sits at 20% on either build. Serve 404 for audio files.

## 29 Dec 2026: Cloud Forest parapet trace follow-up

The supplied Chrome trace (bb92246, WebGPU, DPR 1.575, Perception off, standing on a fort parapet at night) contained 159 frames, about 13.33 FPS (median 62.77 ms). Main rendering averaged 21.76 ms; sampled render work including auxiliary passes averaged 35.18 ms. Matrix walks and projection were about 5.03 and 4.70 ms respectively. The apparent large geometry eligibility interval mostly belonged to profiler startup, not steady state. Separate spikes included 60.5 ms checkpoint size serialization, 36.6 ms native file write, 30.9 ms file serialization, 14.6 ms motif discovery, 66.8 ms portrait composition (including 33.77 ms native readback), and hostile pathfinding up to 28.8 ms.

Changes relative to the newer main (749baba):
- Existing fort batch first runs as before; if mixed incompatible geometry prevents merging at all, merge only compatible opaque static draws, preserving unsupported and transparent objects, transforms, shadows, and layers. Baked local matrices no longer compose each pass; moving the parent still updates world matrices.
- Quantized canonical 2D breathing poses may reuse exact beard/hood negotiation and pristine cloth pixels, keyed by the actual grid and points. Dynamic/custom previews stay uncached. Existing bounded caches still own eviction.
- Generated foliage-furniture footprints are spatially indexed per map's record lifetime; live authored bounds, external camp furniture, fractional boundaries, and height semantics are preserved. A* heap hole-sifting preserves priority ties; fort edge clipping uses scalars rather than temporary axis arrays.
- Detached folder runtime captures reuse the exact canonical checkpoint string length from hashes' existing serialization, including provenance and layout wrappers. Caller-owned payloads and legacy _mesh exclusion fall back to the prior checks; count/inventory/livestock safeguards and write-time fingerprint verification are unchanged. Only a private JSON envelope proven to contain no customMotifId property may bypass recursive discovery.
- Inventory proxy tracks positive stack membership; the wheel avoids enumeration on unchanged reads while checking catalog, definitions, eligibility rechecks, and same-frame changes. Accessors or callers without revisions fall back to the old validation.
- Hand solvers use rig-owned socket references with compatibility lookup fallback. Perception/Farmwork mask rendering reuses auxiliary static root pruning, explicitly protecting roots containing every temporarily retagged target. No outline quality setting, resolution, animation rate, or gameplay rules changed.

Synthetic Node VM comparison against the previous code (median of five passes, same inputs, exact output parity): 180 bounded A* routes, 97.73 -> 83.51 ms; 12,000 point queries with 650 generated foliage records, 75.54 -> 7.26 ms. These isolate CPU work; neither is a live frame-rate prediction. No end-to-end replay on the player's GPU yet. Native disk writes and remaining main-pass transparent drawing are still candidates for separate measurement; no aggressive world-matrix reuse across changing passes.

Review follow-up: the two callers with an already-completed shared body-collision query now pass that fact to foliage furniture; the special player/height/legacy paths retain their independent check. This removes the duplicate linear sweep over registered seats, not just the generated fallback footprints. In an intentionally dense synthetic fixture (650 actually registered seats, 12,000 point queries, five-run median), the combined shared+foliage check took 1461.59 ms on the original base versus 24.87 ms after the review, with exact result parity. This worst-case synthetic test is not representative of real-world FPS. The heap now also preserves the old comparison order with unusual non-finite priorities; mixed-geometry fallback avoids custom shaders/depth materials/tangents and custom render hooks keep live local transforms. Regression tests now cover positive motif references, physical collider height/boundary parity and the actual inventory proxy on prototype edits.


## 27 Dec 2026 (forts): four garrisons per zone, and forts built after the loading screen

Input: a 19 s trace from the player (build ff15399, a fight outside a ruined fort): about 8 fps in every second, median frame 97 ms, main-thread bound. `Commit` is 6.3 ms of thread time per frame against 1.1 in the 13 Dec trace; that is not explained yet. `CpuProfiler::StartProfiling` (about 2 s) is not game work.

Three builds were run headless (WebGPU on SwiftShader, Northern Cliffs; pure JS inside `runFrame`, native calls and one-off building/chunk builds left out): a5c2195 (before forts), 5d8c6ee (24 Dec), ff15399.

| ms per frame | before forts | 24 Dec | 27 Dec | this change |
|---|---|---|---|---|
| zone entry | 83 | 88 | 90 | 88 |
| at a fort | - | 87 | 133 | 107 |
| `updateHostiles` at a fort | - | 8.0 | 33.2 | 17.2 |
| of it, `computeBanditLos` | - | 0 | 16.3 | 7.2 |
| `walkScene` at a fort | - | 4.9 | 10.0 | 7.1 |
| scene nodes, entry / fort | 3,895 / - | 4,225 / 4,346 | 6,460 / 7,763 | 3,699 / 5,076 |

One run each, random worlds, 20-64 frames, so small differences mean nothing; in the 24 Dec run no guard had noticed the player. An empty arena and one with ten grunts showed no function that got slower between builds.

**Cause.** Forts per zone went from 1-2 to 4, and `RuinedForts.tick` created every garrison in the zone (24 bandits in that run) wherever the player stood. Distant ones sleep, but their hidden rigs were still walked by every matrix update. Awake ones trace sight rays.

**Changed.**
- Guards and sentries are created once a player is within 40 tiles of the fort (they are hidden beyond 18 anyway).
- `hidden-static-matrix-skip.js` passes over a sleeping bandit's rig after one walk (`userData.dormantActor`, set by `wilderness-simulation-lod.js`).
- `DynamicSurfaces.sweep`: a sight ray works out each surface's bounds once, not once per 0.2-tile step (3.5 -> 0.3 ms).
- `acceleratedRaycast` rejects a mesh by its bounding sphere before checking its draw range.
- `RuinedForts.preparingArrival` holds the loading screen until fort exteriors, roofs and banners are built. `tick` does not run behind that screen, so all of it used to happen in the first seconds of play. Co-op has no covered arrival and still builds them in play.

**Seen, not changed.** An NPC's schedule can build a whole town interior while the player is in the wilderness: the temple took 2.1 s of JS in 10-120 ms pieces, 1.5 s of it `applySurfaceGrowth`. Nothing here was measured on the player's machine.

## 27 Dec 2026: the player's 2D breathing redrew the whole portrait on every refresh

Input: a 9 s trace from the player after the draw-count work (118 frames, mean 75 ms; dry open forest, so not a like-for-like comparison with the earlier rainy fort fight at 107 ms). `tickPlayer` recomposited the portrait 29 times, about 14 ms each and up to 50 ms: `negotiateBeardHood` 166 ms of `getImageData`, `portraitFitsBounds` 177 ms. A breathing hood is warped by a continuously changing amount, so neither the beard/hood result cache nor the coverage proof could ever match.

- `world-portrait-life.js`: the default breathing is one displacement field times a scalar (`PortraitGpuBreathing.decompose`). The scalar is rounded to 1/32 and each finished composite is kept (LRU, 80 canvases, about 13 MB) and copied in on later breaths. The copies are immutable sources, so the coverage check reuses its proof. Emotes and other animations still use the full recomposite. A gear change drops the frames; one drawn while a layer image was missing is redrawn after 10 s.
- Measured in Chromium at 200x200 with a hood and beard, per refresh: 9.7 ms before, 4.7 ms during the first breath, 1.1 ms afterwards (blinks still composite once per face and step). Against an exact recomposite of the same instant, 34 of 40,000 pixels differ on average; breathing itself changes about 4,800.
- Toggle: `Reuse player breathing frames`. NPCs who breathe in 2D right in front of the player are unchanged.

## 26 Dec 2026 (visual check): tree batches were redrawn in held-gear replays

A check with a weapon in hand, close behind a trunk, found background trunks changing shade (up to 775 pixels over 24/255 at 480x270) **only when "Disable water / slush replays" is switched off**; with the default the replays never run and trees match (2 such pixels). `hideOrdinaryDepthRedraws` drops ordinary meshes whose depth the base draw already wrote, but keeps any mesh with an `onBeforeRender` hook, and every `BatchedMesh` has three.js's own. Tree batches are now dropped like their members (0-16 pixels over six close views).

**Trap.** Earlier parity runs had no weapon out and the default setting, so no replay ran. Check `HeldObjectRenderOrder.snapshot().scissoredReplays` rises before trusting a held-gear comparison. Ruined forts were also compared old against new from six fixed cameras: same picture.

## 26 Dec 2026 (draw counts, part 2): Northern Cliffs terrain and ruined forts

Same reasoning as the entry below: draws, not triangles, are what the player's CPU pays for.

**Changed.**
- **Mesa batches use 48-tile cells (was 24), and the opaque parts of a split large tier join the merged batch of their cell** instead of drawing beside it (`zone-plateau-mesa.js`). Transparent decal parts stay separate.
- **The bedrock slab is drawn whole.** Its 24-tile split cost up to 29 draws to save a few thousand triangles; the 12 Nov entry already named it as the first thing to revisit.
- **A ruined fort's boards share one box geometry** (`jury-rigged-walls.js`). Every deck made its own copy, so the fort's own `batch()` never matched them. `batch()` now also copies instance colors.
- **A fort's hatches and outside ladders are baked together**, one mesh per material (`RuinedFortLocks.bakeTogether`). Levers still draw themselves; they move.

**Measured** (headless WebGPU, Northern Cliffs, all prop batches built, every pass counted; before -> after):

| spot | mesa + decals | bedrock | fort timber | fort boards | triangles, whole frame |
|---|---|---|---|---|---|
| row 60 | 39 -> 20 | 18 -> 1 | 26 -> 9 | 26 -> 4 | 661 k -> 781 k |
| row 90, wide view by a fort | 87 -> 28 | 29 -> 1 | 33 -> 14 | 30 -> 4 | 770 k -> 918 k |

Whole frame at row 90: 512 -> 419 draws, although the second run happened to have 39 more unrelated draws (creatures and weather differ between runs). Boards (595) and timber vertices (4,872) are unchanged in number.

**Pixels**, same frozen frame drawn from the batches and from the source meshes: Cloud Forest identical; Northern Cliffs 3.4% over 2/255 against 3.3% between two identical repeats (something there animates per draw).

**Cost.** ~19% more triangles in a wide view (GPU was 8-17% busy on the player's machines), and the mesa batch build takes 59 six-ms slices instead of 38 after arriving, during which the sources draw as before. **Not measured on a device.** `BATCH_TILES` is the knob if a phone turns out to be GPU-bound.

The two mesa batching tests had been skipping themselves (no `three` package) and now run on the bundled three.js.

## 26 Dec 2026 (draw counts): trees batched per material, rain drawn as one mesh

In the player's trace all draws together take 12.9 ms per frame (`_renderObjectDirect`, every pass), spread over dozens of small three.js steps, so the lever is fewer draws (~37 us each if the frame has the ~350 draws estimated from headless counts).

**Changed.**
- **`WildernessTreeInstancer` now draws one `BatchedMesh` per material and draw state**, for trees on the main camera only, and is **on by default**. The two earlier versions merged only identical (geometry, material) pairs: corridor-wide it drew off-screen trees and lost 6 ms, in 8x8 cells two identical trees almost never met (4 draws saved). three.js does its per-object work once per batch, then one bare `drawIndexed` per part.
- **Held-gear replays judge a batch by its members** (`userData.hobunjiBatchMembers`): it is redrawn only if one of its trees would have been. Without this every batch joined every replay, which is what sank the first version.
- **Rain sheets** (17 consecutive transparent draws, one texture) are written into one mesh, back to front, with the opacity as vertex alpha. Blizzard sheets use several textures and are not merged.

**Measured** (headless WebGPU, Southern Cloud Forest, same frozen frame rendered with each switch):

| spot | before | rain merged | trees batched | both |
|---|---|---|---|---|
| open path (101, 30) | 264 | 248 | 253 | 237 |
| dense, near a camp (104, 80) | 798 | 782 | 767 | 751 |

The tree scope costs 0.10 ms per frame at the dense spot. Pixels differing by more than 2/255: trees 0.011% and 0%, rain 0.2% and 0.07%; six isolated near-black pixels differ more (painterly rounding). Hiding the rain or the trees changes 15-53%, so the comparison does see them. **No frame time on the player's device yet**; benchmark variant `treeInstancingOff`, toggles "Batch wilderness trees" and "Merge rain sheets".

**Measurement traps.** `drawImage` from the WebGPU canvas returned blank pixels, which made every comparison read 0%; `toDataURL` in the same task works. Always include a control that must differ. Prop batches are built one per rendered frame, so a slow headless run shows camps mostly unbatched (the 798 above includes ~150 tent-panel draws that a device merges within seconds).

**Still open.**
- About half the on-camera Cloud Forest trees are permanently partly faded (corridor-edge fade, one opacity and material clone per tree): 27-54 draws that cannot share an opaque batch.
- Path bricks (`PathBrickSurfaceChunk` and the town path): 11-14 instanced draws sharing one geometry and material.

## 26 Dec 2026 (follow-up): steady render cost, repeated scene walks

Same 8 s trace as the entry below. Rendering is 43 ms of the 79 ms game loop per frame: main scene 22, render scopes 5.8, outline mask 4.3, PNG depth 2.7, world text 2.5. Across all passes three's scene projection is 8.5 ms per frame, because each pass walks the graph again.

**Changed (the drawn image is meant to be identical).**
- **Projection loop in the WebGPU bundle** (`r128-source-patches.mjs`). A mesh is recognised before the Group/LOD/Light/Sprite lookups, and hidden children or childless children on no camera layer are passed over without a call. Node, 6,000 mixed nodes: main layer 2.25-2.75 -> 1.8-1.85 ms, sparse layer 0.71-0.74 -> 0.49-0.57 ms, identical render lists.
- **World text pass.** It walked the whole scene (1.9 of its 2.5 ms) to find text meshes it already had a list of. It now projects only that list, swapped in from `scene.onBeforeRender` so render hooks and matrix updates see the real scene. Score notes, text with children, ancestors on the text layer and stale matrices keep the full walk. Counter: `flatWorldTextPasses`.
- **`WildernessDistanceCull`** (2.5 ms). A mesh inside the player's distance by N tiles cannot be hidden until the player walks N tiles, so it is not tested again until then, or for 0.75-1.5 s. A near mesh that moves away is drawn up to that much longer; hidden meshes are still tested every frame. In the Southern Cloud Forest (headless WebGPU) this skipped about 60% of tests. Counter: `settledSkips`.

`scripts/test-webgpu-scene-projection.js` compares the projection with three's own rules. No frame time was measured on the player's machine; from the trace the three together should save roughly 4-5 ms of a 79 ms frame.

**Still open.** Draw submission: about 6.5 ms per frame for transparent objects and 5.6 ms for opaque ones in the main pass. Matrix walk 4.8 ms, of which 1.6 ms is visible static scenery. `ZonePropRenderBatches` re-checks every batched member every frame, 1.6 ms. The outline mask and PNG depth passes still walk every root the prune keeps.

## 26 Dec 2026: recurring spikes near a ruined fort (cliff-entry floods, item wheel rebuild, fire scan)

Input: an 8 s Chrome trace from the player (WebGPU, wilderness zone with a ruined fort, hostiles and companions). 71 real frames, mean 88 ms, all main-thread bound; the GPU process was busy 1.5 s of the 8. Same steady frame as the 24 Dec trace: rendering is a median 42 ms of it and is not changed here. The first 2.6 s of the main thread is Chrome starting its profiler. `rAF` counts from the trace (448) are scheduler callbacks, not frames.

**1. Cliff-entry searches: ~50 ms in one frame, five times, about every 1.6 s.**
- An animal whose climb entry cannot be reached floods the whole padded search box (`walkToEntry` -> `findPath`) and repeated that every 1.2 s from the same tile, forever.
- Change: the same entry failing again from the same tile doubles the wait, 1.2 -> 2.4 -> 4.8 s, the rule the ground detour planner in game.js already uses. Another tile, entry or rebuilt route still searches at once.

**2. Ruined fort wall collision had no broad phase: 240 ms of the 8 s, half of the searches above.**
- Every `blocksBox` query anywhere in the zone clipped the box against every wall, rail and rubble outline of the fort.
- Change: `wallCollision` rejects by the fort's bounds, then by each mass's. 960,000 random queries over forts and towers of every size gave the same answers as before. Node: 6.8 -> 0.6 us per query on and beside the fort, 7.8 -> 0.14 us over a search box around it.

**3. Item wheel safety refresh: 5-8 ms in one frame, about every 0.6 s.**
- Change: the eligibility answers are re-asked four items per frame and the list is rebuilt only if one changed (or every 10 s, for labels edited in place). Changes to owned items, definitions, catalog and held item still rebuild at once.

**4. `plasmFireSources` scene scan: ~5 ms every 0.8 s in storm weather.** The name string and regexes ran for every scene node; the `fireHazard` test now comes first. About half of the scan is the traversal itself and remains.

Nothing here was re-measured on the player's machine. Expect fewer 130-170 ms frames, not a much better median.

**Seen, not changed.** `RangedWeapons.hiddenFromView` for the Quick Attack cue costs up to 27 ms in a frame (five sight traces per hidden target, several targets expiring together); part of it was the fort collision above. Sight raycasts (`sceneGeometrySightBlock`) 180 ms of the 8 s. `InventoryWheelList.sameInputs` 0.9 ms per frame. `save-startup-gate.js` re-parsed the save metadata once, 26 ms.

## 24 Dec 2026: "Loading sprite art" never finishing at low frame rates; ruined fort ladder draws

Input: a 20 s Chrome trace from a player on build 5d8c6ee (WebGPU, a zone with a ruined fort, bandits and companions): p50 81 ms, p95 121 ms per frame, CPU bound. The corner status kept showing sprites loading.

**1. Background sprite slices were starved, not repeated.**
- Nothing re-downloaded sprites. One patterned sprite composite finished about every 6.5 s, for the whole trace.
- `pixel-work-yield.js` gave the queue one 6 ms slice per 236 ms (75 grants, very regular). A composite needs about 25.
- Cause: background slices wait for idle time, with a 100 ms watchdog. At 80 ms frames there is no idle time, and the watchdog's own timer queues behind whole frames, so it lands every third frame. A shorter timer does not help (measured in Chromium).
- The slower the frames, the longer sprites stay "loading". It is a result of low frame rate, not its cause.
- Change: after an overdue slice, the next one is also offered from `requestAnimationFrame`, at most one per 50 ms, until a slice finds idle time again. Slice budget, ranks and the watchdog are unchanged.
- Chromium, synthetic busy frames, wall time per slice: 80 ms frames 136 -> 85 ms, 50 ms frames 93 -> 57 ms, 12 and 30 ms frames unchanged. Frame time unchanged within noise.
- `PixelWorkYield.hitchContext()` reports `backgroundStarved` and `frameGrants`. `scripts/test-pixel-work-yield.js` covers it.

**2. Ruined fort ladders and hatches: one draw per material.**
- Ladder rungs, rails and hatch boards were added after `batch()`, one mesh per timber: 75 ladder and 25 hatch meshes of the 130 in one Southern Cloud Forest fort, repeated in each pass that draws them.
- Change: `ruined-fort-locks.js` bakes each ladder (2 meshes) and hatch (3) with `HousePieceGen.mergeStaticMeshes`. Whole forts measured 130-142 visible meshes before, 61 after (layouts differ per run). Frame time was not measured on a GPU. `scripts/test-ruined-fort-fittings.js` checks every vertex, UV and shadow flag against the unbaked build.

**Checked and ruled out.**
- Farm, town and Southern Cloud Forest cost the same per frame in b815401 and 5d8c6ee (headless WebGL, equal draws and programs), so there was no zone-independent regression between them.
- The shared pattern cache did not evict in those runs. The trace shows no repeated fort garrison portrait builds.
- The 1.9 s stall in the trace's first second is Chrome starting its profiler.

**Still open.** Scene rendering is 44 of the 74 ms per frame in that trace (transparent objects 12, opaque 8.5, scene projection 5.8, matrix walk 4.7, PNG outline depth 4.6, outline mask 4.5). The player portrait refresh still costs about 20 ms, 2.7 times a second; `game.portrait.worldLife.gpuBreathing` avoids most of it but is off by choice.

## 14 Dec 2026: Town camera boom ray and idle heavy-telegraph sync

Profiled in town (WebGPU default, 38 NPC walkers, player idle, 26 s windows) after the portrait-breathing merge.

**1. Camera occlusion ray: ~0.85 ms per ray → ~0.36 ms, identical hits.**
- The occlusion obstacles in town hold 1,391 nodes, including 21 instanced brick walls with 5,797 instances.
- The bundled `InstancedMesh.raycast` (r128 shape) has no bounds test. For every instance it builds the world matrix and runs `Mesh.raycast`.
- Change, part 1: `js/camera-occlusion-chunks.js` now wraps `InstancedMesh.prototype.raycast` with a per-instance filter.
  - It caches each instance's world bounding sphere, the same sphere `Mesh.raycast` tests first.
  - The cache is keyed on the instance matrix version, count, geometry sphere and the mesh's world matrix.
  - It runs three's per-instance path only for instances the ray can touch: the infinite ray for picking rays, the `[0, far]` segment for boom rays.
  - Result: 0.85 → 0.72 ms per ray.
- After the filter, the cost was the house shells (`Highland_Longshingle_shell_merged`, 760–1,976 triangles). They sat just under the bounded-ray chunk accelerator's 2,000-triangle floor.
- Change, part 2: the floor is now 600 triangles, and mid-size meshes split into about 16 chunks of at least 96 triangles each. Large meshes still use 400-triangle chunks.
  - Result: 0.72 → 0.36 ms per ray.
- Whole-game profile: `occlusionSafeCameraPosition` fell from 178 to 128 ms per 26 s.
- Parity checks:
  - 16 in-situ rays in town give the same distances and hit counts with the changes on and off.
  - `scripts/test-instanced-ray-filter.js` checks both vendored bundles with bounded and picking rays, after instance edits, count changes and parent moves.
  - `test-camera-occlusion-bounded-rays.js` still passes against three r128.

**2. Idle heavy-telegraph sync: ~0.3 ms/frame → ~0.**
- `combat-enemy-telegraph.js` `syncActor` resolved every actor's weapon holder before checking whether anything was active.
- The player's holder comes from `findPlayerToolHolder`, which scans the scene, so this cost 45–54 ms per 26 s in town with no combat.
- Change: an actor that is idle now and was already hidden returns before the lookup. The frame on which a shield or heavy attack ends still runs the full sync, so its visuals are hidden as before.
- Result: 1–2 ms per 26 s. `scripts/test-heavy-telegraph-idle-holder.js` covers this.

**Checked and left alone.**
- `cloud-forest-fog.js`'s `namedInScene('mine_player_torch')` misses in town and re-searches once a second through its existing TTL: ~0.1 ms/frame averaged.
- The skydome guard in `rain-planes.js` already caches its hit.

## 14 Dec 2026: NPC portraits breathe only right in front of the player; GPU breathing added (off by default)

**Problem.** `world-portrait-life.js` recomposed the player's portrait (and one nearby NPC at a time) every 0.16 s so it could breathe and blink: about 96 `drawImage` calls into a 200x200 canvas, then a copy into the texture canvas and an upload. Chrome defers the raster to that copy, so each refresh showed up as a 3-6 ms hitch. The breathing it existed for is a 4x6 grid warp that only widens the lower torso by about 2% (`config/animations/breathing-default.json`).

**Change.**
- `js/portrait-gpu-breathing.js` turns the warp into a per-vertex offset on the already-skinned portrait plane: `offset = amount(t) * field(vertex)`.
  - The field is built once per geometry from the layer rects the composite drew (`portrait-utils.js` records them with `recordBreathingRects`).
  - The offset fades out by each vertex's neck/head skin weight, because the 2D warp never moved head layers.
  - `amount(t)` is one scalar per avatar per frame.
  - The GLSL patch adds the offset at `begin_vertex`; its TSL twin adds it to `positionLocal` before the node material's skinning step.
- `world-portrait-life.js` keeps up to 6 (player) or 4 (NPC) finished composites per avatar, keyed by expression and eyes open/closed. It recomposes only for a face it has not cached; a blink after the first one is a copy and upload. The blink is asked once through `PortraitBlink.shouldRender` and passed in as `blinkOverride`, so the shared per-head timing advances exactly as before.
- Emote overlays warp head layers too, so while one plays the portrait uses the old 2D path.
- **Defaults** (decided after review): the vertex method is off (`portrait.worldLife.gpuBreathing: true` turns it on). The player keeps 2D breathing. An NPC breathes (2D) only within `breathTiles` (2) and inside `breathConeDeg` (120°) of the player's facing. Every other NPC within the old 5-tile radius shows cached faces: blinks and expressions, but no breathing, and no recomposite unless its face changes.
- **Configuration.** All of this is the `game.portrait.worldLife` block in `config/scratchbones-config.js`: `playerBreathing`, `limitNpcBreathRange` + `breathTiles`, `limitNpcBreathCone` + `breathConeDeg`, `gpuBreathing`. Render Optimization settings (Character rendering) expose the same switches and sliders per device through `WorldPortraitLife.setOption`; their defaults follow the config file.

**Result with the vertex method on** (headless, `?renderer=webgl`, main and branch side by side, 25 s profiles). With the default (vertex method off), the player costs what it did on main; NPC savings depend on how many NPCs stand within 2 tiles in front of the player:

| | main | branch |
|---|---|---|
| farm: portrait composites (player + NPC) | 27 + 14 | 0 + 2 |
| farm: `renderProfile` + `refreshSinglePlaneAvatarModel`, ms/frame | 0.97 + 1.44 | 0.03 + 0.07 |
| town: portrait composites | 43 + 0 | 0 + 0 |
| town: same, ms/frame | 0.24 + 1.49 | 0.00 + 0.00 |

The cost is time-based (about 6 Hz), so on a device it was a recurring hitch rather than a steady per-frame share. Isolated renders of the player plane on WebGL and on WebGPURenderer's WebGL2 backend with the amount pinned at 0, 1 and 8 show the lower torso widening while the head stays put. `scripts/test-portrait-gpu-breathing.js` checks that `amount * field` reproduces the 2D grid points (error < 1e-6), the field placement, the head fade, and the caching.

**Limits.**
- The whole composite moves, so hair or a beard drawn over the torso rides along with it (sub-pixel at 1x).
- Back faces take the front face's offset at the same position.
- Frozen portraits (an optimization setting, off by default) draw a baked copy and do not breathe.
- Cutscene `breathing` stages still render 2D into the walker's canvas.

## 14 Dec 2026: town/farm static batch groups join the hidden-static matrix skip; what else the post-#2759 profile shows

**Setup.** Headless. A 16-enemy arena profile of #2759's code, a node census of the town scene (3,257 nodes), and side-by-side 25 s town profiles of main and this change.

**Fixed: town houses and NPC farm plots recomputed every matrix on every render while hidden.**
- `farm-tile-render-batches.js` hides each `hobunjiStaticBatchGroup` member for the world render and draws merged batches instead. In town those groups hold about 1,890 of the 3,257 scene nodes (houses 1,379, NPC farm plots 511), and none moved in 4 s.
- `hidden-static-matrix-skip.js` skips hidden, already-computed nodes under static roots, but did not list this flag, so three.js still recomputed all of those hidden members in every render.
- It now lists the flag, as `aux-pass-root-prune.js` already did. Visible children (an unbatched door) keep the normal walk.
- The batcher's own full scans call `group.updateMatrixWorld()` natively, so batch geometry never depended on the render walk.
- Result: subtrees skipped per walk 22 → 1,513. Town, ms per frame (two runs each): `walkScene` 2.08 → 1.46, all `updateMatrixWorld` 2.32 → 1.48, `updateMatrix` 1.27 → 0.85. About 0.6–0.8 ms per frame. Screenshots from the same spot show the same houses and paving.
- Test: `scripts/test-hidden-static-matrix-skip.js` (batch members skipped, visible door still updated); fails on the old code.

**Looked at, not changed: the portrait "life" refresh** (blink/breathing, `world-portrait-life.js`).
- The player's portrait recomposes about every 0.16 s, plus one nearby NPC at a time: 96 `drawImage` layer draws (pre-tinted 234×173 layer canvases into the 200×200 portrait).
- Chrome defers the raster to the first read, so the ~5 ms shows up on the copy into the texture canvas: the first copy took 3–6 ms and an immediate second copy 0 ms.
- Making the 200×200 canvases `willReadFrequently` changed nothing (the work is the raster, not a GPU read-back). The compositor's own JS is negligible.
- It is time-based (~6 Hz), not per frame, so at device frame rates it reads as a ~5 ms hitch about every 160 ms rather than a large average. A fix means caching the layers a blink/breath step does not change, which is a compositor change. Left for a decision.

**Biggest JS cost left: the renderer's own bookkeeping.** At 16 enemies three.js self time is about 10 ms/frame: matrix updates about 2.6, `project` about 1.0, then per-draw node/binding updates. Draw count stays the larger lever (see the back-face skip and hand/foot merge entries).

## 14 Dec 2026: recheck after 105 commits on main; hand-rig grip-mode lookups stop building the stance debug snapshot

**Setup.** Headless, side-by-side builds of the #2741 merge point (8a55daa) and main (8703f50). Dev Testing Arena at 0, 6 and 16 enemies (alternating `bandit:grunt` and `omgurku:hunter`), and the town centre (38 walkers, 2 armed). 25 s CPU profiles each. This machine ran slower than on 13 Dec, but equally for both builds.

**No regression on main.**

| scene | 8a55daa | main |
|---|---|---|
| arena, 0 enemies | 12.2 fps | 12.4 fps |
| arena, 6 | 7.8 | 7.8 |
| arena, 16 | 6.6 | 6.9 |
| town (two runs) | 5.3 / 5.5 | 5.4 / 5.5 |

- At 16 enemies `renderWorldPasses` is unchanged (21.5 → 21.3 ms/frame). The new `withHeldBabyDepth` (shattercasks.js) wraps the main draw but returns at once when nobody carries a child, so it shows the draw's cost, not its own.
- Every fix from 13 Dec is still in place: sky dome aim ignore, pose-frame caches for bandits, NPCs and the player, and the NPC stance-yaw skip.
- `syncRigToTool` moved by ±1.2 ms/frame between runs while `updateHostiles` moved the other way, with no change to any hand-rig file. Fight state, not code.

**Still open (unchanged):** the back-face portrait skip ships off until it has been compared on a real device; per-draw WebGPU CPU is still about half of each enemy's cost; the hand/foot draw merge is measured but not built.

**Biggest per-enemy JS cost now: the hand rigs** (`syncRigToTool`), about 7 ms/frame at 16 enemies, run twice a frame (`updateManagedRigs` in the loop, and again from each rig's render sentinel). Most of it is the shoulder-aim solve; the rest is spread thin. **Fixed: two pieces of per-call overhead in it.**
- `hand-grip-modes.js` `runtimeDefault()` built the full `WeaponToolStances.debugSnapshot()` (about 30 diagnostic fields, including the shoulder-rest snapshot) for every hand socket of every rig, just to read `itemKey`/`shape`. It now reads the allocation-free `getRuntimeState()` first, like every other hot hand consumer. Both resolve the item the same way (`getActiveTool` → `equipmentSlots`).
- The "am I on the Attack Animation Editor page" check (`inAttackEditor` in procedural-hand-frame-driver.js, hand-tool-grips.js and dual-wield-weapon-visuals.js, plus `currentModeKey`) ran a regex over `location.pathname` on every call. The path cannot change without a reload, so it is now answered once per page.
- Result at 16 enemies (ms per frame, before → after): `inAttackEditor` 0.22 → 0.01; `currentModeKey` 0.52 → 0.14; `debugSnapshot` 0.25 → 0.04. About 0.8 ms per frame in total. Test: `scripts/test-hand-grip-mode-runtime-state.js` (fails on the old code; checks the same mode is chosen, the snapshot-only fallback, and that the editor page still reads its own selector).

**Follow-up (same day): the render-time hand sync reuses the pre-render solve when nothing it reads has moved.** Each rig solves its hands in the pre-render phase (`updateManagedRigs`) and again from its render sentinel, so hands follow anything posed after the checkpoint: the player's tool is placed by matrix hooks during the scene update, the Hook tactic poses after the checkpoint, and so on.
- **Measured with an instrumented copy** that recorded each rig's whole hand-rig local transforms after both solves, plus the world matrix of the rig's parent and of the holder.
  - Arena, 16 enemies: in 1785 of 1940 render-time repeats (and 1584 of 1908 in a second run), neither matrix had moved, and the repeat's output was identical every time.
  - Town: the same for 164 free-hand NPC repeats.
  - Nothing wrote to the hand rig between the two solves.
  - The player's tool moves between the passes on every frame, so the player keeps both solves.
- **Fix** (`procedural-hand-frame-driver.js`): after a tool or free-hand (fallback) solve, pre-render records the frame id, the holder, and the parent and holder world matrices. The sentinel keeps that pose when all of them match exactly. Carried items (held-item reach lift), owned poses and calibration always re-solve.
  - Check of the shipped version: a scratch copy that still solved on every skip found the output bit-identical in all 1828 skipped repeats (arena with 16 enemies, and town).
  - Tests: `scripts/test-procedural-hand-frame-driver-scheduler.js` covers skip, moved after pre-render, and no pre-render solve this frame; it fails on the old code.
- **Result at 16 enemies (ms/frame):** render-time sentinel 2.93 → 0.84; all `syncRigToTool` 5.93 → 3.00; shoulder solve 3.44 → 1.54. About 2 ms per frame.

## 13 Dec 2026: NPC and player weapon placement use the bandit pose-frame cache; the reference sphere is shared

**Setup.** Headless, town centre (`__hobunjiFurnitureDebug.enterTownDebug()`), 38 walkers of which 2 hold a weapon (the watchmen), plus the player with a held tool. Two 25 s CPU profiles each of the previous commit and this one, side by side.

**Cause.** NPC held equipment (`npc-held-equipment-v4.js` `setHolderPose`) and the player's held tool (`scaleToolWorldPointAroundPlayerCentroid` in game.js, reached up to four times a frame from the stance/baseline matrix hooks) called `transformPosePoint` without the cache, so each call rebuilt the shoulder sphere. `setHolderPose` also re-ran `axesForPose` and `heightMetrics` every frame only to decide whether the pose map applies, and the player path re-ran `heightMetrics` for a debug field. One watchman rebuilt even with a cache: its hand height above its floor drifts a little every frame (0.3717 → 0.3650 over 12 frames), and that height is a real input of the arm reach, so it must stay in the cache key.

**Fix.**
- NPCs pass `avatar._poseFrameCache`; the needs-pose-map test is memoised per character on the same 1 s window; the hunched-spine unit vectors reuse scratch vectors. `avatarRootFor` keeps its last hit while it is still under the walker root instead of walking the subtree several times a frame.
- The player passes one closure-level cache, and the debug height comes from it.
- The Mao'ao-male reference radius, which depends on no caller input, is split out of `shoulderOrbitFrame` (`referenceOrbitRadius`). Cached callers share one copy refreshed on the same 1 s window, so a hand-height rebuild only recomputes the character's own reach. Uncached callers (editors, previews) still compute it live.
- Tests: `scripts/test-species-pose-frame-cache.js` (a reference edit reaches a cached character of another species after the window; a rebuild with the shared reference equals the uncached result), `scripts/test-npc-held-equipment.js` (one cache per character reused across frames; needs-pose-map inputs memoised; fails on the old code), `scripts/test-enemy-mask-slots-and-rig.js` (player/enemy parity with the cache).

**Result (25 s profiles, about 205 frames each, average of two):** `setHolderPose` 118 → 83 ms; the player's `scaleToolWorldPointAroundPlayerCentroid` 27 → 10 ms; all `transformPosePoint` 35 → 14 ms; `shoulderOrbitFrame` 30 → 3 ms; `heightMetrics` 28 → 2 ms. About 0.25 ms per frame here: small, because only two NPCs are armed. fps is unchanged within noise (7.6–8.0 both).

**Follow-up (same day): the stance body-yaw refresh now runs only when the yaw changes.** About 70% of what was left in `setHolderPose` was `applyBodyYaw` calling `wrapper.updateWorldMatrix(true, true)` every frame, refreshing the NPC's whole upper-body subtree even with an unchanged stance yaw. The readers do not need it: `setHolderPose` and `rig.placeHandWorld` refresh their own parent chains before reading, and the main render pass recomputes every scene matrix (as it always has for unarmed NPCs, which never had this refresh). `applyBodyYaw` and `clearBodyYaw` now go through `setWrapperYaw`, which refreshes once when the yaw changes (`scripts/test-npc-held-equipment.js` counts the refreshes, and fails on the old code). Town, two 25 s profiles each: `applyBodyYaw` 55 → 6 ms, `setHolderPose` 85 → 43 ms. Screenshots next to Spearhead in both builds show the same spear and hand placement.

## 13 Dec 2026: bandit weapon pose (`updateBanditToolMesh`) 1.06 → 0.65 ms per frame at 16 bandits

**Setup.** Headless, 16 `bandit:grunt` in the Dev Testing Arena, 25 s CPU profiles of the previous commit and this one side by side.

**Cause.** Every frame, each bandit's weapon placement (`scaleBanditToolPositionAroundCentroid` → `HobunjiSpeciesPoseScale.transformPosePoint`) rebuilt the shoulder-orbit sphere from the attachment-rig profiles, the character rig scale and the portrait scale tables, including the Mao'ao reference sphere every call. It also ran `heightMetrics` again just for a debug field. These lookups give the same answer every frame: 0.43 ms of the 1.06 ms.

**Fix.** `transformPosePoint(point, options, cache)` takes an optional per-character cache. The position- and facing-independent part (sphere scale, shoulder midpoint, rig scales, height metrics) is rebuilt only when one of the character's inputs changes or after 1 s, so live rig and orbit edits still reach a fighter within a second. Placement from the cache is identical to the uncached call (`scripts/test-species-pose-frame-cache.js`). Bandit melee and ranged weapon placement pass `avatarRef._poseFrameCache`; editors, previews, the player and NPCs still call it without a cache. An absent orbit scale arrives as `NaN`, so the inputs are compared with `Object.is`.

**Result (ms per frame, 16 bandits):** `updateBanditToolMesh` 1.06 → 0.65; its centroid scaling 0.43 → 0.18. What is left is spread out: the cached-sphere rebuilds about every second (0.09), body sink (0.15, mostly `RigTransformLayers` re-applying the four sink roots: they reconcile external writes, so skipping unchanged values is not safe), `sampleSwing` (0.13).

## 13 Dec 2026: fights with many enemies; the combo-maneuver/battle-tactics merge (#2729) is not a regression; sky dome left the aim raycast

**Setup.** Headless, software GL, 360×240, Dev Testing Arena, alternating `bandit:grunt` and `omgurku:hunter` from the spawner, 25 s CPU profiles at 0, 6 and 16 live enemies. Build before #2729 (34f6253) and after (8d7b69d) ran side by side on the same machine.

| enemies | before #2729 | after #2729 |
|---|---|---|
| 0 | 15.5 fps | 15.3 fps |
| 6 | 12.5 fps | 13.2 fps |
| 16 | 8.6 fps | 10.3 fps |

**What grows with the enemy count (ms per frame, after #2729, 0 → 16 enemies):**
- `renderWorldPasses` 5.4 → 14.4. The largest term; a bandit is 22–26 visible meshes (2 skinned), an Omgurku hunter 13 (6 skinned). Not new.
- `updateHostiles` 0 → 6.2 (5.0 before #2729). `updateCreatureMesh` and `enemyWeaponStanceAwareToolMesh` dominate. The bandit combat AI itself stays small; its increase is the extra combo swings and their combat SFX, not a per-frame scan.
- The reticle/ranged aim raycast (`ranged-camera-focus.js` `intersectSurfaceCandidates`, via `updateShoulderSurfReticleAim` → `playerAimSolution` while the ranged tool is active) 0 → 2.8, in both builds.
- `syncRigToTool` (hand/weapon rigs) 0.8 → 3.4.

**Fixed: the sky dome was raycast on every aim scan.** The dome is seven `SphereGeometry(r, 64, 36)` meshes (sky, three cloud shells, three depth masks; r 176–198). The camera is inside all of them, so three's bounding-sphere rejection never applies and each scan tested about 32k triangles for hits beyond the 40-unit `SURFACE_RAY_MAX_WORLD`, which can never be selected. `sky-dome.js` now marks the dome root `interactionAimIgnore`, which the aim walk already prunes. Measured through `HobunjiRangedCameraFocus.firstSurfacePoint(..., exact=true)`: a ray at open sky 4.0 → 0.65 ms; rays through each of 8 enemies about 5.3 → 2.8 ms on average. Covered by `scripts/test-sky-dome-aim-ignore.js`. The rescan throttle (60 ms) hides part of this on a 60 fps device; at the headless frame rate every frame rescans.

**Ruled out:** the Omgurku hybrid rig. Its facing solve is cached per frame and camera, its gait discovery runs at 10 Hz, and its 104-vertex lower-body planes cost about a third of a bandit portrait plane in the aim raycast.

**Follow-up (same day): where the rest of a crowd's CPU goes.** Headless, 16 enemies, the game's default WebGPU renderer (`navigator.gpu` is exposed headless too):
- Per frame, a bandit is about 16 draws (main 8, PNG depth replay 3.5, screen-outline mask 4); an Omgurku hunter about 13 (main 5.6, depth replay 5, mask 2). The WebGPU renderer's per-draw CPU (`_renderObjectDirect`, node/binding updates) is about half of each enemy's CPU cost.
- The enemy JS work is spread thin: no function's own time grows by more than about 0.5 ms per frame. Weapon pose (`updateBanditToolMesh`) about 1.4 ms, ring HUD about 0.9 ms, pants about 0.5 ms (16 enemies). Legs, pants and managed hand rigs already skip enemies behind the camera (`OffscreenRigLod.shouldAnimate`, `rigRecentlyRendered`). `updateBanditToolMesh` is not a safe skip: it also releases prepared charges, ends the swing tail and sets `_banditToolSettleUntil`, which other systems read.
- **Ruled out:** the PNG depth replay flipping `colorWrite`/`depthWrite`/`alphaTest` on every avatar material twice per frame does not make the WebGPU main pass re-validate those objects. With enemies frozen, alternating six 25-frame windows: all `render()` calls 14.9 ms per frame with the replay and 12.5 ms without it. The 2.45 ms saved equals the replay's own measured 2.4 ms.
- **Fixed:** three species modules (Mashtzarr female, Nuhongan, Longoran) wrap `Object.entries` during character creation and retire on `hobunjiPlayerReady`, but only the outermost layer could unhook itself. The inner layers stayed as pass-through frames on every `Object.entries` call for the whole session, about 0.1 ms per frame at 16 enemies (affliction and ring-HUD scans). A retired layer now unhooks the first time it is reached on top; `scripts/test-species-entries-capture-unwind.js` runs the three real install functions stacked.

**Tried, shipped off: skipping each character's back-facing portrait card** (`js/portrait-backface-skip.js`, Settings → Render optimizations → "Skip back-facing portrait cards"). Every portrait is a front/back pair of single-sided cards, so one of them draws nothing, yet the CPU submits it in the main pass and the PNG depth replay. The skip removes about two draws per bandit (about 16 per frame with 8 bandits; Omgurku upper cards carry a draw-time hook and are left alone). What it took to keep the pixels identical:
- A bandit card is skinned: the spine bends it and the head leans, so its triangles can face up to 80° away from the unbent plane. A margin per bone (or per corner) still dropped up to a few hundred pixels on near cards; the shipped test skins every drawn vertex on the CPU and requires every triangle to face away.
- Terrain elevation, the body composer and other `'frame'` render hooks move characters after render scopes run, so a decision made in the scope lost a few pixels on moving enemies. The scope now only arms the frame; the cards are judged in a `'frame'` hook at order 7000, on the drawn pose.
- Checked after each frame against `SkinnedMesh.getVertexPosition` on the drawn pose: 0 camera-facing triangles in about 11,700 hidden cards, live and frozen.
- Cost: the check is about 0.6 ms per frame (16 enemies, about 40 µs per card in-frame, a third of that in a tight loop), about what the 16 removed draws cost. Render time with enemies frozen, 10 alternating 40-frame windows: 16.5 → 14.7 ms (median, check included); live: 16.2 → 18.4 ms. Both are inside this machine's noise, so it ships off and waits for a device A/B.

**Measured, not built: merging each character's hand and foot meshes into one draw.** Upper bound first: a probe scope hid every enemy's hand and foot meshes (16 live enemies). Draws per frame fell 444 → 266 and render CPU 16.5 → 13.5 ms (median of 10 alternating 40-frame windows; with enemies frozen and mostly culled, 176 → 159 and −0.6 ms). By pass: main 206 → 123, screen-outline mask 90 → 8, PNG depth unchanged, so a hand or foot is about one draw in each of those two passes (the pants foot-stencil stamp was not active for any bandit). A merge can only remove the duplicates, and most of them cannot merge:
- Hands are held-object planes: the held-item x-ray replays redraw them on their own and order them against their own weapon, so a merged hand pair would drop out of those replays.
- Hands (`DoubleSide`) and feet (`FrontSide`) use different materials, and each foot has its own material instance (water occlusion is per side).
- Every hand and foot draw runs a per-draw hook: feet push themselves away from the camera by a per-foot factor (pants depth order), may stamp the pants into the stencil first, and in the outline passes lock to the visible matrix and set shell thickness and polygon offset; hands do the same parity lock. One skinned draw would have to replay both sources' hooks before its bones upload in every pass.
- What is left is the two feet: one draw per enemy in each of the main and mask passes, about 0.7 ms at 16 enemies before the cost of running the merged draw. Not worth the risk to the outline, pants and water behaviour above.

**Leads not fixed:** the per-enemy draw count, and an unnamed 10,830-vertex arena mesh that is now the most expensive single object in an aim scan (about 1.4 ms when the ray crosses it).

## 13 Dec 2026: second player trace (build fbf1417): 10 → 17 fps; one more descendant `:has()`; in-place text writes

**Result of the earlier fixes.** Same machine and save, 13 s trace. Overall 15.4 fps (200 commits). The steady 2–12 s window ran 16.9 fps, against 10–12 before. Per frame in that window:
- 59 ms of main-thread tasks, of which 46.6 ms is script;
- `UpdateLayoutTree` 2.6 ms;
- `Commit` 1.1 ms.

**Remaining restyles.** 39 restyles of about 800 elements, 12–28 ms each, arrived every 0.5 s: the FPS counter's text write again. Headless reproduction: restyles stay at about 9 elements until the inventory has been opened once, and then reach 800. Chrome only marks elements for `:has()` invalidation after a rule has been evaluated against them. Deleting rules one at a time found `#menuPanel:has(#mpInventory.active)` in `inventory-ui.js` (four sizing rules), which took 800 → 7.

**Changes.**
- `inventory-ui.js` mirrors `#mpInventory.active` onto `#menuPanel.inv-pane-active` with a class-only observer; the sizing rules use the class. Verified: the inventory gets `top: 20px` and `height: 320px` with `container-type: inline-size`, and switching to Settings returns `top: 40px` and `height: 280px`.
- The FPS counter, the profiler overlay and the wilderness chunk status/overlay text now change their existing text node's `data` instead of assigning `textContent`. Assigning `textContent` replaces the node, a child-list change that makes Chrome re-check `:has()` rules on the ancestors; a character-data change does not. With the bad rule still present, in-place writes restyled 3 elements against 799. The remaining `:has()` rules in the codebase are therefore less likely to resurface through these writers.
- Headless after both changes, inventory opened and closed, FPS counter on: the largest restyle in 8 s was 12 elements.

**Transient, not steady.** `controller-ui-nav.js` `reconcileStack` (about 415 ms) and `zone-prop-render-batches.js` `ownerKindOf` (about 294 ms) appear only in the first 2 s (menu closing, a zone collect).

**Steady costs per frame (2–12 s):**
- `renderWorldPasses` 28.6 ms, including the opaque main draw (`withPortraitDrawOrder`) 17.6 ms, `suspendScopes` 3.9 ms, the screen outline mask 2.8 ms and `walkScene` 2.8 ms;
- the player portrait recomposite 2.4 ms;
- `refreshActionBar` 1.9 ms, including about 1.15 ms of `getStackItems`;
- the weapon/hand rigs about 1.5 ms each.

## 12 Dec 2026: per-frame Health-regeneration listeners; what else is left in the player trace

**The vitals wrapper chain is thin.** In the player trace the six wrappers around `ResourceSystem.tick` (temple, combat recovery, corroded, footing, prone, drunken) add almost nothing of their own. About 1 ms per frame of the 1.3 ms inside `tick` is `dispatchEvent('hobunji-resource-change')`. It fires on every tick in which Health moves, so on every frame of passive regeneration.

**Its listeners did work every frame:**
- `inventory-character-effects.js` scheduled a full gear-effects snapshot and row rewrite for each event, even with the menu closed. It now does that only while the Gear inventory is visible (`#mpInventory.active.inv-mode-gear` inside an open `#menuPanel`). Opening that view still refreshes through `decorate()`, clicks and the 1 s interval. Headless with the 3 MB save: 0 panel mutations during 5.5 s of regeneration with the menu closed.
- `game.js`'s Health popup accumulator cleared and re-armed a `setTimeout` per event. It moved to `js/health-change-popups.js` (`HealthChangePopups.init({ getPlayer, getPlayerMesh })`), which keeps one timer per character and re-checks the last change time when it fires. The popup is unchanged: summed, shown 240 ms after the last change, silent under 0.5. `scripts/test-health-change-popups.js` covers 60 frames of regeneration producing one popup from at most a handful of timers. Headless: one "+5.9 healing" popup after a 55 → 60 regeneration.

**Not changed, for the record:**
- **Controller listener:** `controller-ui-nav.js`'s body `transitionend` listener shows about 2 ms per frame of self time in the trace. That is an artifact: one `transitionend` dispatch hosted the profiler's own 1.8 s startup (`CpuProfiler::StartProfiling`). The other 69 dispatches took about 0.1 ms.
- **Player portrait:** it recomposites about 6 times a second (`WorldPortraitLife.tickPlayer`, `intervalS` 0.16), about 2 ms per frame in the trace at 10 fps. With a beard under a woven hood, each recomposite reruns `negotiateBeardHood` (two 200×200 `getImageData` reads, a mask pass and `putImageData`). `_BEARD_HOOD_RESULT_CACHE` deliberately bypasses breathing hoods. The cost is time-based, so its share per frame falls as the frame rate rises.
- **Item wheel list:** `InventoryWheelList.getStackItems` validates its cache on each of its 2 reads per frame by walking the whole inventory and catalog, about 143 µs per read with this save headless.
- **Pre-render visibility:** `suspendScopes` costs about 3.6 ms per frame (zone-prop batches 1.6 ms, wilderness distance cull 1.2 ms, instanced-mesh view cull 0.35 ms) and is already tuned. The main opaque draw is about 9 ms of three.js `project`/`renderObject` time.

## 12 Dec 2026: a player trace; descendant `:has()` rules turned overlay text writes into 113 ms full restyles

**Source.** A 13 s Chrome Performance trace from a player's machine: a strong GPU, the 3 MB save above, Needlegrain Hollow. It ran at 10 fps (132 compositor commits), with the main thread busy 840 ms of every second.

**Finding 1: full restyles.** 32 of the 132 frames had an `UpdateLayoutTree` of 4,513–4,519 elements, about 113 ms each. That is 3.7 s of the 13 s, and these frames are the visible hitches. The other 100 frames restyled 3–4 elements in under 1 ms.

**Cause.** Matching CPU samples before each restyle gave a clean split: a `textContent` write came before all 32 large restyles and none of the small ones. The writes came from the FPS counter (`updatePerformanceUI` setting `#fpsCounter` text every 500 ms; the player had only the FPS counter on, not the Performance Profiler) and from the wilderness chunk status text (`refreshDebugText`, which refreshes even while its overlay is hidden). A text write on one small box should restyle only that box.

**Bisect.** Headless, with the same save, one fixed `<pre>` whose text changes each frame:
- unchanged page: 1,531 elements restyled per write (smaller DOM than the player's);
- every `:has()` rule deleted: 1.

Deleting rule groups one at a time placed most of it in `farm-menu-layout.js`. Three rules there use `:has(#livestockNurserySection.ctrl-nav-subtab-selected)`, a descendant `:has()` on the farm pane and its sections; deleting them took 1,531 to 40. The mail pulse's `body:has(#invKeyList .mail-unread)` took 40 to about 6. The remaining `body:has(#vitalsBar.is-active)` and `body:has(#actionPrompt.open)` rules cost about 1 element each and were left.

**Changes.**
- `farm-menu-layout.js` mirrors the Nursery's selected state onto `#mpFarm` as `farm-nursery-workspace-open`. A class-only MutationObserver filtered to `#livestockNurserySection` sets it, as does `applyLayout`, which runs when the nursery is rebuilt. The workspace CSS keys off that class. Verified: selecting the nursery hides the farm header, and deselecting restores it.
- `key-item-system.js` `renderPackKeys` sets `body.mail-unread-present` from the rendered unread chips, and `mail-delivery.js`'s pulse CSS keys off it. Verified: a granted unread probe letter turns the class on (the `#menuBtn` animation is `mail-unread-pulse`), and reading it turns it off.
- Result: a text write restyles 9 elements instead of 1,531. With the FPS counter and the Performance Profiler overlay both on for 6 s, the largest restyle was 9 elements.

**Finding 2: a per-frame 3 MB read.** `stableAnimalXpFog` (`stable-animal-xp-events.js`) called `localStorage.getItem('hobunjiSaveMeta')` twice per frame to detect newly discovered locales. That cost 5.6–5.8 ms per frame in the trace. It now uses `HobunjiStorageQuota.getSaveMetaLocaleRevision()`: discovered-locale keys are cached per locale revision and recomputed only when it advances. The old string comparison remains for unguarded storage. The profiler overlay's "Save blob" line likewise rereads the save only when `getSaveMetaRevision()` changes.

**Still on the frame in that trace.** The world render passes take about 18 ms. The `updatePlayerVitals` wrapper chain (temple, recovery, corroded, footing, prone, drunken) costs about 2 ms plus about 1.5 ms per wrapper inclusive. `suspendScopes` costs about 3.5 ms and `hidden-static-matrix-skip` `walkScene` about 2.6 ms. The vitals bar's DOM writes are guarded by equality checks and are not a restyle source.

## 12 Dec 2026: CPU-only frame with a large save; closed menus are no longer painted

**Method: stub the GPU work to see the CPU frame.** In the sandbox, SwiftShader holds the frame rate at about 3 fps, so every time-throttled system looks like per-frame work. Examples: the item-wheel list (500 ms cache), the camera shoulder clearance (`SHOULDER_RADIAL_REFRESH_MS`), portrait "life" redraws (`intervalS`) and NPC pathfinding (time budget plus failure backoff). Replacing `WorldRenderPipeline.renderFrame` and `renderer.render` with no-ops for 20 s lets the game loop run at full CPU speed, so throttles behave as on a real machine. The remaining main-thread cost is then real per-frame CPU (headless, 2.1 GHz Xeon).

**With a long-played 3 MB save, farmhouse interior, rendering stubbed:** the loop ran 36 fps (27.6 ms per frame average, p95 50 ms), main thread busy 865 ms per second. A Chrome trace (`devtools.timeline`, normalized per compositor `Commit`) splits it into:
- about 7–9 ms of `FunctionCall` (the game's own rAF/timer script);
- about 5–6 ms of compositor `Commit`;
- about 1 ms of 2D canvas resource production.

Style recalculation and layout are negligible: 25k DOM nodes, about 0.1 ms per frame, no per-frame layout. Pathfinding over 20 s did 15 searches (3,818 nodes) with only the player and a hound in the area, so it is not a per-frame cost.

**Change: closed panels get `visibility: hidden`.** `#menuPanel` (about 6,600 elements, `backdrop-filter: blur(8px)`), `#menuBackdrop` (full-screen blur) and `.dye-panel` were closed only with `opacity: 0`. They stayed painted and composited every frame. Each now gets `visibility: hidden` when closed. A delayed visibility transition keeps the fade-out, and opening is immediate. Measured in the same session with rendering stubbed, settled and alternated in reverse order: 421 and 426 commits per 8 s with the change against 378 and 380 without it, about 12% more frames. The headless check confirms the menu opens with the inventory and returns to `visibility: hidden` after the close fade. Other overlays in `gameplay-ui-theme.css` share the opacity-0 plus backdrop-blur pattern and are candidates for the same treatment.

## 12 Dec 2026: a 3 MB player save; hourly calendar flush trimmed

**Save shape.** A long-played save (one character, one world) is 3 MB in `hobunjiSaveMeta`:
- 1.36 MB is 3,111 pack clothing items (`members[*].packClothing`, real items with unique uids, mostly bandit-loot wraps, bandoliers and pants).
- 467 KB is 620 animal hides, each carrying its full genotype.
- One woven hood holds 103 KB of `weaving` data.
- 137 KB is NPC relationship memories (one child NPC has 522 entries).

Loading it headless: put `hobunjiSaveMeta` and `hobunji_farm_layout_v3:<worldId>` into localStorage with an init script before the first navigation. The folder-save `characters/`, `worlds/` and `farm-layouts/` files map onto those keys as `{version, characters, worlds}` and `layout`.

**What the size costs.** Every save path parses, mutates, stringifies and writes the whole blob: 83 sites in 38 files. With this save each JSON pass is 10–30 ms and each write about 30 ms in the sandbox. A 60 s log showed 3 full writes and about 15 full parse/stringify passes. They cluster at the 90 s recovery autosave (about 6 full passes: flush, capture, fingerprint, size, record, durable copy) and at the hourly calendar flush. So the size causes periodic stutters, not a lower steady frame rate.

**Change.** `onClockHour` calls `_saveWorldCalendarHourly`, which skips the full rewrite when the clock reached storage less than 60 s earlier. Either path counts: the calendar save, or `saveMemberWorldData(true)` from the autosave flush. Crash loss stays at most about 90 s of in-game time. Verified headless with the save: an hour 2 s after an autosave is skipped, one 64 s later writes, the next immediately after is skipped.

The Tothal year and calendar load/save moved into `js/world-meta-store.js` (`loadTothalYear`, `saveTothalYear`, `loadCalendar`, `saveCalendar`), on its existing `readWorldField` and `writeField`. The save loaded at day 300, Tothal year 11, with the saved time.

**Not done.** A shared in-memory meta with coalesced writes would remove most of the full passes. It touches all 38 writers and the recovery/integrity guards, so it needs its own change.

## 12 Dec 2026: Jigsaw-baked plateau tiers share materials and join the mesa batches (−81 draws per frame in the Cloud Forest)

**What was wrong.** Of the Southern Cloud Forest's 644 plateau tiers, the cross-mesh cliff UV solve claims about 520 (tagged `terrainJigsawIgnore`). The mesa batcher (`zone-plateau-mesa.js`) merges those into per-cell batches. The other 121–129 tiers are left to the render-time Jigsaw scan (`terrain-render-chunks.js`). The scan gave each tier a private clone of both slot materials, each with a private texture copy (242 unique materials and maps). It also baked them after the batching job had already skipped them as unfinished. Every such tier stayed a separate draw in every pass that draws ground: main, outline, held-ground replays.

**Change.**
- Tiers carry `userData.terrainJigsawShareMaterial`. The bake then reuses one clone per source material and wall slot, the path farm tiles already use. Shared clones are not in `ownedJigsawClones`, so rebuild and parity releases leave them alone.
- `batchKeyFor` accepts `terrainJigsawBaked` meshes as final. The scan never re-bakes them, and the batch copy keeps the flag.
- The batch job bakes any tier that the scan would still bake (`TerrainJigsawUV.isAutoBakeCandidate`, same baker) before capturing its state. Usually the scan has already done it.
- A/B switch: `ZonePlateauMesa.setBakedTierBatchingEnabled(false)`, applied at the next `rebuildZoneMesaMeshes`.

**Measured** (headless, exact `_renderObjectDirect` counts, same session, rebuild per state, off/on/off/on):

| | mesa-named draws per frame | solo tiers | mesa batches |
|---|---|---|---|
| off | 204, 203 | 124 | 136 |
| on | 122, 122 | 20 | 150 |

The whole frame at the dense camp view went from about 1,202 draws to 1,121–1,172, about 7%. At the device's ~46 µs of CPU per draw that is roughly 3.7 ms per frame. GPU textures held by the renderer fell to 121, where the baked tiers alone used to hold 242 private maps. The texture and geometry counts stay flat across three rebuilds.

**Parity.** An isolated render of only the mesa meshes was made from a fixed overhead camera into a 2048² target. Its pixels are identical (0 differing) between off and on, and between repeated renders of each. Old and new code cannot be pixel-compared across reloads, because **the Cloud Forest layout is regenerated on every load** (the river moves). That is a measurement trap for any cross-reload visual A/B there. Material sharing is the norm for the other 520 tiers already. The per-material flips that remain (held-object depth replays) are pass-local and restored.

## 12 Dec 2026: what the Cloud Forest frame is built from; Base cost A/B construction categories

**Draw attribution** (headless WebGPU over SwiftShader Vulkan, `renderer._renderObjectDirect` wrapped for one frame, after all batching; counts are exact, timings are not). Cloud Forest: main pass 1,219 draws, screen outline mask 248, everything else under 10. Main-pass draws by top-level owner: wilderness vegetation chunks 352 (15 chunks, 1,355 meshes), mesa tiers 121 + mesa render batches 67, unnamed groups 142 (berry bushes at 3 meshes each, forage reagent billboards, tents), puzzle cave cliff doors 74 (6 doors, 8 to 35 meshes each), year-round landmarks 61, foliage-furniture stumps 56 and fallen logs 24, root totem visuals 36, zone path ground 29, zone prop batches 29, house pieces 27, bonfires 26, rain 15. Stumps, logs and bonfires are drawn again in the outline pass (56, 24, 22). Characters are under 20 draws. Town for comparison: main 284 (87 procedural trees ≈ 81 draws, house-piece batches 74, NPC rigs 28, grass 25, rain 15, sky 13, path bricks 12, player 10), outline mask 119 (house pieces 68, trees 40).

**Per-frame JS, excluding GPU-process waits** (CDP profile, `?renderer=webgpu&gpuRecolor=0`): empty room ≈6 ms, town ≈49 ms on a 2.1 GHz Xeon. At this frame rate (about 1 fps in town) every wall-clock throttle fires each frame (e.g. `cloud-forest-fog.js` `namedInScene`, 1 s TTL), so the town figure is an upper bound. No per-frame material rebuilds or large buffer uploads: about 1.3 MB written per two frames in 555 small writes (pants vertices, crop instances). Most main-thread time in `writeBuffer`, `submit`, `getCurrentTexture` and `createCommandEncoder` is backpressure from the software GPU process, not work.

**Measurement trap:** one Base cost A/B round in the sandbox showed `buildingsHidden` at 14 fps against a 1.2 fps baseline. Hiding the same 29 objects directly made no difference (902 vs 888 ms per frame). The A/A noise in that run was 149 ms. Never read frame times from headless SwiftShader, only counts.

**Base cost A/B (`js/base-cost-ab.js`) now measures construction categories on the device:** `playerHidden`, `enemiesHidden` and `animalsHidden` (roots from `CharacterVisuals.forEachCharacter`); `plantsHidden` (`wildernessChunk`, `denseForestWall`, procedural trees, `berryKey`, `reagentKey`); `cliffsHidden` (mesa tiers and their batches); `buildingsHidden` (tagged static house groups other than `npc_farm_plots`, tents, cliff cave doors); `propsHidden` (authored furniture, foliage furniture, landmarks, root totems). They are hidden by a render scope at order 50, before farm-tile, zone-prop and dense-forest batching (all skip hidden sources), so merged copies, outline passes and replays lose them too. Only categories present in the area are offered. Every row now reports the frame's draws and triangles, and each variant reports how many draws it removed. Verified headless: every node's visibility is identical before and after a category run, the same as an unchanged control run.

## 12 Dec 2026: Empty Test Room and a per-group draw census (headless, software GL; nothing optimized)

**New dev map.** Settings → Dev Tools → "Teleport to Empty Test Room" enters `map_i_dev_empty_room` (`config/maps/map_i_dev_empty_room.json`): a 10x10 interior with no furniture, NPCs, vegetation, sky or weather. Press the button again to return. Use it (plus Debug → Base cost A/B) to see whether a device reaches 30 fps at all; if it does not, the limit is fixed per-frame cost, not world content.

**WorldRenderPipeline.captureFrame(), 640x360, same session.** Town: 402 draws / 539,664 triangles in 8 native renders (main 269 draws / 388k, screenOutlineMask 116 draws / 150k, pngDepth 12, five fullscreen composite/painterly passes of 2 triangles). Empty room: 87 draws / 68,582 triangles in the same 8 native renders (main 72, outline mask 5, pngDepth 5). The fullscreen painterly/composite passes are a fixed 5 renders in every map.

**Per-entity cost (subtree census).** NPC walker: 10-11 draws, ~9,700 triangles, 36-37 distinct materials each. Player rig: 10 draws, ~16,000 triangles, 37 materials. Dabinggi hound: 2 draws, 240 triangles. So a humanoid costs about five times an animal in draws and forty times in triangles, and none of its materials are shared with another NPC.

**World census traps.** A scene walk between frames reports 2,110 draws in town, because `farm-tile-render-batches.js` hides the batched sources only during the render (`suspendForRender`). 1,074 of those are house-piece wall faces (2 triangles each, 23 materials, tagged `hobunjiStaticBatchable`) and 414 are NPC farm plot pieces (~55 triangles each, 88 materials): real per-frame draws are the captured 269. `renderer.info.render.calls` reads 1 per render on the WebGPU-over-WebGL2 backend, so use the pipeline capture.

**Not found:** the constant sub-30 fps cause. Headless software GL cannot show GPU or driver cost. The WebGPU headless run spent 94% of the main thread in `gpu-color-fill.js` `drawImage` (GPU canvas readback for creature coat recolors, via pixel-work-yield); likely a sandbox artifact, but device captures also show pixel-work-yield callbacks up to 90 ms, so it is a hitch suspect.

## Issue 2509 — repeatable Southern Cloud Forest render baseline

Source parent: `e4e8421ba9d45cd77a907cb759f35594a5055d3a`. Record the **tested commit** separately for every build. The Dec 6 trace on `a49fc382` is historical. A preliminary player-device capture is recorded below. Controlled pairs, target-device overhead, and a device noise floor remain pending.

1. Export and retain the starting save. Record its checksum, area, start tile, camera heading/zoom, loadout, companions, weather/time and the input sequence or video for each segment. Keep browser/OS/driver, GPU, power mode, display/buffer size, DPR, render flags, world state and camera path fixed. Close background work. In the Base cost A/B report verify the initialized renderer reads **webgpu**. Archive any WebGL or webgpu-webgl2 fallback separately.
2. From that save, warm each route for 30 seconds. Restore the same starting state for each sample. Capture separate 15-second segments for stationary player with moving camera, rapid camera snaps, streaming across a chunk boundary, walking both ways across the cull threshold, dense enchanted gear in dry terrain, water and slush with feet and overlapping portraits, and leaving/re-entering the zone. Record actual start/end tiles and camera movements on the first run and replay them. Keep transition samples separate from steady scenes.
3. In Debug, arm Pixel Probe, perform the segment and tap to finish. Save the full text, including the one-shot world frame capture and gameplay performance window. Separately copy Debug → Base cost A/B and Settings → Dev Tools → Render A/B benchmark where supported. Keep individual variant names. Use the default/baseline row for unchanged settings. Record unavailable counters as unavailable, including distinct vertex invocations where only triangles are exposed.
4. For each later PR, compare **only its switch** off/on from the same SHA and save, leaving the other systems at baseline. Collect at least six pairs, alternating order AB/BA. First repeat unchanged A/A pairs to estimate noise. For instrumentation overhead, pair parent and measurement builds with probes and live profiler off using the same default benchmark row, then repeat on the measurement build with live profiling on/off. Use separate Pixel Probe runs for attribution. Include allocation traces in separate matched runs. Capture matching deterministic screenshots, effective visibility and restored pass state before declaring pixel/semantic parity.
5. Archive raw reports keyed by SHA, save checksum, device, scenario, pair, order and switch. Tabulate per-run median/p90/p95 interval, target CPU ms/frame, draws, triangles, native pass counts and GPU ms when available. Summarize the median paired difference and range alongside the A/A spread. Require approximately 5% targeted improvement beyond noise or statistically clear separation, zero semantic/pixel mismatches and no material median or tail regression.

| Independent comparison | Read from the exported gameplay performance window |
| --- | --- |
| Wilderness | Divide `counterDeltas.wildernessCull` phase times by its profiled frame count. Inspect rescans, ancestry rejects, unknown bounds, fixed-transform terrain/batch candidates and other tested candidates, hide/restore writes. Divide each summed margin or parent-group travel budget by its sample count (tiles). Budgets use both centers for hidden members and the nearest witness for visible members. These are prospective travel distances at evaluation, conditional on unchanged bounds, membership and ancestry. Producer certification needs its own audit. |
| Auxiliary passes | `counterDeltas.auxPrune` separates union traversal and begin-pass checking CPU. Compare revalidated nodes, roots tested/hidden and cached descendant counts per pass. Descendant counts describe represented geometry. To establish native traversal savings, capture a matching browser CPU profile on the actual backend and inspect render-list construction. |
| Held replay | Compare participant preparation, registry selection and water-only/mixed branch preparation with the existing registry, scissor, material and replay buckets. Native pass elapsed CPU includes traversal and command submission. Scene matrix-walk time is a measured subset. Use native CPU profile samples for render-list traversal, backend timer results for GPU time. Inclusive buckets overlap. |

Local Node fixture only: on 500 added synthetic chunk meshes, nine rotated 100-frame windows after three warm-ups gave median cull+restore times of 0.784 ms on the parent, 0.766 ms with measurements idle, and 1.523 ms recording. Observed ranges were 0.671–1.029, 0.693–1.005 and 1.330–2.297 ms respectively. This estimates detailed timer overhead in the fixture. Target-device overhead, allocation traces, GPU work, screenshots and the matched scenario reports above remain outstanding.

### 7 Dec 2026: preliminary player-device capture (unpaired)

Player supplied a Pixel Probe report after receiving the pinned test URL for `f6b1218aae99160ca01bbdd0a000018fd8199ce0`. The report contains the new counters and p95 field but does not itself attest the commit SHA; treat that revision as presumed, not independently verified. GPU reports NVIDIA Pascal (player's known GTX 1060 setup; exact model not exported), **native WebGPU**, DPR 1.575, medium painterly (internal 1850×858), screen outlines, shadows off, actor X-ray all off. Southern Cloud Forest throughout. Scene census: 10,074 nodes, 7,305 meshes, 5,816 hidden nodes, 1,251 roots. No page visibility/focus changes. Save checksum, camera route, exact driver and power state not recorded.

Capture elapsed 3,115.4 ms, 35 complete frames, one discarded warmup, no interrupted or non-world frames. Mean frame interval 85.954 ms (11.634 FPS); median/p90/p95/max 81.7/111.4/123.2/187.9 ms. Driver mean 68.157 ms; scheduler mean 70.066 ms. Rendering 51.580 ms/frame (60.0% of mean interval); main scene 35.746, held base 17.866 and total replay 16.231, wilderness scope 5.203. Native hook totals 32.308 ms, approximately 775 draws, 730,607 triangles and 16.314 native calls per measured frame. Main native world call 16.917 ms including 3.869 ms matrix walk. GPU execution and distinct vertex invocations unavailable. These are CPU-side elapsed times, not isolated CPU self time or GPU time. Between-callback residual is unattributed.

| Target | Observed preliminary values |
| --- | --- |
| Wilderness | 36 profiled frames including warmup; 165,096 candidates, 141,624 ancestor rejects (85.8%), 23,472 tested, zero unknown bounds. Per profiled frame: 4,586 candidates, 3,934 rejects, 652 tested, 215 prospective fixed-transform candidates and 437 fallbacks; 141 hide and restore writes each. Phase times: ancestry 1.797, bounds 0.800, scan 0.314 (one 11.3 ms scan), distances 0.308, decision 0.244, hide 0.039, restore 0.019 ms/frame. Phase sums do not cover all scope and instrumentation overhead. |
| Certificates | 108 prospective parent-group samples; mean joint travel budget 5.061 tiles, player 5.551, camera 5.376. Mean hidden margin 38.417 tiles; visible margin 79.568 tiles. No actual certificate reuse or lifetime in time units established; no certification of producers or invalidation guarantees. |
| Auxiliary pruning | 36 profiled frames, 180 passes, 21,780 roots tested, 17,820 hidden, 792,900 represented descendants; 56,459 revalidated nodes. Per frame: 5 passes, 605 eligible root checks, 495 hidden roots, 22,025 represented descendants, 1,568.3 revalidated nodes. Layer-union CPU 0.417 ms/frame; root checking 1.839 ms/frame. Represented descendants are not verified native traversal savings. |
| Held replay | Total 16.231 ms/frame (35 completed frames), elevation depth rebuild 5.600, elevation overlay 1.723, submerged tint 1.469, translucent cover depth 1.134, registry visibility 1.049, depth registry selection 0.580, participant preparation 0.557. Water-only pruning not exercised; mixed water pruning and registry memo off; 36 slush single-pass fallbacks, 0 combined draws. 36 elevation rebuilds and water replays including warmup. Static-root prune invoked 108 times, 12,240 roots hidden. Buckets inclusive/overlapping. |

Interpretation: repeated ancestor rejection dominates measured culler phases; distance math itself is comparatively cheap. The prospective certificate cohort is only 215 of 652 tested candidates per frame, and group travel budgets merit further controlled measurement, not an assumed lifetime. Auxiliary root checks are more expensive than measured layer-union traversal. Held replay remains material even with actor X-ray disabled; investigate the wet/elevation paths without dropping their visual semantics. This single short capture is not a paired comparison with the Dec 6 trace and cannot establish a speedup or regression. Keep the issue open for full scenario runs, native WebGPU A/A noise and A/B overhead, allocation/traversal traces, and pixel/semantic parity.

### 7 Dec 2026: second player-device capture — free controls, combat and camera input

Received after the direct Record performance / detached HUD fix (`6135f2a6b05a11447b5bba62907dca84da5c0d2a`; presumed SHA, not exported). Same area, native WebGPU, NVIDIA Pascal, DPR 1.575, medium painterly 1850×858, screen outlines and shadows off. **Actor X-ray enabled**, unlike sample 1. Scene census at report: 8,781 nodes, 6,367 meshes, 5,225 hidden nodes, 1,276 roots. 29 in-area hostiles, engaged count 11→5, two companions. 21 camera-look/aim mousemove events (39.3 ms total). 64 completed worker pixel jobs, 184 yields, no worker failures. No page focus/visibility changes. Route, starting save checksum and driver/power metadata remain unrecorded.

Capture completed at limit, 20,030.6 ms, 137 measured frames and one warmup. FPS 6.890; mean interval 145.135 ms, p50/p90/p95/max 134.5/204.0/225.9/276.4 ms. Mean driver 96.565 ms, scheduler 101.365 ms. Rendering 58.985 ms/frame, main 40.996, held base 18.985, replay 18.439, wilderness scope 4.009, hostiles 17.170 (max 44.6), mesh/visual 5.291. Native pass sums 35.803 ms, 606.418 draws, 559,852 triangles, 15.875 calls/frame; main world 17.716 ms including matrix walk 3.179. GPU execution not available. End-of-report counters (1,020 draws, 837,914 triangles) are not window averages. Between scheduler callbacks residual 43.770 ms/frame; not an attribution to a specific CPU or GPU subsystem. Browser long animation frame attribution includes pixel-work-yield callbacks up to 89.8 ms; NPC farm plots 57 ms in one recorded callback; these overlap browser timing measures and must not be summed with subsystem totals.

| Target | Second capture |
| --- | --- |
| Wilderness | 138 profiled frames including warmup. 461,748 candidates, 386,812 ancestor rejects (83.77%), 74,936 tested, 28,152 prospective static, 46,784 fallback, zero unknown bounds. Per profiled frame: 3,346 scanned, 2,803 rejected, 543 tested, 204 static, 339 fallback, 114.82 hide/restore writes each. Ancestry 1.306, bounds 0.583, scans 0.224 (4 scans, 30.9 ms total), distance 0.284, decision 0.180, hide 0.025, restore 0.014 ms/frame. |
| Certificates | 414 group samples; mean joint budget 2.844 tiles, player 11.584, camera 4.738; mean hidden/visible margins 51.76/73.55 tiles. Joint budget is per-group minimum at sampling, not the minimum of the separately averaged budgets. No measured certificate lifetime or safety guarantee. |
| Auxiliary pruning | 708 passes, 74,093 roots tested, 61,911 hidden, 2,316,990 represented descendants, 214,552 revalidated nodes. Per profiled frame 5.13 passes, 536.91 tested roots, 448.63 hidden, 16,789.78 represented descendants, 1,554.72 revalidated nodes. Union 0.346 ms, root checks 1.244 ms/frame. |
| Held replay | 18.439 ms/frame; elevation rebuild 4.376, overlay 2.840, fallback classification 3.161, scissor cull 1.836, participant preparation 1.413, submerged tint 1.052, translucent cover depth 0.874, registry visibility 0.845, depth selection 0.413. Inclusive buckets overlap. 25 classification full scans and 81 slices, 138 water replays, 138 slush fallbacks and zero combined slush draws within window. |
| Other | Static collision 23,454 calls, 19.4 ms total (0.141 ms/measured frame approximately, includes warmup), 0.021 candidates/query. No NPC path searches. Hostile cost is much greater during combat than sample 1; browser asset work merits separate investigation. |

Interpretation: both captures show ancestry rejection dominating culler phases; predictive group budgets are smaller under this camera/input workload (2.844 vs 5.061 tiles), reinforcing the need for conservative invalidation and a fallback. Held replay remains costly. Combat and asynchronous asset activity materially change the frame budget. This is a different workload and X-ray setting, not an A/B pair or proof of a regression. Keep #2509 open for controlled A/A and A/B runs and parity validation.

## 7 Dec 2026: held-object preparation stays on the active world scene

During a world frame the held-object wrapper also received the renderer's fullscreen and private scenery draws. Their cameras could carry the world layer, so the wrapper repeatedly tried classification and actor/replay preparation for scenes that only drew fog, composite surfaces, or other auxiliary geometry. The wrapper now uses the renderer and active scene already published by RenderHooks, then forwards auxiliary draws directly to the existing render chain. Standalone previews and a different renderer keep their existing behavior.

The production-wrapper fixture verifies the auxiliary draws still reach the renderer and skip both the full classification scan and world replay preparation. It also verifies the active scene and standalone renderers still classify. Pixel Probe reports the new bypass counter. In a same-session Southern Cloud Forest A/B on the shipped Three.js WebGL backend, both paths submitted 15 native renders, 154 draw calls and 665,486 triangles per frame. The new path bypassed held-object preparation on seven submissions per frame in both four-frame samples. Software rendering and short samples limit timing comparisons. GTX 1060 and native WebGPU frame times remain unmeasured.

## 7 Dec 2026: flat Coldmuck slush tint and depth pilot

The wet replay can combine its blend and depth write wherever the submitted slush is a single horizontal sheet within the scissor. This skips one native cover draw while retaining the original stencil mask and solid-depth occlusion. Writing depth early on overlapping translucent surfaces can change the blend, so the path requires same-height terrain from the same generated cap and rejects mixed water. A scissor projected over the cap's height range limits the flatness check to at most 96 tiles. The option defaults off, and Pixel Probe reports combined draws, fallbacks and the latest result.

The real-framebuffer fixture runs the combined pass and the mixed/uneven fallbacks and matches the existing color and depth expectations for held gear, hands, feet, pants, companion portraits, shoulder-pet layers and foreground geometry. The perspective-camera A/B in Chromium software WebGL reduced submitted draws from 38 to 36 with identical color pixels on both Three.js r128 and vendored r187. The full Coldmuck dev-arena sample used the conservative unbounded-view fallback and stayed at 13 native renders and 75 draws in all six captures. Device frame time remains unmeasured.

## 6 Dec 2026: Tzatzul captive attachment reuse

The production flight routine was run against the same simulated captive and support for 60 updates. Native attachment rebuilds went from 60 to zero. A new flight leg still attaches once, and landings still use the prey's actual carried height. This measures branch-adapter churn in the flight test fixture. Device frame time remains unmeasured.

## 4 Dec 2026: outline passes reuse the main pass's matrix walk; four leads ruled out (headless, town)

Headless, software GL, 640x400 viewport (640x360 world target), town after the ~2.5 min post-start settle, 2.1 GHz Xeon. 30 s CDP CPU profile (500 us sampling) plus PerfProfiler buckets. `gameLoop` ~29-32 ms/frame of JS; `render passes` ~20 ms, of which three.js `render()` ~11 ms (`renderBufferDirect` 3.8, matrix walks 3.4, projection 1.8).

- **Fixed: a second full scene matrix walk per frame.** Counting `activeScene.updateMatrixWorld` calls per world frame found two: the main pass (~2.4 ms here) and the screen outline mask (~2.0 ms). `outline-render-performance.js` already lets secondary outline passes reuse the base pass's walk, but only once a MASK_ALL render to a target has opened its reuse sequence. In the first session the gameplay camera was WORLD-only (capture `layers: ['WORLD']`), so the main pass never opened it and the mask walked every frame. In a second session the existing reuse held after the outline mode had been switched once (that path calls `camera.layers.enableAll()`), including in a dev-arena fight with three grunts; the exact condition under which it lapses was not isolated. `world-render-pipeline.js` now records that its main pass completed for a scene, and the shell / screen-mask / target / seam-ID passes on that scene draw with `scene.autoUpdate = false`, as the PNG-depth pass already did. Final canvas 0 differing pixels (fix off vs on, same JS task, screen and shell modes, 3 frames each; off-vs-off 0). A/B: `WorldRenderPipeline.setReuseMainPassMatrices(false)`; counters in `snapshot().mainPassMatrixReuse`. Test: `scripts/test-world-render-main-pass-matrix-reuse.js`. **Not measured on a device**; expected saving is one walk (~1-2 ms on this CPU) only in states where the old reuse lapsed.
- **Ruled out: freezing static matrices.** Already measured 28 Nov (0.11 ms); the 3,066 auto-updated nodes in the census are not the cost.
- **Misattribution trap: `npcHeldV4WalkerUpdate` 5 ms/frame.** It wraps the walker's whole `update()`, so its inclusive time is all NPC logic. Its own `updateState` is ~1.5 ms across ~25 NPCs, spread over pose/hand helpers. Of the rest, `resolveNpcScheduleTarget` (~1.5 ms here) runs on a 160 ms lease, so at headless ~3 fps it runs every frame and at 60 fps about one frame in ten. Same trap for `farm-tile-render-batches.js` `scanTaggedGroup` (rescan timer) and the held-overlay classification scan (750 ms). Pants/leg updates already skip hidden and unchanged characters.
- **Ruled out: `held-object-render-order.js` wrapper overhead.** `withPortraitDrawOrder` / `withVisualSort` have ~0 self time; their inclusive ~8.5 ms is the three.js render they wrap.
- **Ruled out: excess triangles.** The main pass draws ~522k triangles in 304 draws, matching `captureFrame()`. Instanced brick walls are already 31 triangles each and grass cards 2. PerfProfiler's `paths` category (570k) is not path geometry: its `/path|road|brick/` regex also matches every instanced `Wall:Roughbrick1` wall, and it counts visible-flagged meshes, not frustum-culled ones. **Counting trap:** terrain spatial chunks share their source's index and draw a `drawRange` slice, so summing `geometry.index.count` per chunk counts the whole floor once per chunk (1.0 M instead of 70k).
- **Follow-up sweep, same day (town, then dev arena with 6 grunts; nothing changed).**
  - `RenderHooks` (`setTiming(true)`, 20 frames, ~10.7 native renders/frame): every 'frame' hook applies once per frame; all hooks together < 1 ms/frame (largest `heftroot-billboard` 0.23, `player-body-composer` 0.21).
  - Procedural hand sync sentinel (`procedural-hand-frame-driver.js` `onBeforeRender`, ~0.85 ms/frame): already memoized to the first render of each scheduler frame.
  - Resource ring HUD (`combat/resource-rings.js`): ~0.55 arc rebuilds per frame at headless frame rates (values are rounded to integers before the signature), about 4 per second; not churning.
  - Gameplay rAF callbacks: `loading-screen-runtime.js:608` (5.4 ms) fired once, during the arena teleport; `arch-button-labels.js:317` (1.9 ms) 6 times in ~60 frames. Neither is per-frame.
  - Arena fight split: `gameLoop` ~18 ms, `renderWorldPasses` 8.4, `updateHostiles` 3.0 (~0.5 ms per grunt; ring HUD 0.5, pants/legs 0.35, the stance/AI wrapper chain ~1.1 combined, LOS 0.17).
  - Town main-pass draws (337, grouped): grass chunks 48, house surface-growth vines 22 and roots 18 (each mesh clones its own material, `foliage-generator.js` `applySurfaceGrowth`, so they cannot share state), NPC plot batches 21 (21 materials), rain planes 17 (17 materials), Longshingle roof pieces 18 (one material, nested below the scene root so `FarmTileRenderBatches` does not take them), four temple window fixtures 24 (one material). Merging the one-material sets is the next draw-count lever, ~40 draws (~12%).

## 4 Dec 2026: declared collision candidate deduplication measured

Compared current `main` (`e8b1e398`) with a prototype that gives each multi-bucket box query a visit stamp and checks each record once. The prototype allocates no candidate collection. Both implementations returned the same result for every benchmark input. The fixture registers 400 one-tile props, warms both implementations, alternates execution order and reports nine samples of 100,000 queries per workload (Node 24 on AMD EPYC 9V74).

| Workload | Candidate visits per 100,000 queries, baseline → prototype | Median time per query, baseline → prototype (two runs) |
| --- | ---: | --- |
| Boundary misses | 400,000 → 100,000 | 395 → 403 ns, 317 → 308 ns |
| Mixed empty, single-bucket, and boundary queries | 68,750 → 50,000 | 177 → 176 ns, 115 → 130 ns |
| Early boundary hits | 100,000 → 100,000 | 107 → 103 ns, 96 → 98 ns |

The measured timing ranges overlapped. The visit stamp still traverses every intersected bucket and adds a branch and record write. The 75% reduction in the stress case did not produce a repeatable speedup, so the shipped traversal stays as measured on `main`. The startup interior in headless Chromium recorded 754 static box queries, zero candidate visits and 0.6 ms total timed over 57 complete frames. This sample covers an unindexed area and says nothing about dense camps, native providers, GPU frame time, or device FPS.

The existing Pixel Probe performance window now exposes a readable static-collision line on mobile. The benchmark command in [World collision](world-collision.md#validation-and-follow-ups) supports future candidate implementations. Keep frame/device captures separate from synthetic latency comparisons.

Follow-up: the benchmark now includes a source-checked reconstruction of the rejected visit-stamp prototype (`--visit-stamp`), not the original uncommitted experiment. The logged timings above are historical; rerun on a fixed revision to compare. Segment-query timings are separate from static box counters. Real native-provider and populated-device measurements remain pending.

## 30 Nov 2026: wilderness prop-batch discovery no longer lands on most frames at low fps

Device Pixel Probe (GTX 1060, Cloud Forest fight, ~5 fps): `render scope: zone-prop-batches` 2.6 ms/frame with 40 full owner/group collects in 77 frames. `zone-prop-render-batches.js` re-ran full discovery whenever 300 ms (`STABLE_COLLECT_MS`) had passed: every ~18 frames at 60 fps, every ~2 frames at 5 fps. Discovery is a fixed cost, so the slowest machines paid it most often.

Change: between 300 ms and `STABLE_COLLECT_MAX_MS` (1 s) a full collect also waits for `STABLE_COLLECT_MIN_FRAMES` (8) rendered frames; past 1 s it always runs. Above ~27 fps the frame minimum is met within 300 ms, so ordinary play is unchanged. Props not yet discovered draw as their own meshes, and the fast path still repairs changed batches every frame.

Measured headless (Cloud Forest, ~5 fps, 20 s): full collects 50 → 18 in ~100 frames; draws saved by batching unchanged (322 → 323). `test-zone-prop-render-batches.js` covers both cadences (12 collects in 25 slow frames before, ≤ 6 now; 300 ms cadence kept at 60 fps).

Also checked, not changed: furniture-table collision queries (33 M in a 21-minute session) go through a per-frame spatial index and mostly end at an empty bucket; `wilderness-distance-cull` rescans on chunk-residency changes with time floors, not on a wall-clock cadence.

## 30 Nov 2026: guest-zone build stepped across frames (headless, software GL; same probe before and after)

`buildZoneScene` is now a generator that yields between its phases (`js/zone-build-driver.js`; design and rules in MULTIPLAYER.md, "Stepped guest-zone build"). Synchronous callers, including single-player `enterZone` behind its loading overlay, run it to completion exactly as before; the co-op host's guest-zone build (`RemoteAreaTick` -> `AreaScope.stepScene`) advances one phase every third frame.

| `map_northern_cliffs`, first build | One call (before) | Stepped (after) |
| --- | --- | --- |
| Work in the build itself | 2174-2343 ms in one call | seven slices; one run: 13 / 180 / 96 / 615 / 104 / 278 / 255 ms (the mesa slice ranged 605-810 ms over three runs) |
| Longest long task (includes queued microtask passes and one ~0.3-0.7 s software-GL frame) | 3079-3348 ms | 1517-1809 ms |

- The longest slice is the plateau-mesa phase (615 ms of its own work) plus the natural-surface microtask passes the mesa wrappers queue, which run in the same task as the step; together with one rendered frame that is the 1.5 s long task. That part is a fixed cost until those wrappers get an incremental API.
- **A stepped build must not collect its registries from the finished scene.** First attempt did, and the stepped scene registered 105 more `cullables` (all `PathBrickSurfaceChunk`s) and 8-100 more `occlusionMeshes` (ruin-site furniture, den entrances) than the one-call build, run to run: assets that load asynchronously landed in the frames between phases. Path-brick chunks carry a `cullSphere` but are culled by `updatePathBrickCulling`; handing them to `ZoneVegetationCull` would have started fading and hiding path ground. Fixed by collecting per phase from what each phase created (`createPhaseCollector`); after the fix stepped and one-call builds settle to identical counts (2 cullables, same occlusion list, same histogram, same UV checksum).
- Measuring scene equality needs a control: two plain one-call builds of the same zone already differ by ~0.02% in vertex/position sums, so only structural counts, histograms and the UV checksum are comparable.
- Single-player is unchanged: first entry still blocks behind the loading overlay (about 2.2 s here). Stepping that path too would only keep the overlay animating, and would need `enterZone` to drive `stepScene` instead of `buildZoneScene`.

## 30 Nov 2026: first zone build phase costs, and what a frame split would and would not buy (headless; nothing changed)

Measured `AreaScope.ensureScene(zone)` (the co-op host's guest-zone build, which has no loading overlay) on the current tree, headless software GL, 320x200,
by wrapping the window-level builders `buildZoneScene` calls. Longtask observer and rAF gaps agree (the rAF gap is the build plus one ordinary ~1 s software-GL frame).

| Zone | Total | `buildZoneMesaMeshes` | `buildZoneBorderTerrain` | `WildernessChunks.createZone` (arrival chunks) | `buildPathNetworkGeo` | `buildRootTotemMeshes` | other / glue |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `map_northern_cliffs` | 2042 ms | 762 | 322 | 407 (350 of it `buildWaterfallCurtainMeshes`) | 246 | 87 | ~190 |
| `map_western_slope` | 1736 ms | 721 | 277 | 276 (212 of it waterfall curtains) | 182 | 78 | ~170 |

- **Phase-level yielding is the cheap split**: `buildZoneScene` is a straight sequence of those phases, so a generator with a `yield` between them would cut the worst
  slice from ~2.0 s to ~0.75 s (the mesa phase).
- **The mesa phase cannot be cut finer without redesigning a wrapper chain.** `ZonePlateauMesa.buildZoneMesaMeshes` loops over hundreds of mesas (Western Slope ~770, ~1 ms
  each), but `wilderness-cliff-surface-parity.js` and `natural-surface-stretch-post-jigsaw.js` wrap it and rely on getting the *complete* mesh list from one call (cross-mesh
  UV passes, material parity, microtask passes scheduled around it), and the cliff route network needs every mesa before it can start.
- **Single-player first entry is already hidden**: `enterZone` awaits `LoadingScreenRuntime.show()` (two painted frames) before the synchronous build, so the stall is a
  frozen loading screen, not a gameplay hitch. A split would mainly keep that overlay animating. The visible hitch is the co-op guest-zone build, and that path is opt-in
  (`?remoteAreaTick=1`).
- **Furniture/action-prompt lookup is not a hot path** (checked for issue #2193): `computeActionButtons` averaged 0.12 ms in town and 0.05 ms in the farmhouse in-game
  (`PerfProfiler`, 513 and 1130 calls), 0.007-0.012 ms per call in a tight loop. That test world has one furniture object, so a fully furnished house costs more, but the lookup
  is a linear `find`, so it stays far below 1% of a 16.7 ms frame. #2193 is a consistency/ownership refactor, not a performance one.

## 29 Nov 2026: one-level-deeper aux-pass prune measured, not kept

The outline pass still walks most static nodes because a chunk that holds even one outlined tree is kept whole (town 1,695 of 2,352 nodes, Cloud Forest 2,320 of 5,783). Tried hiding, inside a kept static root, each direct child whose own subtree has nothing on the pass's layer. Headless, 200 renders per pass, 0 differing pixels throughout:

- **Every such child hidden:** outline pass visits town 1,695 → 532, forest 2,320 → 1,554, but forest outline-pass time **rose** 1.20 → 1.33 ms (town 0.43 → 0.35): most hidden children are single meshes, and each costs a visibility write plus a restore to save one visit.
- **Only children with ≥ 6 nodes:** no regression, but no gain either (town 1,695 → 1,662 visited; forest 1.107 → 1.097 ms).

Not kept. What did ship from this pass is a correctness hardening of the root-level prune: a root is pruned only if its direct children are the same objects (identity, not just count) as when its layer union was taken; a swapped child fails open (`snapshot().childIdentityFailOpen`). Shipped behavior unchanged otherwise (town PNG pass 0.45 → 0.26 ms, forest 0.97 → 0.88 ms, outline pass unchanged).

## 29 Nov 2026: where the held/x-ray replay time goes (headless profile; nothing changed)

`PerfProfiler.setEnabled(true)` buckets over ~100 frames each, software GL 640x360, governor off. Per-frame ms (headless: proportions, not device times).

| Bucket | Arena, 12 grunts | Cloud Forest, quiet |
| --- | --- | --- |
| `render: main scene` (base render + replay) | 12.4 | 14.4 |
| `held-overlay: base render` | 7.8 | 7.3 |
| `held-overlay: total replay` | 3.3 | 4.5 |
| ↳ elevation depth rebuild | 1.8 | 1.5 |
| ↳ elevation overlay render | 0.5 | 1.0 |
| ↳ scissor cull | 0.4 | 1.2 |
| `held-overlay: fallback classification` | 0.4 | 2.0 |
| `render: png occluder depth` / `screen outline mask` | 1.1 / 0.8 | 2.1 / 1.3 |

- One selective overlay group and one non-ground depth replay per frame in both scenes (`performanceCounters()`). Headless, the replay is ~30% of the main-scene bucket; on the GTX 1060 (20-26 Nov) it was 11-29 ms against a ~14 ms world pass, so the device scenes had more replay groups than these. **The next replay change needs a device Pixel Probe in a fight** showing groups per frame and these same buckets.
- **Ruled out: classification scans "1.7-2.9 per frame".** Each distinct `Scene` rendered (composite, ink, mist, text scenes, the world) has its own 750 ms timer; at headless 4 fps that is ~2.4 scans a frame, all tiny except the world scene, whose walk is sliced under a 3 ms budget. Frame-rate dependent: at 15 fps the world scan's per-frame share is a quarter of the headless figure.
- **Ruled out: onboarding preview loops in gameplay.** `onboarding-character-creation-redesign.js:648` (5.4-6.1 ms/frame) and `onboarding-character-creation-weapon-view-fix.js:506` (2.5-3.4 ms/frame) kept running only in the injected-profile test fixture (`window.__hobunjiPlayerProfile` + `HobunjiTitleScreen.start()`, which never dispatches `hobunjiPlayerReady`). After the real creator flow and after a returning player's load both stop (≤ 1 sample, preview canvas gone). Headless fixtures built that way (`test-render-pass-budget-browser.js`, `test-omgurku-*`) carry ~8 ms/frame of preview rendering that players do not; counts are unaffected, times are inflated.

## 29 Nov 2026: static scenery skipped in the PNG-depth and outline passes (headless; pixel-identical)

`js/aux-pass-root-prune.js` (`AuxPassRootPrune`, default on; Settings → Render optimizations → "Skip static scenery in depth and outline passes") hides static-scenery roots (wilderness/terrain chunks, dense wall, batch groups, brick chunks, background scenery) for exactly the PNG-depth pass and the shell/screen outline-mask pass when their cached layer union has nothing on that pass's layer, then restores them. Unions are revalidated round-robin (1,500 nodes per frame); an unseen root or one whose child count changed is drawn (fail open). Main pass, held/x-ray replays and mist are untouched.

- **Pixels:** 0 differing pixels (640x360, prune off vs on in the same JS task, off-vs-off noise 0) in a building interior, town and the Cloud Forest.
- **PNG-depth pass, 200 renders to a 4x4 target:** town 0.61 → 0.40 ms (nodes visited 2,352 → 357), Cloud Forest 1.33 → 1.25 ms (5,953 → 1,583). Headless saving ~0.1-0.3 ms per frame; small. In the forest most of the remaining visited nodes are in roots outside the static categories (landmarks, totems, plain `Group`s); extending the category list is the next lever.
- **Not measured:** a device.
- **Unrelated, seen while testing:** `__hobunjiFurnitureDebug.enterTownDebug()` from a building interior throws `TypeError: Cannot read properties of undefined (reading 'NaN')` in `computeActionButtonsImpl` (`game.js`, via `refreshActionBar` from `enterTown`); the town still loads.

## 28 Nov 2026: architecture comparison and scene census (headless; no code changed)

Full write-up, with the AAA side-by-side and a ranked plan: [`aaa-architecture-comparison.md`](aaa-architecture-comparison.md). Headless, software GL, 640x360, player alone unless noted; counts transfer to a device, times do not.

- **Scene shape.** Town 3,249 nodes (58% hidden at the main pass), Cloud Forest 5,885 nodes (62% hidden at gameplay time, 71% at the main pass). **93-94% of nodes recompute their local matrix every frame**, including the 1,887-node static batch group in town. The Cloud Forest holds 49.9 M triangles across all meshes, 18.4 M in meshes flagged visible, and the main pass submits 0.67 M.
- **Render scopes toggle ~1,400 nodes per frame in town** (470 hidden at gameplay time, 1,881 at the main pass; Cloud Forest +480).
- **Armed humanoid cost at this commit** (dev arena, empty vs 12 grunts): ~21 draws, ~20k triangles and ~96 scene nodes per grunt per frame; native renders 10 -> 12. That is 20 Nov's +96 draws per bandit brought down to +21, and still about four submissions of a 5.3k-triangle rig.
- **CPU shares (26 s windows).** Three.js internals 29-31% of JS time; matrix math 2.4-2.9 ms/frame; `held-object-render-order.js` 1.9-3.4 ms/frame; `zone-prop-render-batches.js` `collect` 1.0 ms/frame; **GC 0.1-0.7%** (ruled out as a steady-state cause).
- **Low FPS also slows the simulation:** `gameLoop` clamps `dt` to 40 ms, so the simulation runs at ~63% speed at the 15.9 fps device reading and ~26% at 6.5 fps.
- **Source-verified, not measured:** in r128 `info.render.frame` increments on every `render()` call while `info.autoReset` is true (never changed here), and `skeleton.update()` is gated on it, so skinned meshes rebuild bones once per native render they appear in. Count `Skeleton.prototype.update` calls per frame before acting.
- **Corrections, same day (direct measurements, headless).** A full `scene.updateMatrixWorld()` is 0.88 ms (town, 3,113 nodes) / 1.43 ms (Cloud Forest, 5,276); freezing every static-category subtree (1,825 / 2,189 nodes, `matrixAutoUpdate = false`) saves **0.11 / 0.12 ms**, so the matrix-freeze idea is not worth its hazard (the existing opt-in `staticWallMatrices` cache is the same idea). A render pass that draws nothing (unused layer, 4x4 target) costs 0.40 ms (3,040 nodes) / 0.43 ms (6,060). The "~1,400 nodes toggled per frame" reading was wrong: the census counts descendants of a hidden root as hidden and the render traversal stops at the root (~13 batch-group roots). `Skeleton.update` ran 827 times in 20 s for 10 skinned meshes in town (~4.8 per mesh per frame): small. The 2.4-2.9 ms of matrix self time in the CPU profile mostly comes from callers other than the scene walk.
- **Per-grunt numbers above divide by 12 spawn clicks, but not every click leaves a living grunt** (5 of 6, 10 of 12 in one run). Counting `bandit_avatar_group` roots: ~18.5 draws, ~15k triangles, ~103 nodes per living grunt; draws and triangles with grunts swing ~2x between runs, the empty arena (10 renders / 89 draws / 175 nodes) and node counts do not.
- **What each quality knob buys** (arena + 12 grunts, one captured frame each; single frames are noisy, 264-458 draws across runs): baseline 13 renders / 264 draws; generated outlines off (`__hobunjiFurnitureDebug.setOutlines(false)`) **6 / 179**; `setGeneratedOutlineMode('none')` 11 / 275 (the mask pass goes, little else); player X-ray off 9 / 290; animal X-ray off 11 / 405 (no animals in the arena, so noise); all X-ray off 9 / 269; outlines and all X-ray off **2 / 156**. The governor's order follows this.
- **Shipped:** `render-quality-governor.js` (frame-time driven tiers, default on), `scripts/test-render-pass-budget-browser.js` (median-of-7 captures; the empty arena is deterministic at 10 renders / 89 draws / 99.7k triangles / 175 nodes, draws with grunts swing ~2x between runs), `GameFeel.setMaxFrameDtMs` (default unchanged). **Not measured on a device:** the governor's effect on frame rate.
- **Measurement notes.** `performance.getEntriesByType('resource')` stops at 250 entries, so a script count taken from it is wrong (index.html has 469 `<script>` tags). `WorldRenderPipeline.sceneMatrixCensus()` plus `captureFrame()`/`lastCapture()` give nodes, renders, draws and triangles per pass without any harness code.

## 25 Nov 2026: CPU profile of a 12-bandit arena (headless); `normalizeKey` memoized

Headless, dev arena, 12 grunt bandits, PerfProfiler buckets over ~1,590 frames plus a 120 s CDP CPU profile (500 us sampling). SwiftShader inflates GL time; the JS split carries over, the absolute frame time does not.

- **Where the time is.** 78-79% of sampled time is native `(program)` (software GL). Per-frame buckets: `render: main scene` 9.6 ms, `held-overlay` passes ~10 ms combined (base render 6.1, replay 2.7, depth rebuild 1.0), **`hostiles` 4.6 ms (~0.4 ms per bandit)**, `mesh+visual updates` 1.8, `npc walkers` 1.0. `updateHostiles` itself is only 0.14% self time; its cost is spread over many callees, with no single hot function.
- **Fixed:** `normalizeKey` (five chained regex replaces, identical copies in `png-plane-avatar.js` and `hand-tool-grips.js`) ran every frame per character on a few repeated strings: ~520 ms of a 120 s profile, now ~50 ms (bounded memo; ~25x cheaper per call in isolation, outputs identical for strings/null/numbers).
- **Not a bug:** `drawImage` 694 ms from `drawVariantCanvas` <- `refreshSinglePlaneAvatarModel` <- `world-portrait-life.js` is the intended breathing/blinking portrait refresh (already avoids reallocating backing stores). Skipping it when the composed frame is unchanged is the next idea; not attempted.
- **GL-side:** `texImage2D` under the main render (325 ms) is texture upload during the scene pass; `At`/`ctxAt` under `render-hooks.js` is the three.js render call itself.
- **Next candidate (unmeasured):** the held-overlay passes cost about as much as the main scene render for 12 armed humanoids; see item 4 under "Real but not fixed".

## 25 Nov 2026: bandit sight-check broad phase measured, not kept

- **Idea:** `computeBanditLos` builds/looks up a hitbox for every other hostile on each sight check (O(n²) for a camp), so skip hostiles more than ~4 tiles from the sight segment.
- **Measured (headless, dev arena, 9-10 grunt bandits, 20 forced `hasLineOfSight(h, player, true)` passes, `window.__rangedDebug.hitboxWork`):** baseline 180 checks, 0.022 ms/check, 2160 hitbox reuses (12/check); with broad phase 200 checks, 0.081 ms/check (single-run noise, 16 ms total), 2299 reuses (11.5/check). The arena's bandits stand within 4 tiles of every sight line, so nothing was rejected, and hitboxes are already cached per frame, so a sight check costs ~0.02 ms here. **No benefit shown; reverted.** A spread-out camp could still gain; re-measure with a real camp before retrying.
- **Measurement trap:** an in-page `requestAnimationFrame` loop over 20 s never finishes with ~10 bandits in software WebGL (a frame takes tens of seconds); time the function directly inside one `page.evaluate`. `hostileObjects` is a `Set`; the hitbox counters are on `window.__rangedDebug`, not `RangedWeapons`.
- **Kept (correctness, not a speed claim):** bandit sleep/wake and Porakaneki ecology/aggro radii use the nearest player, so a guest's camp stays awake on the host (`scripts/test-simulation-lod-multiplayer.js`).

## 23 Nov 2026: prioritized animal colors and patterns for owned pets

**Observed bottleneck in code:** \`CreatureGeneticsRender.composeFrame\` processed every native-resolution
genotype appearance in strict first-in-first-out order, including wilderness spawns, farm
livestock, mounts, ordinary companions and shoulder pets. A burst of wild requests could
delay the player's own animal, making its fully authored base colors, inherited patterns,
Color Pools surface motifs and eye overlays appear late. The existing wild and farm
texture caches already deduplicate requests; they were not the cause of the ordering.

The same canonical compositor now schedules by role: **player-owned active pets / mounts /
shoulder pets**, then **farm livestock**, then **wilderness and regular previews**.
Only one native-resolution composition runs at once, retaining the existing memory cap;
all patterns and eyes remain atomic (a missing required layer rejects and retries).
Priority is FIFO within each class, with one lower-priority frame allowed after four
consecutive pet frames so wilderness is not starved. The game texture owner can promote
an existing in-flight wildlife request to pet priority instead of composing twice.
Small shoulder heads and split shoulder frames explicitly request pet priority.
For owned pets, the compositor also starts only the *selected* idle/run frame's
required base/pattern/eye artwork and masks while queued CPU work is still finishing.
Ordinary global three-frame prewarming remains opt-in for developer tools.

In-game mobile texture diagnostics through \`CreatureGeneticsRender.memorySnapshot()\`
expose \`queuedPets\`, \`queuedFarm\`, \`composePending\`, \`composeActive\`,
\`composePetStarts\`, \`composePromotions\` and \`petSpritePrefetches\`.
\`scripts/test-animal-appearance-priority.js\` executes the production queue to
assert pet/farm/wild ordering, fairness, promotion, per-pet prefetch and failure recovery.

**Limits:** This removes avoidable *waiting behind other animals* and overlaps pet
network loads with other composition work; a single expensive recolor/pattern pass
still costs its original CPU time. Actual mobile seconds saved and FPS impact have
not yet been benchmarked in an on-device run.


## 23 Nov 2026: Skeeri source-art prewarm and appearance review

Entering a generated ruin now starts `SkeeriRuins.prewarm()` on the normal transition
without awaiting it. The first call downloads the three shared source sprites and rig
JSON, extracts the base coat, darker mint pattern, off-hue details, and independently
colored purple eye once. Later birds reuse the preparation while their individual
body, marking and glowing-eye material colors remain separate. Repeated entry calls
share the same promise and do not allocate another set of source masks.

The eye selector now matches the **scaled #7F00FF marker family**, not arbitrary
purple pixels. It preserves the value of shaded purple pixels; mint body pixels and
dark-green markings remain distinct. The real-art PNG regression checks that every
original opaque pixel belongs to exactly one source partition (the runtime glow is
allowed to blur beyond that partition). Large source passes yield through the
existing `PixelWorkYield` authority between flying/perched/wing masks rather than
running every pose back-to-back during ruin entry. No new recurring frame work.

Mobile Wildlife diagnostics display prewarm-ready state, request/failure counts,
marked eye pixels and fur-marking pixels. Reviewed the priority compositor as well:
optional pet-prefetch errors now fail open to full composition, without permanently
stranding a pet on plain artwork. Standalone tests verify role ordering, fairness,
in-flight promotion, failed downloads, failed composite rejection and queue cleanup.
Legacy cutscene and shoulder animation fixtures were updated to inject the new
priority bookkeeping and owner dependency; the latter now checks that another
player's animal is *not* prioritized.

**Measured here:** functional regressions and synthetic scheduler/appearance
fixtures. **Not measured on device:** wall-clock speedup, GPU material upload
latency per individual Skeeri, or whether the first entry still causes visible
hitches on low-end phones. The prewarm caches *source masks*, not GPU textures for
every possible individual palette. Keep those distinctions when profiling.

## 23 Nov 2026: fog and sky lighting work

Fog reads the skydome's lunar sampler directly, avoiding a full diagnostic
snapshot for each lighting sample. The skydome reuses its time-of-day lighting
table and skips overcast easing once the current value reaches its target.
Device frame times have yet to be measured.

## 23 Nov 2026: Cloud Forest dense wall merged across chunks; wilderness leads measured

A per-render-call draw census of a Southern Cloud Forest frame (headless, fresh world, 480×320,
nothing held) found the dense shadewood wall (`border-terrain.js`, `AuthoredCloudForestDenseChunk_*`)
was 72 of the main pass's 166 draws: ~6 drawn chunks × 12 InstancedMeshes. 36 of those belong to
chunks fading at the corridor edge (transparent per-chunk material clones); the other 36 share
their part materials across chunks.

New render scope `dense-forest-wall-batches` (`js/dense-forest-wall-batches.js`, order 270) draws
those opaque, on-camera chunk parts as one InstancedMesh per (geometry, material, layers, render
order, shadow flags). It is not the tree-instancing loss: the wall is `backgroundScenery`, so the
held/x-ray replays ignore it, and batches rebuild only when membership, a member's count or
matrices change (0 rebuilds over 40 idle frames). A first version merged every drawn chunk and
drew 8–32% more triangles whenever the wall was partly on screen (the camera cull could no
longer drop off-camera chunks); the scope now merges only parts that pass the same
instance-bounds frustum test `instanced-mesh-view-cull.js` applies, and triangles match exactly
in all nine headings tested. Draws: −24 main-pass draws when the wall faces the camera
(162 → 138), −5 to −23 in other headings. Raw renders with and without batches are
pixel-identical (every difference equals the frame-to-frame noise at the player). Not yet
measured on a device. A/B: Settings → Render optimizations → "Merge the Cloud Forest dense
tree wall", benchmark variant `denseWallBatchesOff`, `DenseForestWallBatches.setEnabled(false)`.

Measured and ruled out in the same session (Cloud Forest, same harness):
- **Freezing static matrices.** 5,397 of 5,625 scene nodes recompose their matrix every frame
  and 3,514 sit under hidden parents; only 22 moved in ~150 frames. But freezing the dense
  chunks, mesa source meshes and path-brick chunks (1,526 nodes) cut `scene.updateMatrixWorld()`
  only 1.06 → 1.00 ms: the walk, not the compose, is the cost. The CPU profile's `updateMatrix`
  share overstated it.
- **Authored furniture parts** (bonfire ring stones, crates, logs: ~50 draws in a camp view)
  are all `transparent` because `procedural-furniture.js` applies `part.textureTransparent`
  (true on these parts) even with opacity 1 and opaque textures, and every part builds its own
  material. That keeps them out of `zone-prop-render-batches`. Making them opaque alone saves no
  draws; sharing materials would break the per-part mutations in furniture-puzzle-runtime
  (emission), the liquid surfaces and the ruin embers. Lead, not done.
- **Replay cull walks** (`collectReplayCulled`, held + shell): 1.9 ms a frame here, mostly the
  scene walk itself; the two walks use different scissor frusta, so only the per-object
  classification (~0.5 ms) could be shared. Lead, not done.
- **Rain planes** (15–17 draws everywhere it rains) are overlapping transparent sheets with
  per-sheet UV transforms: not mergeable.
- Remaining wall cost: the fading chunks' 36 draws (per-chunk transparent clones).

## 22 Nov 2026: town houses and NPC farm plots drawn as merged batches

A main-pass draw census in town (headless, fresh world outside the temple) found the largest
draw source was nameless: `Group > Mesh`, 111–549 draws per main pass depending on the camera
heading. Those are authored house faces (`HousePieceGen.buildGroupFromPiece`): every wall,
roof, porch and tunnel quad is its own 6-vertex mesh with its own geometry, ~1,070 across
town's house groups, sharing only 3–5 materials per house. Looking at the NPC farm plots
(`npc-farm-plots.js`), their per-tile soil, trench and water meshes were 339 of 517 draws.

`FarmTileRenderBatches` (render scope `farm-tile-batches`) now also merges, outside wilderness
zones, the children tagged `hobunjiStaticBatchable` of scene-level groups tagged
`hobunjiStaticBatchGroup`, per 8×8 cell and render state. House faces and plot soil, trench
and water tiles carry the tags (water is transparent, so it also sets
`hobunjiStaticBatchFlat`: tiles that never overlap can share one draw). These batches are
render proxies only, with no terrain tags, so the held/x-ray classifiers see what they saw
for the sources. Each batch sits at its members' centroid for Three's sort. A group's member
list is cached while its children, their materials and geometries, and the group's own
transform are unchanged; a full rescan, including the geometry/matrix signature, runs at
least every second. Tagged batches set `geometryAutoLODExclude`: opt-in AutoLOD never touched
the 2-triangle sources (below its 96-triangle floor) and must not decimate their merge. Signatures now include attribute
identity, so a replaced attribute at version 0 counts as a change.

Measured headless (480×320, same save, batches on vs off in the same session): main-pass
draws −151 at the spawn view, −56 to −669 across four headings (1,182 → 513 facing the houses),
−289 facing the plots (531 → 242). 1,331 sources become 41 batches. Raw same-task renders,
tiles vs batches: 0–1 px differ in house views; 25–32 px of 129,600 (maxd ~30) seam speckles on
the plots, from vertex rounding where adjacent tiles meet. One view showed ~770 px, all in
the player's portrait: the first raw render after a game frame differs there from every
later one (tiles vs tiles too), and with the player hidden tiles vs batches is 0 px.
Measurement trap for raw-render parity checks: discard the first render after a frame. Whole
profile at the spawn view (30 s, A/B on the same save): 219 → 186 ms a frame in software GL,
world render JS 19.4 → 15.3 ms a frame, with the scope's own cost 0.2 → 0.7 ms (the 1 s full
rescans run every ~5th frame at this frame rate, so the rescan share is smaller on a device). Not yet measured on a device; the
draw counts are what should carry over to a draw-call-bound GPU like the GTX 1060. A/B:
Settings → Render optimizations → "Merge farm ground tiles" (also covers these groups),
`FarmTileRenderBatches.setEnabled(false)`. `snapshot()` reports `groupFullScans` /
`groupCachedScans`.

Not done: the remaining plot draws are crops (per-crop materials, and crops sway through
frame hooks, so they stay unbatched). The first house builder (`_buildFaceMeshes`) emits
faces without UVs and is not tagged.

## 22 Nov 2026: incremental NPC combat resource rings

When a fighter's rounded Stamina value changes, the previous ring updater
disposed and rebuilt **all** active Health/Stamina/Footing arc meshes and
both target-lock halo meshes, even though only Stamina changed. The existing
whole-point HUD key still limits update frequency; inside an actual update,
each resource now has its own status-aware signature and reuses its existing
mesh tree whenever unchanged. The Health signature additionally includes
Wounded/Infected Stamina because those create orange Health-risk dashes.
Target halo meshes survive every resource change, and rebuild only on
target selection or ring radius changes. A second-pass review added effective
maximum capacity to each arc's signature: changed trinket/gear stat modifiers
no longer leave an old cap marker when another resource triggers refresh.
Active Black Stamina is now rounded to the same whole-point step as other
HUD resources, avoiding a new arc every fractional-regeneration frame.
Full homeostasis and despawn still
dispose the geometry. No new rendering pass or idle per-frame scene walk.

`ResourceRings.debugSnapshot()` exposes `resourceArcRebuilds`,
`resourceArcReuses` and `targetHaloRebuilds` for profiling; the mobile Pixel Probe also shows these counts. The existing
source-executed `test-resource-rings.js` now checks reuse, disposal,
cross-resource affliction invalidation, target changes and radius changes.
Visible resource rings also sample equipment/perk-driven effective capacity at a
bounded 500-ms interval to catch a modifier changing without a Health/Stamina
event. The scan is skipped for hidden, fully homeostatic fighters and never
runs every frame. Newly created fighters are staggered over ten
capacity-check slots (all checked within 500 ms), preventing large
simultaneous spawns from aligning their future polls. Mobile Pixel Probe now includes `capacityChecks` and
`capacityInvalidations` to verify the budget on device. Device FPS and
actual allocation reductions remain to be measured.

## 22 Nov 2026: overlapping dens and a barbarian camp at night

Ground detours and cliff-entry searches reuse collision results within one A*
search. Diagonal probes used to repeat the full terrain, building, locale and
den checks for the same tile. The blocked 32×32 fixture makes 545 collision calls,
down from 3,861, and reachable fixtures produce identical waypoints.

In wilderness zones, an unchanged failed ground detour retries after 1.2
seconds, then 2.4 and 4.8 seconds. A new start tile, goal tile, area, or
successful direct step bypasses the old failure. A newly available side route
can wait for the next retry if the direct step stays blocked. A 24-actor blocked
fixture performs 72 searches over 4.8 seconds, down from 216. Indoor detours
keep their prior retry cadence because walkability can change at the same map
tile when an actor changes floors. The in-game Performance Profiler reports ground and
cliff search counts and peak times. These measurements cover routing work.
The reported nighttime scene still needs an on-device frame capture to compare
simulation and rendering costs.

## 21 Nov 2026: battle and sky traces, ground replay and AutoLOD bookkeeping

The same spot measured a 209 ms median frame interval facing the battle and
65 ms facing the sky in Chrome traces, after removing the profiler startup
stall. Sampled held-object/x-ray work dropped from roughly 26 to 8 ms per
game-frame callback. Geometry AutoLOD stayed near 2 ms. The battle capture
also included substantially more browser style recalculation, so the frame
intervals cannot isolate the camera change.

The held and shell passes now reuse their per-scene ground material aggregate
when the visible inputs match. They check material slots and normal
availability on each use and retain the live compile callback checks.
AutoLOD uses the shared render hook, validates each eligible shared geometry
once per draw, and skips excluded layers and auxiliary scenes in the world
frame. Version changes and attribute replacements still invalidate a variant
before the next eligible draw. The Performance Profiler shows ground cache
hits and builds alongside AutoLOD source checks and swaps. These counters
verify work reuse. Fresh device traces are needed to measure the FPS effect.

## 21 Nov 2026: static portrait poses for NPCs and animals

The game can draw an unskinned quad for a flat neutral portrait or cache the
existing deformed geometry for a fixed hunch or weapon stance. The bandit's
live Light, Heavy, and ranged pose data supply the matching face-forward
counter-turn. Real glances, nods, and active weapon animations use the live skin.
Native color and PNG depth draws share the same presentation. Stable caches
are bounded per portrait and first-use bakes are limited per world frame.
The Performance Profiler reports flat and baked counts and avoided triangles.
The Render optimizations toggle allows an in-place A/B comparison. A Chromium
software-WebGL fixture with seven scene draws per frame showed lower median
render time with frozen portraits in all four warm A/B blocks. This fixture
does not predict battle-save FPS. A separate WebGL check changed the head,
spine, UV and material between passes of one world frame and verified that
the current geometry and program followed those changes.

## 21 Nov 2026: pants added to existing feet x-ray replay (PR #2049)

Pants join the existing selectively ground-exempt feet replay, not a new pass.
Their GPU-leg animation disables Three.js's ordinary frustum culling, which initially
also made the actor-tile x-ray grouper treat them as unbounded: separated regions
could not take the screen-space batching path when pants were present.
The grouper now recognizes *only* tagged authored pants with finite positive
deformation padding, unmodified draw hooks, and non-ShaderMaterial geometry,
using the same padded projected bounds as the existing replay scissor.
Only its actively GPU-skinned mode may use that shortcut: ghost/lit/CPU
fallbacks move actual CPU vertices, so their bounding boxes become stale and
are invalidated on each changed pose for lazy exact scissor recomputation.
Other deformed/unsafe meshes remain conservative independent groups.
GPU rest vertices do not prove the live cuff's minimum Y, so pants also do
not trigger the floor-height-only early skip; the scissor/group checks still run.

This does not add per-frame skinning, new render passes, or road geometry. One
extra eligible pants mesh still participates in the feet replay and adds some
marginal draw work. Source-executed bounds tests prove the isolated 24-region
batching fixture (24 separate regions -> 3 non-overlapping groups), **not**
on-device frame times. Compare `WorldRenderPipeline.captureFrame()` and
`HeldObjectRenderOrder.snapshot()` on the same save before/after PR #2049,
especially `elevationReplayGroups`, `scissoredReplays`, `fullscreenReplays`,
`lastReplayScissorCoverage`, and `pantsXrayRegistrations`.


## 21 Nov 2026: x-ray depth snapshot kept alive on more GPUs

In the user's town trace, not one sample landed in any function that only runs while the x-ray
depth snapshot works (`ScissorDepthSnapshot` save/restore, `hideBeyondViewDepth`,
`replayFarViewDepth`, the floor punch), and the shell x-ray's final depth restore took its fallback
branch (clear depth, redraw the whole scene colourless: 188 ms, ~2.8 ms a frame). So on the user's
machine the snapshot was off, which sends every held and shell x-ray replay back to full-scene depth
redraws and drops their behind-the-gear culling. The snapshot disabled itself for good on the first
GL error after its first blit, and that check had two weaknesses: `getError()` also returns errors
queued by any earlier, unrelated WebGL call, and implementations that reject depth blits of a
sub-rectangle (believed to include ANGLE's Direct3D backends; the user's GTX 1060 runs on ANGLE
D3D11) failed the partial blit it always starts with. Now stale errors are cleared before each
checked blit, the first whole and the first partial blit are checked separately, and a rejected
partial blit switches that renderer to whole-buffer copies (equivalent: replays only write depth
inside their scissor) instead of disabling snapshots.

Headless, user's Cloud Forest save, with partial depth blits rejected by a wrapper: snapshots stay on
in whole-buffer mode, frames are pixel-identical to partial copies, 810 draws a frame against 1,368
with the snapshot disabled (the previous outcome). The Performance Profiler overlay now has an
"X-ray depth snapshot" line (near replay on/off, saves, restores, partial or whole-buffer copies,
redraw fallbacks, disabled reason) so this can be confirmed on a device. It cannot tell whether the
user had simply switched off Settings → Render optimizations → "Keep depth behind held items", which
has the same effect.

## 20 Nov 2026: user's town trace; lean dual-wield weapon sync

A Chrome DevTools trace from the user's desktop build (town, DevTools recording + the in-game
Performance Profiler on): ~12 fps, ~72 ms of script per frame (median), main thread saturated.
Before the recording, `CpuProfiler::StartProfiling` blocked the main thread for 1.9 s: that is
DevTools' "Profiling overhead" (it indexes every loaded script), a one-off of the recording, not
the game. Correcting a first reading of the profile: minified three.js `At` is `projectObject`
(render-list building), not a matrix update, and recursive functions must be counted once per
sample. The held/x-ray replays already reuse the base pass's matrices (`scene.autoUpdate` off: 1-3
matrix visits per replay render vs 8,092 for the base pass in the user's save).

Real per-frame costs in that trace (profiled, so inflated): render passes ~32 ms; the held replay
~12.6 ms and shell x-ray ~10.5 ms (draw submission, not visibility bookkeeping: the
`restoreVisibility` frames above the shell depth draws are inlining); the dual-wield weapon sync
~6.3 ms; the action bar's processing-wheel eligibility checks ~5.3 ms (`refreshActionBar` →
`butterChurnWheelEligible`, `inventoryHeldWheelEligibility`, `isWheelEligible`);
`checkTransitionSpots` ~5 ms; the replay cull scene walk ~4.3 ms; NPC walkers / pathfinding
collision checks a few ms more.

**Lean dual-wield sync (fixed).** Every `HobunjiDualWieldWeaponVisuals.syncNow` (per hand, per rig
sync, plus the scheduler sync and the render-time sentinel) recomputed the weapon copies' matrices
three times: the holder bake descended into both copy roots with their previous pose, the roots
were re-posed and updated again, and each hand's socket updated its copy once more. Armed NPCs hold
an invisible offhand copy at idle, so in town every armed NPC paid this. Now the holder bake skips
the copy roots, a hand reads its copy straight from the root update, and both hands of one rig solve
share one sync (`procedural-hand-frame-driver.js` passes the same solve object). Headless, user's
Cloud Forest save (6 dual-wield states, 32 rigs): dual-wield matrix work per rig sync 544 → 113
visits (whole rig sync 2,144 → 1,713); frames are pixel-identical with lean sync on and off.
A/B: Settings → Render optimizations → "Lean dual-wield weapon sync", benchmark variant
`dualWieldFullSync`, `HobunjiDualWieldWeaponVisuals.setLeanSyncEnabled(false)`.

**Item wheel list reused across frames (fixed).** `checkTransitionSpots` and the action bar were one
cost: `checkTransitionSpots` calls `refreshActionBar()` every frame, and two thirds of that was
rebuilding the item wheel's list (`getInventoryStackItems`), which runs `ItemProcessing.isWheelEligible`
(processing outputs for every method, the churn check, a catalog scan) over every owned item: 2.9 ms a
build for the user's 157 wheel items. Its cache was valid for one frame only, although every read
already checks every input that can change the list (owned keys, their definitions, the catalog, the
manually held item, the eligibility provider). The list and its cache moved to
`js/inventory-wheel-list.js` (extracted from game.js; `getInventoryStackItems()` delegates) and a valid
list is now reused across frames, rebuilt at least every 500 ms for what the checks cannot see
(late-loaded recipe/alchemy data, a definition edited in place). At the user's ~12 fps that is one
build every ~6 frames (~2.4 ms a frame saved); at 60 fps ~97% of builds. The rest of
`refreshActionBar` (~1.7 ms in the trace: action buttons, aimed object, editor button visibility,
prayer prompt) is unchanged. A/B: Settings → Render optimizations → "Reuse the item wheel list across
frames", benchmark variant `wheelListEveryFrame`.

**Den collision looked up once per task, i.e. per game-loop tick (fixed).** The trace was in a wilderness zone with animal dens.
Creature pathfinding asks `GridTileAccessors.isAnimalDenCollisionTile` for every tile it expands, and
each call walked every den through `ZoneDenTotemFeatures.denEntranceCollisionState`, which resolves the
den's entrance locale (local editor overrides included) before its own cache check: 137 ms in the trace,
~2 ms a frame. `grid-tile-accessors.js` now memoises each den's state for the current task: dropped when
the task ends (edits arrive in their own task), whenever the den module recomputes any state (new
`denCollisionGeneration()` counter), and per den when its position, size, template or mouth changes.
Headless, user's Cloud Forest save: 323 → 15 lookups a second (98% of 42k lookups served from the memo).
A/B: Settings → Render optimizations → "Reuse den collision within a game-loop tick", benchmark variant
`denCollisionEveryTile`.

## 20 Nov 2026: review of this branch's render changes

A full review of the combat-perf branch found, and this entry fixes:
- **Particles drawn once could be clipped.** Hidden from the unclipped base pass, a gear particle
  draws only inside its group's replay scissor, which grew only for enchantment aura padding. A
  torch or flail flame rising past its weapon's box would be cut off. Gear particles now join their
  group's scissor and near-replay far depth (`needsParticleBounds`); enchantment motes stay
  covered by their plane's aura padding, which is measured over exactly those motes.
- **The held dungeon-fire plume drew under its weapon.** Off the held-overlay layer it drew only in
  the base pass, and the weapon's overlay redraw covered its base. It is back on the overlay layer
  with its scissor padding, linked to the weapon plane (`linkGearParticle`) so it draws once, right
  after the weapon. A flying projectile's plume stays world-only.
- **NPC weapon particles showed through grass.** With other characters' weapons in the base pass,
  their particles still carried the overlay layer and redrew in every x-ray overlay. They now leave
  the overlays with their weapon.
- **Particles could stay hidden after an exception** between the base render and the replay; one
  `try`/`finally` now spans the whole section.
- Weapon-budget diagnostics were counted twice a frame (base and shell passes); the budget's
  containers are reused. The tree instancer's cache token is bumped (main had the first version
  under the same token). The held-item x-ray exception for other characters is recorded in the
  `CharacterVisuals` coverage table.

Headless, user's save: the enchanted weapon renders identical frames with drawn-once particles on
and off; no replay fell back to full screen; six bandits still 2,293 → 1,881 draws and 21 → 18
renders, and the Settings toggle restores the old frame exactly.

## 20 Nov 2026: NPC and enemy weapons in the base pass by default

The device benchmark measured `npcWeaponsBasePass` about 11 ms a frame faster on a GTX 1060 while
watching a camp from afar, so it is now the default: `HeldObjectRenderOrder` resolves scene-sibling
weapons to their bearer (owner link on) and gives other characters' weapons an x-ray budget of 0, so
they draw in the base pass with their bearer instead of in an extra held-replay group. The player's
and short species' gear keep x-ray. The look changes slightly: those weapons are fogged by the Cloud
Forest mist like their bearer and layer by plain depth against grass. Headless, user's Cloud Forest
save, 6 bandits: 2,016 → 1,836 draws and 21 → 18 scene renders a frame; 16k of 518k px differ, all on
the bandits' weapons. Settings → Render optimizations → "NPC and enemy weapons in the base pass" off
restores the old look exactly (owner link off, budget Infinity; switching back on reproduces the
default frame pixel for pixel). Benchmark variant `npcWeaponsXray` measures the old look.

## 20 Nov 2026: ore-rock stones merged per cell

The device's top draw source was removable ore rocks: one stone mesh per rock, drawn as two
draws (the ridge isolation's `[m, m]` top/side material pair) in the base pass and again in
replays (218 + 212 on the GTX 1060). Ore rock groups now carry the owner tag
`userData.facetedOreRock`, and `zone-prop-render-batches.js` merges still stones per 8×8 cell.
Three things had blocked it: the repeated-material array (now drawn as its one material when
the groups cover the whole geometry), the held x-ray elevation compile hook on the rock
material (it now declares itself world-bake safe when what it wraps is), and cell keys taken
from the mesh origin (rock vertices are world-space, so every rock sat at 0,0; cells now use
the world geometry centre). A merged batch was also being re-unwrapped by the natural-surface
add-time inspection (ridge split + stretch remap of the copy), so batches are now flagged
`hobunjiRenderProxy` before they are added and those inspectors skip them.

Headless, user's Cloud Forest save: stone draws 120 → 11 a frame (whole frame 1,513 → 1,368).
Next to a 16-rock cluster: 88 → 20, of which 8 are floor-punch refill draws (a cell batch's bounds
reach the punched patch where a single stone's did not); whole frame 1,258 → 1,186. Batching on
and off render pixel-identical frames, and mining a visible rock removes the same 1,423 px in
both modes. Grass rims (60-74 draws) are unchanged: each has its own jigsaw material clone and
the furniture-ID `onBeforeRender` hook. A/B: `ZonePropRenderBatches.setEnabled(false)`,
benchmark variant `propBatchesOff` (all props, not only rocks).

## 20 Nov 2026: device report while watching a camp from afar; gear particles drawn once

**Device** (GTX 1060, Cloud Forest, 3 enemies + 3 corpses in view, not fighting). The default
window times every pass with GPU queries, so it reads slower than any variant; neutral variants
(painterlyOff, cloudsOff, fadedTreesDrawn, halfResolution) put the real baseline at ~102-106 ms.
Against that: `skinnedScissorOff` +15 ms (the skinned scissor fix holds up), `npcWeaponsBasePass`
−11 ms (render CPU −9: unowned hostile weapons cost an extra replay group even at a distance),
`treeInstancingOff` −6 ms and −350k triangles (tree instancing is a net loss on the device: its
corridor-wide batches defeat frustum and replay culling, and the per-frame regroup costs CPU),
`fadedTreesDrawn` ±0, `mistOff` −6, `outlinesOff` −23. Top draws: ore rocks
(`faceted_ore_rock` 218 + grass rims 106 in main, 212 more in replays: each removable ore rock
has always been its own stone + grass mesh pair) and the player's enchanted flail motes (76 in
main, 152 in replays).

**Gear particles drawn once.** Motes and weapon-layer fire sit on the world layer and the
held-overlay layer so the overlay draws them after the gear it repaints. They therefore drew in
the base pass (where the gear is suppressed: the overlay then paints the gear over them) and in
every replay group's overlay. `HeldObjectRenderOrder` now hides them for the base pass and the
whole replay and shows each only in the overlay render of the group holding its gear (nearest
held ancestor; gear the replay culls keeps the old behaviour). Headless: one render draws all 77
motes once a frame (was base + every group: 154 here, 228 on the device); 363 px differ where
the base-pass copy used to double a translucent mote. (Corrected after review, see the entry
above: the held dungeon-fire plume briefly left the held-overlay layer, which let the redrawn
weapon cover its base; it is now drawn once after its weapon like the motes.) A/B:
`setGearParticlesOnceEnabled(false)`, benchmark variant `gearParticlesEveryPass`.

## 20 Nov 2026: why combat and crowds still cost frames (investigation)

Headless, user's Cloud Forest save, enemies spawned around the player and kept fighting
(`scratchpad combat-probe.js`: CPU profile + per-pass draws per scenario; render-list diffs before
and after spawning one enemy). SwiftShader inflates wall-clock time; draws, render calls, JS time
and shader program builds are what carry over to a device.

| Scenario | Draws | Scene renders | JS / frame |
|---|---|---|---|
| no enemies | 1,527 | 17 | 95 ms |
| 8 drenkirra fighting | 1,766 (+30 each) | 20 | 98 ms |
| 6 bandits fighting | 2,101 (+96 each) | 21 | 140 ms |

- **Armed humanoids, not crowds, are the multiplier.** One unarmed drenkirra: +25 draws, no extra
  renders. One bandit: +370 draws, 350 of them inside the held replay, and +3 scene renders. Its
  weapon is a scene-sibling `banditToolHolder`; `actorRootForXrayMesh` only walked parents, so the
  weapon had no owner, took the fail-safe path and opened an extra "ordinary" held-replay group:
  a depth supplement and colour overlay that redraw every grass cutout, depthless ground chunk and
  held VFX (the player's enchantment motes) inside the group's rectangle. With 6 bandits the held
  replay's JS went 12.5 → 25.5 ms a frame. The weapon names its bearer in
  `userData.hobunjiHeldPortraitOwner` (the portrait mask already follows it); resolving through it
  under the existing "weapons x-ray for everyone" rule is far worse (6 bandits: 2,216 → 5,875 draws,
  21 → 30 renders). With a non-player weapon budget of 0 they draw in the base pass instead: 1,959
  draws, 17 renders (−257, −4 vs today), but the weapons then look different (fogged by the Cloud
  Forest mist, layered differently against grass and their portrait; 3.4-6k px in a 960x540
  frame). Both switches ship off; benchmark variant `npcWeaponsBasePass` measures it on a device.
- **A shader program rebuilt on every hit.** Every popup (damage numbers, labels, prompts) created
  and disposed its own MeshBasicMaterial; disposing the last live one let three.js delete the
  shared program, so the next popup compiled and linked it again: 35 rebuilds of one program in a
  240-frame fight, 0 while idle (shader compiles are slow on ANGLE/D3D11, so this is hitching
  rather than average frame time). `world-popup-text.js` now pools those materials (only the map
  and opacity change): 35 → 12 rebuilds; the rest come from ranged projectiles
  (`ranged-weapons.js` `disposeProjectile`), lunge trail stamps (`game.js`
  `updateLungeTrailStamps`) and emoji icon effects, which create and dispose materials the same way.
- **CPU.** `updateHostiles` +7 ms for 6 bandits (line-of-sight raycasts through
  `computeBanditLos` ~0.3 ms per enemy), `updateCreatureMesh` +3 ms, `scanScene` +3 ms. A new animal
  pays a one-off pattern recolour (`creature-genetics-render.js`) when it spawns.
- **Resource rings** rebuild every ring mesh, geometry and material on each whole-point
  Health/Stamina change: thousands of disposals a minute in a fight (inflated here by the harness
  healing the player every frame), under ~1.3 ms a frame of CPU; GC and buffer churn more than time.
- **Structural.** The frame already makes 17 scene renders with no enemies, each walking the whole
  scene graph; anything that adds a render (a held-replay group, the world-text overlay pass while
  popups exist) adds a full traversal.

## 20 Nov 2026: invisible wilderness trees still drawn (the "WildernessChunk" draws)

The device report's biggest draw label, `WildernessChunk_map_southern_cloud_forest_#_#` (589 draws
in one main pass), is the Cloud Forest's procedural shadewood trees: one group per tree tile, 3-4
meshes each (trunk, vines, leaf cards, sometimes a climb branch). In the user's save 140 were in the
vegetation corridor, but only 37 were opaque: 103 were fading at the corridor's forward/side edge and
**73 of those had settled at opacity 0** — drawn every pass (and again in the held replay) while
contributing no colour. Their depth writes still left a faint ghost trunk in the mist with the
edge-ink composite outlining it, popping as the corridor hysteresis moved.

`ZoneVegetationCull` now leaves such a tree undrawn until its fade target rises (the fade then
restarts from 0, so it reappears smoothly); the corridor hysteresis still counts it as in view.
Headless, user's save, 1175x545: 1,833-1,845 → 1,614-1,625 draws a frame (−219/−220), chunk
draws in the main pass 449 → 335; frames otherwise identical, ~6k pixels (≈1%) differ — only the
ghost trunks in the far mist. A full camera turn in 45° steps hid 66-89 trees per heading and
left none hidden once it stopped being faded out. A/B: `ZoneVegetationCull.setHideFadedOut(false)`,
benchmark variant `fadedTreesDrawn`. Not yet measured on a device.

What remains per tree is real: ~60 visible trees x 3-4 meshes; the opaque ones are now instanced
(next entry).

## 20 Nov 2026: tree instancing measured on the device: a net loss, now off by default

GTX 1060, Cloud Forest: `treeInstancingOff` beat the neutral variants by ~6 ms a frame and drew
350k fewer triangles; `fadedTreesDrawn` was within noise. The instanced batches span the whole
vegetation corridor, so Three cannot frustum-cull the trees outside the view and the held/x-ray
replay cull cannot drop them outside a replay's scissor (32 tree-batch draws showed up in the
x-ray shell replays alone), and the per-frame regroup costs CPU. `WildernessTreeInstancer` is
now off by default under a new opt-in key (benchmark windows had persisted the old key as on);
chunk-local batches with tight bounds are the version to try next (`treeInstancingOn`).

**24 Nov follow-up — spatial instancing experiment:** the optional tree scope now groups
by 8×8 world cells as well as variant/render state. Existing instance bounds give each
cell a separate camera/replay cull decision. Weakly cached grouping keys eliminate repeated
string construction for unchanged parts; inactive buffers release source references,
expire after 30 render frames, and are capped at 64. Negative transforms and child-bearing
source meshes stay unbatched. Pixel Probe exposes cells, grouping-key hits, uploads and
retired buffers. Real Three.js fixtures exercise actual view culling and source restoration.
Still off by default until a device A/B proves it faster; no new FPS claim.
Audit: all five initial CI workflows passed. Refresh drawn tree world transforms before the first render after streaming; fail open for custom shader/uncullable/group-order members; guard duplicate discoveries and restore originals on partial setup failure. Rebased after the popup optimization merge, retaining both log entries.

## 20 Nov 2026: procedural wilderness trees drawn instanced

Tree tiles are clones of a few cached FoliageGenerator variants, so every trunk/vine/leaf/climb
branch mesh shares its variant's geometry, and while opaque its natural-surface material
(NaturalSurfaceMaterials caches them; only a fading tree has its own transparent clone). The new
render scope `wilderness-tree-instancing` (`js/wilderness-tree-instancer.js`, order 250) draws the
trees the corridor cull draws, and that are not fading, as one InstancedMesh per (geometry,
material, layers, renderOrder, shadow flags) for the frame only, restoring the originals after it.
The layers key keeps the corridor's per-tree outline budget; fading trees, transparent or
multi-material parts, draw hooks and lone meshes draw themselves. Batches carry InstancedMeshBounds
tags (instanced view cull, held replay cull) and use the trees' own materials and last rendered
matrices (uploaded only when membership or a matrix changes: 0 uploads over 60 still frames).
Originals hidden for a frame are flagged `hobunjiDrawProxyHidden` so Perception Mode still masks
them.

Headless, user's save, 1175x545, four camera headings: 82-102 tree meshes in 12-16 batches,
−60 to −157 draws a frame (main −37 to −108, shell −23 to −64) on top of the previous entry. Not
bit-identical: 0.1-0.5% of pixels differ, as speckles where vines lie almost flush on bark
(instanced and per-mesh transforms round differently, flipping a z-fight); no silhouette, outline
or shape changes. A/B: `WildernessTreeInstancer.setEnabled(false)`, benchmark variant
`treeInstancingOff`. Not yet measured on a device.

## 20 Nov 2026: held replays no longer go full screen for the player's neck-rigged portrait

The device reports showed `held=skinned-mesh` with one full-screen held replay a frame (~700
extra draws). In the user's Cloud Forest save it was the player's own skinned portrait
(`..._skinned_plane_assembly`), not a wet body: `replayScissorRect` refused every SkinnedMesh,
so the held replay re-rasterised the whole world. It now bounds them per bone: r128 skins a
vertex as a weighted average (weights summing to 1) of the vertex moved by each influencing
bone, so the box of the vertices each bone moves, transformed by that bone, covers the body.
Both the uploaded and the current bone matrices are used (a skeleton not refreshed this frame
is still covered); weights below 1 add the mesh origin; weights above 1, bad bone indices,
morph targets and unknown per-draw hooks keep the full-screen fallback. The portrait's
outline-parity hook (freezes depth-only redraws to the last visible matrix) now publishes the
same two-pose `__hobunjiXrayBoundParity` contract as the hand/foot adapters, so both poses are
bounded. Headless, user's save, standing in three water spots, 960x600: held fullscreen reason
`skinned-mesh` → `none`, fullscreen replays 1 → 0 a frame, draws 2,130–2,160 → 1,966–1,977
(−164 to −183); frames with the fix on, off, and with all replay scissoring off are
pixel-identical after a warm-up frame. `scripts/test-held-skinned-scissor-bounds.js` checks
every vertex skinned the shader's way against real three r128 (CI regression-suite step).
Benchmark variant `skinnedScissorOff` measures it on a device. Not yet measured on a device.

## 20 Nov 2026: statue footprints hold ruin debris

Generator `statue` landmarks (blocking 1x1/1x2 tiles; 56 tiles in the user's Cloud Forest) had no
renderer and fell into the merged, outlined rock mound. `js/statue-ruin-debris.js` now fills them
with Debris-ifier V50 debris generated in a hidden iframe (`?devRuntime=1`, local transport): 5
seeded variants per zone, each a tiny outdoor ruin pushed through the damage pass and merged into
one unlit stone mesh (~4.2k triangles, one draw, no shell). Headless generation took ~32 s for the
pool on SwiftShader (first furniture load included); footprints fill when it resolves. If the
generator cannot start, footprints get a farm-style stone instead.

After merging main's visual-authoring contract (hard-edged meshes carry one inked PNG per detected
surface and no generated outline), each variant is now surfaced once with
`FacetedRocks.surfaceStone` (~1,400 surface islands per variant; every placement shares the
result). Before, only faces that kept the generator's box UVs showed ink and the fallen shards were
smeared. Pool generation went 27.6 s → 37.4 s headless for 5 variants (once per zone, before the
footprints fill); draws unchanged (one per footprint).

## 20 Nov 2026: ore rocks drawn like the farm rocks (visual change, small draw saving)

Wilderness and town-mine ore rocks now reuse the farm rocks' look (`js/faceted-rocks.js`): the
same `buildRockTileGeo` mound sent through the farm's `naturalizeMesh(mesh, 'rocks')` call
(unlit body-sprite tint, cliff-stretch surface islands each carrying the inked PNG, no shell
outline), tinted with the ore's rock-metal colour (grey for plain stone). They dropped their
shell-outline draw (~80 rocks in the user's Cloud Forest view). The chunk's terrain jigsaw bake
now skips them (`userData.facetedRock`); it had been replacing their islands. A brief chiselled
low-poly variant was dropped in favour of this irregular farm look at the user's request.

## 20 Nov 2026: GTX 1060 report — draw-call bound; enchanted-weapon motes in colourless replays

**Device** (Opera / Windows, GTX 1060 3GB via ANGLE D3D11, Cloud Forest, 1850×858, GPU timer
queries available): default 13.2 fps, render CPU 56.9 ms, GPU 46.2 ms; `halfResolution` GPU
46.6 ms (no change, so not fill-bound); per pass, GPU time tracks CPU time (held replays 14.7 ms
CPU / 13.1 ms GPU), meaning the GPU waits on submission. ~2,470 draws a frame: main 772, held
replays 972, x-ray shell replays 509, shell 194; 15.9 ms of JS between draws. Painterly was
4.8 ms GPU. The `?renderContext=lean` run (13.2 → 16.8 fps default) is within that run's own
variant spread (12.1–16.8 fps), so it is not conclusive. The earlier "GPU-bound" read was
wrong: it is draw-call bound.

**Reproduced** with the player's own character + world files loaded into the headless harness
(same zone, 1175×545): ~2,400 draws, matching the device. The new per-pass "top draws" lines
showed the enchanted dual-wield flail's motes (`weapon_enchantment_*`, up to 24 sprites per
blade plane, each its own draw) in the base pass, every held replay and the x-ray shell
replays. Two of the held replay's submissions and both shell depth submissions run with the
colour mask locked, and the motes write neither depth nor stencil, so those draws changed no
pixel.

**Change.** `held-object-render-order.js` hides visible descendants of held gear whose
materials write neither depth nor stencil for exactly those colourless submissions
(`hideColorOnlyHeldVfx`; A/B: `HeldObjectRenderOrder.setColorOnlyDepthSkipEnabled(false)`).

**Measured** (player save, same frames): 2,291 → 2,050 draws a frame (−241, −10.5%); held
replays 859 → 777, shell replays 437 → 281; render CPU 40.5 → 36.7 ms headless. Pixels:
0 px difference skip on vs off in 4 views (back-to-back identical renders also 0 px).

**Leads, not done:** the held depth rebuild is still ~480 draws on this save. Its scissor
covered ~36% of the screen in one frame, apparently because the motes' VFX padding grows it.
The ordinary supplement keeps alpha-cutout foliage, covers, depth-less ground and every mesh
with a custom `onBeforeRender` (most WildernessChunk terrain). The held replay also falls back
to fullscreen (`skinned-mesh`) when a skinned portrait enters the water-tint scissor. Main
pass: ~146 WildernessChunk draws and ~150 mesa pieces. The benchmark now reports fullscreen
replays per frame and the top draws per pass, so the next device report shows which matters.

## 20 Nov 2026: first on-device report (Cloud Forest) — GPU-bound; where the GPU goes

**Device report** (Opera / Windows, Cloud Forest, buffer 1850×858 @ dpr 1.575, 17 native
renders/frame, player + companion + shoulder pet, 3 rounds × 90 frames):

| Variant | fps | avg / p90 frame | render "JS" |
| --- | --- | --- | --- |
| default | 14.8 | 67.7 / 100 ms | 56.1 ms |
| frameScopeOff | 12.7 | 78.9 / 100.1 ms | 53.9 ms |
| outlinesOff | 16.1 | 62.0 / 83.3 ms | 37.8 ms |

The same view headless spends ~6 ms of CPU in the world render (156 draws), so 56 ms there is
almost certainly the CPU blocked on a GPU that is behind: the device is GPU-bound. That also
explains why outlinesOff cut "render JS" by 18 ms but frame time by only 6 ms. outlinesOff is not a
pure outline A/B either: it also removes the painterly filter and moves the world onto the
4×-MSAA canvas.

**What the frame asks of the GPU** (headless capture + readPixels-synced per pass; SwiftShader,
so absolute ms mean nothing, proportions roughly do):
- Main pass ~1.0 M triangles; `AuthoredCloudForestDenseChunk_*` (border-terrain.js dense
  shadewood wall) is 81 draws / 930 k triangles of that, ~9 chunk groups inside the corridor.
- Painterly (`js/painterly-postprocess.js`, default `medium`, full resolution): three filter
  passes (49-tap oil kernel spread ±10 px, 7-tap wash, 8-tap tone) plus a 9-tap finish in the
  composite. Pure fill cost: 34.8 ms at 480×270 → 114 ms at 960×450 (×3.3 for ×3.3 pixels);
  painterlyOff was +38% fps headless in two separate runs (6.8 → 9.4, 7.1 → 9.8 fps).
- Shell-pass x-ray replays (held-object-render-order.js depth rebuilds): ~70 k triangles,
  ~42–56 ms synced headless, flat with resolution (geometry/setup bound in SwiftShader;
  unknown on a real GPU).

**Changes.**
- `js/render-ab-benchmark.js`: variants `painterlyOff`, `halfResolution`, `nearForest` (Cloud
  Forest cull radius halved), `mistOff` / `rainOff` / `cloudsOff`; GPU time via
  `EXT_disjoint_timer_query_webgl2` where exposed, otherwise one extra readPixels-synced window
  that times every pass CPU+GPU (not used for fps); per-pass draws/triangles; painterly filter
  passes labelled separately from the composite; device GPU, context attributes, painterly mode.
- `?renderContext=lean` (or `localStorage.hobunjiRenderContext = 'lean'`): opt-in context with no
  canvas MSAA and no preserveDrawingBuffer, to measure what those cost on the device. With
  outlines on, the canvas only receives the composite quad plus overlays, so its MSAA never
  antialiases the world. Pixel Probe captures may be blank in this mode.
- Dense shadewood chunks are tagged with `InstancedMeshBounds` so `instanced-view-cull` and the
  replay cull can skip ones wholly off-camera. Measured: 0 px change; at the default corridor only
  1 of 108 meshes is off-camera (the wall really is on screen), so this is a small saving, not a fix.
  Halving the cull radius (`nearForest`) cut triangles only 1,137 k → 1,095 k at the spawn view.

**Open:** which of painterly fill, the dense-wall triangles, the x-ray replays or MSAA /
preserveDrawingBuffer dominates on the real GPU. That needs the device report from the new
benchmark (normal link and `?renderContext=lean`); reducing any of them changes visuals
(painterly resolution, tree LOD), so it is a decision for after that report.

## 19 Nov 2026: render wrapper chain → RenderHooks; world pipeline extracted (headless, measured)

**What a wilderness frame was doing.** A quiet Western Slope frame makes **17 native
`renderer.render` calls** (main pass, 5 held-object replays, PNG depth, shell + 3 x-ray
replays, mist, 4 composite quads, world text) and ~158 draws; 80 draws are the main
pass. About 25 modules had monkey-patched `renderer.render` /
`WebGLRenderer.prototype.render`, and every one of them ran on all 17 calls. The
player-body composer recomposed the body, re-ran the camera deadzone and head aim and
re-skinned the pants twice **per pass** (~10 world-scene passes a frame). In a 20 s CPU
profile the chain between the outermost wrapper and three.js was ~24% of `gameLoop`'s JS.
`held-object-render-order.js`'s `unwrapRendererRender` stops at the onboarding wrapper (no
`__hobunji*Original` marker), so its "raw" replays also went through the whole lower chain.

**Changes.**
- `js/render-hooks.js` (`RenderHooks`) is the prototype base render; ten wrappers became
  registered hooks (composer, drunk/bandit sway, crop sprite art / billboard / ready
  presentation, heftroot, held-seed reticle, death marks, NPC social inhibition,
  performance lock). All use `scope: 'frame'`: applied once on the first world-scene pass,
  undone at `endWorldFrame`. Outside a world frame they fall back to per-render.
  `RenderHooks.setFrameScopeEnabled(false)` is the A/B switch; `getDebug()` lists
  calls/applies/skips/errors per hook.
- `js/world-render-pipeline.js` owns `renderWorldPasses` (now `renderFrame`), the outline
  materials/targets/composite and the six render scopes, with `captureFrame()` for a
  per-pass draw list. `js/render-layers.js` names every layer bit. `js/zone-vegetation-cull.js`
  took the corridor cull out of `game.js` (no per-tree closure allocation).
- `action-arch-icons.js` replaced a document-wide `querySelectorAll` (up to 10×/s) with ID
  lookups and a live `arc-slot` collection. `wild-berries.js` shares one material per berry
  colour so berry clusters can join prop batches (they were keyed by per-bush material id).

**Measured** (headless SwiftShader, 480×270, same save and spot, ~180 frames each; JS only,
GL time is not representative):

| Per frame | Before | After |
| --- | --- | --- |
| Main-thread JS (incl. GC) | 17.67 ms | 16.19 ms (−8%) |
| `renderWorldPasses` inclusive | 7.51 ms | 6.19 ms (−18%) |
| Wrapper chain above three.js `render` | 3.38 ms | 2.01 ms (−41%) |
| Arch-icon static refresh | 0.73 ms | 0.04 ms |
| Pants re-skin (`handle.update`) | 0.37 ms | 0.15 ms |
| Draws | 158 | 157 |

`RenderHooks.getDebug()` over 10 frames: every hook `applies = 10`, `skips = 160`
(previously each ran 170 times). **Pixels:** rendering the identical frozen frame with
frame scope on vs off differs in ~1,300–1,400 of 129,600 px, all at the player's
feet/leg edges where the old per-pass recomposition left the PNG-depth and x-ray replay
passes with a slightly different pose than the main pass; frame-scope vs frame-scope is
0 px. **Not measured:** real-device FPS. On a phone the JS saving should scale with CPU
speed; compare with `RenderHooks.setFrameScopeEnabled(false)` on the same view, or run Settings → Dev Tools →
"Render A/B benchmark" (`js/render-ab-benchmark.js`), which interleaves as-shipped / hooks-per-pass /
outlines-off for ~18 s on the device and copies fps, p90 frame time and render JS per variant.
Headless runs of that tool (Western Slope, 2 rounds × 40 frames) are noisy: frame scope off cost +0.1 ms
render JS in one run (6.01 → 6.12) and +1.4 ms in another (5.23 → 6.64); outlines off gave ~+27% fps
(10.5 → 13.4 fps, software GL). So the share of the saving due to frame scope alone versus the shorter
wrapper chain is unresolved headless; run the benchmark on the device. Frame scope's other value is that
every pass draws the same pose.

**Leads not taken:** `refreshActionBar` runs every frame by design and rebuilds inventory
stacks (~0.5 ms here); the held-object replays remain the largest extra draw source; 15
rain/blizzard planes are separate transparent draws (merging them would change their
depth sort against the player sprite).

## 19 Nov 2026: precipitation textures and stable row assignments

Three r128 uploads each precipitation texture clone separately even when
the clones point to the same canvas. Rain now shares one texture, and the
Western Slope blizzard shares one for each of its three depth families.
Each sheet saves its own rain and snow phases in a material UV uniform.
The meshes qualify for the usual held-object depth replay skips. Snow
artwork is generated on first use.

The renderer now keeps row assignments while the front and rear row
indices and spacing match. Camera placement, fades and UV animation
still update every frame. The existing rain debug snapshot exposes
`precipitationTextureCount` and `rowAssignmentPasses`.

The executable regression checks texture sharing and separate UV phases,
movement within and across row intervals, arena layout changes, and
scene and weather transitions. A Three r128 Chromium WebGL comparison
against the old renderer matched all pixels over 74 frames covering
movement, camera rotation, layout changes, clear weather, and blizzard
transitions. In that fixture, the rain uploaded 17 → 1 precipitation
textures. After rendering rain and the expanded blizzard bands, the
cumulative count was 41 → 4. Frame times on player hardware are still
unmeasured.

## 23 Nov 2026: Tothal snow depth updates reuse scene geometry

Snow now retains each chunk's position and UV buffers as the depth changes.
Depth steps update only raised vertex heights, and the camera samples the
same height change with per-tile masks. The rooted lips stay at their
authored ground elevation. Melt and terrain regeneration still release the
old geometry.

The Three.js r128 synthetic benchmark used a 100×100 grid with water and
plateau boundaries. The old implementation built the entire surface 41
times for the initial cover and 40 depth steps. The new implementation
built it once and updated the existing positions 40 times. The first
whole-zone UV solve remains synchronous, and the benchmark does not include
GPU uploads or on-device frame times.

## 19 Nov 2026: actual Chrome CPU profile — repeated scene traversals

Inspected the attached `Trace-20261118T215416.json.gz` as a sampled Chrome
CPU profile, not just the DevTools URL-level cost chart. Of **20,479**
profile samples, **1,381 (6.7%)** had a Three.js `traverse` or
`traverseVisible` anywhere in their stack; **741 (3.6%)** had
`updateMatrixWorld`. These are *unique stack-presence counts* rather than
inclusive self times, and they do not capture minified Three.js render-list
recursion under names like `At`. No FPS estimate is possible from them.

Observed call-chain contributors included:
- `held-object-render-order.js` shell scissor
  `collectReplayCulled` (448 stack-presence samples) and held
  `collectBoundedReplayObjects` (211).
- `outline-render-performance.js` world-text overlay search (220).
- `held-object-render-order.js` periodic `scanScene -> classifyTree`
  (241 containing `classifyTree`, 245 containing `scanScene`), currently a 750 ms fallback for post-add tags; retained.
- `crop-sprite-art.js` placeholder discovery (156), currently a
  250 ms fallback for newly planted crops; retained.

**Changed here:** `outline-render-performance.js` now handles attachments
to an already-scanned scene by checking just the newly attached subtrees
and uses live ancestry on cached candidates after removals/moves. Its
full-scene safety rescan remains once per second for a material/renderOrder
changed long after add; structure-epoch tracking is unchanged for the
timed-score character cache. A new standalone regression covers new and
late-stamped text, hidden parents, moves between scenes, removal, and rescan.
`OutlineRenderPerformance.snapshot()` exposes `worldTextFullScans`,
`worldTextIncrementalRoots`, and `worldTextCacheHits` for on-device checks.

**Second change:** the shell replay's `collectReplayCulled` now optionally
fills the same depth and shell candidate arrays while traversing the visible
scene. When a scissor frustum is available, the replay avoids a later
independent `collectShellReplayCandidates` full-scene walk; otherwise
that original live walk is still used. Existing visibility/material
restoration and conservative culling rules are unchanged. The regression
compares the fused result against the original post-cull traversal, including
hidden and depth-inert objects.

**Not yet measured:** real-frame FPS improvements or remaining cost from
Three.js's per-render render-list traversal. The player's trace was captured
before these changes, so only a matched camera/zone A/B recording after merge
can establish an actual speedup.

## 18 Nov 2026: redundant scene matrix traversal in PNG outline depth pass (code inspection)

The default outlined frame renders the main world scene, then immediately replays its PNG
portrait/held-item layer into that same target's depth buffer. Three r128 normally calls
`scene.updateMatrixWorld()` at the start of **each** `renderer.render(scene, camera)`; with
thousands of active scene nodes, the extra PNG-only replay repeats the entire graph's
matrix walk even though the main colour pass just resolved those matrices.

`png-plane-outline-occluder.js` already registers visible PNG meshes rather than scanning
the world graph for depth participants. The replay now calls
`updateWorldMatrix(true, false)` only on its visible registered participants (to pick up
late animation-hook changes to their local/parent transforms), disables
`activeScene.autoUpdate` for that **single extra render**, and restores its original
value in `finally` along with the camera layers/materials. The main colour, shell,
furniture seam, and held-object render paths keep their existing matrix-update policy.
The replay still uses the complete scene for layer filtering, so this removes a redundant
full-tree *matrix update*, not Three's render-list traversal.

`scripts/test-npc-png-depth-ancestor-cull.js` now exercises visible/hidden actor
participants, the selective update arguments, render-scoped `autoUpdate`, the existing
material/camera restoration, an injected renderer exception and an originally disabled
scene. An isolated runtime smoke test passed those scenarios.

**Not yet measured on the player's hardware:** frame-time savings. The 18 Nov Chrome
capture groups ~37% of sampled CPU time under `three.min.js`, but URL grouping does not
identify whether this matrix traversal or another internal Three.js function dominates.
A follow-up A/B performance recording with Bottom-Up grouped by function/call stack and
the same zone, camera and outline settings is still required before claiming an FPS gain.

## 18 Nov 2026: dense Cloud Forest steady rendering

- The mist outline redraw uses its own scene with at most three visible meshes. It shares the base
  mist's geometry, materials, world transforms and fog, and blends against the current world target's
  depth. It no longer submits the whole forest scene for this pass.
- Trees whose fade has settled leave the animation set, including those that remain partially faded.
  At full opacity the tree draws with its original materials again. Fade copies are reused until
  their tree unloads. The mobile lighting snapshot includes `outlineMistRedrawLayers` and
  `treeFade.animating`.
- The Three.js regression verifies the mist pass's inputs, render state restoration and three-mesh
  scene. The fade test verifies zero opacity writes across 60 settled frames, material restoration
  and chunk teardown's cleanup method. No physical-device frame-time measurement yet.

## 18 Nov 2026: Southern Cloud Forest short camera corridor

The Cloud Forest's historical `vegCullRadiusTiles: 30` switched
`updateZoneVegetationCulling` from the ordinary 42-forward / 30-wide /
2-rear camera-aligned corridor to a player-centered 30-tile **circle**.
At similar vegetation density, that permits many off-axis and behind-camera
trees into the draw list. This was a confirmed code-path difference, not a
measurement of total frame-time contribution.

The Cloud Forest now defaults to a **shorter, narrower directional corridor**
(30-tile slider -> 21 tiles forward / 19.2 wide / 2 rear). The ordinary zone
numbers are unchanged. Cloud Forest bounds conservatively expand with the
XZ canopy/grass chunk radius rather than the much larger vertical bounding
sphere, so tall trees do not inflate their horizontal visibility area.
The existing hysteresis and tree fade/outline envelopes use the same
camera-aligned corridor. The Settings toggle now compares the new short
corridor against the ordinary corridor instead of restoring the old radial
mode. The slider also feeds the live baked-tree rendering dependency.

**Later overwrite repaired:** `cloud-forest-tree-batcher.js` deliberately
reasserted its own independent radial+frustum decision on every fog update,
undoing `updateZoneVegetationCulling`'s visibility toggle. It now uses the
same game-owned directional gate, plus its tighter existing actual frustum
test, and invalidates the cache when the developer toggles cull modes.
The procedural and baked sources retain their separate gameplay ownership.

**Validation:** executable compact-corridor test exercises normal-zone
parity, camera turns, 30->10 slider changes, canopy XZ bounds, edge
hysteresis and tree opacity/outline thresholds. The baked-tree regression
covers externally hidden chunks and a stationary cull-mode toggle.
No real-device FPS gain has been measured yet; compare matched camera
paths and `CloudForestTreeBatcher.getDebugState()` with the settings A/B
toggle before making any numeric performance claim.

## 18 Nov 2026: redundant primary-folder recovery scans

Routine folder-save status notifications used to trigger a second sweep of all six
recovery slots. Each populated slot was read and parsed from disk, then mirrored to
browser storage again. Successful saves already mirror the affected slots as part
of the checkpoint write. Unchanged autosaves and lock-only writes touch no recovery
slot. These operations now publish status without the extra sweep. First arm,
folder load, restore and failure paths can still reconcile history. Recovery UI
refreshes read the folder directly, including changes made by another device.

The checkpoint harness recorded zero slot reads across 60 routine notifications
and six reads for one explicit refresh, which picked up an external checkpoint.
Save Diagnostics exposes recovery scan counts under `folderRecoveryReads`.

## 18 Nov 2026: combat afterimages now opt-in, off by default

A follow-up to the colored motion-smear experiment prioritizes runtime smoothness over an
effect that was difficult to see. Reverted the experimental GPU smear and retained the
original pooled/decimated portrait ghosts behind **Settings > Visual Effects > Combat
Afterimages**, stored as `hobunjiCombatAfterimages` (`'1'` enabled, `'0'` or missing
disabled). The checkbox is unchecked by default, including for existing players who
never chose an effect setting.

In the default-off path, `Combat.update` does not sample player dodge/lunge movement,
build snapshots, skin ghost geometry, refresh canvases/textures, update fades, or prune
the ghost pool. Hostile combat expression/AI and regular dodges, Blink, heavy attacks
and quick attacks continue unchanged; only the optional ghost path is skipped.
The direct spawn entry points also check the preference, including Blink teleport
bursts and enemy ghosts. Disabling afterimages mid-fight disposes live and pooled
ghost resources immediately and resets motion-history state before any subsequent
opt-in. The existing `HobunjiDodgeFeedback` mobile diagnostics expose
`afterimages.enabled` and the existing counters, plus an opt-in/out method.

This should eliminate *afterimage-related* combat frame cost when disabled,
not all possible combat freezes. Prior headless measurements identified ghost
snapshotting as one source of work but did not prove it was the sole cause.
Relevant old afterimage geometry/pooling tests now explicitly opt in, and the
Visual Effects runtime test covers default-off, enable, persistent preference,
resource reuse and disable/cleanup. Full device FPS still needs measurement.

## 16 Nov 2026: wilderness props drawn as merged batches; pants skinned on the GPU (headless)

**What spawns in the wilderness and what it costs.** Draw census of one frame per zone (headless, outlines on, every
pass counted): Western Slope 456, Eastern Mire 333-587, Cloud Forest ~430, Northern Cliffs 1,700-2,400 (NPC count
varies run to run). Game JS in a zone is ~1 s per 25 s of CPU profile, the rest is software GL, so on a real device the
cost is draw submission, as in the 14 Nov device data. Ground, mesas, bedrock, path ground, grass/rich foliage and the
Cloud Forest dense forest were already chunked or instanced. The spawned props were not: a bandit/Porakaneki tent is 8
two-triangle panels (80 draws per pass for a camp), a root totem ~7 meshes and all 12 are drawn zone-wide, reagent herbs
2 quads each, berry bushes 3 meshes, camp furniture (campfires, crate stacks, pedestals) and cliff-door puzzle caves
dozens each. Farm shrub wind sway (the one JS-animated foliage) is 20 groups: not worth moving.

- **`js/zone-prop-render-batches.js`:** same contract as the farm tile batches. Prop meshes under an owner tag
  (`projectileCoverKind`, `berryKey`, `reagentKey`, `rootTotemWorldVisual`, `authoredFurnitureKey`, `tzatzulNest`,
  `puzzle-cave-cliff-door-puzzle*`) that have held still for 1 s are hidden for the world render and drawn as one
  world-space merged mesh per 8x8-tile cell and identical render state. Moving meshes (flames, camera-facing parts,
  harvest animations) drop out until they settle. Transparent materials stay per-object (portraits are depth-sorted
  per actor; a merged batch would sort as one object), as do render hooks, array materials and custom shaders unless
  marked `userData.hobunjiWorldBakeSafe` (reagent herbs are). Northern Cliffs: **2,435 -> 1,756 draws** in the same
  view; batched vs unbatched frames differ by 13,114 px against 36,285 px between two unbatched frames (animation
  noise). Remaining rejections per kind are in `ZonePropRenderBatches.snapshot().rejectReasons`; the largest is
  transparent furniture art (~110 meshes). `setEnabled(false)` is the A/B switch. Test:
  `scripts/test-zone-prop-render-batches.js` (needs three r128).
- **Pants garment** (`js/pants-garment-renderer.js`): the per-vertex linear-blend skin that ran in JS every frame the
  legs moved (65x65 grid for the player, 33x33 per NPC, plus a full buffer upload) now runs in the vertex shader; the
  CPU computes 4 bone transforms and 2 ankle-ring shifts. `PantsGarmentRenderer.setGpuSkinning(false)` is the A/B switch.

**Not measured:** real-device FPS for either change.

## 15 Nov 2026 (applied): avoid redundant Spear Bridge fish SVG style writes

`fish-catalog.js` runs a presentation callback on each animation frame after a cast.
It used to assign `transformBox`, `transformOrigin` and `transform` to
`#fishDeformedImage` on every tick, even though the first two are constants and
the scale only changes with the selected fish. On browsers, same-value inline
style assignments can still invalidate style and queue mutation records.
The existing href observer already avoided duplicate image attribute writes.

The callback now compares each serialized inline value before writing and keeps
the original immediate correction when another writer changes a value, the fish's
authored scales change, or Fishing replaces the image element. Collision-mask
rendering, the animated href update and frame cadence are untouched.
`FishCatalog.getPresentationStyleDebug()` returns cumulative `writes`/`skips`
and `running` for phone-side A/B inspection. The existing `?fishingDebug=1`
panel now displays those counters once per second, and skips same-value water status
writes. The executable fake-DOM/RAF test
covers 120 unchanged frames, real scale changes, external overrides, image
replacement and a stop/restart cast. **Unmeasured:** on-device style-recalc and
FPS changes; this removes redundant mutation work, not a measured FPS claim.


## 15 Nov 2026 (applied): skip unrelated Gear detail-panel fitting and debug-only layout reads

The 9 Nov user-run browser trace had shown intermittent `inventory-gear-compact-effects.js`
`refreshPresentation` layout/style cost (5–12 ms per call, with 1.56 s cumulative style
recalculation in one trace), but did not isolate the cause. Code inspection found an
unnecessary part: every left-summary Gear rebuild caused the unrelated right-hand
item-detail panel's font fitter to reset six CSS variables and potentially run the
9-step overflow/binary-search measurement sequence, followed by four synchronous
geometry reads only needed for the debug snapshot.

The Gear module now reuses the last fitted result when only the left summary/inventory
mutates; item-detail changes, pane replacement, open/reopen, ResizeObserver,
orientation and window resize still invalidate it. Geometry for the debug snapshot is
read on demand instead of in each scheduled frame callback. The public `refresh()`
still returns those measurements explicitly. `InventoryGearCompactEffects.debugSnapshot()`
reports `fitStats.detailFits` and `fitStats.reusedDetailFits` for mobile A/B checks.
The Gear idle-cadence regression covers left-panel reuse, real info mutations, menu
hide/show, resize invalidation and lazy debug-only reads. A review follow-up made
ResizeObserver track content-box dimensions: first notifications and unchanged sizes
do not double-fit, left summary/owned-gear resizes only schedule maintenance, and
right-detail/section resizes still invalidate the cached font. When EquipmentPanel
replaces either inner Gear region without replacing its parent, the new nodes are
reobserved. The executable fitting fixture checks that item-detail mutations and
right-panel resizes still shrink text, while left-only updates do not refit.
A direct module smoke test confirmed 6 CSS-var writes on open, 0 additional writes
for a summary rebuild, 6 for an item-detail change, and 6 for resize (simple fitting fixture).

**Not yet measured on real hardware:** frame-time change, or what fraction of the
original style-recalculation trace was actually from this specific redundant fitting.
This is removal of provably redundant synchronous-layout work, not an FPS claim.


## 15 Nov 2026 (applied): vitals-bar affliction animations off by default, affliction names printed on the segments

Acting on the entry below: `player-vitals.js` now has two preferences (Settings > Visual Effects, persisted in
`localStorage` as `hobunjiVitalsAnimations` / `hobunjiVitalsNames`, exposed as `PlayerVitals.animationsEnabled /
setAnimationsEnabled / namesEnabled / setNamesEnabled`). Both are classes on `#vitalsBar` (`vb-fx-animated`,
`vb-fx-names`) that `style.css` keys off, so toggling never rebuilds a segment:
- **Animations: OFF by default.** Without `vb-fx-animated`, every `.vb-affliction-segment` and its `::before/::after`
  gets `animation: none !important` (droplets, whose base opacity is 0, simply do not show; flame/ember/entranced/mirror
  keep their static look), and the SVG SMIL drip/balloon morphs are paused with `svg.pauseAnimations()` (SMIL ignores
  the CSS rule). New segments pick up the current play/pause state once, tracked per segment.
- **Names: ON by default.** Each new affliction segment gets a `.vb-name` span printing the affliction's name,
  centred, in `'KhymeryyanRomanLetters+Numbers'` (the project's HUD face from `style.css`), white with a black outline.
  The label has its own `overflow: hidden` box over the segment, so a long name is clipped by the segment and bar edges
  but droplets and SVG shapes are not. Added after any shape so the shape stays the segment's first child.

Follow-ups the same day: the label drops the resource word the bar already implies ("Bleeding Health" -> "Bleeding",
"Winded Stamina" -> "Winded"; the hover title keeps the full name); the glyphs get a thin black outline
(`-webkit-text-stroke: .16em #000` with `paint-order: stroke fill`, so only the outer half shows); and the black outline
of each SVG-shaped segment (brittle / drip / starved / balloon / crenellated) is repeated in a second stroke-only SVG
(`.vb-outline-svg`, z-index 42) layered over the label (41) so the outline occludes the text. The opaque black backing
rect around the shape deliberately stays under the label (a first version masked it too and hid the name on pinched
shapes). A *starved* (pinched) segment such as Winded Stamina originally closed to 1/3 of the bar, leaving a couple of pixels
between its two outline strokes, so its name was mostly hidden; the pinch is now `STARVED_PINCH = 3.33` of the 40
viewBox units per side (a throat of ~5/6, still visibly concave, label fully readable; 13.33 restores the old shape). Plain bordered segments needed nothing: their
label already sits inside the border's padding box.

**Three anchors, one per affliction (player vitals bar).** Each affliction hangs off exactly one anchor and is drawn only
there (`PlayerVitals.afflictionAnchor(id, def)`; bands carry `data-anchor`): `start` = the bar's zero (`extend: 'zero'`
non-reducers: Wounded/Infected/Frostbitten/Shattered Stamina), `current` = the end of the current resource
(`currentBack` and the Drunken Health buffer: Bleeding, Bruised, Poisoned, Burning, Kindling, Entranced, Scent-marked,
Corroded, and the enhanced Resolute/Mirrored/Furious/Moralized bands), `end` = the end of the bar (anything that locks
away maximum: Winded Stamina, Congealed/Rent/Wounded Health, Shambling/Drunken Footing). Before this, a capacity reducer
was drawn twice, as its `zero` band at the left AND as the lost-capacity cap at the right (visible as "Wounded ...
Wounded" on one bar); the code comment called that deliberate, the author's call was that it is a bug. End-anchored
afflictions now live only in the lost-capacity cap (`.vb-cap`, drawn by `refreshVitalsHud`, not by
`drawAfflictionSegments`), which is split into one piece per active reducer (`drawCapPieces`): each piece has its own
colour, pinched shape, outline-over-text overlay and short name, its width is that reducer's share of the cap by
amount (`getAffliction`), the strongest by priority sits at the far right and weaker ones stack leftwards from it.
Pieces persist by affliction id (an amount change only resizes them), a cleared reducer loses only its piece, and all
pieces are dropped once no reducer is left while the row is still shown. (An earlier version drew one cap in the
strongest reducer's colour with the names joined by " / "; splitting it fixes simultaneous reducers being
indistinguishable.) Checked in the real game with one affliction of each anchor on all three bars (Health cap: Congealed | Rent | Wounded
as three coloured pieces), and in
`scripts/test-player-vitals-hud.js` by applying each of the 20 base afflictions alone and asserting it is drawn in
exactly one place (a band for `start`/`current`, the cap only for `end`).

Verified in the headless game with the real Settings checkboxes: defaults `{animations: false, names: true}`, font loaded,
toggles flip the classes and persist; burning with the defaults **190-191 ms vs 284-298 ms with animations on** (control
174-205), wounded health 177-220 vs 234-262 (control level again). Screenshots show the names in the segments.
`scripts/test-player-vitals-hud.js` covers the defaults, the label text, both toggles, SMIL pause/resume and no label
duplication across refreshes (mutation-checked). `style.css` is not covered by `check-cache-busts.js`: its `?v=` token in
`index.html` was bumped by hand (`20261115vitalsNames1`); do the same for any later stylesheet change.

## 15 Nov 2026 (follow-up): afflictions, knockback, hit/knock-down/low-Footing animation, lunge ring trail (headless)

Headless arena, player as the subject, per-tick frame wall time via a `Combat.update` hook, control = 14-24 neutral
ticks in the same session (drifts +-10 ms): neutral 187-194 ms. Software WebGL and software-composited DOM, so
absolute numbers are inflated; the ranking and the attributions are what carry over.

**Cheap or free (inside noise, +-10%):**
- *Knockback.* `damagePlayer` with no / default (260) / heavy (900) knockback: 195 / 200 / 198 ms vs 187 control. The
  hit-reaction code is `ImpactRagdollPlayback.update` at ~0.1 ms per tick.
- *Getting knocked over.* A real knock-down through `damagePlayer(..., {footingDamageMultiplier: 30})` (the
  `applyHitStagger` -> `enterPronePose` path; `spendFooting` alone only drains Footing and never goes prone):
  prone for all 69 recorded ticks in 4 of 4 cycles, **193 ms prone vs 194 neutral**, ragdoll JS 0.08 ms per tick.
- *Walking with lowered Footing* (holding W; `drunk-locomotion.js` sway/gait): 160 ms full Footing, 164 at 25%,
  173 at 5% (+8% at the extreme, near noise); standing at 25%: 179 vs 187.
- *`ResourceSystem.tick` with many afflictions:* 11-18 us per entity whether it has 0 or all 18 afflictions
  (24 defined, 18 non-immutable/non-enhanced), `applyDamage` 12.5 -> 21 us with 18 active. 30 NPCs would be well
  under 1 ms. The `hobunji-resource-change` event itself costs 13 us per dispatch.
- *Lunge ground-ring trail* (`spawnLungeTrailStamp`, game.js): 6-8 stamps per lunge. One stamp is a `Group` + a new
  24-segment `RingGeometry` + a new additive `MeshBasicMaterial` + `bindGroundProjection` hooks: **32 us to build, 2 us
  to dispose** (12 us build if the geometry were shared). About 0.25 ms per lunge. Frames with the trail (afflictions
  picked) vs the same lunge with none (no trail by design): post/pre 1.08 vs 1.19, i.e. no measurable cost. Renderer
  geometry count stays flat (disposed after 0.55 s). Not worth sharing the geometry.

**The one real cost: afflictions that drain Health each tick, through the vitals HUD.** All 18 afflictions at once:
**294 ms vs 187 (+57%)**. One at a time vs a 186 ms control: burningHealth +135, woundedHealth +102, kindlingHealth +89,
entrancedHealth +81, poisonedHealth +61, bleedingHealth +57; every other affliction is under +25 (bruised, congealed,
drunken, corroded, rent, wounded Stamina ... are free). What it is not: JS (tracked functions < 0.6 ms per tick, CPU
profile of wounded vs control equal and ~90% native `(program)`), renderer work (draws 16-22 and triangles ~17k, render
time 8-12 ms in every case), world popups (`WorldPopupText.showChange` suppressed: no change), the
`hobunji-resource-change` listeners, SVG SMIL (pausing it: no change). What it is: the **vitals bar** (`#vitalsBar`,
only 390x12 px). Hiding it removes the cost (wounded 303 -> 208, burning 302 -> 233); **disabling only its CSS
animations** (`animation: none` on `#vitalsBar *`, `*::before`, `*::after`) takes wounded from +78 ms to +9 ms and
burning from +153 to +47 over control, while disabling its transitions changes nothing. The animated pieces are in
`style.css` (~lines 305-410): `.vb-effect-drip::before/::after` droplets (`vb-fluid-drop`, translating up to 10.5 dvh,
z-index 40), `.vb-effect-fire::after` (`vb-flame-flutter`, repeating gradient with `inset: -.38dvh`),
`.vb-effect-ember`, `.vb-effect-entranced` waves, `.vb-effect-mirror` sweep. 5-7 animations run at once while afflicted,
against 1 in control. `player-vitals.js` itself compares before writing; its per-tick style writes (health fill width,
segment left/width) are not the cost. Remaining burning cost with the bar hidden (+69 ms in that run) is something
else (world Burning VFX / ground fire), not chased.

**Caveat that matters:** this is software-composited Chromium; compositor-only animations (transform/opacity) are
cheap on a GPU browser, so this is a pointer, not a proof. Before changing CSS, read a real-device `PerfProfiler`
snapshot (and the browser's rendering/paint-flashing tools) with a burning/bleeding player. Cheap options if it holds:
pause the vitals-bar effect animations when the effect is not on screen/paused, animate one shared layer instead of
per-segment pseudo-elements, or give `#vitalsBar` `contain: layout paint style` so the animated layers are isolated.

Harness traps from this run: `page.evaluate` closures do not carry local variables (pass them as arguments);
`Combat.update` timing counts every frame (including the headless 200 ms ones), so compare within a run; `hold`-style
refills (health reset every tick) make DoT afflictions look like they damage every tick, which is what a real DoT does
anyway but inflates `hobunji-resource-change` traffic compared with a single hit.

## 15 Nov 2026 (follow-up): strike frames with weapon mastery effects and Mercy Spike equipped (headless; no cost found)

Same arena dummy harness (passive bandit grunt, 15% health so Mercy Spike's below-30% bonus applies, dummy 0.75 tile
ahead, stamina refilled each attack). Weapon: this world's starter (`hoe_nativeCopper`; the starter differs per new
world). Setup done in-page: `HobunjiMasteryPolicy._test.awardMastery(key, 300, ...)` (the `devBumpToolMasteryLevel`
export is wrapped by the mastery policy and silently does nothing for a headless caller; the policy's own `award` is the
supported hook) -> Mastery 5; `awardMotesOfProwess(200)`; `TechniqueScrolls.unlockAbility('mercySpike')` (the loadout
refuses a quick attack that is not unlocked, `setSlot` returns false) then `Combat.loadout.setSlot('tap2', 'mercySpike')`;
`CombatProgression.choose(...)` for levels 1-5 of both the weapon's combo and Mercy Spike (first option each).

From `CombatAttackEvents` `hit` events (not from dummy health: the dummy regenerates, so health deltas went negative
and are useless as a hit counter): left-click combo **10/10 attacks hit**, 3.6 damage, hit payload carried
`afflictionBonuses` `bruisedHealth 1.69, windedStamina 0.63, shatteredStamina 0.55`; right-click Mercy Spike **7/10
hit**, **37.8 damage, `quickConditionalBonus` and `quickBonusEffectProc` true**, payload `bruisedHealth 3.38,
windedStamina 1.26, shatteredStamina 1.1` (the misses are Mercy Spike's narrow 14-degree cone, not mastery).
**Not verified:** that those amounts actually landed on the dummy. The hit payload is what the attack hands to
`ResourceSystem.applyDamage`, which calls `addAffliction` per entry; my attempts to read the dummy's afflictions back
looked at the wrong ids (bleeding/wounded/infected/poisoned while this weapon's picks grant bruise/wind/shatter) and
the dummy's own affliction state was not otherwise inspected, so "affliction cost at the hit" is only measured up to
the payload, not the target-side `addAffliction`/`setAffliction`/`enforceCaps` work.

Frame time, medians over the hit cycles: combo neutral 193 -> windup 192 -> recover 193 -> post-hit 184 ms (post/pre
**0.95**); Mercy Spike 188 -> 172 -> 179 -> 181 ms (**0.96**; whiff cycles 0.92). With the unpicked baseline in the same
session post/pre was 1.00-1.20 and noise is +-0.1, so **the mastery payload, the bonus-proc path and the Mercy Spike
windup add nothing measurable at the moment of the hit** (target-side affliction application unverified, see above).

Two traps and one finding from the setup:
- A first attempt measured a "mastery" run that had no mastery (level stayed 0, every pick returned false): check
  `toolMasteryLevel` and the `choose` results before trusting a mastery A/B.
- Reading hits from `dummy.health` is wrong for anything that regenerates; use the hit event.
- **Right-click with an empty tap2 slot overflows the stack.** `useActiveAction` (game.js, weapon branch) routes slot 2 to
  `Combat.input.fireTap(2)`, which with no ability falls back to `legacyTapFallback` -> `fireLegacyWeaponAction` ->
  `useActiveAction` -> `fireTap` ... until `RangeError: Maximum call stack size exceeded` (seen as a page error with
  `isLockedIgnoringOwner` at the top). Every new weapon has tap2 empty until a quick attack is unlocked. It is harmless
  to state but burns a full stack's worth of calls per click; a guard in `fireLegacyWeaponAction` would also decide
  whether that click should perform the legacy swing it was written to fall back to, so it is left for a gameplay call.

## 15 Nov 2026 (follow-up): what is left after the strike afterimage fix (headless; nothing further worth changing)

Same arena dummy harness, run on `main` after the ghost decimation/cap merged (PR 1809). Questions: is the remaining
post-swing frame-time lift caused by the hit, and what else could it be?

- **Not the hit.** Interleaved hit vs whiff (dummy 14 tiles away, same weapon, 10 attacks each): post/pre frame ratio
  **1.15 hit, 1.22 whiff**. The lift follows the swing, not the damage, so hit reaction, knockback, hit-flash, camera
  shake (ruled out earlier) and `damageCreature` are not it.
- **Not session drift.** No-swing control, 30 consecutive neutral ticks repeated 8 times: 165 / 161 / 168 / 170 ms across
  ticks 2-8 / 9-16 / 17-24 / 25-30 (flat). A swing run in the same session: pre 164, post 182 (ticks 13-20), 174
  (ticks 21-28): about **+11% decaying to +6% over ~0.5 s of game time**.
- **Residual is near the noise floor.** Four interleaved modes, 8 attacks each (normal / afterimage ghosts hidden /
  "no trail" / both): post/pre per-run median 1.10 / 1.03 / 1.03 / 1.04, pooled medians post 175-178 vs pre 174-179 ms.
  The "no trail" mode never changed anything (`Combat.spawnMeleeTrail` was called 0 times: the player's weapon trail is
  not built through that export), and it still read 1.03 against 1.10 for the identical normal mode, so run-to-run
  noise is about +-0.05 and the ghost-hiding difference is not distinguishable from it.

Conclusion: after the decimated, capped ghosts, nothing on the strike path measures above the headless noise floor
(~5%); the earlier larger post-hit numbers were mostly the five full-density ghosts. Remaining unmeasured ground, if a
real device still shows a hitch: the first lunge after the 4 s pool idle (entry creation: geometry/material clones, canvas
copies, texture uploads, measured earlier at ~1 ms of JS but with real GPU upload costs headless cannot show), and
skipping a snapshot when the previous frame was already over budget. Reading a device `PerfProfiler` snapshot across a
fight would settle both.

## 15 Nov 2026: the moment a player strike lands on a non-fighting dummy (headless, measured; nothing fixed)

Setup: Testing Arena, a `bandit:grunt` with `aggroRangePx = 0` and its attack cooldown pinned (it never swings back),
placed 1.3 tiles ahead, player hitting with a real mouse click. 480x270 viewport, outlines on, software WebGL. The
tick hook wrapped `Combat.update` (called mid-`gameLoop`), tagged each frame with the staged-action phase and took the
wall time between ticks. Phases for the starter weapons seen (fishing spear, pick-shovel): `windupS` 0.23-0.32 s,
**`strikeS` 0** (the hit lands at the end of the windup, so there is no separate strike or lunge frame in the
staged action; a "lunge" shows up as player displacement only for abilities that move), `recoverS` 0.20-0.28 s.

Frame wall time by phase, medians over 8-16 attacks per run (runs differ by +-15% in absolute terms, so compare
within a run): neutral before **182-211 ms**, align 171-207, windup 202-226, strike/recover 208-254, neutral after
**199-246**. So the hit frame is **about 5-25% heavier than neutral and the heaviness lasts through the first ~12
ticks after the hit (~0.5 s of game time)**; there is no single-frame hitch. Per-phase `console.profile` switching
cannot be used for this: each switch costs ~750 ms of self time and drowns the signal (measurement trap, see below).

Where the extra time is, from per-function accumulators wrapped around ~620 module functions and the THREE/GL calls:

- **JS attributable to the attack is small, ~3-10 ms per tick in a ~200 ms frame:** `ProceduralHandFrameDriver.syncNow`
  (+1.7 ms on the first windup tick only), `ResourceSystem.applyDamage` (~1 ms, once), `AudioSystem.playWeaponSlashSfx`
  (~0.8 ms, once), `ResourceRings.updateRingHud` (0.4 -> 0.9-1.3 ms for a few ticks).
- **The largest repeating item is the portrait afterimage in `combat-blink-dodge.js`.** While the player lunges, every
  forced-move sample (`AFTERIMAGE_FORCED_MOVE_INTERVAL_S` 0.055 s) bakes the player's skinned portrait planes into a
  ghost: **12,096 `SkinnedMesh.boneTransform` calls = 2.5-7 ms per snapshot**, plus one `BufferGeometry.clone`
  (0.8-1.4 ms) whenever the pool has no matching entry, and a canvas copy + texture upload when an entry is created
  (the pool is dropped after `AFTERIMAGE_POOL_IDLE_S` 4 s, so the first attack after idle re-creates them). Scene diff
  before/after one swing: **+5 `combat_portrait_afterimage` meshes, +20,160 triangles per snapshot** (up to ~5
  snapshots are alive at once with the 0.28 s lifetime), i.e. renderer triangles 17k -> 24k and draws 18 -> 22.
  That native triangle work is where most of the post-hit +20% shows up in software GL, and the garbage collector
  (0.4 -> 7.7 ms/tick) follows the clones/disposals.
- **Ruled out:** camera shake / hit-stop (`GameFeel.setShakeEnabled(false)` alternating with on over 16 attacks:
  post/pre frame ratio 1.22 off vs 1.18 on, no difference); creature hit-flash tint (a `traverse` on the dummy rig
  only); `damageCreature` JS itself (~1 ms).
- **Tried and dropped:** replacing the per-vertex `boneTransform` call in `bakePortraitGeometry` with precomputed
  per-bone matrices and scalar math produced bit-compatible output (checked against three r128) but ran at **1.0x**:
  V8 already optimises stock `boneTransform`, the cost is the 12k-vertex walk, not the matrix products. Not shipped.

**Applied afterwards (same day):** two changes in `combat-blink-dodge.js`, both cosmetic-density only.
(1) *Decimated ghosts:* the portrait plane is a non-indexed grid (`buildSkinnedPlaneGeometry`, 28x36 cells, 6 vertices
per cell, front then back face). A ghost now merges 2x2 cells into one quad from the block's four corner vertices
(same UVs, same posed positions at the corners): 4,032 -> 1,008 triangles and 12,096 -> 3,024 `boneTransform` calls per
snapshot. Geometry that is not that grid (no `userData.segmentsX/Y`, indexed, other group counts) keeps the old full
clone. `AFTERIMAGE_DECIMATE_CELLS = 1` restores full density. (2) *Per-actor cap:* `AFTERIMAGE_MAX_PER_ROOT = 3` live
ghosts per actor (the global cap of 24 stays); with the 0.28 s fade the two oldest of five were nearly invisible.
Checked on the real game (same headless harness, 8 attacks): peak live ghosts 3 with 3,024 ghost triangles in total
(was 5 ghosts / ~20,160), `boneTransform` 3,024 per tick (was 12,096). **Headless frame time did not visibly move**
(neutral 180 ms, windup 215, recover 199, post-hit 224, against 182 / 226 / 208 / 232 before, inside the +-15% run
noise), so on software GL the post-hit +20% is mostly something else; the gain here is the removed JS/GC/triangle work,
which matters on a CPU-bound device, not a measured FPS change. Tests: `scripts/test-afterimage-decimated-ghost.js` (needs three r128; mutation-checked), and the pooling/blink tests
now pin the per-actor cap. Still open: skipping a snapshot when the previous frame was already over budget.

Measurement traps from this run: `console.profile`/`profileEnd` inside the loop (~750 ms each, appears as a function
named after the caller); `lastDurationMs`/EMA scheduler timers read mid-frame are the *previous* frame's smoothed
values and do not change at the hit; `renderer.info.render.calls` read after the frame only holds the last pass
(sum it inside a wrapped `render`); wrapping every function of ~70 namespaces plus a 400 MB heap crashed the tab
(Chromium OOM) after a few hundred attacks, so run those A/Bs with a fresh page and under ~10 cycles.

## 15 Nov 2026: the farm draws every tile separately, with its own cloned texture

Player readings on the farm (CPU-bound, GPU 10-17%): 10.6-14.5 FPS, game loop 45-52 ms, plus 20-42 ms "unattributed"
outside game JS. Draw census on the farm (headless, outlines on): **1,103 real draws per frame** (town 573, western
slope 183): about 500 per-tile ground slabs, about 270 shadow-map draws (`MeshDepthMaterial`; the farm sun is the only
shadow-casting light), and multi-mesh furniture (a compost bin is 56 meshes). 1,014 of the farm's objects are
top-level per-tile meshes. With outlines off the base replays were larger (540 vs 61 draws): the near-only depth copy
needs the offscreen target that only exists with outlines on, so turning outlines off does not help on the farm.

Three fixes:

- **Terrain jigsaw cloned a material and a texture per farm tile.** `TerrainJigsawUV.bakeMesh` treats every
  material-ID-layer mesh as terrain and gave each its own `mat.clone()` + `map.clone()`: 443 distinct materials and
  ~220 extra GPU textures of the same grass image on the farm. The clone is determined by its source material and the
  wall flag, so farm tiles (now tagged `userData.hobunjiFarmTile` by `vegetation-crop-rendering.js`) share one clone
  per (source, wall) while the source's `version` and `map` are unchanged. Other callers keep independent clones
  (wilderness chunk cleanup disposes the materials it owns; `test-chunk-jigsaw-texture-sharing.js` pins that).
  Farm GPU textures 353 -> 135; `TerrainJigsawUV.snapshot().sharedJigsawMaterialReuses` counts reuses.
- **`js/farm-tile-render-batches.js`:** for the world render only, farm tiles game.js marked as terrain are hidden
  and drawn as merged world-space meshes per 8x8-tile cell and identical render state (material, layers, shadow
  flags, render order, edge-ID colour, ground tags). Tiles stay the authority for edits and raycasts; a batch is
  rebuilt only when a member mesh, its geometry/attribute versions or world position change. game.js records the
  edge-ID colour (`userData.hobunjiTerrainEdgeIdColor`) so the batch can carry the same seam hook. Batches are tagged
  `terrainRenderChunk` so the held-object ground x-ray classifies them as terrain and the jigsaw/chunker skip them.
  Farm: 970 tiles in 53 batches; **draws per frame 1,357 -> 881** (base pass 1,103 -> 645). Batched vs unbatched
  synchronous frames differ by 652 px, the same as two identical unbatched frames (646) or batched frames (631): only
  the turning windmill blades differ. `FarmTileRenderBatches.setEnabled(false)` is the A/B switch; `snapshot()` has
  per-reason rejection counts.
- **`js/shadow-map-refresh-throttle.js`:** the farm sun and shadow camera never move, so the shadow map is refreshed
  every 250 ms or when the active scene or its direct child count changes, instead of every frame. Most farm ground
  is unlit `MeshBasicMaterial` and never shows these shadows. `ShadowMapRefreshThrottle.setEnabled(false)` restores
  per-frame updates. (Not visible in headless counts, where every frame is longer than 250 ms.)

Also from the same readings: `inventory-ui.js` re-ran its full `decorate()` (77-87 ms on the player's desktop) for
every inventory DOM change, including item pickups while the menu is closed; it now defers until the inventory pane is
on screen. `local-save-folder-core.js` re-read the whole browser save every second to detect changes; it now polls
every 5 s (syncs were already debounced 4 s and held to one per 20 s).

## 14 Nov 2026 (device data): CPU-bound on draw submission; most draws were hand/foot replays for NPCs

**First real-device reading** (player's desktop, Opera GX, outdoors, Performance Profiler overlay): GPU 8-14%
busy while frames took 44-76 ms, so the game is **CPU-bound**, not fill-bound. Outlines off: 21 FPS, game loop
34 ms, render passes 25 ms. Outlines on: 11 FPS, game loop 50 ms, render passes 39 ms (base 14.4, held-overlay
replays 11.4, shell outline 9.9) plus 24 ms "unattributed" (time outside game JS: the browser/GPU process working
through draw calls). The lever is draw calls per frame.

Draw census by pass in the headless harness (one frame each, `HeldObjectRenderOrder.replayingDepth` separating
replay draws):

| | Real base | Base replays | Real shell | Shell replays | Total |
| --- | --- | --- | --- | --- | --- |
| Town, before | 575 | 646 | 77 | 785 | 2,107 |
| Town, player-only participants | 607 | 217 | 110 | 150 | 1,108 |

Replays were 60-75% of all draws. Most of that was **NPC rigs**: every visible NPC's hands and feet joined the
ground x-ray (town: 4 elevation groups, 42 participating meshes; western slope: 2 groups, 13), each group
re-submitting nearby scenery and the union widening the scissor. The x-ray only matters where the floor can swallow a
part, and it only ever exempts the holder's own tile and its 8 neighbours (`XRAY_TILE_RADIUS = 1`). The participant
rule in `held-object-render-order.js` (agreed with the player) is now:

- weapons and other held items: every character;
- hands: the player and short species (`SHORT_XRAY_SPECIES`, default `['porakaneki']`);
- feet: the player and short species, only within 6 units of the camera;
- parts with no resolvable owner keep the old fail-safe x-ray.

Everything else draws with ordinary depth and is hidden from the replays' overlay passes so it is not drawn twice.
Same session, same frames, new rule vs old: town 1,411 -> 1,022 draws per frame, western slope 528 -> 301. Town
screenshots showed no visible difference. `HeldObjectRenderOrder.setReplayParticipants('all')` restores the old set;
`setShortXraySpecies([...])` and `setFeetXrayDistance(units)` tune the rule; `snapshot()` reports them and
`nonParticipantReplaySkips`. Tradeoff: a tall NPC's hands and feet, and any distant feet, can be clipped by uneven
ground the way the rest of the body already is. `scripts/test-held-replay-participants.js` runs the real ownership
code on a fake rig hierarchy.

**Floor punch (15 Nov 2026, base replay only).** Because only that 3x3-tile patch is ever x-rayed, an x-ray group in
the base held replay no longer clears depth and redraws every occluder in its scissor when `ScissorDepthSnapshot` can
copy the original back. It keeps the existing depth, stencil-marks (bit 0x80) pixels where the holder's nearby floor
is frontmost by drawing only ground that touches the patch through each ground material's own program with the x-ray
filter inverted (`enabled = 2`, depth LEQUAL, no depth/colour writes), resets those pixels to far depth with one quad
(clearing the mark), then redraws only non-ground objects in the patch column that reach below the floor (with the
camera above it, anything behind a frontmost floor pixel lies under the floor plane). Later groups restore the saved
depth first. Synchronous frames rendered into a depth-stencil target like the game's: **0 pixels differ** in town and
the western slope, the farm within its own frame-to-frame noise. Real frames: base-replay draws town 227 -> 204,
western slope 66 -> 58, i.e. about 2% of the whole frame. The gain is small because the near-only cull and the
participant rule had already made the rebuild local; much of what remains is the holders' own skinned rig parts,
whose bounds are unknown and are kept conservatively.

**Not applied to the shell outline replay:** by then the saved depth also contains the PNG-silhouette occluder pass,
which the old clear-and-redraw removed around the holder. Keeping it hid hand/foot outlines (caught by comparing
paused real frames; a foot lost its black shell). The shell replay keeps the clear-and-redraw.
`HeldObjectRenderOrder.setFloorPunchEnabled(false)` is the A/B switch; `snapshot().floorPunch` has counts.
`scripts/test-held-floor-punch.js` runs the real helpers; `test-held-near-replay-depth-snapshot.js` covers the
compositor integration (no clear, patch cull per group, depth reset before a second group, fallbacks).

Also: replay-inert detection now covers sprites with alpha cutoffs (sun/moon; only meshes get depth forced for
cutouts) and Points (campfire/bonfire particles), and, only when the replay restores depth by copy, objects whose
material pins depth to the far plane (cloud masks via `skyLayerDepthNdc`, Western Slope backdrops via
`backgroundMaxDepthNdc`). Replay path counters showed 682 of 686 wilderness replays scissored and culled, so the
full-screen fallback was left as it was.

## 14 Nov 2026 (later): outdoor JS, not just graphics; failed NPC path searches retried forever

After the sky/grass/replay pass the report was still ~17 FPS outdoors. Per-area CPU profiles (headless, same world):
the game loop's JavaScript was **45 ms/frame in the western slope vs 23 ms in a building interior** (scene objects:
4,033 vs 544; town 3,043). About half of that gap is render-side JS (25 vs 14 ms: more objects per traversal, more
replay work); the largest single non-render item in that window was NPC pathfinding, ~11 ms/frame, absent indoors.

Logging every grid-path start over 150 s in the wilderness found two walkers retrying impossible searches:

- `kaboku_kunji`, simulated in **town while the player was in the wilderness**, failed a path to the carpenter's exit
  (22,11) 48 times, **~33 ms per failed search** (a failed swept A* explores its whole bounded box).
- The Nohuknuk stood idle failing a search to a target 150 tiles away (180,104) 136 times, ~5 ms each.

`npc-pathfinding.js` cached a failure for 750 ms keyed on target + start tile, so a walker that is standing still
repeated the full failed search every 0.75 s forever. Now each further failure with the same key doubles the wait
(750 ms -> 1.5 s -> ... capped at 12 s); moving to another tile, a new target or any success resets it.
`debugSnapshot().pathFailureBackoffs` counts lengthened waits. `scripts/test-npc-collision-aware-pathing.js` steps a
fake clock: the old code re-ran the search 53 times in 40 s of standing still, the new code 8 or fewer.

## 14 Nov 2026: costs only outdoor maps pay (sky, grass, replays, cave entrances)

Report: never above ~16 FPS outdoors, fine inside caves and buildings. So the target was work that (1) only
exists or is large outside and (2) is shared by every outdoor map. Headless census, same build, 480x270:

| View | Draw calls / frame | Triangles / frame | Scene renders / frame |
| --- | --- | --- | --- |
| Town (quiet, player + a few NPCs) | 1,655 | 3.27 M | 4.4 |
| Western slope (player + one burrow NPC) | 299-598 | 0.37-0.71 M | 4.4-4.7 |

The wilderness frame is small in geometry (hundreds of draws, well under a million triangles), so a real GPU stuck
at 16 FPS there is most likely paying per *pixel* or per *draw call*, not per triangle. What every outdoor scene has
and no interior has:

- **Sky dome: 7 full-screen layers on every pixel.** The base sky, then three invisible cloud *depth masks*, each
  eroding the cloud atlas with **9 texture reads per pixel**, drawn *before* any world geometry (render order -850),
  so all 27 reads ran on every pixel, including pixels terrain was about to cover. Then three cloud shells.
- **Grass:** one alpha-tested `ShaderMaterial` shared by farm, town, town border and every zone (28 blades per grass
  tile in the wilderness), drawn at full density to the horizon.
- **Hand/foot depth replays:** in the wilderness the main + shell passes were 383 + 250 draws in one frame; per object
  the sun/moon/glow sprites were submitted 18 + 12 times and every campfire/bonfire flame and smoke emitter 6 + 4
  times, though none of them can write depth.
- **JS:** `PuzzleCaveEntrances.concealDenFacade` ran `scene.getObjectByName` over the whole zone every frame for
  any puzzle cave whose den has no facade mesh (about 2 ms/frame headless).

Changes:

- `sky-dome.js`: the cloud atlas is eroded once on the CPU when it is built and the mask shader reads it once:
  **27 -> 3 texture reads per sky pixel**. The bake (`HobunjiSkyDome.erodeCloudAlpha`) reproduces the old shader
  exactly at texel centres: a linear tap 1.5 texels off a centre is the average of the two texels it straddles, so the
  9-tap min is a min over three horizontal pair-averages, each at three vertical pair-averages
  (`scripts/test-sky-cloud-mask-erosion.js` checks it against an emulation of the shader's taps). Costs ~45 ms of JS
  per band when the weather bucket changes (the atlas rebuild that triggers it is already a hitch of that size) and a
  2 MB luminance texture per band.
  The masks now draw after the opaque world (render order 100000+band, still nearest band first and still before the
  transparent shells), so GPUs with hierarchical depth reject terrain-covered pixels. The star hash is skipped while
  `uStars` is 0 (daytime). `updateSkyColors` no longer allocates ten `Color`s per frame. If the atlas cannot be read
  back, the original 9-tap mask is kept. `HobunjiSkyDome.setErodedCloudMasks(false)` is the A/B switch;
  `getDebugState()` reports `erodedCloudMasks` and `cloudDepthMaskRenderOrder`.
- `vegetation-crop-rendering.js`: the grass material (only that material, via the `HOBUNJI_GRASS_DISTANCE_LOD`
  define) thins blades by distance in the vertex shader: full density within 12 units of the camera, tapering to 35%
  at 34+ units (fog already washes most of that out). Dropped blades, and blades the season hides (`uDensity`), are
  moved outside the clip volume so they are never rasterised or alpha-tested. Same per-blade random as the seasonal
  mask, so the kept set is stable while walking. `VegetationCropRendering.setGrassDistanceLod(false | {near, far,
  minKeep})` tunes or disables it for every outdoor map at once.
- `held-object-render-order.js`: `isDepthReplayInert` now also drops untagged leaves that provably cannot change a
  colorless depth replay: layer 0 only, every material `depthWrite:false` with no stencil write or alpha test, not a
  protected cover / PNG occluder / tint cover, no custom `onBeforeRender` (the pose-sync meshes need their hooks).
  Covers the celestial sprites and additive emitters above. `setAutoInertReplayEnabled(false)` is the A/B switch;
  `snapshot().autoInertReplaySkips` counts skips.
- `puzzle-cave-entrances.js`: the den-entrance group is cached per portal while it stays attached to the scene; a
  missing group is searched for at most every 0.75 s (the existing late-mesh cadence).
- Outline composite (now `js/outline-composite-material.js`, extracted from `game.js`): seam outlines are off by
  default, and the full-screen composite read 7 textures per pixel regardless. It now returns after one read when
  `uSeamOutlinesOn` is 0.

Measured (headless SwiftShader: relative only, same session, same frozen frame):

| Check | Result |
| --- | --- |
| Western slope 1280x720, sky alone, legacy vs eroded masks | 232 ms -> 160 ms (-31%) |
| Western slope 1280x720, whole frame, everything old vs new | ~728 ms -> ~648 ms (-11%, median of 2x3 renders per config) |
| Cloud masks old vs new, full frame (town and zone, first half-resolution bake) | 0 pixels differ |
| Cloud masks old vs new, sky alone at 800x450 in rain (cloud bucket 2) | 217 of 360,000 pixels differ (cutoff-edge texels); the first half-resolution bake differed in 2,144 |
| Replay auto-inert on vs off, base pass, three sessions | town 1,030 -> 987 and 1,366 -> 1,266 draws; western slope 559 -> 517; 0 pixels differ in each |
| Grass LOD on vs off, town 480x270 | 656 of 129,600 pixels differ (distant blades) |
| Grass LOD on vs off, western slope | 0 pixels differ in that view; no measurable time change |

Software rasterisation has no hierarchical depth, so the render-order half of the sky change cannot show here, and
480x270 hides fill cost behind geometry (town barely moved: 6.84 s -> 6.67 s). **Not measured:** real-device FPS.
On a phone-sized drawing buffer (2-3 M pixels) the sky masks alone were ~70 M texture reads per frame before this.

**Still the largest outdoor multipliers, not changed here:** the held/shell replays (in the wilderness the shell pass
is ~40% of all draws, nearly all of it the x-ray replay, not shells), and town's 3 M triangles. Two universal (not
outdoor-only) costs worth an A/B on a real device: the canvas is created with `antialias: true` although, with
outlines on (the default), only the full-screen composite quad is drawn to it, and `preserveDrawingBuffer: true`
(kept for Pixel Probe captures) forces a full-frame copy per frame on many mobile GPUs.

## 14 Nov 2026: Harlyao night-march planner and avatar churn

The commander beacon also called `CalendarSystem.timeDebugSnapshot()` through `civilDay()` every render frame. That diagnostics call formats dates and modal previews and scans UI state; `civilDay()` now reads the same live absolute `calendar.day` directly, retaining the diagnostics fallback only before the calendar is wired. The actual per-frame `commanderTarget()` beacon path now uses only the active-hour check and never resolves the daily route or full calendar snapshot.

The Harlyao army already simulates as twenty data-only agents outside its detailed bubble. A further unnecessary cost was found: while the active march zone was unloaded and no portraits were retained, the 0.2 s controller still replanned every soldier despite abstract positions only advancing every `offChunkTickSeconds` (1 s). The controller now skips those intermediate planning passes, retaining elapsed travel time, daily-route checks and the full 0.2 s wake/combat cadence when near.

On obstructed arrival tiles, `makeEntity` could repeatedly construct, ghostify and dispose a full portrait without a valid spawn. Each failed agent now backs off 1/2/4/8/16 seconds while it remains in the same eight-tile search neighborhood; arriving in a new neighborhood or re-entering the zone permits an immediate retry. While the player briefly leaves the same-zone 24-tile release boundary, detached dormant rigs are retained for twelve seconds instead of three to avoid rapid reallocation. Leaving the march zone still retires them after three seconds. The existing avatar/weapon materials are restored on real disposal, and dormant roots remain detached from the scene.

`HarlyaoNightMarch.debugSnapshot()` / `formatDebug()` report `abstractPlannerSkips`, `blockedPlacements` and `blockedBuildSkips` for mobile testing. The existing Pixel Probe report adapter now includes those counts and coarse ticks, so mobile users can verify the optimization without a console. The production-controller regression now covers travel, blocked retries and warm wakes. **Not measured:** GPU/browser frame time or peak memory on a physical device. Warm caching retains dormant JavaScript/Three resources longer in exchange for avoiding rebuilds; it does not add scene draw calls during dormancy.

## 14 Nov 2026: NPC-vs-NPC duels are staged when the player is not involved

Ecology fights (bandits vs tribe hunters vs predators) ran the same pipeline as a bandit fighting the player: slot/queue-ring spacing buckets, quick-attack condition builds, a per-frame 3D `meleeHit` probe through every lunge, a 3D strike cone and afflictions. `js/combat/npc-duel-staging.js` (`window.NpcDuelStaging`) now replaces the melee decision step for a fighter whose duel has no player involvement (player more than 6 tiles from both fighters, re-staging past 7.5; neither hit by the player/companion in the last 6 s). Swings are still real combo steps (pose, capped lunge, trail, audio), resolved with a 2D reach/cone test; defenders sometimes play a real `EnemyDodge` roll (`stageDodge`). When both rigs are offscreen-asleep, exchanges are resolved abstractly with no swing. `NpcDuelStaging.setEnabled(false)` is the A/B switch; `snapshot()` has the counters. Separately, `meleeHit` probes (`debug:false`: lunge halts, HUD reticle, targetable scans) no longer allocate solution vectors.

Ranged troops and Flaskers are staged too. A staged archer's sight check refreshes every 900 ms instead of whenever either fighter moves (in a duel both move, so the 80 ms movement-invalidated cache recomputed scene raycasts and a scan over every hostile almost every frame). Aim pitch comes from ground heights instead of two portrait hitboxes per frame, and its arrows (`stagedTarget`) test only their target and the player instead of every hostile on every flight frame. Offscreen, volleys and flask throws are abstract rolls: the same load/throw cadence and stamina, with damage (or the flask recipe) applied directly.

**Not measured:** frame time on a device during a camp fight. Witch, lich and headtaker AIs are not staged.

## 14 Nov 2026: failed cliff-entry searches have a retry delay

A failed climb-entry search can be requested every movement update. For the same entry and start tile, scheduled NPCs wait 750 ms and creatures wait 1.2 seconds before repeating the search. A different entry, different start tile, or rebuilt route can search immediately. Pixel Probe reports skipped retries, and the cliff-route test exercises recovery when an obstacle clears.

## 14 Nov 2026: hand pose callbacks without GPU draws

The direct hand sync and free-hand forearm alignment meshes use empty draw ranges. Three.js r128 calls their pose hooks in render order and skips the two invisible triangle draws per rig in each pass that processes both meshes. The dance render hook can reset wrist rotations on a later pass, so forearm alignment still runs after it on eligible passes.

## 13 Nov 2026: browser HUD DOM/style invalidation audit (in progress)

The Chrome capture supplied by the player included approximately **1,414 ms of Recalculate Style** across the selected interval. This is cumulative browser time, not an isolated self-time measurement for one HUD module. Two confirmed code-level causes of avoidable invalidation in the UI layer were:

- The timed-effect strip scanned all countdown/fraction elements again for every active effect on every refresh (quadratic DOM selector work), while assigning unchanged `display` and `width` inline styles. It now caches child references per structural rebuild, compares before writing, and quantizes width to 0.1 percentage points for countdown stability. The mobile Pixel Probe reports real and skipped writes.
- The contextual action prompt rebuilt identical button HTML, classes, styles, and pointer handler closures on repeated show/update calls (notably the fishing interaction). Its DOM is now updated only when contents change; stable handlers dispatch the latest callbacks. The desktop status pill also avoids redundant `display` assignments.

No Three.js render function was changed. **Not yet measured:** device/browser `Recalculate Style` time after this patch; the Pixel Probe write counters establish mutation frequency, not a replacement for an A/B Chrome Performance capture.

## 13 Nov 2026: den entrance collision now reuses translated authored colliders

A Chrome Performance capture at approximately 8 FPS on the wilderness slope showed
`denEntranceCollisionState` near the top of Bottom-up (about 909 ms self time during
the selected recording). `TilePathfinding.findPath` called collision predicates
often enough to expose the per-query locale scan and world-rectangle allocation.
This is CPU work, not an indication that den meshes are expensive to draw.

- `ZoneDenTotemFeatures.denEntranceCollisionState` now caches each den's translated
  colliders in a `WeakMap`, with a conservative union bound that includes authored
  objects **outside** the den footprint. Position, dimensions, entrance template,
  mouth anchor, or locale source changes force recomputation; dead den objects
  are not retained. `GridTileAccessors` skips tile tests outside the union.
- `LocalDBOverrides.getRuntimeOverride` retains a read-only parsed locale source
  for gameplay, invalidated on same-tab edits and cross-tab `storage` events.
  The editor's `getOverride` intentionally retains its fresh-read behavior.
  Repository templates are loaded separately so switching back from local mode
  cannot leave editor-authored collisions as the repo fallback.
- Mobile Pixel Probe reports cache hits, builds and invalidations; the authored
  den collision regression tests exercise 600 repeated checks, relocation,
  resizing, template changes, local edits, and external furniture colliders.
  A direct runtime test with both checked-in templates also passed 2,000
  repeated cached reads plus source/geometry invalidation scenarios.

**Not measured:** new physical-device FPS, frame time, or Chrome profiler self
time after the change. Reprofile the same wilderness view to measure the effect,
then investigate style recalculation and held-overlay render work separately.


Read this before you start chasing a "the game gets slow, especially in the wilderness after fights" report.
It records what was measured, what turned out to be the cause, and — just as important — what looked like a
cause and was **not**, so nobody spends another session re-ruling those out.

Everything below was measured in the headless harness (see
[`.claude/skills/headless-game-test/SKILL.md`](../../.claude/skills/headless-game-test/SKILL.md)) unless it says
"real hardware". The sandbox has no GPU: WebGL is software-rendered at roughly one frame per second. **Draw
call, triangle, scene-object and heap counts are exact. Millisecond figures are only good for comparing two
conditions on the same machine; they are not what a player sees.** Counts come from `renderer.info`; JS time
comes from CDP CPU profiles. One headless world per run, and bandit/tribe camps are random, so repeat anything
close before trusting it.

## 12 Nov 2026: large wilderness meshes split into cells (mesa tiers, cliff decals, bedrock)

What the near-only replays (next entry) still resubmitted in the wilderness was a handful of zone-spanning meshes whose
bounds always reach in front of the actor. They also sat whole in the real draw whenever any corner was on screen.

- `zone-plateau-mesa.js`'s render batching left any source above 6,000 triangles as its own draw. Those sources (the
  largest `plateau_mesa_tier` meshes, up to ~37 k triangles and two materials, and the transparent
  `cliff-handhold-decals` mesh, ~25 k) are now cut into the same 24x24 cells as the merged batches
  (`splitMesaGeometry`): indexed per-cell geometries, material slots and triangle order preserved, source hidden behind
  them exactly like a batched source, so cliff/height sampling and occlusion raycasts still use the untouched source.
  Parts stay at the source's origin, so the decals' transparent sort position is unchanged.
  `ZonePlateauMesa.setLargeMesaSplitEnabled(false)` is the A/B switch (next build/rebuild);
  `mesaBatchSnapshot()` has `splitMeshes` / `splitParts`.
- `wilderness-bedrock.js` opts its one zone-wide slab into `TerrainRenderChunks` (`terrainRenderChunkEligible`); the
  chunker no longer requires `receiveShadow` for an explicit opt-in.
- `scripts/test-zone-plateau-mesa-large-split.js` (real three r128, like the batching test).

Same frozen frame, one base + shell frame, each step applied in turn (headless, exact counts):

| View | Triangles: before -> mesa/decal split -> + bedrock | Draw calls | Pixels |
| --- | --- | --- | --- |
| Western slope, two actor groups | 1,132,011 -> 672,499 -> 599,310 | 740 -> 749 -> 778 | colour and depth identical |
| Cloud forest | 1,576,860 -> 1,252,604 -> (no bedrock mesh of 12 k+) | 1,088 -> 1,096 | colour and depth identical |

Western slope: 9 sources became 150 parts and the bedrock 81 chunks. The live game frame there is now about 598 k
triangles; the first wilderness census (before any of today's work) was 1.51 M at the same spot.

**Not measured:** real-device FPS. Bedrock's 81 chunks cost 29 draw calls for about 73 k triangles saved per frame;
if draw calls turn out to matter more on a device, that opt-in is the first thing to revisit.

## 12 Nov 2026: held/shell replays rebuild only near depth and restore by depth copy

The fix for "replays are the multiplier" (see the entries below). Wilderness numbers first, because nothing earlier
helped there: the western slope's real world draw was already only about 270 k triangles, and 75% of its 1.5 M frame was
five replays resubmitting mesa tiers, snow patches and cliff decor that sit *behind* the actors.

An x-ray group clears depth in its scissor and redraws the scene so its held parts can be tested against "everything
except the floor they stand on". Only occluders nearer than those parts can change that test. Now:

- `js/scissor-depth-snapshot.js` (`ScissorDepthSnapshot.save/restore`) copies the replay rectangle's depth out of the
  current render target and back with WebGL2 `blitFramebuffer`, into one depth(-stencil) renderbuffer per renderer.
  Supported only for an offscreen single-sample target with a depth texture (the main scene target while outlines are
  on). One `getError` check per allocation; any failure disables it for that renderer.
- `held-object-render-order.js`: with a snapshot taken, each group's depth rebuild hides bounded objects whose whole
  bounding box is farther than the group's farthest held part plus 1.5 units (`hideBeyondViewDepth`,
  `replayFarViewDepth`). The base replay's ground-restore draw and the shell replay's full "final depth restore" draw
  are replaced by the depth copy plus a depth-only redraw of the held parts. Unbounded held parts (skinned, instanced)
  skip the far cull but still get the copy.
- No snapshot support (WebGL1, outlines off so the scene draws straight to the canvas, a failed restore) runs the
  original path unchanged. `HeldObjectRenderOrder.setNearReplayEnabled(false)` is the A/B switch; `snapshot()` has
  `nearReplaySnapshots`, `nearReplayFarCulled`, `nearReplayFallbacks`, `lastNearReplayFarDepth`.
- `scripts/test-held-near-replay-depth-snapshot.js` runs the snapshot module against a recording GL fake and the
  compositor with and without snapshot support.

Same frozen frame, new path on vs off (headless, exact counts, one base + shell frame):

| View | Triangles off -> on | Draw calls off -> on | Colour |
| --- | --- | --- | --- |
| Western slope, player only | 1,013,776 -> 637,371 | 664 -> 460 | identical |
| Western slope, two actor groups | 1,725,600 -> 1,338,799 | 954 -> 771 | 110 px differ (see below) |
| Cloud forest (sphere test, before the box refinement) | 2,819,372 -> 1,817,442 | 1,376 -> 969 | identical, depth identical |
| Town, quiet | 2,942,401 -> 1,804,340 | 1,725 -> 1,104 | identical |
| Town, crowded (4 groups, 54% scissor) | 5,329,973 -> 3,396,496 | 2,948 -> 1,770 | identical |

**The differing pixels are the old path's bug.** On the slope the old path drew faint horizontal streaks across a
cliff base inside the replay rectangle. Against a reference frame with every held-overlay mesh hidden (so no replay
runs at all), the new path matched the reference in all 110 differing pixels and the old path in none; the two
references were identical to each other. A crowded town frame that differed (142 pixels along the bottom edge) scored
the same way: 142 of 142 matched the reference with the new path, none with the old. The base pass alone was identical on and off, and the far cull made no pixel
difference, so the streaks came from the old path's depth after a replay (a hole where filtered floor was not put
back), which the outline pass then drew through. The depth copy restores exactly what was there.

Depth after the frame does differ inside the rectangle (a few hundred pixels around the held parts): the old path left
forced cutout/cover depth behind there (PNG avatar silhouettes, water, snow, grass), the new one leaves the scene's
real depth, the same as everywhere outside the rectangle. In the game `PngPlaneOutlineOccluder.renderDepth` writes the
PNG silhouettes for the whole screen right afterwards.

**What still sits in a wilderness rebuild:** a handful of zone-spanning meshes whose box always reaches in front of the
actor: the largest `plateau_mesa_tier` meshes (up to 37 k triangles, multi-material, so the terrain chunker skips
them), `cliff-handhold-dec` (one 23-27 k mesh), `wilderness_bedrock` (one 14-15 k mesh) and the three cloud depth
masks. Splitting those spatially is the next step for both the real draw and the rebuilds.

**Not measured:** real-device FPS, and whether every mobile driver accepts a depth-stencil blit (it falls back if the
first one reports an error).

## 12 Nov 2026: town ground meshes now go through the terrain chunker; roots and bricks measured

**Terrain.** `terrain-render-chunks.js` only split meshes of 60,000+ triangles (sized for 200x200 wilderness zones). The
town's ground meshes are 47.9 k, 31.6 k, 21.9 k (path surface) and 17.4 k triangles, each spanning the whole map, so they
were single draws in every pass that neither the camera nor a scissored replay could drop: about 743 k triangles per
frame in a crowded town view. `MIN_SOURCE_TRIANGLES` is now 12,000 (about one 24x24 cell of subdivided floor; a mesh
must still span two cells). Town: 4 meshes became 35 chunks. Measured on one frozen frame, before and after the split:
3,048,582 -> 2,782,482 triangles, 1,599 -> 1,630 draw calls, **0 of 90,000 pixels differ**. The same meshes already
went through this chunker in large wilderness zones (the held replays, path binding and `onTerrainGeometryReady` all
handle it), which is why only the threshold changed. Not checked in-game: the farm and interiors, where any
material-ID-layer floor of 12 k+ triangles spanning two cells now splits too.

**Surface roots (measured, not changed).** The temple's `cornerFill` root layer (`config/pieces/temple.json`: 48
strands per surface on 9 surfaces, radius 0.2, length 12) is 432 strands and about 198 k triangles, roughly 460 per
strand (5 sides, a ring every 0.14 units). Standing beside the temple it is all in view and inside the replay scissor,
so it was drawn in the world pass, the shell outline pass and six replays: about 1.0-1.2 M triangles per frame, the
largest single item in that view. It is not a culling problem (each mesh is a 2-4 unit sphere and cullable). The
strands follow sinusoidal curl with about ten rings per wavelength; halving the ring count would save about 2x with a
visible change to thick, authored art, so this is left as an art decision: lower `count` in the recipe, or accept a
coarser ring spacing in `appendCornerGrowth`.

**Bricks (measured, not changed).** Still the largest steady cost: `Roughbrick1.glb` is 70 triangles and has no
pre-baked reduced variant (only `cave_small_optimized60.glb` exists in `assets/models`). After culling, a crowded town
view still draws about 1.5 M brick triangles per frame. A Geometry Workshop bake of the brick is the remaining lever.

**Replays are the multiplier for everything near the player.** That view ran six scissored replays per frame (two
base and two shell elevation groups), each resubmitting whatever sits inside a 10-25% scissor. A depth save/restore
for the scissor rectangle (WebGL2 `blitFramebuffer`) with a near-only occluder set would remove most of that, but it
rewrites the core of `held-object-render-order.js`; not attempted.

## 12 Nov 2026: farm/town grass drawn as camera-cullable chunks

Second fix from the census below. Farm grass, farm weeds, town grass and the town border grass are each one
InstancedMesh spanning the whole map with `frustumCulled = false`, so a bounding sphere around one covers everything.
Several systems write to those meshes (hoe/seed/shovel refills, `BuildingGrassSuppression` footprint compaction, town
height followers, the Settings > Grass toggle), so they were **not** split at build time.

- `js/grass-billboard-render-chunks.js`: a registered source mesh stays the single authority. For the synchronous
  world render only it is hidden and a holder of per-cell InstancedMeshes (8x8 tiles, sharing its geometry and
  material) is shown instead; the source is restored in `renderWorldPasses`' `finally`. Chunks are re-partitioned only
  when the source's instance buffer, count or geometry change (4 rebuilds over a whole town load here; steady state is
  zero). They carry no `isBillboard` tag, so footprint/height writers never touch them, and they do not answer
  raycasts. Every other renderer still sees the plain source. `GrassBillboardRenderChunks.setEnabled(false)` is the A/B
  switch; `snapshot()` reports sources, chunks and rebuilds.
- The chunks are tagged through `InstancedMeshBounds`, so `InstancedMeshViewCull` drops off-camera ones and the
  held/shell replay cull drops ones outside the scissor. Town: 84,066 blade planes in 122 chunks.
- Wilderness grass and rich-foliage chunks were already split with authored geometry bounds; they are now flagged
  `hobunjiAuthoredInstanceBounds`, which lets the replay cull trust those bounds (before, every InstancedMesh stayed in
  every replay).

Measured headless in a crowded town (NPCs out, large held-item scissor; a heavier scene than the census below, so
compare within this table only). Same session, same view, each switch flipped alone; triangles and draw calls for one
base + shell frame:

| Configuration | Triangles | Draw calls |
| --- | --- | --- |
| Everything on | 5,062,562 | 2,509 |
| Grass chunks off | 6,181,632 | 2,340 |
| Camera cull off | 5,426,490 | 2,598 |
| Replay cull off (the pre-existing one too) | 7,299,234 | 5,108 |
| All three off | 9,929,352 | 4,928 |

The frame was **pixel-identical** with all three on and all three off (0 of 90,000 pixels differ); this run does apply
the camera cull and the grass swap. In the quieter first measurement of the same session, grass went from 168 k to
80 k triangles in the real draw and from 168 k to 50-60 k in each replay. Software-raster frame time with grass chunks
on vs off was about 2.4-3.0 s vs 8.6 s, which repeats the grass sensitivity noted below and is likely exaggerated by
SwiftShader.

**Not measured:** real-device FPS, and the farm itself (the harness starts in town; the farm meshes go through the
same registration and the unit test covers refills). Chunking costs draw calls: 122 chunk meshes replace 2 grass
meshes, of which roughly 30-50 are submitted per pass in this view.

**Harness traps found here:** NPC portrait renders also match "no override, all layers, render target", so pick the
scene to time by `GridTileAccessors.getActiveScene()`, not by the last such render; and a synchronous harness frame
bypasses `renderWorldPasses`, so call the same `suspendForRender` pairs around it or the culls are not exercised.

## 12 Nov 2026: instanced bricks now leave the camera pass and the depth replays

First fix from the census below. Same town view, player only, headless, exact counts:

| | Before | After |
| --- | --- | --- |
| Triangles per frame | 3,899,054 | 1,985,674 |
| Draw calls per frame | 839 | 624 |
| Real world draw | 941,644 | 626,364 |
| Each full depth replay | ~900,000 | ~390,000 |

A synchronous base + shell frame read back from the main target was **pixel-identical** with the replay cull on and
off (0 of 90,000 pixels differ). That first check did not run the camera cull (the harness frame bypassed
`renderWorldPasses`); the grass entry above repeats it with every cull applied.

- The sphere around all of a mesh's instances that `WallBuilder` kept for its raycast early-out now lives in
  `js/instanced-mesh-bounds.js` (`InstancedMeshBounds.localSphere/worldSphere/tag/forEachTracked`). Built wall meshes are
  tagged `userData.hobunjiInstanceBounds` and tracked through weak references.
- `js/instanced-mesh-view-cull.js` hides tagged meshes whose sphere is outside the camera for the synchronous world
  render only, restored in `renderWorldPasses`' `finally` (same contract as `NpcViewFrustumCull`). In the measured view
  51 of 73 brick meshes (5,375 of 8,653 bricks) were hidden. `InstancedMeshViewCull.setEnabled(false)` is the A/B
  switch; `snapshot()` reports counts.
- `held-object-render-order.js`'s replay cull now accepts those tagged instanced meshes (16 culled, 4 kept per replay
  here) and drops sky shells tagged `hobunjiDepthReplayInert` whose material cannot write depth (sky dome and the three
  visible cloud shells; the cloud depth masks stay in). `snapshot()` has `lastReplayInstancedCulled/Kept` and
  `lastReplayInert`.
- `scripts/test-instanced-mesh-render-cull.js` runs every piece.

**Not measured:** real-device FPS. **What was left in each replay** (about 390 k): grass billboards 168 k (two
whole-town instanced meshes; addressed by the grass entry above), whole-map
terrain meshes 97 k, and the 3 or 4 large wall meshes whose sphere crosses the scissor (66 k). Wall meshes are one per
build call, so a big building is all-or-nothing for both culls; splitting them spatially is the next step for bricks.

## 12 Nov 2026: where a quiet frame's triangles go (town, player only)

Question: what has always kept the game slow even with nothing happening? Measured in the headless harness at 400x225,
pixel ratio 1, in town right after load (player and one hound, before the NPCs arrive). Counts are exact; see the
caveats on timings at the end.

**One frame is 3.90 M triangles in 839 draw calls, and only 0.94 M of them are the picture.**

| Inner render (segmented with `scene.onBeforeRender`) | Triangles | Calls |
| --- | --- | --- |
| Real world draw | 941,644 | 397 |
| Real shell outline pass (layer 1) | 55,862 | 65 |
| PNG occluder depth | 5,592 | 4 |
| Three scissored replays of nearly the whole world (held/foot depth, shell x-ray depth, depth restore) | 3 x ~900,000 | 110-125 each |
| Ground replay (layer 28) | 167,954 | 15 |
| Hands + feet themselves (overlay, shell) | 2 x 7,280 | 4 each |

So **74% of the triangles in a frame are depth replays whose only purpose is to sort the player's two hands and two
feet (7,280 triangles) against the ground**, into a scissor rectangle covering 3-3.5% of the screen. Hiding those four
meshes drops the frame from 3.89 M to 1.00 M triangles (462 calls). The replay cull does hide 1,358 objects outside the
scissor, but `isReplayCullable` refuses anything that is an `InstancedMesh`, has `frustumCulled === false` or has
children, and those are exactly the heavy ones: every brick, every grass blade, the whole-map terrain meshes and the sky
domes are resubmitted in all three replays. The scissor saves pixels, not vertices.

Wilderness (`map_western_slope`, one burrow NPC nearby) shows the same shape: 1.98 M triangles per frame, about 0.3 M in
the real draw and about 1.6 M in five replays (80%).

**What the real 0.94 M world draw is made of:**

- **Bricks, 567,350 (60%).** `Roughbrick1.glb` is 70 triangles and every wall and path brick is its own instance: 8,653
  instances (5,797 wall, 1,793 + 1,063 path). `MeshStandardMaterial`, `frustumCulled = false`, no per-chunk bounds, so
  all of them are drawn whatever the camera sees; 27% had their origin inside the view frustum.
- **Grass billboards, 168,132 (18%).** 84,066 instanced quads in two meshes (14 crossed pairs per tile),
  `frustumCulled = false`; 20% inside the view frustum.
- Terrain 97 k, sky 31 k (seven 64x36 spheres), surface roots 29 k, shingles 17 k. Player rig about 20 k.
- Trees did not make the list: they are separate culled meshes (about 920 hidden by frustum culling in this view), so
  leaves are not the base cost here. Not measured in a dense forest view.

**Depth complexity** (every mesh drawn additively with no depth test): mean 22 layers per pixel, p95 43, max 109. Sky
is 7 full-screen layers on every pixel (sky dome, three cloud depth masks, three cloud shells), bricks 2.5, grass 1.85,
shingles/log walls 1.4 (10 where they cover), terrain 0.7, house pieces and the rest about 8. This is an upper bound on
overdraw, not shaded fragments: depth testing rejects much of it.

**Ruled out:** shadows (the map is enabled but no shadow pass ran: zero shadow draws in any scene measured), and
render-side JavaScript (a CPU profile of the frame is over 98% inside the GL process; scene traversal and the replay
classification are a few ms).

**Software-raster timings (relative only).** Synchronous base + shell frame, `gl.finish()` plus a one-pixel read:
full 4.6-4.8 s; hands/feet hidden (no replays) 1.35-1.44 s; no outline pass 2.78 s; grass hidden 0.61-0.66 s; grass
hidden and no replays 0.22 s; bricks hidden, no measurable change. Forcing `uDensity = 0` (every grass fragment
discarded at once) changed nothing, so the grass cost here is per-instance/primitive work in the software rasteriser,
not shading. That 7x grass figure is very likely exaggerated by SwiftShader and must be checked on a real device with
the existing grass toggle before acting on it; the triangle and pass counts above do not depend on it.

**Crowd scaling, for scale:** the same view about ten minutes later, with town NPCs present, was 6.98 M triangles and
2,384 calls.

**Candidate work, in the order the numbers suggest** (the brick and sky half of (1) is done, see the entry above):
(1) give instanced bricks and grass real per-chunk
bounds so both the camera and the replay cull can drop them, and keep sky domes out of depth replays; (2) a cheaper
brick (a box is 12 triangles) or a distance LOD, and a cheaper material than `MeshStandardMaterial`; (3) chunk the
grass so off-screen tiles are not submitted; (4) see whether hands/feet can be depth-sorted without redrawing the
world (the 3% scissor suggests a small local proxy would do).

### Measurement traps (12 Nov 2026)

- **Wrapping `renderer.render` on the instance attributes the replays to the outer pass.** `held-object-render-order.js`
  wraps below that and calls the raw render several times inside one "shell outline" call, which made the shell pass look
  like 1.88 M triangles when the real one is 56 k. Segment with `scene.onBeforeRender` and attribute triangles by wrapping
  `renderer.renderBufferDirect`.
- **`requestAnimationFrame` in this sandbox ticked at a flat 5.0 s per frame** whatever was hidden, so frame intervals
  say nothing. Time a synchronous render instead.
- GL state read in `scene.onBeforeRender` (colour mask) is the previous pass's state; do not label passes with it.

## 12 Nov 2026: swing geometry, melee misses, and strike-triggered saves

A swing can clear vegetation and immediately serialize both the farm layout and world-member state.
Combat kills also awarded Motes, skill XP and weapon mastery or armor XP through separate synchronous
writes of character metadata. The strike paths now update tiles, inventory and progression in memory
and queue the appropriate saves for browser idle. An explicit character save absorbs queued progression
for that character. Backgrounding or leaving flushes pending work.

With the game's Three.js r128, a twelve-frame moving swipe fixture went from four allocated lanes to one,
12 position-buffer writes to one, and 12 color-buffer writes to nine. All 408 world-space vertices agreed
within Float32 precision. Highlight colors still follow the sweep, while the hold updates opacity and
the player position translates the mesh. Enemy ribbons refresh their bounds when reused so the renderer
can cull off-camera swipes.

A horizontal distance check uses the nearest edge of the target box before running the detailed melee
grid. In a fixture of 300 out-of-reach lunge probes this removed all 300 ray and closest-point queries.
A seeded comparison produced identical decisions for 20,000 checks, including 10,000 diagnostic snapshots.
Pixel Probe reports skipped grids and ribbon buffer writes alongside the existing strike CPU timers.
The Chromium launch failed before game boot because its process socket was denied. Device frame times
remain unmeasured.

## 11 Nov 2026: per-NPC rig triangle cost (why a visible crowd is still slow)

Measured in the headless harness with the real game (exact geometry counts, not FPS). One town NPC rig was
**13,396 triangles**, drawn again in every scene pass (base world, held/foot overlay, PNG depth, shell/outline
x-ray replays). Draw calls per rig are small (~6 per pass); the cost is vertex/triangle volume times pass count.
`frustumCulled=false` on every rig mesh means no pass skips a rig on its own; only `NpcViewFrustumCull` hides
fully off-camera ones, so a crowd that is genuinely on screen pays full price in each pass.

- Skinned portrait plane: 28x36 cells, built front *and* back = ~4,000 tris (12,096 verts, non-indexed).
- Pants garment: 64x64 grid = ~8,200 tris (about two thirds of the rig).
- Hands/feet: 13 tiny meshes, negligible.

Change: one shared **mesh budget** (`PNGPlaneAvatar.meshBudget`, table in `png-plane-avatar.js`). Option
`meshBudget: 'npc'` on `buildSinglePlaneAvatarModel` and `PantsGarmentRenderer.attach/attachToLegs` selects it
(`'full'` is the original detail). `npc` budget: portrait plane 20x26 cells, pants 32x32 grid (`handle.segments`),
enemy head-mask grid 34x44, animal/livestock/pet planes clamped to 30 segments. Town NPCs, every `BanditCombat`
humanoid (bandits, ghouls, skeletons), the ancestor statues and all animal planes use it. The player defaults to
`full`; Settings > "Player uses the NPC mesh cap" (stored per device, `hobunji_player_mesh_budget_v1`) switches
the player rig and rebuilds it. Measured in the real game: NPC rig **5,300 tris (-60%)**, enemy portrait plane
12,096 -> 6,240 verts, animal planes (dabinggi-hound) 1,078 -> 434 verts each, player pants 4,225 <-> 1,089 verts
when toggled.

**Not measured:** a real-device FPS gain. The headless whole-frame totals did not change between old and new
(they did not include the NPC passes), so only the per-rig counts above are claimed. Visual check of neck/hip
bend at close range with the coarser grids is still owed. Next levers if still slow: distance-based LOD, dropping
distant NPCs from x-ray/shell/depth replays, and a plain quad for frozen ancestor statues.

### Patterns (11 Nov 2026)

- **Fur-lined hood "missing base pattern" is layer coverage, not a failed pattern.** The base pattern renders
  (identical for every species, 24-49% of pixels on an ordinary hood), but the opaque fur trim sprite covers 84%
  of the base sprite, so only ~16% of the base is visible (5-10% patterned). Fix would be art/layer order, not code.
- **Flaky first-load patterns:** `RepoPatternLibrary.load()` cached a failed/empty load for the whole session and
  fetched with `no-store`, so one failed request left pets/garments unpatterned until reload. It now retries (4 s
  back-off), warns, and revalidates with `no-cache`. `scripts/test-repo-pattern-library-retry.js`.
- Still silent by design: `renderClothingLayers` falls back to plain unpatterned art if the weaver throws, and
  `renderProfileWithWovenPatterns` keeps the first render if every pending pattern composite rejects.

## 10–11 Nov 2026: camera-aimed NPC visual cost and depth replay

An Opera recording of Tzizkhanash reported **2–4 FPS** while looking
across the crowded town, versus **13 FPS** looking at the sky from the
same session. The user independently identified NPCs as the trigger.
These are real on-device FPS observations, but **not** controlled GPU
time measurements; changes of scene coverage and render passes can
contribute. Avoid comparing different camera angles as matched
benchmarks.

The NPC walker visuals include skinned PNG portrait planes, GLB hands,
feet, and pants. Several intentionally set `frustumCulled=false` to
protect moving/deformed vertices. That is safe for correctness, but
Three.js continues submitting them in the world draw and repeated
x-ray/depth renders even when the entire NPC is outside the camera
or an already-scissored depth-repair region.

- `NpcViewFrustumCull` uses a **generous actor-root sphere**, not
  untrustworthy skinned-mesh bind-pose bounds. It suspends complete
  off-camera NPC visual roots *only within the synchronous world-render
  call*, restoring them in `finally` before NPC schedules, collision,
  dialogue and animation update. Near and very large actors retain
  generous bounds. NPC simulation remains fully active.
- Both held-object and shell-outline **local colorless-depth replays**
  now skip unrelated NPC visual roots whose entire conservative sphere
  is outside the group scissor. Meshes belonging to the group being
  reconstructed are explicitly protected; global depth restoration
  and tile/elevation x-ray shader policy remain unchanged. Every
  temporarily hidden rig is restored immediately after its depth draw.
- The PNG occluder registry now checks ancestor visibility, so
  render-suspended NPCs don't force an unnecessary alpha-cutout
  occlusion draw. It retains entries for attached but hidden NPCs and
  prunes only actually detached/despawned portraits.
- Settings > **Performance & diagnostics** includes two mobile-accessible
  A/B controls: default-on *Cull completely off-camera NPC visuals*
  and opt-in *Hide ALL NPC visuals (diagnostic ONLY)*. The latter
  deliberately makes scheduled NPCs visually absent but leaves
  simulation running; turn it off after comparing the **same view**.
  The profiler reports main-view hidden NPCs plus local depth-replay
  skips so a zero-effect case can be distinguished from an actual
  optimization.
- Regressions: `scripts/test-npc-view-frustum-cull.js` and
  `scripts/test-npc-png-depth-ancestor-cull.js` exercise shipping
  helpers, scene ownership, near/oversized actors, camera changes,
  protected x-ray owners, errors, and reversible PNG registry state.

**Tradeoff:** the new culling removes out-of-view visual work, not the
draw cost of NPCs genuinely visible in the current camera view.
The user should compare identical angles with view culling on/off
and with NPC visuals temporarily hidden to quantify the residual
visible-rig cost. Actual per-scene FPS gains are **unmeasured**.

## 10 Nov 2026: held replay, hostile perception and reticle hitbox work

Targeted follow-up to the historical 19–29 ms held replay, 10–12 ms `updateHostiles`
and 2–7.5 ms shoulder reticle baselines below. These changes remove identified
redundant work; those old timings are **not** post-change measurements.

- Held parts proven unable to intersect their holder's same-floor neighborhood now
  retain base world depth. A colorless supplement repairs PNG cutout and protected
  cover depth while skipping ordinary opaque leaves. With only ordinary participants,
  replay uses two passes instead of three, without redrawing opaque terrain in the
  supplement. Real x-ray groups still rebuild depth and restore ground before tint.
  The exception remains the holder's tile plus eight neighbors at its standing floor;
  distant walls and cover continue to occlude. Unknown bounds/ownership and renderers
  without color-mask locking keep the existing conservative path.
- `EnemySearchAI` leases geometry perception for at most 100 ms, staggered across a
  crowd. Range and facing eligibility, movement, cooldowns and attacks remain live.
  Target/area changes query immediately; cached visibility never fabricates updated
  last-seen coordinates. A 60 Hz deterministic moving-crowd fixture performs 318
  geometry queries instead of 1,800 for 30 actors over one second (321 including
  explicit invalidation checks). Tradeoff: a new geometry occluder can take up to
  100 ms to affect perception.
- `RangedWeapons.actorHitbox` now uses the existing game-frame serial shared by AI,
  reticle and projectile consumers. Slow frames no longer expire the old 16 ms cache
  in the middle of a batch. Position changes invalidate within a frame, and standalone
  tools retain their short wall-clock fallback. Hitbox math is unchanged.

Review follow-up: hitbox reuse also validates each portrait ancestor's position,
quaternion, scale and identity, using reusable metadata. Nested rigs invalidate on
parent movement or reparenting within a slow frame; manually managed matrix nodes
use fresh geometry. A composed perception/LOS regression also found that the first
60 ms staggered decision could reuse the inner 80 ms LOS cache and defer a new wall
until the next decision. Due perception decisions now explicitly refresh geometry,
so the two leases cannot stack. Both regressions failed before these fixes.

`test-held-ordinary-depth-budget.js` executes the compositor with ordinary, mixed,
fallback and throwing-renderer fixtures; `test-combat-hotpath-budgets.js` executes
perception and hitbox ownership. Pixel Probe exposes saved depth clears/skipped
leaves, sight queries/reuses and hitbox builds/reuses. Draw savings are CPU
submission counts in controlled fixtures, **not** real-device FPS or GPU timings.
A live headless launch was attempted, but this environment denied Chromium's
process-singleton socket (`Operation not permitted`), before any game page ran.

## 10 Nov 2026: attack-frame hitch investigation — pooled melee swipe ribbons

The shared `Combat.spawnMeleeTrail` path, used by player and humanoid/bandit strike effects, allocated
a new BufferGeometry, index array, position buffer, material and Mesh for **every** displayed
attack ribbon, then disposed them after roughly 0.34 seconds. Multi-affliction bandits can
spawn up to four differently colored ribbons per strike. This is a credible source of
one-frame CPU allocations, GPU buffer uploads and shader state churn **on impact**, but has
not yet been isolated in a real-device trace as the cause of the reported pauses.

The shared combat owner now reuses fully retired ribbon meshes and position buffers across
attacks, resets geometry/colors/opacity for every new hit and keeps at most 64 idle ribbons;
overflow is disposed. A regression fires 70 simultaneous trails and checks distinct live meshes,
the bounded cache, cross-scene reuse and scene cleanup. The existing Performance Profiler now
measures separately the **player** and **enemy** strike callbacks; Pixel Probe shows their last
and peak measured CPU milliseconds alongside GPU ribbon allocation/reuse totals. Timings
appear only with the profiler enabled; they do not include GPU render time.

**Follow-up observation:** the freeze also occurs on swings that miss. Bandits create their
swoosh ribbons before hit testing, so those attacks still exercise the pooled path.
The new regression explicitly fires a missed hostile attack without damage and confirms
the ribbon is recycled. Additionally, the bandit weapon-pose update measures its own CPU
time while the swing or recovery is active (with Performance Profiler enabled); Pixel Probe
reports the peak/last per-bandit pose cost. No production FPS improvement is claimed.

**Important distinction:** `GameFeel.hitStop` deliberately slows simulation by up to 0.14 s
on certain hits while rendering should continue. A perceived animation pause at the
impact frame is not proof of a GPU or JS stall; **a completely missed attack does not
explain itself through hit-stop**. Compare hardware frame time, the new swing-pose profile,
strike callback max and hit-stop events before declaring a full freeze fixed.

## 10 Nov 2026: creature combat burst particle batching

Grehlr stink spray emitted one Three.js tetrahedron Mesh per droplet; Voorg-Ass Rear Kick emitted
18 separate tetrahedron Meshes (nine of each earth shade). Each was separately visited by scene
render passes even though the geometry and materials were already shared.

`Combat.animalAttacks.createParticleBatch` now provides a single instanced draw per material,
with per-attack lifetime, transform, death and cancellation ownership unchanged. Both attacks
use it where supported and fall back to their existing individual-mesh path otherwise.
In a synthetic renderer contract test, one active Grehlr spray uses one submitted mesh,
and the 18-particle Voorg kick uses two instead of 18. Instance buffers are released on
attack completion/cancellation. This is a **draw-call-count improvement**, not a real-device
FPS measurement. It is independent of the larger shell-outline and enemy AI costs above.

## What the symptom turned out to be

"Slow in the wilderness, gets worse after fights, never recovers" had **two** causes, both fixed:

| Cause | Why it was invisible | Fixed by |
| --- | --- | --- |
| A settled, un-looted bandit corpse keeps its whole humanoid rig forever (~90 scene objects, ~50 draw calls each, in every render pass). | Wildlife corpses stream to data (`isStreamableCorpse`), but it excludes `isBandit`, so fights piled up bodies that never went away. | `Oolnokk/HobunjiHollowUnity#1465` — `docs/js/bandit-corpse-retirement.js` |
| The inactive-zone cache could not evict any zone that had a bandit in it, so zones stayed built (~175 MB each). | `zoneEvictionBlocker` treats every bandit, alive or dead, as a resident rig; one or two idle bandits per zone pinned all four zones. | `Oolnokk/HobunjiHollowUnity#1469` — `docs/js/zone-bandit-release.js` |

Numbers (headless, per frame):

- 30 bandits killed through the real death path: draw calls 252 (empty arena) → ~1,700–1,900 alive → **1,864 five
  minutes after every one was dead** (no decay at all; the alive and after figures come from separate runs, which
  differed by about 10%). After #1465 and walking away: 734 draw calls and 778 scene objects instead of 1,864 and
  2,962.
- Four wilderness zones visited with a return to town between each: before #1469 all four stayed built and the JS
  heap (after a forced GC) went 319 → 1,026 MB; after, one zone stayed built and the heap ended at 796 MB.

### Barbarians (Porakaneki / Omgurku hunters) are covered by both fixes

They *look* like a separate system, and parts of their lifecycle are, but their corpses and zone residency go
through the bandit path:

- They are built by `BanditCombat.makeEntity`, which sets `isBandit: true` unconditionally; the tribe flags
  (`isTribeHunter`, `tribeId`, older `isPorakanekiHunter`) are merged in afterwards and do not clear it. Verified
  in-game on 11 materialized hunters: `isBandit: true`, `isTribeHunter: true`, no `keepCorpseAfterLoot`, no
  `lootHoldSeconds`.
- A hunter that dies while materialized (player in its chunk) becomes an ordinary corpse and the tribe update
  loop then skips it for good (`if (hunter.entity?.health <= 0 …) return`), so nothing ever tears it down. Only an
  off-screen death (`slayHunter`) leaves no body, and only those are ever replaced (`replaceSlainResidents`).
- **What *is* different:** a *living* hunter the player moves away from is hidden under
  `__porakaneki_dormant__:<zone>` and torn down 3 s later (`retireDormantEntity`). While dormant its `areaId` does
  not match the zone, so it is never a zone resident and never pins eviction.
- Camps are large: a small camp has 13–15 residents (15–17 hunter records) and a chief camp 6, against 2–4 bandits in
  a bandit camp, and all four wilderness zones had at least one Porakaneki camp. That, not a different mechanism, is why barbarian fights dwarf bandit
  ones.
- Measured: 11 tribe hunters killed, player walked away: the default corpse cap swapped 5 of 11 (the other 6 keep
  rigs by design); with the cap lifted 11 of 11. Leaving the zone then released all 11 and evicted it (642
  materials, 257 textures freed). No page errors, and re-entering was fine.
- Loose end, harmless so far: after the release the tribe's own camp record still says `materialized: 11`, i.e.
  `hunter.entity` still points at the despawned dead entities. The 11 stay dead (as before) and nothing throws, but
  the entity objects themselves are retained by the camp record.

## Looked like the cause, was not

| Suspect | Verdict | Evidence |
| --- | --- | --- |
| **The player's character data** (a save with ~400 KB of woven clothing, 15 embedded PNGs, 8 stable creatures, a companion and a mount). | Not the cause. | The same world with that character and with a default one: draw calls 1,338 vs 1,870, triangles 4.0 M vs 4.4 M, heap 298 vs 441 MB. The custom character was not heavier. |
| **The wilderness terrain / zone scene itself.** | Not the cause. | Standing idle in a built zone: 571 draw calls and 0.87 M triangles per frame, lighter than the town (1.3–1.9 k, ~4 M). The cost is entities (bandits, tribes, corpses), not ground, foliage or cliffs. |
| **"The town gets 2.7× heavier after visiting the wilderness."** | Artifact. | In the headless run the opening-story sequence finishes late and spawns a companion and an armed Spearhead in town at about the same moment. Visiting a zone does not do it. |
| **The dev arena's "Kill All" button as a way to kill bandits.** | Does not kill. | It makes one `damageCreature(c, c.health)` call per bandit, which dodge frames, damage blocking and multipliers reject: 29 of 30 were still alive and fully active 5 minutes later. "Cost after Kill All" measurements are measurements of living bandits. Use `damageCreature(c, big, x, y, 0, { environmentalImpact: true })` to kill through the real death path. |
| **Outline passes as the cause of the *persistent* slowdown.** | Not that cause, but see "Real but not fixed". | Toggling outlines showed no clear effect in a town test (the scene was still loading between the two phases, so the comparison was noisy); the cost shows when many outlined characters are present. |
| **Wildlife not being evicted.** | Works. | Wildlife drops to data at trim time (`releaseResidentRigs`); in the zones that stayed built the only pins were bandits. |

### Measurement traps (these produced wrong conclusions at least once)

- **`renderer.info` is reset on every `render()` call**, so reading it after a frame shows only the last pass
  (typically `calls: 1, triangles: 2`, the fullscreen composite). Set `renderer.info.autoReset = false` and reset it
  yourself once per frame. Note `info.reset()` also increments `info.render.frame`, so that counter is *not* a render
  count.
- **The `[outline-perf]` log lines are totals over a logging window, not per frame.** `base 6x` is six passes in
  the window.
- **`PerfProfiler` subsystem averages are not windowed per phase**; two phases printed identical numbers. Use a CDP
  CPU profile per phase instead.
- **Do not wrap `THREE.WebGLRenderer` from an init script** (it breaks `dynamic-surfaces.js`, already in AGENTS.md).
  Hook `window.__hobunjiGameRenderer.render` after it exists.
- **Wait out the opening story.** With `?skipIntro=1&skipRescue=1&skipMeeting=1` it still completes in the background
  (log line `opening sequence complete`), and then teleports the player to town about a minute later, which looks
  exactly like "the player got bounced out of the zone". Wait for that line plus ~100 s before entering anything.
- **The wilderness is locked until the farm tour is done.** `enterZone` returns silently (with a toast) otherwise.
  In a throwaway test profile, `OpeningStoryCutscene.updateStory(profile, { farmTourComplete: true })` unlocks it;
  setting the legacy localStorage key does not, because the world's saved story record wins.
- **A zone's entry tile is its exit tile** (e.g. `map_western_slope` is 48,20), so `enterZoneDebug(zone)` with no
  coordinates drops the player on the exit gate. Pass an interior tile.
- **Screenshots time out in the wilderness** (a software-GL frame can take more than 30 s). Make them optional.
- **Bandit counts in a zone drain on their own** (several down to 0 within about a minute with the player idle,
  without leaving corpses). That is existing behaviour and its cause was not investigated; it is why the number of
  bandits pinning a zone varied between runs. Camps themselves (the `BanditCamps` records) stay.
- Piping a log watcher through `cut` buffers it and delivers nothing for minutes; use `grep --line-buffered` only.

## Heap growth across zone visits (retainers found and mostly fixed)

After #1469 only one zone stays built, but the JS heap still climbed with every visit. This was run to ground with heap
snapshots. Read the method first; two earlier readings of this problem were wrong.

**Method that worked.** Eight visits (each of the four zones twice: 25 s in the zone, back to town, 16 s for the trim)
after the opening story. Three full heap snapshots (`HeapProfiler.takeHeapSnapshot`, after two forced GCs): baseline,
after visit 4, after visit 8. V8 object ids are stable inside one process and a new object always gets an id above the
previous snapshot's maximum, so "created during visits 1-4 and still alive after visit 8" is `id in (max0, max1]` in the
last snapshot. Group those by their shortest retaining path from the GC roots (BFS over strong edges; skip weak and
shortcut edges) and look at which named properties and closure variables sit on the path. Snapshots are 450-950 MB
files, so parse them with a streaming reader, not `JSON.parse`. Allocation-site profiles (`HeapProfiler.startSampling`)
say *who allocated* the surviving bytes, not *who holds them*; they sent this investigation to the wrong modules for a
while (water outline, terrain geometry) because those allocate a lot of data that is then correctly freed.

**Numbers.** Surviving objects created in visits 1-4 and alive after visit 8: 130 MB before the fixes below, 67 MB after
(about 60% of what is left is `ArrayBuffer` data of geometries and textures). Forced-GC `performance.memory` after
eight visits: +334 MB before, +199 MB after. Second-pass growth after the fixes is about 4 MB per visit (see below).

**Holders found (all kept an evicted zone's data reachable):**

| Holder | What it held | Fix |
| --- | --- | --- |
| `foliage-furniture-renderer.js` bridge + `foliage-furniture-runtime.js` `spawnForMap` | A failed V27 generator load abandoned its hidden iframe (a whole page, plus its three.js) and the next furniture record started another; the spawn loop waiting on the generator kept the zone scene reachable. About 87% of the survivors in the first snapshot set. | Remove the iframe on failure and back off 60 s; `disposeMap` cancels the loop and it re-checks the live scene after every await. `scripts/test-foliage-bridge-and-spawn-lifecycle.js` (uses a real GC). |
| Bandits put to sleep by `wilderness-simulation-lod.js` | They get `areaId = "__wilderness_lod_sleep__:<zone>"`, so `zoneResidents(mapId)` never matched them: they did not pin the zone and `ZoneBanditRelease` did not despawn them. Each kept `.scene` and was still in `hostileObjects`, which kept the evicted scene (and, through three.js's per-scene render lists, its geometry) alive. | `zoneResidents` matches `_wildernessLodAreaId` for sleepers. |
| `seasonal-vegetation-tint.js` `trackedMaterials` (and the seven per-kind sets) | Every material ever built, until `dispose()`. Eviction only disposes materials it can prove no live scene uses. | Weak sets (`WeakRef`). `scripts/test-seasonal-tint-weak-materials.js`. |
| `zone-plateau-mesa.js` `_mesaBatchesByMap` | Render batches and hidden source meshes of evicted zones; only released on a rebuild. | `ZonePlateauMesa.releaseZone(mapId)` from `_disposeZoneScene`. |

**The `Documents` / iframe growth was mostly a sandbox artifact.** `docs/references/(HA)FoliageGeneratorV27.html` imports
three.js from `unpkg.com`. The headless sandbox blocks that host, so every furniture record failed after a 15-25 s wait
and leaked an iframe (`Documents` 2 -> 25). With `unpkg.com` allowed the bridge starts once and `Documents`, iframes and
DOM nodes stay flat across eight visits (3 / 2 / ~24.7 k). The structural defects are still real for a player who is
offline, behind a blocking proxy or on a slow network, which is why they were fixed anyway. If you measure DOM growth
here again, allow `unpkg.com` first.

**Re-checked after main's Tzatzul nest/cliff-spire work (#1453) was merged in.** `TzatzulCliffSites` (bird-only spires in
`map_northern_cliffs` and `map_western_slope`) keeps the zone's scene in its `areas` map and only released it on the next
area change, so `evictZoneScene` now calls `TzatzulCliffSites.releaseArea(mapId)` itself. Its perches (`PerchSupport`),
`TzatzulLiveVisuals` and the flight runtime already drop their zone state on area change. Nest caves are building scenes,
not zone scenes: `TzatzulNestEncounter` keeps small per-cave records and carried victims for the session on purpose, bounded
by the four nests. The same eight-visit snapshot run on the merged build showed no Tzatzul objects among the survivors
(49 MB survived, forced-GC heap +161 MB over eight visits), but a bird may not have spawned during those visits, so this
is a code review plus a clean run, not proof that a spawned bird leaks nothing.

**What is left is small and bounded (second pass over the same zones).** The "survivors" lists above are dominated by
things that are created on a zone's *first* visit and then stay, so they overstate creep: per-zone caches such as
`_banditZoneViews`, `PorakanekiCampPlacementPolicy` grid refs, the water `domainCache`, tree variant templates and
the zone currently kept built. The test for real creep is the second pass. Snapshots after visit 4 and after visit 8 are
both in the same zone (eastern mire), so everything that differs is growth: self size 499.1 -> 515.7 MB (+16.6 MB over
four visits, about 4 MB per visit, +3%), 7.26 M -> 7.37 M heap nodes, and 11,182 -> 11,357 live `BufferGeometry` objects.
Before the fixes the first four visits alone left about 350 MB behind (self size 686 MB vs 499 MB after).

An orphan-geometry census confirms it. Scratch instrumentation wrapped `BufferGeometry.prototype.setAttribute` and
`dispose` to record each geometry's creation stack in a `WeakRef` list, then after two forced GCs listed geometries that
are alive, never disposed and not reachable from any live scene (`traverse` over town, building and zone scenes). Between
visit 4 and visit 8 the list is identical except for counts of a few tree-variant templates: the only large entries are
the current zone's two path-network geometries (held on the zone record, not in the scene) and the camera-occlusion
chunk geometries, which share the source mesh's position buffer, live on the source geometry (`geometry[INFO]`) and are
dropped with it. So the ~10 MB of `WebGLBindingStates` entries (`__hobunjiGameRenderer > clearDepth > ... setup > o`)
seen in the snapshots belong to geometries of the live zone, not to a growing pile of abandoned ones.

**Not fixed, not growing (a few MB each):** `HobunjiDualWieldWeaponVisuals` `carriedPoses` (7 -> 1 MB after the other
fixes), `_nestContentStates` (den nests hold `scene` and `grid`; gone from the survivors after the sleeping-bandit
fix, but it keys state by scene, so check it if zones start surviving again), `bandit-camps.js` `_banditZoneViews`
(one tile grid per zone ever visited, removed only by `forgetZoneBanditState`, so it is bounded by the number of
zones), `MergedWaterRenderer` `domainCache`, `enemySightOccluderMeshes`. If the heap climbs again, re-run the
second-pass comparison first: if self size between two snapshots of the same zone grows by more than a few percent,
something new is leaking; take the `survive` listing and look at the holder paths that do not belong to a per-zone cache.

Scratch-only debug hooks were used for the measurement and are not in the repo; the analyser logic is described above
(BFS retainer paths over snapshots, id-range to date objects). Hooks that are in the game and useful here:
`__zoneCacheDebug` (`built()`, `blocker(mapId)`, `history()`), `HobunjiCacheAudit`, `renderer.info.memory`.

## Cliffside fight trace (9 Nov 2026)

The Opera trace during a fight with Omgurku showed about 4.36 s inclusive in `findNpcPath`, 2.16 s self time in
`isNpcPositionWalkable`, and 2.40 s of style recalculation across the capture. NPC A* now discards edges that
cannot improve the route before sweeping, reuses checked center footprints, and skips repeated structural
point checks inside a clear body footprint. Ruin entrance boxes are indexed when the zone meshes build, and
table point probes go directly to one bucket. The action arch also keeps its decorated buttons intact when
reticle movement leaves their action and markup unchanged.

In a deterministic 24×24 cliff fixture, an unreachable search expanded the same 287 nodes with 402 sweeps
instead of 1,038. Exact structural provider calls dropped from 86,640 to 3,210 per search, including point
calls through the old furniture query. All 240 seeded route comparisons matched, including maps with ramps
and elevation changes. Pixel Probe reports skipped A* edges and action-button markup writes. The trace
does not attribute style recalculation to a specific caller or isolate a Three.js render pass. These
measurements are from the collision fixture, and the change has no live fight FPS measurement yet.

## Real but not fixed (start here if you are asked to go further)

Ranked roughly by how much the numbers say they matter. None of these were the "never recovers" cause.

**9 Nov 2026: screenshot-guided shell replay improvement.** A live Opera Performance capture with an in-game readout around 1.2 FPS showed repeated recursive Three.js stack entries and an NPC instrument-schedule entry with negligible self-time. This is evidence of rendering/scene-work cost, not of NPC scheduling as the culprit; the capture did not isolate individual passes or prove a particular Three.js method. In `held-object-render-order.js`, the shell x-ray replay now enumerates visible depth and shell candidates **once after scissor culling**, then reuses those candidates for each elevation group's material preparation and shell masking, and the final depth restore. For N groups, this removes 2N redundant full-scene traversals while preserving per-group material restoration, GPU passes and the flood-depth ordering contract. `HeldObjectRenderOrder.snapshot().shellSceneTraversalsAvoided` counts the estimated avoided traversals. The unit test verifies the same candidate membership and fallback live-scan behavior; **real-hardware FPS and GPU costs have not yet been measured after this change**. Re-capture base/shell/held replays on the same camera before asserting a speedup.

1. **Shell outline pass cost in fights.** With 30 bandits the shell outline pass drew more calls (984) than the main
   scene (758). Turning outlines off cut draw calls and triangles by 59% and render CPU by ~40%; a trace from a
   player's real machine during a ~28-bandit fight showed world render passes 104 → 60 ms with outlines off. It scales with the number of
   outlined characters. Untested idea: outline only the nearest few.
2. **`updateHostiles`** (perception work reduced by the 10 Nov follow-up above; re-profile remaining cost): ~10–12 ms per frame with 30 bandits (JS, not GL), independent of outlines. Matches the
   real-hardware trace (10–12 ms).
3. **`updateShoulderSurfReticleAim`** (shared frame hitboxes added above; re-profile remaining cost): 0.2 ms empty → 2–7.5 ms with 30 bandits (it varied between runs).
4. **Held-object overlay replay** (`held-object-render-order.js`; ordinary-depth replay reduced above; re-profile actual x-ray/shell groups): 19–29 ms in the real-hardware trace and it stays
   with outlines off. The pass-start stack traces point at `replaySelectiveHeldOverlay` and `replayShellOutlineXray`.
5. **Scheduler `checkpoint` ~5.5 ms**: this is only the dispatcher for every `pre-render` subscriber, so it is the sum
   of many modules. The scheduler's `getDebug()` has per-subscriber timings; the real-hardware trace named
   "procedural hand pose sync" (~8.5 ms) as the biggest scheduler entry.
   - A subsequent targeted pass (PR #1559, 8 Nov 2026) removes per-sync non-sweep visual-plane traversals,
     reuses the visual grip basis across two-handed sockets, reuses quaternion ancestor buffers, and
     updates free-hand fallback poses in place rather than allocating six nested pose objects per
     two-hand update. It preserves animation cadence and the sweep/grip math. The attached deterministic
     tests check output parity and lookup counts; **real-hardware CPU/FPS improvement has not yet been
     measured**, so keep the ~8.5 ms trace as a historical baseline rather than a verified new figure.
6. **The heap grows slowly across zone visits** (about 4 MB per visit on the second pass after the fixes; was ~25-40).
   The remaining holders are small and bounded; see "Heap growth across zone visits" before touching it.
7. **The corpse swap keeps the newest 6 per area and any within 5 tiles of the player** (`keepFull`, `nearTiles`,
   `minSettledS` in `SCRATCHBONES_CONFIG.game.banditCorpseRetire`). Defaults were picked from arena tests; a tribe camp
   of 15 leaves up to 6 full rigs behind. Tune with measurements. A distance rule (`farTiles`, default 24 game tiles = the Porakaneki release radius) now also swaps settled bodies far from the player regardless of that cap: a wilderness AI snapshot showed barbarian corpses at 27–31 tiles still fully rigged and visible while their living camp-mates were already data. Tradeoff: walking away from a fresh pile turns it into flat markers; coming back does not restore the bodies (still lootable). Not yet measured in-game.
8. **UI-side suspects from a user-run browser trace**, not reproduced or measured here: the potion-select icon being
   toggled by two scripts, and `inventory-gear-compact-effects.js` `refreshPresentation` (1.56 s of style recalculation
   in one trace; it reads `getBoundingClientRect` from a `requestAnimationFrame` callback, which I did confirm).
   Their per-call cost (5–12 ms, intermittent) was small next to the render passes.

## Gameplay tradeoffs the fixes introduced

- Returning to a zone left two zones ago shows **fresh bandit camps** if bandits were present when it was evicted
  (the camp state is forgotten so it re-seeds). Un-looted bandit/tribe corpses in an evicted zone are gone, and their
  loot with them. `SCRATCHBONES_CONFIG.game.zoneCache.releaseBandits = false` restores the old behaviour.
- A swapped corpse is a flat dark marker, not a body. It is still lootable (looting reads the entity, never the rig),
  and revivable bodies (`keepCorpseAfterLoot`, e.g. a lich's skeletons) and timed-search bodies keep their rigs.
- Bandits asleep under the wilderness LOD now count as residents of their zone, so a zone whose only bandits are asleep is released (and its camps re-seed) like any other bandit zone.


## 13 Nov 2026: chained explosions — effect pooling and save coalescing

- `shattercasks.js`: retired pottery and Soursap sprays return to bounded per-kind pools (maximum six each). Reusing the Three.js instanced meshes also reuses their GPU instance buffers instead of allocating a new mesh and per-flash material on every detonation. Simultaneous sprays remain independent.
- Synchronous Shattercask chain reactions now hold a batching depth: each cleared-area rubble mesh is rebuilt once, and persisted consumptions/terrain/piles are serialized once after the outermost charge returns. The visible rubble and persisted state are still settled before the synchronous detonation call completes.
- `hronal-witch-bombs.js`: Hronal, Tothal and Kanthic bursts each have their own bounded pool (six per variant) and independently animated effects. Legacy `userData.hronalBombBreakable` discovery is cached only inside nested bomb-chain calls; independent same-tick explosions rescan so a first blast can introduce new props safely. Registered breakables still use their Map.
- `dev-random-ruin-lich-themes.js`: Hronal exploding pillar and Tothal icicle sprays reuse per-scene instanced shard meshes keyed by material color and count (up to four retired per style), with explicit active/pooled disposal on arena and ruin teardown. `snapshot()` reports shard reuse and active/pooled sprays.
- Mobile diagnostics: `Shattercasks.debugSnapshot().performance` exposes burst pool hits/misses and blast saves/rubble rebuilds; `HronalWitchBombs.debugSnapshot()` exposes effect pool activity and reused scene scans. The tests exercise actual expiration and reuse of the visual instances.
- Visual first-frame audit: pooled pottery, Soursap, Hronal pillar and Tothal icicle instance matrices are rewritten at emission rather than briefly replaying the previous spray's position. Regression tests verify immediate matrix writes on reuse.
- Review hardening: legacy breakable scans are invalidated when break callbacks might author new props, including inside recursive chains; nested and independent same-tick blast tests cover this. Shattercask persistence now flushes in a nested `finally` even if the post-chain rubble GPU rebuild throws, with an injected-error regression.
- **Not yet measured:** device-specific FPS, GPU upload time, or real-world long chain size. The pool limits trade a bounded amount of retired GPU memory for avoiding repeated allocation; capture a before/after explosion frame trace on mobile before claiming a measured speedup.

## 17 Nov 2026: animal color fill — oversized sprites and per-pixel overhead

- **Cause found:** `grehlr` (3000×2250) and `voorg-ass` (2040×1200) art, including every pattern layer, was recolored at native size and only afterwards shrunk to the 512–1024 px display cap by `CreatureTextureCache.fitGeneratedCanvas`. A cold `grehlr` frame composed in ~900 ms and every new coat color cost ~190 ms (headless Chromium); the pixels beyond 1024 px never reached the screen.
- **Fix, assets:** those 23 PNGs and the `grehlr` masks in `config/creature-base-masks.json` are regenerated at 1024 px long edge by `scripts/downscale-oversized-creature-sprites.py` (idempotent). Cold compose is now ~80 ms and ~10 ms per new color; PNG bytes for those files dropped ~3×. Gar-wolf/dabinggi/puktuk (1375 px) and moot/tzatzul (1617 px) were left alone: they have pixel-coordinate rigs/masks and are within 1.6× of the cap.
- **Fix, code:** `ColorFill.shadeFillPixels` / `createShadeReference` accept typed-array `applyMask`/`sampleMask` (no closure call per pixel) and memoize per source color within a call; the keyed-coat matcher no longer allocates an HSV object per pixel. Output is byte-identical (`scripts/test-color-fill-fast-path-parity.js`).
- **Measurement trap:** resampling hard-edged art creates many faint semi-transparent edge pixels. `getImageData` returns them through a premultiplied round trip with inflated RGB (e.g. gray 64 at alpha 2 comes back as 128), and ColorFill's auto-peak anchors on the brightest eligible pixel, so one faint pixel darkened an entire pattern layer. The downscale script caps such pixels to the original layer's browser-measured peak. Always verify an asset change with `getImageData` in a browser, not by reading PNG bytes in PIL.
- Cached sprite and mask can disagree in resolution for returning players; `fitMaskToImage` resamples a same-aspect mask instead of silently skipping the recolor.

## 17 Nov 2026: review of the performance merges (#1874, #1883, #1907, #1908, #1912, #1928)

- **Not yet measured:** none of these merges recorded a before/after number. Distance cull (#1912) counts hidden meshes, not GPU draw-call savings; capture `WildernessChunks` debug panel `non-veg distance` + `Distance Cull: ON/OFF` frame times on a mobile device before claiming a speedup. Same for the 40% portrait density (#1928), the sense landmark cache (#1912), Pack batching (#1883), rain row pooling (#1874) and the locale cache (#1907).
- **Fixed in review:** `WildernessDistanceCull` rescanned the whole scene every 750 ms with one allocated record per node, and kept the candidate list (and so unloaded chunk meshes) after leaving the zone. It now rescans when `WildernessChunks.residencyVersion()` changes (min 250 ms apart, 5 s idle safety net), walks with parallel stacks, reuses its per-frame hidden list/release closure, and drops its record outside zones (`scripts/test-wilderness-distance-cull-rescan.js`).
- **Fixed in review:** `grehlr`'s saddle `sourcePixel` in `config/attachment-rig-profiles.js` was still in the pre-downscale 3000×2250 space; rescaled to the 1024×768 sprite. Metadata only (the saddle `position` is model-space and the rule is `authoredFixed`).
- **Fixed 18 Nov:** hidden-locale waypoints use the storage guard’s save-metadata revision to avoid polling unchanged metadata. See the compass entry below.
- **Needs eyes:** the 40% default shrinks the flying-animal perched plane from 32×20 to 13×8 segments, which is deformed by the 7-point shoulder spline; check it for faceting on a device.

## 17 Nov 2026: more consumers of PlayerTileEvents

- `WildernessMap.updateFogAroundPlayer` now skips all work (fog lookup, world/year lookups, discovery) unless a tile/area event arrived or 1 s passed (the idle recheck covers Tothal Shifts / world switches while standing still, and falls back to the old per-tick path if `PlayerTileEvents` is missing).
- Sense's ore-rock neighborhood sweep (~840 string-keyed map lookups per 150 ms refresh) is cached per tile in `game.js` (`_nearbyOreRocksForSense`), invalidated by the tile event, index identity/size changes and a 1 s TTL.
- **Not yet measured**, same caveat as the other perf merges. Remaining per-frame tile users: `checkTransitionSpots` (string key per frame; needs extra re-check triggers for key items/roof access), interior exit check (tiny).
- `checkTransitionSpots` (game.js) now skips its latch compare + `pool.find` on idle frames. It re-resolves on tile/area change (int compare + `PlayerTileEvents`), latch rewrites (`_spotResolveDirty`), `hobunji:key-item-granted` / `hobunjiPlayerReady`, every frame while a spot is pending (roof-access/key predicates stay live), and after a 250 ms TTL (cutscene gating, transitions added while standing still). `refreshActionBar()` keeps its exact old cadence (every frame, but not while latched). Worst case: a newly-available spot's arch appears up to 250 ms late when nothing was pending. Not yet measured.

## 18 Nov 2026: inventory navigation (controller) cost

- **Measured (headless, software GL, 118 items, ~4,900 menu DOM nodes, 33 nav targets):** a `ControllerUI.press` is ~7 ms synchronously but each press then caused 7-13 style recalcs (19-26 ms), a ~15 ms `controller-ui-nav` observer reconcile, ~2 ms `folder-save-quit-guard` labelling and ~1 ms menu readability; ~70% of script time was the 3D world still rendering behind the (world-pausing) menu. GPU cost incl. the menu's 24 px backdrop blur is not measurable under software GL.
- **Changed:** world render runs at ~10 Hz while the main menu is open (`mainMenuOpen && paused`; `HobunjiMenuWorldThrottle.setEnabled(false)` restores per-frame for A/B); the controller-nav structural observer no longer reconciles for rebuilds confined to `[data-ctrl-detail-panel]` while focus is outside it.
- **Not yet measured on a device.** Remaining leads: batch/reuse `getBoundingClientRect` reads in `isNavTarget`/`enteredGroups`, `scrollIntoView` on focus, `backdrop-filter` while the menu is open.

- **Controller-only controls at the bottom of Inventory (Pack/Gear):** `.inv-grid-area`, `.inv-pgscroll` and `.inv-equip-section` (and the Gear workspace in `inventory-gear-compact-effects.js`) used fixed row-model heights that run past `#mpInventory` (`overflow:hidden`) whenever the real pane is shorter than the 28-row model (measured 51 px at 568x320, 59 px at 800x600). Their own scroll range then ended below the clip edge: the wheel could not reach the last rows, but the controller's `scrollIntoView` scrolls the hidden pane itself. The designed heights are now caps (`height:auto; bottom:0; max-height:<design>`); headless pane overflow went 51/59 px -> 0 in both modes. The other 13 menu tabs showed no non-wheel-scrollable clipped controls at either size.

## 18 Nov 2026: controller nav visibility memo

- **Measured on unchanged main (headless, menu open on Pack, 118 items, 33 targets), per press:** 1,366 `getComputedStyle` + 288 `getBoundingClientRect` calls (`isVisible` ran ~288x: every candidate, every ancestor, again per group/target projection and in `enteredGroups`), ~4.5 ms synchronous. Style recalcs per press: ~3.6 in the press itself, ~4.8 more in the following frames (decorate / readability / labelling observers), vs 3.4 per frame with the menu open and no input.
- **Changed:** `isVisible` is memoised (final answer + per-node "hides its subtree") and the memo is dropped at every class write this module makes (`navClassAdd/Remove`), at each external entry point and at the end of the current microtask checkpoint. Tests that slice nav functions into isolated vm contexts got shim helpers.
- **Not done / not expected to help:** the remaining per-press recalcs come from other modules' observers reacting to the detail-panel rebuild, not from nav reads.

- **Quit-guard header relayout fired on every inventory selection:** `folder-save-quit-guard.js` observes the whole `#menuPanel` subtree and treated any element add/remove as "header controls changed", scheduling an 80 ms `labelMenuControls()` (button style/label writes + a `scrollWidth` layout read) after every controller press. Records whose target is inside `.mp-body` are now ignored (header/tab-strip changes and panel class changes still relayout). `scripts/test-folder-save-primary.js` covers it and fails on the old code. Not yet measured end to end.

## 18 Nov 2026: action prompt innerHTML write skip

- `ActionPromptUI.setPromptText` compared `element.innerHTML` to the source string. The getter re-serializes the subtree and returns browser-normalised markup, so any prompt containing an `<img>` (the touch icon) never matched and the button subtree was rewritten on every per-frame refresh (fishing, moving ruin puzzles), feeding the HUD MutationObservers. It now compares against the last string it wrote (`scripts/test-action-prompt-write-cache.js`, which fails on the old code). Not yet measured on a device.

## 18 Nov 2026: compass storage reads and wildlife visibility

- Secret locale waypoints reuse the parsed discoveries while the active world and save-metadata revision match. The existing storage quota guard advances the revision on native writes, quota retries, folder-staged writes, removal, clearing and browser storage events. Discovery operations and Map-panel reads still consult current metadata directly. Compass visibility still evaluates the current Tothal cycle each time. Live camp and den waypoints stop scanning at the first matching marker without copying the whole threat list.
- The executable waypoint fixture checks that 60 unchanged polls require zero metadata reads. It also covers immediate same-tab updates, cross-tab invalidation, unrelated writes, world changes and cycle changes. Pixel Probe reports cumulative compass storage reads and cache hits.
- Wildlife visibility checks active attack guards once per fighting animal per LOD update, down from twice. Wake and release decisions share the resolved calm radius, and the executable streaming test confirms the previous release and return thresholds. Real-device frame time has yet to be measured.

## 18 Nov 2026: dashed combat resource rings

- Exhausted Stamina and the orange Health-risk overlay each combine nine dashes into one indexed mesh. The batch preserves disconnected dash geometry, per-dash elevation, material and snow/slush projection. This saves eight meshes and eight world-pass submissions per visible dashed arc. Arc geometry writes its final height during construction.
- Affliction pulses update only the three possible resource groups instead of visiting the descendant meshes every frame. The ring fixture verifies projection binding, open gaps, pulse timing, and disposal. Pixel Probe shows dash batches and mesh allocations avoided. Real-device frame time has yet to be measured.
- A headless Three.js r128 WebGL comparison confirmed pixel-for-pixel parity in three workloads, including two overlapping actors and a simulated snow lift. World-pass submission counts for the ring fixture were 35 → 27 (one dashed arc), 44 → 28 (two), and 86 → 54 (four). Triangle counts matched.

## 23 Nov 2026: Kanthic engraving through-wall and performance regression

The separate 2D glyph darkness exemption could not sample the actual world depth and approximated it using per-wall raycasts, projected triangles and platform silhouettes. Replace it with the existing lighting canvas as a reusable GPU texture plus a depth-tested redraw of the occupied room or shaft's authored glyph meshes. The room system supplies distinct room/shaft IDs; unowned corridors are not one shared glow region. Cache discovery and proxies, hide inactive emissive meshes during world presentation, upload lighting only on a new paint, and restore visibility on frame exit. Pixel Probe exposes region, candidates, depth passes, texture uploads and errors. Real-device FPS and rendered visual parity are not yet measured.

### Kanthic audit follow-up

CI identified an obsolete exact-source assertion in the shaft firelight fixture. Bounds-based selection and local GPU clipping address wide panels across room boundaries and tall shaft walls. Lighting uploads are capped at 524,288 pixels (at most 2 MiB of RGBA per paint); this is a transfer bound, not measured FPS. Room bounds are cached at session creation and native room registration. The original DOM lighting placement is restored when the effect sleeps or during transition fades.

Further render-order audit: the lighting compositor's presentation-surface repair can reset the WebGL target. Paint before any world depth pass. Disable all three clear flags while replaying PNG silhouettes (a THREE.Color scene background can force a clear even when autoClear=false). Added real alpha-cutout sprite regression coverage for both direct and offscreen depth paths. Cache native room extents lazily; reject camera-offscreen glyphs before uploading the darkness texture; observe pending atlas promises and use a five-second fallback discovery interval rather than 1.6 seconds. These are correctness/operation-count changes, not a measured mobile speedup.

## 23 Nov 2026: companion combat and targeting audit

- Friendly target decisions retain the existing 140 ms cadence and validate roster membership immediately. Beastmaster pets now reuse their proximity decision for the same interval, with immediate invalidation on a lost, removed, or out-of-range target. Wild scent selection no longer creates roster arrays or writes diagnostic objects on every frame; shoulder passengers and mounts are excluded as independent marked targets. Sicced is resolved once per companion update, not separately for each follower.
- Attack geometry is evaluated only when a move could commit, with a short 100 ms per-target lease; the fallback bite validates current geometry on impact. Blocked pursuit reuses the existing delayed tile detour. Furious move-cost normalization is skipped when the animal has no Furious Stamina. Ambient scanning/idle checks are skipped while combat owns focus. Ground-follow diagnostics are reused. Owner-speed lookup skips redundant unmounted alchemy/global reads and no longer copies the tracked roster every update.
- These are source-level operation reductions; mobile FPS and real-world latency remain unmeasured. The short decision leases do not throttle movement or committed attack animations. Regression fixtures cover target and terrain-lease invalidation.

- Animal pounce/Guard Charge substep collision now selects `Combat.meleeHit`'s scratch probe mode, with one reused options object per committed lunge, rather than allocating diagnostic collider geometry for every candidate and substep. Rear Kick's approach also uses scratch probes; its actual strike still publishes the normal diagnostic. Drenkirra pellet candidates now distinguish Beastmaster pets from player companions and skip unavailable actors at contact. Enemy scent selection avoids copied rosters and redundant diagnostic writes. The cached Beastmaster fixture counts one roster enumeration across eight updates, then verifies immediate invalidation on removal.

## 23 Nov 2026: opaque furniture render proxies and projectile resource reuse

The wilderness prop batcher merges compatible authored leaf parts within one
placement even when their materials are separate. A shared texture must be
proven opaque at native resolution before a transparent source is eligible.
The proof is sliced over timer turns, cached by image and fails closed.
Sources keep independent materials; only proxies own clones. The settled
fast path revalidates live material keys, and liquids, unsupported materials
and partially transparent images stay on the original path. Existing
ZonePropRenderBatches A/B switch and draw counts apply.

Ranged projectiles retain up to 16 retired PNG materials, 16 exact-dimension
geometries and 16 trail meshes. Trail draw ranges reset on reuse; active
projectiles never share mutable materials. Per-shot textures remain separately
owned and disposed. Ranged debug snapshots report reuse and pool counts.
Actual device frame times and visual parity remain unmeasured.

### Review follow-up

CI caught the versioned enemy editor's transitive preview/app loader chain.
Both loader tokens are now bumped. Furniture settled reuse compares scalar
material state and leaf flags directly rather than rebuilding strings/owner
keys every frame; attribute identity changes invalidate cached geometry.
The existing Three.js integration fixture now exercises creation, restoration,
material changes and attribute replacement. Retired projectile texture
callbacks cannot mutate dead shots; trail buffers/materials are leased to
fresh mesh wrappers so scene-specific object metadata is never recycled.
Pixel Probe exposes resource-pool and prop-batch statistics on mobile.

## 24 Nov 2026: world popup and emoji allocation churn

The remaining icon-effect path created and disposed a separate shader material
for every coin/ray and a fresh GPU texture per completed reaction, although
Scratchbones already cached its immutable tinted canvases. WorldPopupText now
owns a per-Three-namespace, bounded LRU of 32 immutable artwork textures with
one live reference per event, plus 32 retired icon materials and eight retired
quad geometries. The PNG factory and cutoff remain canonical; mutable canvas
consumers opt out by default. Scene eviction cancels pending loads and returns
leases without destroying resources still used by other scenes. No new frame
loop; no active material or geometry is shared across events. Popup updates
skip the camera entirely when idle and sort each active row list once per
root/list kind until a removal invalidates it. Counters are exposed in the
existing WorldPopupText and emoji debug snapshots.

The earlier headless lunge-stamp result (15 Nov) found no meaningful frame
cost from ring geometry allocation. That optimization is not pursued here;
the large game.js owner also exceeds the connected file retrieval limit.
No measured FPS or shader-rebuild reduction is claimed until a device A/B.

Follow-up: lazy row-layout allocation leaves emoji-only and damage-only frames untouched; partial icon construction failures release already acquired leases. Added overlapping scene/cache eviction and row compaction coverage, and an on-demand pool-stat button in the existing emoji debug UI. Rebased onto latest main, preserving intervening changes.

## 24 Nov 2026: CPU trace follow-up — portrait readbacks, X-ray, AutoLOD, HUD and flails

Pre-#2142 trace (271b1fca, ~5.8 s, 46 game frames): ~818 ms sampled in getImageData, ~906 ms inclusive in held-overlay replay, ~722 ms inclusive in shell X-ray, ~212 ms AutoLOD self time. Browser style recalc includes ~50 ms spikes involving 5,209 nodes; the trace does not establish which mutation caused the whole-tree invalidation.

- Beard/hood scratch contexts request willReadFrequently on the first context acquisition. A bounded shared cache stores pristine unwarped beard readbacks, and a separate bounded cache reuses exact negotiated still layers (actual resolved art/tint identity, transform, static deformation, masks, stretch and cone policy). Animated hoods still negotiate their actual current pixels; emote-deformed beards, pixel dyes, mutable/custom art and custom composers are conservative fallbacks. No pose quantization or new redraw timer. Pristine input is read-only and refused edges write a separate ImageData.
- X-ray protected/tint cover queries now call the canonical surface composer's cover-only classifier rather than recomputing terrain/floor/path ancestry; ordinary scene groups bypass drawable-only scissor checks. Depth/material/visibility rules and all render passes remain.
- AutoLOD builds active-scene candidates once per world frame and memoizes effective ancestor visibility per native draw; live geometry signatures are still validated on each eligible draw. No visual LOD is applied to hidden or detached scene objects.
- Keyboard HUD skips unchanged HTML; Gear fit ignores only its own completed font-floor removal notifications, not external re-additions. These remove identifiable DOM writes, not proof of the trace's whole-tree CSS cost.
- Flail physics remains at 240 Hz substeps except exact zero-torque/zero-velocity equilibrium; share one inverse holder matrix between connector and head; repeated identical rendered camera/carrier poses reuse the rope facing. Pixel Probe reports the readback, LOD, HUD and flail counters. Real-device frame-time and rendered-pixel A/B measurement remains pending.

Audit follow-up: first full CI run passed 1,417/1,418 fast tests and all eight other workflows; the flail depth fixture lacked Quaternion support. Extended it to exercise actual cache hit/miss behavior and unconditional leaf matrix refresh. AutoLOD no longer snapshots candidate membership across native draws: a scene move during a render hook could make the list stale. It retains shared, per-draw ancestor visibility checks and live source validation, and avoids allocating a candidate list each frame. The HUD always rechecks the canonical deduplicated sprite request, including same-label item changes. A no-op hood stretch transfers its exact current readback to negotiation, avoiding a redundant read; a real warp deliberately rereads the canvas to preserve browser alpha-roundtrip behavior. Closed Gear observer batches now avoid filtering allocations and the real self-removal path has regression coverage.

Additional cache audit: logical portrait dimensions and layer size are mutable via the authoring config, and resolving multiple tint canvases can evict earlier entries. Keys now include logical dimensions and capture the exact resolved immutable tint and transform used for each layer, with noncanonical or invalid inputs falling back. The shared result key includes the cutout API identity. Added no-op versus warped hood readback parity and identical-label HUD item replacement coverage.

Final targeted audit: isolated executions of the real AutoLOD, Gear cadence, flail depth/facing, HUD dedup and beard matte/readback fixtures passed. Added an actual renderer-block cache integration fixture for separate portrait targets, exact still hits, dynamic bypass, immutable retained pixels, policy and dimension changes, tint changes, editor and pixel-dye bypass, context policy, and bounded eviction. Gear self-removal markers now last only through the next observer delivery and no filtering array is built unless such a release actually occurred. Mutable mask overrides and invalid/unserializable static deformation or policy values use the original uncached path.

## 24 Nov 2026: Cloud Forest dense wall distance LOD (triangles, not draws)

**Where the frame goes (headless, SwiftShader).** A CPU profile of town and the Southern Cloud
Forest put only 12–20% of frame time in JS; ~80% was native `(program)` time. Wrapping every
WebGL call showed tiny call overhead (no `readPixels`/`getError` stalls), so the cost is
rasterising and vertex work. The Cloud Forest main pass drew ~0.9–1.24 M triangles at 360×240,
and a per-mesh census put ~87% of the in-view triangles in the dense shadewood wall
(`AuthoredCloudForestDenseChunk_*`). Hiding the wall raised headless fps 5.07 → 7.13 (+40%). This
was the "dense-wall triangles / tree LOD" lead left open in the 20 Nov entry. (Town's equivalent
is `Roughbrick1.glb` instancing, ~570 k triangles, and HousePieceGen "Surface roots", ~200 k:
hiding them gave +23% / +30%. Not addressed here.)

**What a wall tree is.** A procedural shadewood is 4,218 triangles: bark (trunk + 9 roots + 15
canopy branches merged) 2,592, vines 1,500, climb branch 96, leaf cards 30. The baked
`shadewood_0N_lod-decimate-90.glb` LODs (661 triangles) are not used, because tree assets default
to procedural mode and their materials and shapes differ from the procedural trees.

**Change.**
- `FoliageGenerator.liteTreeGeometry(fullPartGeometry)` (foliage-generator.js) builds, once per
  shared variant, a far twin from the same seed and random sequence. The spines, branch tips,
  roots, vine wraps and leaf-card positions are therefore identical. Only tube emission changes:
  the trunk is unchanged; roots, canopy branches and the climb branch keep every other ring (5/4
  sides); vines keep their sides and every other ring, lifted by 1/cos(half the chord angle) so
  straight segments do not cut into the trunk. Full bark 2,592 → 864, vines 1,500 → 750, so a far
  tree is ~1,670 triangles. Bounds match within ~0.07 units. Leaf cards are reused as they are.
- `dense-forest-wall-batches.js` (the existing render-only scope) classifies each wall tree by
  its own base distance from the camera (default 12 tiles, 1.5-tile hysteresis). Near and far
  trees of a part go to separate batches, so far trees use the twin with the chunk's own instance
  matrices, live material and layers (shell outline). Fading chunks' transparent parts are never
  merged: an all-far part swaps its geometry in place for the render (no extra draw), and a
  straddling one splits into its own near/far batches. Chunk meshes keep full geometry for
  gameplay.
- `border-terrain.js` instanced every mesh of each wall tree, including the climb branch that
  the tree's own roll had hidden, and every level of a baked tree's `THREE.LOD`. It now
  instances only drawn meshes (level 0 of a LOD). It also builds the twins at zone build time.

**Visual checks (1280×720, same camera, LOD off vs 8 vs 12 tiles).**
- The first twin dropped roots and vines and used 3-sided vines. At 8 tiles that visibly removed
  root flares and the green vines.
- Coarse vines then showed as black zigzags: chords buried the green tube under the trunk's
  noisy surface, leaving only its shell outline. A 6-sided trunk did the same, because its noise
  is sampled at different angles.
- Both fixed (trunk unchanged, vines lifted). At 12 tiles, off and LOD frames are
  indistinguishable by eye; pixel differences (6.3–8.0% > 24 levels) are within the off-vs-off
  animation/rain noise (7.2–9.2%). 8 tiles still showed small differences, so 12 is the default.

**Measured (headless, same spawn view, 360×240, alternating 12 s windows):** main-pass triangles
895 k → 601 k (−33%; −40% from another spawn, 1.24 M → 748 k); all passes 1.09 M → 0.80 M; fps
6.72 → 7.30 average over three pairs (+8.6%; noisy); draws +12 to +18 (near/far splits); 0 batch
rebuilds while standing still. Walking the same 12 s route (south then back): frames 74/70 →
76/79; batch rebuilds ~0.4 → ~3 per frame (small matrix copies as trees cross the boundary);
instance-buffer allocations 23 → 35–45, mostly new per-chunk batches for corridor-edge fading
chunks. Tried and removed: keeping emptied LOD batches hidden for 30 frames and 1.5× capacity
headroom (allocations 35–49 with them, no measurable change). **Not yet measured on a device.** A/B: Settings → Render
optimizations → "Lighter far Cloud Forest wall trees", benchmark variant `denseWallLodOff`,
`DenseForestWallBatches.setLodEnabled(false)` / `setLodDistance(n)`; `snapshot()` reports
far/near trees, triangles avoided, in-place swaps and buffer allocations.

## 24 Nov 2026: surface-growth root/vine tubes drop redundant rings

**Found while profiling the Cloud Forest wall LOD.** A per-mesh triangle census of town put
~200 k in-view triangles in 18 "Surface roots" meshes (the temple's Corner Fill roots: radius
0.2, length 12, up to 48 strands per recognized surface; single meshes up to 43,820 triangles).
Hiding them raised headless town fps 2.93 → 3.80 (+30%). Strand tracing places a ring every
~3× radius (Corner Fill: every 0.14 units, up to 128 rings) so that paths hug walls, seams and
corners. On flat runs, most of those rings add no shape.

**Change.** `simplifySurfaceStrandRings` (foliage-generator.js) is a final pass on every
surface-growth tube (houses, temple, caves, furniture), after `varySurfaceStrandRadii` and the
shrinkwrap. Douglas–Peucker on ring centres drops a ring only when the straight tube between its
kept neighbours stays within 12% of the strand radius of its centre and its radius, with at most
12 ring gaps per segment. Kept rings keep their exact shrinkwrapped vertices and PNG stretch UVs,
so strands cannot sink further than the tolerance and their texture still runs 0..1. Ends and
corners are kept. Build stats report `strandRingsBefore/After`.

**Measured (headless, fresh world, town spawn, main vs branch in separate sessions):**
surface-growth triangles 217 k → 106 k (−51%; rings 22,281 → 11,157); all-pass triangles
1.62 M → 1.29 M; town fps 2.95 → 3.47 average over three 12 s windows (+18%). Screenshots of the
temple's roots and vines are indistinguishable at 1280×720. Generation-time only: no per-frame
cost, and the same savings apply to cave and furniture growth. **Not yet measured on a device.**

### Same pass: far brick walls and paths draw a 12-triangle brick

`Roughbrick1.glb` is a 70-triangle faceted rock (37 corners, flat-shaded) that WallBuilder
instances for house walls, gables and path chunks: ~8,000 bricks and ~570 k triangles in the town
view (hiding them: +23% headless fps). AutoLOD skips it (below its 96-triangle floor), and a
per-brick decimation does not pay for itself.

New render scope `instanced-brick-lod` (`js/instanced-brick-lod.js`, order 450). WallBuilder tags
its default-brick InstancedMeshes; logs, stacks and custom GLBs are untouched. The far brick is the
**octant hull** of the same geometry: for each of the 8 box-corner directions, the source corner
reaching furthest that way. These are joined as 12 outward-wound, flat-shaded triangles and
stretched per axis to the brick's exact bounding box (volume within ~5% of the source). uv, when a
tint added projected uvs, is copied from the matching source corner, and the hull is rebuilt if
the source's attributes change. Selection is per mesh, since WallBuilder groups bricks per wall or
path chunk. A mesh whose InstancedMeshBounds sphere edge is ≥ 14 tiles from the camera swaps
geometry for the world render only and is restored afterwards: no extra draws, no buffer copies.
Matrices, count, material, layers and raycasts are unchanged.

**Measured (headless town, same session, toggled, with the roots fix above):** 6,061 of ~6,700
in-view bricks drew the hull; main pass 697 k → 526 k triangles (−25%), all passes 1.29 M →
1.11 M; fps 3.45 → 3.58 (+4%, three alternating 12 s windows each, noisy). At 8 tiles: 499 k,
3.83 fps. At 1280×720, distant walls keep the same courses, sizes and outlines; far bricks shade
slightly more evenly (fewer facets), visible only at 2× zoom. Default 14. **Not yet measured on a
device.** A/B: Settings → Render optimizations → "Lighter far brick walls and paths", benchmark
variant `brickLodOff`, `InstancedBrickLod.setEnabled(false)` / `setDistance(n)`; Pixel Probe shows
far meshes, instances and triangles avoided.


## 24 Nov 2026: 18:55 trace — redundant CPU-side render and clock work

The uploaded trace sampled `isDepthReplayInert` (~88 ms self), registry visibility
collection (~74 ms self), `classifyObject` (~57 ms self), and repeated prop-owner
and batch validation. Calendar report generation also appeared under relationship,
rest/buff, movement and camp AI callers. These are sample totals, not a measured
speedup from the changes below.

- Ordinary actor-only transparency sorting uses the original comparator and
  live rank maps directly; manual layer and shoulder-pet sorting retain their
  existing caches. Before/after comparison of 6,400 pairs was identical.
- Full root-scene classification places known members directly in their scene
  registries in traversal order, skipping redundant pending/root walks. Dynamic
  registrations still use pending discovery. The replay-inert predicate rejects
  ordinary single-material depth writers early, while preserving explicitly
  pinned far-plane candidates, custom hooks and cutouts. 15,360 synthetic
  predicate combinations matched the previous implementation; scene
  classification and retirement fixture also passed.
- Prop batching shares nearest-owner lookups only within one collection and
  combines effective visibility and attachment checks. Tagged crop producers
  register new PNG anchors before drawing; initial adoption scans and legacy
  fallback remain available, with counters in the crop diagnostics.
- CalendarSystem exposes raw day/fraction accessors and a minimal clock
  snapshot. Romance/family, rest blessings, camp AI, cooking and relationship
  queries use them rather than constructing date/UI debug reports. Civil
  midnight still uses the existing bridge; rest and cooking timer origins are
  unchanged. Targeted startup, rollover and rapport tests passed; a full
  regression run and real-device A/B remain necessary.
- No new frame loop, geometry reduction, pass-order change or actor-update
  cadence reduction. Static world-matrix freezing and cross-native-render
  visibility sharing remain unproven: render hooks may change transforms or
  visibility, and relying on stale state can break occlusion.


## 24 Nov 2026: performance-first shadow and actor replay range

The user reported that the preceding CPU-hotpath changes did not deliver a
satisfactory FPS improvement and explicitly accepted sacrificing shadows and
distant X-ray. The earlier farm draw census counted about 270 shadow caster
submissions on a refresh; disabling shadow maps removes those submissions
instead of throttling them. This primarily benefits the farm (the existing
shadow throttle identifies the farm sun as the only shadow-casting light).
Ordinary lighting and authored shadow art remain.

- ShadowMapRefreshThrottle owns the gameplay renderer's shadow-map enable
  policy, defaults off, and preserves the previous 250 ms refresh mode when
  opted in again. It also applies the policy to a newly created renderer.
- HeldObjectRenderOrder filters participants by their owner's world-grid tile
  relative to the player: the occupied tile plus its eight neighbors. The
  same eligibility applies to color and shell replay, with distant parts
  retained in ordinary color/depth and normal shell draws. Unknown owners use
  the part's world position; previews without an active player and explicit
  legacy all-participants mode retain the old policy. Local actor category,
  weapon budget, and existing floor-circle/elevation rules still apply.
  Independent portrait water tint is similarly local. A near actor's own
  floor circle remains unchanged; this is a participant limit, not a new
  shader clip boundary. Leaving the ring restores any prior hand masking.
- Settings > Render optimizations exposes both policies; Pixel Probe reports
  the real shadow-map flag and excluded X-ray part counts. The on-device
  Render A/B benchmark includes fullXrayRange/localXrayRing and
  shadowsOn/shadowsOff, restoring the original settings after each window.
- Real ownership/partition fixtures and shadow toggle/renderer-replacement
  fixtures passed in an isolated JavaScript harness. Full CI and same-save
  device measurements remain required; no FPS improvement is claimed yet.


### Consolidation: one tile-distance authority

The local participant gate and the holder-centered floor circle now derive
their reach from the same `XRAY_TILE_RADIUS` constant. In a gameplay scene
with a valid player position, feet and pants use the player ring instead of
also being rejected by the legacy six-unit 3D camera sphere. The camera
distance setting is retained only for legacy range A/B and playerless
previews; explicit all-participants mode still bypasses both distance
restrictions. Species/category/weapon budgets, actual floor occlusion,
elevation, scissor and water ordering remain unchanged. The expanded
runtime fixture passes with a camera twenty units above the player and
checks that the old camera rejection returns when local mode is disabled.
No new frame loop or extra scene traversal is introduced. FPS remains
unmeasured on-device.


### Experimental generated outline modes (24 Nov 2026)

Settings → Render optimizations → Generated outlines (experiment) selects
`shell` (shipped default), `screen` or `none`. The ordinary Outlines
setting remains the master offscreen/composite switch. The A/B benchmark
compares `shellOutlines`, `screenDepthOutlines` and
`generatedOutlinesOff` while preserving painterly and the master setting.

Screen mode replaces the expanded-shell pass and its selective shell X-ray
replay with one unexpanded front-facing depth draw on the existing
SHELL_OUTLINE layer. The mask target is allocated only when used, resized
with the main target, and disposed when leaving screen mode. Existing
outline pass classification allows base-matrix reuse. The composite accepts
only pixels whose mask depth matches the world depth, then detects an inward
one-pixel silhouette or substantial depth discontinuity. Authored PNGs and
hard-faced textured meshes are excluded by the existing shell-layer policy;
an unrestricted world-depth Sobel filter would violate that policy. Standard
scene fog fades the generated ink, and the painterly patch signatures are
preserved. Reticle highlights, actor probes, PNG occlusion depth, water/color
X-ray and perception overlays remain independent.

This is deliberately a selective-mask experiment, NOT a zero-geometry-pass
implementation: sampling the current depth alone cannot identify authorized
outline surfaces, and the r128 world materials have no common eligibility
channel. Depthless transparent foreground effects, restored ground depth
over X-rayed limbs, and custom mist can differ from the original shell
appearance. The default remains shell until device and visual validation.
Recording-renderer fixtures exercise all three modes, resize, disposal,
error restoration and persistence; real WebGL visual parity and FPS are not
yet established.


## 25 Nov 2026: deep hotpath follow-up and depth outlines as default

Related investigation: draft PR #2164, branch perf/deep-trace-investigation-20261124, records trace 20261124T210514 on revision 6777fc8 and its corrected attribution. This implementation starts from current main rather than that older branch.

- Default generated-outline mode is now screen-space; reset and persistence share the pipeline's default. Inward stroke sample offset is 3 render-target texels instead of 1, with correspondingly scaled smooth-slope rejection thresholds. No additional neighbor reads. Shell/none remain available and master Outlines still owns compositing.
- Ranged archetypes: NPC registration requests only the required hunter/bandit key (cultural loadout path ensures registered definitions); unchanged definition/config pairs skip construction. Registration no longer calls player setLoaded; missing player state defaults according to weapon type, with existing player action state preserved. Explicit authored rebuilds still rebuild and sanitize loadouts. NPC calls never refresh player HUD. Runtime diagnostics count reused registrations. Test repeated NPC registration and replacement of a definition.
- Inventory wheel cache hit validates ownership and definitions in place instead of allocating a key array; direct same-frame inventory mutations and periodic eligibility refresh remain correct. Action-arch mutation fixes avoid identical visibility writes, throwaway potion icon creation and DOM rebuilding when only hold CSS changes.
- Expose existing portrait.waterTint rule in Render optimizations and as a benchmark variant; preserves ordinary water and gear tint. The three-stage water depth transaction itself is not removed: later depth consumers still require review.
- Terrain spatial bucket children have identity local matrices under the original source mesh. Disable their redundant local composition while retaining parent/world transform propagation. This is deliberately not global hidden-node freezing.
- User observed distant barbarian particles through cliffs. Shared combat VFX range is 24 tiles for non-player melee trails, death sprays and burning visuals (active area/scene required when known); normal depth testing and fog apply to swipes and sprays. Burning visual records outside the budget are released, gameplay afflictions and damage unchanged. Exact observed effect not identified; additional effect sources may need audit.
- Quick attack bonus cue and melee HUD now use the same reach profile, including actual horizontal lunge projection via meleeLungeProfile and pitched cone length; mounted stance excludes the normal player lunge. The preview remains a forward half-disc opportunity bound, not a terrain obstruction, swept collision or exact reticle prediction. Aim pitch and mounted state invalidate the short cue cache.

Validation: existing world pipeline recording-renderer fixtures, composite wiring, settings persistence and inventory wheel list fixtures passed in isolated JS harnesses. Extracted runtime fixtures passed for NPC definition identity reuse/replacement with zero player refresh/load writes, flat/pitched/mounted reach, and non-player VFX distance/area/scene bounds. New regression assertions are in the existing ranged and pipeline tests. Live WebGL/visual and FPS validation and full CI are not established at this point.

Remaining investigation: broader invisible scene hierarchy/matrix dirty-state lifecycle, actual scene census, per-group prop batch invalidation, water replay reduction (not merely A/B), scene-scoped brick registry, checkpoint serialization reuse, character creation/cache churn, hand solve deduplication, full inventory mutation revisions and event-driven action bar. Do not treat those items as implemented or use unsafe global visibility/matrix skipping or disable save safeguards.


### Follow-up audit

- Cultural bandit ranged loadout registration now targets only the relevant species/material's candidate keys, and a cached NPC registration exits before modifying the tool definition or calling the slot-aware animStyle accessor.
- The Quick Attack profile exposes both horizontal reach and the vector length consumed by the 3D HUD collider. The previous revision accidentally fed the horizontal radius back into a collider that applies its own pitch projection; corrected and covered with the real meleeLungeProfile (flat, upward, downward, vertical and mounted cases). HUD cardinal-direction zero-X aim also no longer defaults to +X. Cue pitch is sampled once per evaluation and the committed attack skips preview projection entirely.
- The NPC VFX range budget also covers fixed enchanted-weapon particle emitters on captains and Shadowknights; leaving and returning to the range disposes and recreates only the emitter. Burning visual range/reentry tests verify the actual combat range helper and preserve the affliction amount. The exact observed barbarian particle source and cliff occlusion still require in-game verification.
- Executed the modified opportunity reach fixture, extracted HUD cadence fixture, Burning Health fixture and extracted NPC weapon emitter lifecycle tests with isolated JavaScript test doubles; passed. Browser/GPU visual appearance, real-device FPS, and full CI on the newest revision are not yet verified. Broader deferred performance work remains outstanding.


### Follow-up: independent prop group repair and instance registry (25 Nov 2026)

Continuing PR #2165 from its audited revision 25583ae79de4ec38095499d51290ea84fbd367d2 (all seven PR workflows, including Regression suite, passed). This phase does not change the thicker default depth outlines, combat rules, save integrity guards or water replay order.

- **ZonePropRenderBatches:** an invalid settled cell/material group now repairs only its own known members. A moved, hidden, removed, reparented, edited or otherwise ineligible source stays in normal drawing immediately; still-eligible siblings in the same group can remain merged. Untouched groups preserve their proxies and GPU buffers. New sources and members that migrate between group keys join at the next timed collection (at most the existing 300 ms collection cadence, subject to existing owner discovery and 1 s stillness policy). Empty/unsettled collections also respect the cadence instead of repeatedly scanning every owner. Source visibility is committed after all proxy builds succeed. Meshes with children are not merged, because hiding such a parent may also hide independent child visuals.
- Motion validation now compares geometry and attribute references/versions and world matrices directly; unchanged sources do not write a 27-slot scratch signature or perform five attribute-ID WeakMap lookups. World matrices are still last render's, as in the existing batching contract; this does not fix its possible one-frame pose delay. New counters in the existing Pixel Probe prop snapshot: partialRepairFrames, repairedGroups, emptyReuseFrames.
- **InstancedMeshBounds / InstancedBrickLod:** WallBuilder publishes the default-brick tag before enrolling the mesh. The LOD scope iterates a dedicated weak brick registry instead of visiting every grass/tree/other instanced mesh in the general bounds registry. Retagging cannot duplicate weak references; replay-only enrollment remains replay-only. Live ancestry/visibility still determines whether a brick belongs to the current scene. This is type partitioning, not yet a fully scene-scoped registry; inactive-scene bricks may still be visited. Pixel Probe reports candidates as well as active meshes.
- **Scene matrix census:** WorldRenderPipeline.sceneMatrixCensus(scene), called only by an explicit Pixel Probe capture, counts total descendants, meshes, inherited-hidden nodes, auto-updated local matrices, hidden auto-updated matrices and render-proxy branches. Reports the largest twelve branch categories. This is a baseline outside the temporary render scopes, not a per-frame measurement or proof that a hidden node is safe to freeze. No extra scene walk in ordinary gameplay.
- Validation: executed the complete zone-prop regression fixture with actual Three.js r128 (from its tagged upstream source), including independent dirty groups, immediate removal, timed rediscovery, material/attribute edits, child attachment and restored visibility. Executed the real bounds/brick LOD modules with Three r128 geometry and 500 unrelated instance meshes: only four tagged bricks visited; hidden, detached/reparented, replay-only and duplicate registrations handled correctly. The real census function counted inherited-hidden nodes without mutating visibility. Full CI on the follow-up revision and on-device frame timing are pending.

Remaining: capture the actual Cloud Forest matrix census before choosing explicit static subtree invalidation; no unsafe global skip of invisible objects. Continue water-only depth-consumer review, immutable save serialization reuse, appearance/materialization churn, redundant hand pose solve and event-driven UI/inventory revisions. No performance number claimed until measured.


### Next stage: water-only traversal, checkpoint stats and hand publication

Continues the original rainy Cloud Forest investigation from current main (the
previous PR #2165, including independent prop-group repair, brick registry
type partitioning, thicker depth outlines and the on-demand scene matrix
census, is already merged). No global hidden-node matrix freeze is introduced.

- **Water-only selective replay:** one live postorder walk finds maximal
  disjoint branches without a drawable on either private water replay layer
  or the selected portrait stamp. Hide them only during the three existing
  native submissions (portrait stencil, water color, translucent cover
  depth), then restore even on exceptions. Lights/cameras and selected
  descendants' ancestry remain. Visible LODs, unknown object types and
  arbitrary matching render hooks cause conservative fallback. The portrait
  parity owner advertises its exact local matrix-lock/restore hook pair only
  when neither hook chains unknown behavior; replacement hooks invalidate
  that permission. No cross-frame visibility cache, extra render pass,
  change to water alpha/depth, or changes to normal gear replay. The setting
  and A/B variant waterOnlyPruneOff/On permit direct comparison. Pixel Probe
  reports pruned frames, maximal branches, and fallback counts.
- **Browser recovery checkpoints:** compute checkpointStats once per
  synchronous manual, campfire, travel or changed autosave transaction and
  reuse for both the existing integrity guard and the record. Keep
  canonical byte exclusion, all risk rules, rotation and fingerprint checks.
  Do not share stats across asynchronous folder writes (provenance changes,
  disk verification and mutable snapshot safety still require fresh checks).
  The new checkpointStatsBuilds counter verifies the reduced work. This is
  not a fix for every folder autosave cost.
- **Hand pose publication:** the actual procedural rig owns left/right
  sockets as direct children. Prefer those to recursive GLB searches;
  legacy/nested editor rigs retain name-search fallback. No change to pose
  solving cadence, pre-render/first-draw ownership or animation.

Targeted source-executing isolated fixtures passed for water-only draw
identity/order, old-mode comparison, local parity hook identity (including
unknown predecessor/replacement), LOD/custom hook fallback, restoration on
draw failure, browser manual/travel/autosave stats counts, direct hand socket
publication and replacement/nested fallback. These are not live WebGL or
whole-repository tests. Local Git network access was unavailable; updated
versioned gameplay/editor loader references via the repository connector.
Full regression and same-save FPS measurement still required.

Remaining roadmap: actual Cloud Forest scene matrix census and explicit
static-subtree invalidation; appearance-materialization counts/cache churn;
folder checkpoint serialization across the I/O boundary (retain mutation
guards); actual scene partitioning for tracked brick instances; full
inventory revision/event-driven action bar; safe same-frame hand solve
deduplication only if no late pose writers are lost. The water change
reduces potential traversal, not the number of native passes. Measure
fallback rates and actual FPS before treating it as a speedup.


### Audit and next continuation: active-scene instance indexes, spawn cancellation and combat UI

The previous revision 82113f7f14070185a27bc9d43cd06971c4d54f11 passed all
nine PR workflows (full regression, Android APK and browser smoke included).
The same PR continues from that verified revision.

- Water-only pruning now abandons unsafe scans immediately and retains the
  unpruned scene when an enabled shadow map has a pending manual refresh.
  Three native water operations and the existing material/depth state
  restoration remain unchanged.
- InstancedMeshBounds maintains per-root-scene weak membership, seeded once
  from the existing global registry. The already-installed scene structure
  hook in OutlineRenderPerformance publishes attachment notifications; no
  additional Object3D prototype wrapper is introduced. New tracked tags
  enroll immediately, queued nested attachments coalesce, and live
  ancestry checks remove moved/detached entries. Culler and brick LOD share
  the same visibility walk. Replay-only tags are excluded. Inactive-scene
  queues cap at 256 roots; overflow safely reindexes from the global list.
  Global weak refs are compacted periodically at registration. Nested
  preview scenes and older hosts without structure notifications fall back
  to the original global behavior where required. Settings and benchmark
  globalInstanceRegistry/sceneInstanceRegistry support A/B; Pixel Probe
  reports visits, overflow, reindex, stale and fallback counts. The
  synthetic two-map fixture visits two active instances instead of 502
  global candidates; this is a count, not a real-frame FPS measurement.
- Hunter materialization: validate the actual resident, generation, life
  revision, area and activation range before and after asynchronous config
  and avatar creation. A stale request cannot start an expensive factory
  after configuration resolves, nor publish a completed obsolete rig.
  Existing three-second dormant grace, detailed AI, release radius and
  faction logic remain intact. Tribe diagnostics count attempts, successful
  materializations, cancellation before/after factory, failures, dormant
  releases and reuses. These are diagnostic counters, not a new spawn cap.
- Combat coin UI resolves the symbol signature before creating DOM nodes.
  Holding changes CSS only. A changed ability, combo step, label, loaded
  artwork, regenerated combo raster or removed coin rebuilds normally.
  Combat slots and stale ownership share one physical-button lookup.
  Pixel Probe reports actual coin builds/reuses. Existing observers and
  timer fallback still run; this is not a complete event-driven UI rewrite.

Executed source-based fixtures for the actual scene attachment hook and
registry (500 inactive instances, late tags, replay-only tags, moves,
visibility, nested scenes, overflow and A/B), and for the actual coin and
hunter build functions (30 unchanged refreshes allocate zero DOM elements,
config-await cancellation, obsolete-life rejection, successful neutral
publication and retry after failure). Previous regression was green;
new revision needs full CI and on-device verification. No global matrix
freezing, save safety changes, or asserted FPS improvement. Remaining major
work: capture Cloud Forest scene matrix census to identify high-value
immutable subtrees; optimize full folder checkpoint serialization and
appearance readbacks; prove hand-solve deduplication and inventory revision
ownership before changing them.


### Registry failure audit and sparse portrait masks

The earlier 82113f7 revision passed all nine PR workflows. The later
0f1b1b5 revision passed 1425/1426 fast regression tests; the failure was
the instanced-view-cull exception fixture still injecting an exception into
the old global iterator rather than the newly used scene iterator.
The corrected test now exercises both scene-aware and legacy iterator
exceptions and verifies restoration of both instanced and distant scenery
visibility. The audit also exposed a real exception-safety hole in global
weak-ref compaction: a throwing visitor after a collected entry could leave
a duplicate reference and stale array length. Compaction now preserves the
unread tail and finalizes length even on throw. A deterministic fake WeakRef
fixture reproduces the old failure and verifies the fix.

Continued the appearance hotpath in the existing beard/hood compositor:
painted requests use the disjoint union of the normalized RLE request and
whisker ranges instead of decoding an additional request bitmap and scanning
all 40,000 portrait pixels. Missing whisker/top-cover bitmaps need no
allocation; explicit empty hood permission still means protect-all.
Silhouette mode retains the full source-alpha inspection, including the
242-alpha threshold. If no hood pixel is approved, the erasure scan is
also skipped. No change to tuft warp, canvas readback, permission precedence,
beard outline, front/rear draw ordering or editor behavior. This reduces CPU
work in sparse painted-mask negotiation, not every portrait's texture
generation or the Canvas readback itself.

Executed scene-registry fixture and instanced cull fixture through the
actual exception/grass/replay sections, the full beard/hood pixel and canvas
unit section, and 240 deterministic comparison cases against main's exact
old partition implementation (every output bit and diagnostic count equal).
Updated known transitive cache references for gameplay and shared authoring
pages. Whole-repository CI and actual device performance on the newest
revision remain to be confirmed. Still need the real scene census to
justify any static subtree freeze; no global matrix update override or
unsafe save/hand cadence shortcuts.


### Folder recovery: exact committed-byte mirroring

The canonical file delta scan, disk stamps, external-edit guard, checkpoint
integrity checks and recovery rotation remain unchanged. Recovery slot
writing now serializes its record once before asynchronous filesystem
operations and can return the committed JSON to the checkpoint manager.
The browser mirror stores that exact string, and its cached record is
parsed from that string rather than the potentially mutated input. This
eliminates a second full stringify for each newly written or rotated
recovery slot, at the cost of one JSON parse and keeping one serialized
string through the write. The original record-returning public interface
remains the default; older adapters fall back to the existing mirror path.
A close failure cannot advance the mirror; quota fallback retains the
committed disk record. committedRecoveryMirrors counts the new path.
No change to save cadence or canonical data-loss guards.

The extracted actual writer and manager persistence functions passed
single-stringify, mutation during async lookup, disk/browser equality,
failed disk close, quota fallback and legacy-return checks. The broader
isolated save fixture stopped on its existing asynchronous baseline-seed
assertion; the full native Node regression run is needed before claiming
all save tests pass. Added integration assertions for both adapter modes,
rotation and exact bytes, plus the real writer fixture. Updated the two
runtime version tokens. Real device timing still needed: this removes
serialization work, but is not a measured wall-time or FPS improvement.
Static hierarchy freeze remains deferred pending an actual scene census;
the save capture/integrity-size and canonical file serialization passes
are not eliminated.


### Static procedural tree matrix arithmetic

The rainy Cloud Forest trace's ~5.92 ms/frame native main-render matrix
walk remains the motivating evidence. The generator's shared tree variants
bake wood, vine, canopy and climb-branch coordinates into local geometry.
Fresh per-tree clones normally have identity-local direct mesh leaves.
Instead of disabling transforms on arbitrary static-looking or invisible
scene nodes, install a per-instance world-update fast path only on these
generator-owned leaves when their update methods are the native ones.
For auto-updated identity TRS, reset the local matrix to identity and copy
the current parent's world matrix (or identity when detached), clearing
matrixWorldNeedsUpdate exactly as native leaf traversal would do. This
avoids quaternion composition and general 4x4 multiplication; it does
not skip the scene traversal or assume any ancestor remains stationary.

A moved/rotated/scaled leaf, manual matrix, added descendant, changed
local-update hook or disabled A/B switch delegates to the original native
world updater. Root transforms, explicit updateMatrix/updateWorldMatrix,
visibility, fade, layers, culling, raycasts and reparenting remain live.
No Object3D prototype changes. Only freshly generated procedural leaves
are enrolled; baked GLB trees and other scenery are not implicitly opted
in. The persisted Fast static tree matrices setting and
identityTreeMatricesOff/On benchmark permit direct comparison. Pixel
Probe exposes enrollments, actual copy executions and fallback counts.
This is a narrower arithmetic reduction, not a cached whole-subtree
traversal or a guarantee of FPS improvement.

Executed the production enrollment/updater functions with a source-based
matrix fixture (moving parents, hidden leaves, manual transforms, late
attachments and reparenting); all parity checks passed. Added tests using
the real Three.js dependency in the existing foliage-lite-tree-twin
regression, including rotations, custom local hooks and A/B parity.
The native Three.js suite is not available in the isolated connector
environment; full CI and actual Cloud Forest A/B timing remain required.
All known versioned foliage generator authoring/gameplay loaders and the
new diagnostics/settings loaders were refreshed. The previous folder
recovery revision had ten of eleven workflows green, with the full
regression suite in progress. Larger static subtree invalidation still
requires the on-device scene matrix census.


### Resumed static-tree work: runtime isolation repair

Recovered the interrupted conversation at commit f31364cc. Nine of eleven
workflows passed; the fast regression suite (four foliage-related tests)
and semantic surface foliage browser smoke both failed with the same
ReferenceError at generator initialization. The new matrix shortcut
looked up bare THREE, even though createFoliageGenerator receives T and
has legitimate metadata-only and separately injected editor runtimes.

Resolved the native updater pair from T, and deliberately restricted
enrollment to the verified Three r128 contract. Newer editor runtimes
keep their own native matrix updates; runtimes with no Object3D simply
do not enroll any leaves. No changes to geometry, authored visual
rules, tree placement, scene visibility, or the A/B default. Updated
all nine known versioned generator consumers. The real-Three fixture now
initializes without bare global THREE and tests an alternate revision;
the fast isolation fixture also executes the actual enrollment/updater
with an injected minimal r128 runtime and verifies conservative fallback.

Targeted connector-based runs passed surface foliage lifecycle,
instance placement, runtime isolation (including the added fast matrix
fixture), the actual Five Blossoms metadata-only startup, and extracted
matrix updater tests for parent movement, manual transforms, hidden
leaves, late descendants, reparenting and opt-out. The complete Five
Blossoms fixture could not run in the isolated adapter because it needs
filesystem methods not provided there. Native Node/Three and browser
CI remain required; no local clone (network DNS unavailable). No new
FPS claim; compare Fast static tree matrices on/off and the scene
matrix census before expanding to additional static subtree owners.


### Pristine front-hood readback reuse

The recovered static-tree repair (aa146ad17bf6e9178c010bbaf47723fa9972da36)
passed all eleven CI workflows, including the full regression suite and
semantic surface foliage browser smoke.

Continued the original portrait-materialization readback investigation.
The negotiated result cache already handles exact beard/hood combinations,
and the pristine beard cache handles changing hood poses. A new bounded
pristine cloth cache (4 MiB/24 entries, estimated RGBA bytes) now shares
the unwarped front-hood readback across different beard/policy combinations.
It is keyed by the existing exact canonical hood image/tint/transform
identity and static deformation, independent of beard permissions. It is
only used on the existing static, canonical result-key path; animated
breathing, custom composer/tint, mutable mask overrides and pixel-dye
paths retain their previous behavior. Scratch canvas drawing still takes
place, so cached input does not replace the original unmodified artwork.
Warping and approved cutout holes copy the immutable cached data before
writing. Real warps still reread the canvas after putImageData to preserve
browser premultiplied-alpha rounding; no-op warps transfer the readback.
No changes to mask policy, outlines or original draw stages. Pixel Probe's
existing Beard/hood CPU cache report automatically includes clothReads,
clothReadHits and pristineCloth memory/eviction statistics.

Targeted source-executing tests passed the entire pixel/canvas and actual
portrait negotiation-cache section, including distinct beard identity,
permission changes, no-op and real warp pixel parity, animated bypass,
source replacement, static deformation invalidation, immutable cached
input and bounded eviction. This is not a native browser pixel test or a
measured FPS improvement. On cache hits this avoids one full Canvas
getImageData call; extra retained pixel memory and private copies on
mutation are the trade-off. Known direct and transitive gameplay/editor
loader versions updated using the repository connector; local cache-bust
checker/full Node suite could not be run without a checkout. Latest CI
must validate the integration. Remaining priorities: on-device scene
matrix census and A/B timing, broader appearance churn, hand solve
deduplication and event-driven inventory. Do not bypass fresh animated
pixels or global scene transforms.


### Pre-merge audit (PR #2167)

Reviewed the cumulative PR diff from main, focusing on private render
passes, scene-index lifetimes, async NPC creation, r128 identity-leaf
matrices, portrait cache ownership, save durability and loader versions.
Two additional edge cases corrected: offscreen Avenger death now bumps
the same resident lifetime revision as ordinary slayHunter, so a pending
factory cannot publish a deceased resident after replacement; global
weak-ref iteration now defers compaction until the outermost callback
iteration completes, preventing a nested visitor or threshold sweep from
seeing partially compacted array positions. Collected entries still
compact after an exceptional exit, with no second pass if all visited
references are live. Added tests for the actual Avenger loss branch and
nested weak-registry visits; updated gameplay and editor version tokens.

Re-executed the two complete source-executing regression fixtures,
the pixel/canvas and actual portrait-cache sections, water replay draw
parity/fallback/exception assertions, direct hand socket replacement and
nested fallback, and the extracted real folder writer/manager mirror
fixture (one stringify, mutation isolation, exact committed bytes,
failed close, quota fallback, legacy result). An additional 120 seeded
randomized painted/silhouette mask comparisons against main matched every
bit and diagnostic count. These checks use isolated connector fixtures,
not native browser execution. The earlier aa146ad revision was green;
the later pristine-cloth and pre-merge audit revisions must pass the
full native regression and browser workflows independently. Actual
device FPS and live save/recovery/visual smoke still unmeasured. Do not
merge on the strength of an older green commit alone.

## 25 Nov 2026: continuous hierarchy investigation — capture draw-state graph

Starting from unmerged PR #2167 head 4da6e02c (main f2eb854b at recovery),
stacked on perf/water-save-and-hand-hotpaths rather than duplicating changes.
Initial CI: six workflows passed, one running, four queued. Prior rainy Cloud
Forest trace attributed ~5.92 ms/frame to native main matrix walk; historical
attribution, not a current device measurement.

Verified upstream Three.js r128 Object3D.updateMatrixWorld and WebGLRenderer:
scene.autoUpdate === true calls updateMatrixWorld before render-list projection.
Auto-updated local matrices mark matrixWorldNeedsUpdate; a dirty/forced ancestor
forces every descendant. Neither visible, layers nor frustum tests prevent matrix
recursion. projectObject separately returns on visible=false, but layer mismatch
and frustum rejection do not prune children. Disabling matrixAutoUpdate alone
is not a subtree optimization. Existing identity tree-leaf updater avoids
arithmetic, not visits. Explicit updateWorldMatrix is a separate path. Do not
freeze arbitrary hidden objects or actors; SkinnedMesh, weapon stance and late
hand/portrait writers can do work inside traversal.

Source audit:
- WorldRenderPipeline prepares nine ordered scopes before frame hooks and actor
  occlusion. Frame writers apply on first draw; secondary render-list traversal
  still occurs even where OutlineRenderPerformance reuses base matrices. PNG
  depth updates only participants then disables scene.autoUpdate. Water-only
  branch pruning already exists.
- WildernessDistanceCull caches candidates by residency/prop revision with a
  fallback scan; every frame still checks ancestry, bounds and distances.
  Vegetation corridor hides whole trees and dense-wall chunks; prop/forest
  batches hide originals. All remain in the native matrix graph.
- DenseForestWallBatches visits visible chunk parts, frustum-tests, classifies
  instances with hysteresis and walks signatures/far flags before reusing
  buffers. If scope timing is significant, investigate classification reuse with
  exact camera, transform, buffer versions and hysteresis. ~63 groups x ~12 mesh
  parts is a narrow scenery owner, not proof of dominant active hierarchy cost.
  Tree instancing remains off by default after earlier device regression.
- Hand socket lookup is already optimized; weapon-holder updateMatrixWorld
  wrappers and late onBeforeRender writers remain. Do not deduplicate by frame
  ID without exact pose-input/ownership and first-draw proof.

Extended existing one-shot WorldRenderPipeline capture, armed from Pixel Probe:
time enabled scope preparation, sample per-native-pass sceneAutoUpdate and
world-scene identity, count actual draw-state graph once before first main-camera
native submission after scopes and frame presentation hooks. Keep logical census
separate. Fix numeric branch name aggregation and honor wilderness chunk tag.
Census excluded from its pass timer, failed frames marked incomplete, stale
arm/area capture rejected. Diagnostic only: no new frame loop, freeze, render
wrapper, geometry, visibility or pass-order change, no continuous census.
Elapsed scope/pass timing can include stalls; sampled autoUpdate is traversal
intent, not measured visits under custom updaters. Known direct loaders are
fresh classic manifests; no extra versioned editor consumers found by search.

Next measurement: same rainy Cloud Forest save/camera, streaming settled, arm
Pixel Probe, allow one gameplay frame, tap and copy report. Repeat with all actor
X-ray categories and generated outlines off, otherwise same settings/weather.
If possible provide fresh steady 10–20 second Chrome trace without active probe.
Rank large hidden/static branches by main census and current matrix-stack samples,
compare scope timings and native matrix-update requests. Trace most expensive
producer's transform/attachment/disposal writers. Static-owner prototype needs
explicit membership and transform invalidation, parent-world equality (not force
alone), native mutation fallback, first draw/reparent/load/unload correctness,
no raycast/gameplay effect, independent A/B. If projectObject rather than matrix
work dominates, use selective pass registries/pruning instead. Inventory revision
and materialization remain secondary until sustained render cost is attributed.

Validation: complete source-executing recording-renderer pipeline fixture passed
in isolated V8 adapter (one-shot, hidden descendants, per-pass reuse, scope
restoration, native render failure and capture cleanup). Changed JS parsed.
Native Node checkout, cache checker, full CI and device timings unverified.

### Static dense Cloud Forest wall branch pilot (25 Nov 2026)

The diagnostic-only head 288b3d5b passed all five reported stacked-PR
workflows. No new device census/trace was supplied. Chose the narrow
dense-wall producer for the first true subtree-elimination experiment, not
because it has been measured as the largest current branch. The historical
layout is ~63 chunk groups x ~12 flat InstancedMesh parts. Their placement
is entirely in instance buffers; quarter-density, fading, culling, outline
and LOD paths change counts/buffers, visibility, materials, layers or geometry,
not object-local transforms. Ordinary procedural trees and actor rigs are
not enrolled.

BorderTerrain explicitly enrolls its newly attached flat dense-wall groups.
A per-instance root updater warms via native r128 recursion and verifies
identity local/world transforms and native leaf methods. The render hook
temporarily marks the actual active scene's native matrix walk with a scene
instance method, restored on success/error. On a cached identity root under
an identity scene, skip ALL descendant matrix calls, with no leaf scan.
Hidden and visible branches follow the same rule. Parent/root changes,
explicit root updates outside the native scene walk, toggle-off, nonnative
methods and unsupported runtimes fall back. The existing structure epoch
observer retires edited roots/leaves; removal/reparent retires enrollment.
The owner must call invalidateStaticMatrixBranch before adding any leaf
TRS/manual-matrix/update-method writer (arbitrary raw edits are not observable
without scanning). Explicit Pixel Probe audit detects a missed invalidation
and retires the branch; this is a static-owner contract, not a generic
invisible-node freeze. Shared weak state retains no scene or member objects.
No native render pass, visual policy, raycast, instance placement or
gameplay change; no Three matrix prototype override.

Independent Settings toggle "Cache static Cloud Forest wall matrix subtrees"
defaults OFF; Render A/B benchmark uses staticWallMatricesOn/Off. Pixel
Probe reports enrollments, actual skipped branch/leaf calls, refreshes,
retirements and audit violations. A synthetic 63 x 12 scene using real
Three r128, actual RenderHooks and structure observer skipped 756 leaf
updates on its steady cached draw; counts are not measured FPS. Complete
new static-wall and existing dense-wall batching regression fixtures ran
against actual upstream r128 in an isolated V8 adapter; changed JavaScript
parsed. Native full Node and browser CI, repository cache checker and
device A/B remain unverified. Updated known gameplay cache chains; authoring
preview does not load the matrix owner and stays native. Keep default off
until device reports confirm worthwhile reduction and no audit violations.

Follow-up audit: explicit leaf-writer invalidation permanently retires the
immutable branch even when its first edit is identity. Late Group prototype
matrix hooks remain native. Added real producer enrollment and direct leaf
composition count checks, plus settings persistence/reset and A/B restoration
fixtures. The opt-in remains off.

Verified the revised committed source at 7eca9165 in the isolated adapter:
the full static-wall fixture ran against actual upstream Three r128 and
counted zero leaf matrix compositions on the cached draw versus 756 in
each native draw; actual BorderTerrain producer enrollment, delayed
writer retirement and a late Group prototype hook all passed. The
existing complete dense-wall batch/LOD test and complete settings and
A/B benchmark fixtures passed as well. The authoring preview's
BorderTerrain URL is now explicitly versioned; the preview remains native
because it does not load the optimization owner. No real-device speedup
claimed. Full CI and the repository cache-bust checker remain pending.


## 2026-11-25 — Pixel Probe gameplay window and selective replay pilot

The 13:28 dry Cloud Forest trace and accompanying probe (626909d8) showed
9,895 scene nodes, 6,379 hidden; 4,262 wilderness chunk nodes, 1,305
bandit avatar nodes, and 804 dense wall nodes. Static wall counters
confirmed 974,415 skipped leaf updates and 82,845 skipped branches with
63 refreshes and no retired branches. The post-probe audit showed zero
ready branches, so audit now runs just after the actual main native
submission while the scopes are still applied. The report was not a
controlled FPS comparison. Main draw was 431 calls / 14.8 ms in the
one-shot census; 16 native submissions included ten world submissions.
Trace attribution suggested ~10.75 ms render-list construction and
~16.28 ms held replay per frame. These are inclusive, overlapping costs.

Pixel Probe now starts a bounded 20-second / 1,200-frame gameplay timing
window when armed. It uses the existing scheduler, PerfProfiler brackets
and render hooks, not another RAF, forced readback, stack capture or the
heavy profiler overlay. First completed world frame is excluded (warmup
and one-shot census); failed or non-world frames are excluded and gaps
across them are not counted. The tap stops recording before pixel analysis
or diagnostic draws. Report includes mean/p50/p90/p99/max frame intervals,
driver and scheduler durations, subsystem/callback/hook/scope times,
native pass wall-clock times, scene matrix timings, calls/triangles, and
counter deltas. Explicit between-frame brackets have a separate cumulative
bucket. Start/end counters include warmup and interrupted work. Native
times are CPU submission wall time (possibly including waits), not GPU
execution or exclusive JS samples. Unknown/uninstrumented work still
requires a trace. Timed hooks exist only during capture; scheduler and
PerfProfiler take their normal inactive paths otherwise.

Two default-off, independently benchmarkable experiments:
- Mixed gear/water frames reuse the existing conservative visible branch
  pruning transaction for the two final water-only draws after portrait
  stamping and gear/ground depth restoration. One JS branch scan trades
  against two native render-list walks. No removal of draw passes or water
  depth restoration. Existing water-only path remains separate.
- Adjacent held registry reads reuse ancestor root/visibility information
  within a synchronous batch and reuse the immediately preceding front
  portrait classification for stencil stamping. Never cache across a
  render, frame or intervening visibility edit. No broad scissor-cull or
  full depth reconstruction redesign yet.

Isolated source-executing fixtures passed capture, scheduler ordering,
held registry ancestry, mixed-water/depth parity, near replay depth,
outdoor replay budget, front portrait masks, settings persistence/reset,
A/B restoration and world pipeline capture/audit. Browser visual and
device performance parity remain unmeasured. Native full suite and
repository cache-bust checker require a checkout/CI.


### 25 Nov — first gameplay-window report (35aeffc6)

Dry Southern Cloud Forest, 47 complete frames: 2.329 FPS, mean RAF
interval 429.35 ms, median 133.4 ms, worst 8033.3 ms. Mean driver
74.696 ms and scheduler 86.387 ms; the difference from RAF intervals
is **unattributed**, not proof of GPU stalls, GC or storage. Main
native submission 17.8 ms, of which scene matrix walk 4.153 ms;
held replay 15.053 ms inclusive, fallback classification 4.102 ms
(67 calls / 47 frames), registry visibility 0.719 ms. Zone prop batch
scope 2.966 ms (24 collections in 48 counter frames, no rebuilds).
Scheduled stable-animal progression 8.449 ms/frame, max call 202.7 ms.
Both replay pilots were off. Static wall cache enabled: +3,024
skipped branches/+35,568 skipped leaves, no refreshes, invalidations
or violations during the window. No controlled speedup claim.

Follow-up changes:
- Stable XP service and new shoulder warnings share one synchronous
  save at the end of the scheduled callback (finally, including error
  paths). Public XP awards remain immediately persisted. No XP amount,
  level curve, warning cadence, aura art, or perk balance change.
  Resolve role/alert perks once, avoid temporary empty aura maps,
  share the actor anchor for simultaneous warnings. Separate timings
  for service, warning update, anchor calculation and actual XP save.
  One remaining synchronous save can still stall; inspect its measured
  cost before changing durability policy.
- Held classification: optional 3-second repair cadence instead of
  750 ms. Add-hook queue and explicit targeted reclassification
  (invalidateClassification(root)) still flush before rendering.
  Forced scans and toggle reseeding retained. This is an experiment,
  default off: not a proven complete revision-driven replacement.
  Unannounced late tag/material changes can take longer to discover.
  Classifier is still the existing additive registration/repair owner,
  not an unregister API. Counters and active-world vs auxiliary timing
  distinguish scan sources.
- Pixel Probe v2 captures top 12 slow scheduler frames with subsystem
  and native buckets, top 12 RAF gaps with preceding scheduler and
  measured between-callback time, plus a terminal gap if the window
  expires between callbacks. Bounded browser longtask/long-animation-frame
  observers, script attribution (URL queries stripped), focus and
  visibility transitions only while armed. Unsupported browsers still
  collect ordinary timing. Pending entries drained before diagnostic
  draws; entries straddling boundaries or delivered late may be absent.
  These browser times overlap one another and scheduler timings. No
  automatic attribution of idle/GPU wait/GC from an unexplained gap.

Focused source-executing JS adapter tests passed scheduled stable XP
(single save for three service and two warning awards, immediate public
save, shared centroid and cleanup), existing stable progression,
Probe v2 browser observer/bounded gap accounting and cleanup,
classification batching/retirement/targeted late reclassification,
settings, A/B and outdoor replay budget. Native Node suite, cache
checker and live device performance/visual parity not run locally;
known loader cache chains bumped. Next: record matching dry forest
baseline, then independently enable the classification pilot, and
compare actual slow-frame sources and save timing before more rendering
architecture changes.


### 25 Nov — browser long-task attribution and shared sprite pixel worker

The next dry Southern Cloud Forest probe (02ac6870) directly attributed
an 8,026.4 ms browser event listener to fish-catalog.js. Other long
animation frame scripts included fish-catalog.js (490.3 and 376 ms) and
sprite-recolor.js (568.7, 297.2, 255.1 ms). The page remained focused and
visible. This attributes browser execution to the listener and its
continuations; it does not isolate the exact image or inner function.
The 18 measured scheduler frames averaged 90.37 ms; the RAF timestamps
reported more elapsed interval time than the actual window. v3 uses
actual callback-entry wall-clock intervals for FPS and retains raw RAF
timestamp intervals separately. Two remaining stable XP saves cost
63.0/64.8 ms, accounting for virtually all of the 7.139 ms/frame
stable callback. Persistence remains a separate next target.

Fish profile work no longer allocates an array entry per eligible
pixel and repeatedly filters it. Streaming bin accumulation preserves
pixel order, thresholds and tie-breaking. One bounded color memo per
job avoids repeated RGB/HSV/chroma/ignore computations; final profile
cache is bounded to 32 immutable source/species entries, shared across
variants. Pattern HSV fills use a 256-value palette. No source-art
resampling or change to dimensions/alpha/color rules.

PixelWorkYield now owns a serial canvas job queue (acquired before
readback), a single lazy classic worker and one in-flight transferred
private buffer. Fish and SpriteRecolor use their same source math in
the worker and main-thread fallback. The worker imports the existing
owners with explicit versions, bypassing gameplay hooks; it has no
DOM, canvas or scheduler loop. The caller retains its original RGBA
buffer until a valid reply so worker startup/CSP/message/timeout failure
can safely fall back. Failure disables the worker for this page session;
fallback slices at 4,096 pixels and uses the existing shared yield
budget. Generic direct fallback computes the exact global shade
reference before chunked application; synchronous public recolor APIs
and tools without PixelWorkYield retain their previous behavior.
Concurrent identical canvas requests still share promises; failures
remain retryable. Existing sixfin layer ordering and scroll/sheen
compositing remain intact. Worker queue may delay uncached art rather
than block gameplay. Browser canvas draw/readback/upload, consumer
PNG encoding, and unrelated pixel jobs remain potential main-thread
costs; this does not guarantee a hard 6 ms task deadline or zero stalls.

Pixel Probe v3 includes pixel queue, worker success/failure/timing,
fallback/yield counters and local/worker fish profile stats. Worker and
fallback elapsed job durations are not exclusive main-thread CPU times.
No real-device speedup claimed. Differential execution against the
unmodified 02ac6870 fish algorithm matched exact RGBA for all 16
non-patterned variants on 1, 19 and 20,000 pixel fixtures. New regression
fixture covers those legacy hashes, pattern alpha, worker dispatch
using real worker source in a mock transport, generic color modes,
failure and retry fallback, low-luminance normalization and serial
queue recovery. Existing scroll/sheen, fish presentation and probe
fixtures passed in isolated JS adapter. Native full suite, cache
checker, actual worker startup/transfer and browser visual/device
performance verification remain pending. Known gameplay and editor
loader tokens refreshed.


### 25 Nov — automated real-browser verification of the pixel worker (no manual probe needed)

`node scripts/perf-pixel-jobs-browser.js` (needs Chromium; not part of the CI suite) serves the baseline
(`02ac68705`, the build with the 8 s stall) and the working tree side by side, loads only
`pixel-work-yield.js` + `fish-catalog.js`, and recolours all 24 authored fish from their real sprite
sheets (up to 1857x1851) at once while recording `longtask`, `long-animation-frame` and RAF gaps. Hashes of
the finished canvases are taken after the measured window so the verification readback is not counted.
It exits non-zero if the worker is not `ready`, output differs from baseline, or any task is >= 250 ms.

Measured in headless Chromium (real Worker, software rendering irrelevant: no WebGL on the bench page),
3 runs: baseline longest task **8,035 ms** (the field probe saw 8,026 ms; 5 long tasks, 10.7 s to finish),
working tree longest task **60-72 ms** (1 long task, worst RAF gap 87 ms, 1.5 s to finish), `workerJobs` 32,
`fallbackJobs` 0, `workerFailures` 0, output identical to baseline for all 24 fish. Booting the real
`index.html?skipIntro=1` also reached `workerState: 'ready'` with 4 worker sprite jobs, 0 fallbacks and no
page errors. **Not measured:** a physical device, or the CPU cost of canvas readback/PNG encode in the live
game with a GPU renderer; the bench shows the algorithmic stall is gone, not that no 60 ms task remains.

Stable-animal XP persistence (the two ~64 ms saves in the same probe): the scheduler's XP batch now defers
`saveStable()` into one trailing 5 s save, flushed on `pagehide`/`visibilitychange:hidden`, and cancelled
by any other full save. Public `awardXp` still saves immediately. Trade-off: up to 5 s of passive service/alert
XP can be lost on a hard crash; no gameplay state other than that XP is deferred.

Also fixed on the branch: six tests that failed against `origin/main` only on the perf branch (stale
frame-ownership manifest line for `presentationLoop`, an exact `?v=` pin in test data, the pre-game-diagnostics
module list, and three source-text assertions that did not allow the new replay-memo arguments).


### 25 Nov — opt-in coarse ticking of off-area NPC walkers (not yet playtested)

Design direction: the wilderness should feel alive the way staged-encounter mods do, not through a full
world simulation. Every NPC walker used to run its complete schedule `update` every frame, including walkers in other
areas that nobody can see. `docs/js/offarea-npc-tick.js` (`window.OffAreaNpcTick`) runs that same real update at 4 Hz with the
skipped time accumulated (capped at 0.5 s) for walkers that are in a different area than the player. Walkers that need
per-frame control keep it: named animals, baby-following, cliff climbs, paused/dialogue/cutscene walkers and wildlife flight.
Off by default; enable with `?offAreaNpcTick=1`, `localStorage.hobunjiOffAreaNpcTick='1'` or
`OffAreaNpcTick.setEnabled(true)`, and compare with `OffAreaNpcTick.getDebug()` (skipped vs coarse updates).
**Not measured / not played:** the effect on frame time, and whether NPC arrivals, area transfers, seats and beds behave
identically. Unit tests cover the cadence and every exclusion, not the live schedule.

Testing note: a githack commit URL (`1c712d2db`) served `fishing-minigame.js` truncated at ~35 KB (browser: "Unexpected end of input", line 598)
while the same file from raw.githubusercontent.com was complete and byte-identical to the repo (92,147 bytes). Githack caches per
commit, so a reload does not recover; pushing any new commit gives a fresh URL. The visible symptom was a hang at 84% loading.


### 26 Nov — second real-device Pixel Probe (GTX 1060 3GB, Cloud Forest fight, offAreaNpcTick ON)

- 6.5 FPS; driver mean 61 ms but frame interval mean 153 ms. About 90 ms per frame passes outside our JavaScript
  (between scheduler callbacks), and the first probe showed the same (interval 122 ms vs driver 62 ms). The probe's timings are
  CPU submission only, so this points at GPU or compositor back-pressure, not at game logic. Candidates to A/B on the device
  (existing settings): Painterly post-process (Medium = 72 samples per pixel at the full 1850x858 buffer, `PainterlyPostprocess`),
  Resolution (100% -> 75%/50%), and the held-overlay replay (~16 ms CPU + extra full-screen passes). Not yet measured separately.
- Off-area NPC tick: 86% of walker updates skipped (3,322 coarse, 20,032 skipped), `npc walkers` 0.93 ms/frame. The earlier
  report's 5.39 ms mean was one 72 ms warmup spike; without it ~0.95 ms. No measurable win, so it stays opt-in.
- Deferred stable XP save: the ~80 ms callback in `stable-animal-progression.js` is the save, followed by a ~30 ms forced
  layout in `folder-save-quit-guard.js` and a ~26 ms folder-write completion. Coalescing window raised from 5 s to 30 s.


### 26 Nov — Painterly off / resolution 75% device probes (GTX 1060 3GB, Cloud Forest fight)

| Settings | FPS | driver mean | frame interval | gap outside our JS |
| --- | --- | --- | --- | --- |
| Painterly Medium, 100% | 6.5 | 61 ms | 153 ms | ~92 ms |
| Painterly Off, 100% | 10.9 | 63.6 ms | 91.4 ms | ~28 ms |
| Painterly Off, 75% (1387x643) | 10.9 | 69.4 ms | 91.8 ms | ~22 ms |

- The painterly post-process costs roughly 60 ms of GPU/compositor time per frame on this card (153 -> 91 ms interval with game
  logic unchanged). It is three full-screen passes (49-tap oil, 7-tap horizontal wash, 7-tap vertical wash + tone) on 8-bit
  targets at the full 1850x858 buffer; on paper that is small, so the measured cost is unexplained. `PainterlyPostprocess` now
  wraps each pass in `EXT_disjoint_timer_query_webgl2` queries (every 4th frame, asynchronous, hard-failing to "off") and the
  Pixel Probe prints `Paint filter GPU ms (avg/max): oil / washH / washV+tone`. **Next: one recording with Painterly Medium.**
- With Painterly off, lowering resolution to 75% changed nothing (10.9 FPS both), so the game is CPU-submission bound there:
  driver 64-69 ms, of which render passes ~47-53 ms (world pass ~600 draws / ~520k triangles, matrix-walk ~18.5 ms of which only
  ~5 ms is matrix updates, held-overlay replay ~16-20 ms). Game logic (hostiles, NPCs, companions) is a few ms.
- Folder-save/controller-ui-nav forced layouts (22-37 ms) appear only in the frame where the probe tap itself opens its UI.


### 26 Nov — CORRECTION: painterly GPU cost measured at ~4 ms, not ~60 ms

The first Painterly-on vs off comparison above attributed ~60 ms/frame to the painterly post-process. That inference was wrong: the
runs were in different scenes (different combatant counts and draw loads), and the first Medium run also had pixel-asset work
in flight. With GPU timer queries (PainterlyPostprocess, 31 samples, Cloud Forest, rain, 6 bandits chasing + Drenkirra):
`oil=2.74 ms washH=0.93 ms washV+tone=0.20 ms sum=3.87 ms` average (single-sample maxima of 23-38 ms look like warmup/contention
spikes). Same recording: Painterly Medium, 100%: **15.9 FPS**, driver mean 49.8 ms, frame interval 63.1 ms (gap outside our JS
~11 ms). Painterly is therefore not the bottleneck on this card; do not optimize it on that basis.

What dominates now (CPU submission): render passes 34.7 ms/frame (world pass ~560 draws / ~490k triangles ~13.6 ms, held-overlay
replay ~10.9 ms plus ~14.8 ms base-render bucket), game logic a few ms. One-frame spike: `npc walkers` 36.8 ms
(path-search suspect; 200 searches / ~70k node expansions this session; first attempt 1,200 nodes, widened attempt 4,000).

Comparability: reports in different fights are not comparable, so Pixel Probe now prints `Scene load:` (hostiles alive / in area /
engaged, counts within 10/20/40 tiles, companions, animals) and the performance window records that block plus the NPC
pathfinding counters at its start and end (`counterDeltas.sceneLoad`, `counterDeltas.npcPathing`).

Unrelated finding: `assets/audio/sfx/farming/sfx_harvest.mp3` is referenced by `config/scratchbones-config.js` and the sfx README
but has never existed in the repository (combat audio HTTP 404 in the probe).

## Wilderness zone first build: water-body outline distance (2026-11-26)

Profiled `buildZoneScene('map_northern_cliffs')` (first build, headless software GL, Chrome CPU profiler): 3972 ms. About 1.8 s of it was
`water-body-outline-overlay.js` `buildDomain` -> `applyProtectedBand`, which measured every mapped vertex against every boundary
segment (O(vertices x segments), `Math.hypot` per pair; `pointSegmentDistance` alone ~1.0 s self time).

Fix: `buildBoundaryDistanceIndex` (uniform grid + outward ring search that stops once nothing unseen can be closer, squared distances,
one sqrt per query). Exact: `scripts/test-water-body-boundary-index.js` compares against brute force (random, pond rim, diagonal,
degenerate, outside points) to 1e-9, and it is ~21x faster on a 1200-segment outline. Same zone after: 2466 ms (-38%).

Remaining top of the build (not yet touched): `buildZoneMesaMeshes` ~0.94 s (surface-stretch UV remap/unwrap), `buildPathNetworkGeo`
~0.3 s self. This benefits every first zone entry, single-player included, and shortens the co-op host's guest-zone build hitch.

### Mesa UV unwrap: interned vertex ids, numeric edge keys (2026-11-26)

`HobunjiSurfaceStretchUV.mapGeometry` (the mesa/cliff surface-stretch UV remap, ~0.9-1.1 s of a wilderness zone build) spent its time on
string keys: `edgeKey` (`${a}|${b}` concat + long-string hashing) was the top self-time function (~350 ms), then `collectTriangles` /
`islandData`. Vertex keys are now interned to integer ids once per mesh and an edge is one number; the edge's orientation still comes
from the original string order of the vertex names, because it decides which end seeds a boundary loop and the adjacency insertion order.
Gotcha found by the equivalence test: ids start at 1, since `traceBoundaryLoops` tests `if (!next)` and a vertex id of 0 is falsy.

Proof of identical output: `scripts/test-surface-stretch-topology-equivalence.js` (golden hashes from the pre-change code over 7
deterministic mesas: holes, pieces, material slot, tight angle, quad pairs, edge options; needs `THREE_PATH` or `npm i three`, else it skips).
Node micro-benchmark, 7,200-triangle mesa: 186 ms -> 105 ms per `mapGeometry`.

### Zone build: plateau mesa bookkeeping and path network heightfield (2026-11-26)

Both are pure functions of the zone grid, so each got a golden-hash test generated from the pre-change code before any edit
(`scripts/test-plateau-mesa-golden.js`, `scripts/test-path-network-golden.js`; real three.js needed via `THREE_PATH` or `npm i three`,
otherwise they skip).

- `buildPlateauMesa`: `inMask` built a template-string key per call (several per vertex), the BFS allocated `[gi, gj]` arrays and a
  neighbour table per step, and every quad built a string key for the own-mask test. Memoized per tile / indexed BFS / per-tile gate.
  41 -> 25 ms per 66x66-tile mesa (Node).
- `buildPathNetworkGeo` (route heightfield for a whole zone): profiling showed the bilinear `maskAt` lookup plus `roughDisp` ran for every
  render vertex even though the blurred route mask is exactly 0 almost everywhere. Tiles whose sampling window sees no non-zero mask cell
  skip the lookup (result is exactly +0) and `roughDisp` is skipped where the blend is +0 (it adds +/-0). The mask build/blur also lost
  its per-vertex arrays and per-pass buffers (same float summation order). 1203 -> 758 ms on a 200x180-tile zone (Node).

Gotcha while doing this: a Python splice used `str.index("const seamDisp")` from the start of the file and silently duplicated ~230
lines because an earlier function has the same text; the golden test still passed because the stale copy was the one being called.
When splicing, search from the start marker, and check `git diff --stat` before trusting a green test.

### Where the first zone build stands after these passes (2026-11-26, map_northern_cliffs, headless software GL)

First build of the zone went 3972 ms -> ~2500 ms (run-to-run spread about +/-0.3 s). The profile is now flat; remaining stable costs, inclusive:
`buildZoneMesaMeshes` ~1.0 s (of which `buildPlateauMesa` ~0.45 s, the natural-surface UV post-pass ~0.5 s, `batchMesaMeshes` ~0.3 s),
chunk priming ~0.5 s, waterfall curtain overlay `buildDomain` ~0.3-0.45 s, path brick chunks ~0.33 s, border terrain ~0.28 s,
`ZoneGrassBillboards`/log-wall `build` ~0.3 s, plus ~0.5 s of garbage collection (many short-lived index arrays and typed buffers).

Unrelated to the zone build but visible in one wide profile (the async `buildBuildingScene` continuation landing in the same window):
`FoliageGenerator.applySurfaceGrowth` -> `buildSurfaceGrowth` ~1.2 s, `surfaceGuideEdges` alone ~0.46 s self + 0.09 s in its `quant` helper.
That is a separate, larger candidate for building interiors.

Ideas not yet tried: write `buildPlateauMesa`'s grass/stone indices straight into typed arrays (it builds two plain arrays, `concat`s them, then copies
into a Uint16/Uint32 array), and pool the per-chunk typed buffers to cut GC.

### Large-battle pass (2026-12-01, dev arena, 30 mixed fighters, headless software GL)

Harness: dev arena, 10 each of bandit grunts / Porakaneki hunters / Omgurku hunters spawned around the player, player health topped up,
30 s CPU profile. Boot through the real post-creator resume path (saved profile + `hobunjiOnboardingPostCreatorReload.v1` marker) so
`hobunjiPlayerReady` fires: the older test fixture that only sets `window.__hobunjiPlayerProfile` never fires it, which leaves the
character-creator preview render loop and weapon-view loop running underneath the game (~15 ms/frame of fake cost, including a
`getObjectByProperty` per render call from the creator camera composition). The Cutscene Director "Preview in game" path boots the same way.

Software GL dominates the absolute frame time (`(program)` ~2/3 of samples), so compare per-function times. Per frame, before:
procedural hand sync ~10.6 ms (the pre-render solve plus the deliberate render-time sentinel re-solve, ~0.17 ms per rig per solve),
`updateHostiles` ~9.8 ms (diffuse: creature mesh 3.1, enemy tool mesh 2.3, wander 0.9, ...), three.js self time ~20 ms
(four main-scene matrix walks from the base renders, projection), `hand-tool-grips.js` self 2.0 ms.

Changed:
- `HobunjiHandToolGrips.ensureTool` re-normalized its entry (fresh transform objects) on every grip/scale/span lookup, several per rig per
  frame. Entries normalized under the current `data` are now returned as-is; every edit path rebuilds `data`, so edited entries are new
  objects and miss the memo. `toolKeyFor`'s string → shape-key mapping is memoized after the live `ModularWeapons.sourceShape` lookup.
  ensureTool 1.26 -> 0.14 ms/frame, toolKeyFor 0.73 -> 0.17.
- Hand socket lookups (`getObjectByName`, recursive) in the scale-free placement and shoulder-aim solvers are cached per rig group and
  re-validated by ancestry. With the above, `syncRigToTool` 10.6 -> ~8.5-9.5 ms/frame (run-to-run spread is about 1 ms).
- Omgurku split-facing ran from every plane's `onBeforeRender` behind a 4 ms window; slow frames' passes span far more than 4 ms, so it
  re-solved (with forced subtree matrix updates) per pass. It now also reuses the solve for the rest of the frame through the same camera:
  10 solves + ~75 reuses per frame for 10 Omgurku, 1.6 -> 1.05 ms/frame.
- Non-player footsteps beyond 3 tiles share a rolling 6-voice / 250 ms budget (each starts its own HRTF voice; ~60/s in a big fight).
  Near steps, heavy lunge thuds and the player's own steps are never limited. The arena test keeps everyone within 3 tiles, so it shows no
  change there; it applies to spread-out fights.

Left alone on purpose: the render-time hand re-solve (tool holders' `updateMatrixWorld` overrides finalize during render; removing either
solve risks the one-frame hand pop the driver's comments describe), and per-call profile reads in `species-pose-scaling.js` /
`character-rig-scale.js` (live-editable profiles; ~0.5 ms total). Next candidates: skip the render-time hand re-solve only when its inputs
(holder and rig parent world matrices) are bit-identical to the pre-render solve's, and per-frame memo of `heightMetrics`/`shoulderOrbitGeometry`.


### 3 Dec 2026: static Coldmuck slush occupancy and phase-local wet bounds

Slush publishes the existing wet-surface footprint format at chunk construction, using the generated Float32 cap samples (including holes, signed coordinates, ramps and locale contours). Fixed-depth slush alone receives this metadata. The wet overlap selector rejects dry gaps and parts above a low local tile instead of accepting the maximum height of a whole 16×16 chunk. Bounds calculations are shared within pre-base selection, post-base portrait selection and post-base gear partition independently; a native draw or new phase never inherits animated bounds. Portrait cards on the same tile share nearby cover candidates. No change to geometry, texture, opacity, stencil, or native pass ordering. The surface debug snapshot includes slushIndexedChunks. On-device CPU/GPU timing and CI are required before claiming a speedup. The spatial footprint is chunk-local; a global chunk index, tighter scissors and render-pass consolidation remain follow-ups.

Audit follow-up: replace the initial per-tile Set/Map with one Float32 height array (four bytes per indexed cell; NaN dry, Infinity unknown wet), retaining the existing sparse merged-water format. Fully covered slush chunks use the rectangle proximity fast path, partial chunks use bounded numeric lookup; touching edges stay conservative. Transformed caps fall back to world bounds instead of stale absolute tile metadata. Basic-material-only wet replay skips merged-water shader clipping setup entirely. Pixel Probe now prints the indexed chunk count. No render submissions, opacity or depth ordering are removed. All nine original CI checks passed; updated revision requires its own CI and live frame timing.

Render-budget follow-up (3 Dec): the original #2427 revision passed all nine checks, while its audited revision failed only arena-empty native renders (13 > 11; all other budgets passed). The same parent main commit had 10–13 renders in its seven empty samples, and matching 89–94 draw ranges and 100434 triangles / 175 nodes; therefore the extra submissions were not unique to the slush branch. The fixture allowed natural Stormtide weather and calendar progression, making a weather-related wet replay a plausible but unconfirmed contributor. It now explicitly selects clear weather through WeatherFX before arena construction, restores an ordinary Stormtide date through CalendarSystem, asserts the dry condition on each sample, and records native pass/layer/target layouts. The permanent pond, normal rendering features and all ceilings stay intact. New browser CI is needed to confirm whether the fixture stabilization resolves the failure; do not claim a proven runtime cause from the aggregate logs alone.


### 4 Dec 2026: slush is a protected cap, not a tint cover (13 → 10 native renders outdoors in Coldmuck)

Question: is Coldmuck slush expensive because it is translucent, and would "snow with transparency" be cheaper? Measured in the Dev Testing Arena
(`map_dev_arena` is an ordinary outdoor zone, so slush applies there), clear weather, player only, 640×360 software GL, median of 5
`WorldRenderPipeline.captureFrame()` captures per scenario, identical in every sample and reproduced on a second slush run:

| Scenario | native renders | draws | held-overlay total replay |
| --- | --- | --- | --- |
| dry Stormtide (reference) | 10 | 76 | ~0.9 ms |
| slush as shipped (translucent, tint cover) | **13** | 83 | ~1.1 ms |
| translucent material, classified as snow (not a tint cover) | **10** | 82 | ~0.8 ms |
| opaque, classified as snow | **10** | 82 | ~0.7 ms |

- The three extra renders were `PORTRAIT_WATER_MASK` plus two `WATER_REPLAY` passes: each a full scene render for the wet-tint/cover-depth
  replay. Slush caps every walkable tile, so any actor standing anywhere outdoors in Coldmuck was "wet"; a pond only does this near water.
- **Transparency itself added no native passes.** Translucent-as-snow and opaque-as-snow have the same pass layout as dry ground. The cost was the
  classification (`isTintableCover(SLUSH)`), not the blend state.
- Fix: `TINTABLE_COVERS` in `surface-occlusion-composer.js` is now `{water}`. Slush stays in `PROTECTED_COVERS` (still writes occluding depth in
  the held overlay, so buried gear is trimmed like snow) and keeps its translucent material, texture and 20–85% alpha. Visual cost: no wet colour wash
  over the few hundredths of a tile of foot/hand/pants/portrait that sit below the 0.073-unit cap.
- Not measured: real-GPU or mobile fill-rate. Software-GL pass counts transfer to a real GPU, times do not (see the render-pass-budget test header),
  and the arena has one actor, so the saving per frame grows with every extra wet actor and with scene size. Blend overdraw of the translucent cap
  over the whole ground is unchanged and would need on-device timing (an alpha-tested or opaque cap would remove it, at a visual cost).
- Left for a follow-up: `makeSlushTileFootprint`, `staticSlush`/`slushTileHeights` and their consumers in `held-object-render-order.js` are now
  unused by the tint path (their tests still pass); removing them is a separate cleanup.

### 4 Dec 2026: ambient festival music and slow frames

The NPC melody used the iframe's animation frame to trigger its notes. In an isolated execution of the Feast-era frame path, delaying a frame made attacks at 125 and 250 ms fire together at 275 ms and skipped the attack at 375 ms. Ambient playback now plans the existing melody and brush pattern once per song and queues attacks 180 ms ahead on Web Audio with a 25 ms timer. The iframe's animation frame only reports sounded notes for the pluck pose. The scheduler regression verifies that a 265 ms timer gap drops an unqueued attack and preserves the next scheduled grid position, with no late burst. The per-musician mobile diagnostics report scheduled attacks, missed attacks and the longest timer gap. No device frame-time comparison was made.

Audit follow-up: the 300 BPM 6/8 intro can cross two footstep boundaries in 180 ms. Queue both, and start the song clock after arranging its notes so the opening beat keeps its full length. Headless Chromium recorded the first three footfalls approximately 100 ms apart. The third was submitted about 182 ms before it sounded.

Loop audit: keep the original song grid across regeneration; schedule the next count-in footfalls and opening accompaniment within the existing lookahead, transfer their ownership at the boundary, and cancel all queued pad sources on visibility/context suspension. Timing counts remain cumulative for the musician's session. Added deterministic boundary/cancellation checks; live festival listening and updated CI remain necessary.

### 4 Dec 2026: post-merge ambient music audit

Device interruption and visibility now share a single idempotent hold/resume lifecycle. The transport freezes at the last audio-clock position, cancels queued future notes/footsteps/pad voices, and stops its 25 ms timer until both the page and audio context are ready. Large wall/audio clock discrepancies missed between events reanchor the wall deadlines without moving already-queued audio. Expired song attacks count as missed even when a stall crosses the loop boundary; brushes cannot spill into the next composition. Pixel Probe includes cumulative cancellations, clock corrections, held status and device state. Host frame load/teardown is guarded against retirement races.

Extended the actual scheduler fixture with overlapping holds, stale callback rejection, reanchoring, expired attacks and a real carry/ownership transfer (mocked audio nodes and song construction). Parsed both production scripts and ran the deterministic fixture in isolated V8; real browser playback, full CI and device performance remain unverified on this revision.

### 4 Dec 2026: restore slush character translucency

The protected-cap-only experiment above caused visible regressions: wilderness feet disappeared and farm feet covered the translucent cap. Restore the shared tint policy and strict WebGL color/depth expectations for slush while retaining static coverage indexing and the world-space mask. The previous three-pass saving is intentionally not claimed for this correction; remeasure on the corrected branch before pursuing a cheaper equivalent compositor.

### 4 Dec 2026 — Cloud Forest camp follow-ups (slush, held replays, folder autosave)

- **Slush draw distance** (`js/slush-distance-limit.js`, render scope 650; Settings toggle + slider, default 28 tiles, Cloud Forest only).
  Headless with Coldmuck forced: 160 of 169 chunks hidden, but GL draws (93/frame) and vertices (344k/frame) were identical
  on vs off: far chunks were already frustum-culled, so the gain is only the per-pass object walk (within noise headless).
- **Held-gear / water replay prune**: the HELD_OVERLAY and WATER_REPLAY draws reuse `AuxPassRootPrune.beginPass`
  (Settings → "Skip static scenery in held-gear and water redraws"). ~110 static roots skipped per draw headless;
  elevation overlay + submerged tint + cover depth ≈ 0.1–0.2 ms cheaper there (noise-level; the player's scene is larger).
- **Folder autosave slicing** (`local-save-folder-core.js`): timer/change autosaves serialize and fingerprint each entity in
  ~6 ms idle-callback slices (same FNV pair, same digests). A 4.9 MB entity measured 11–28 ms to stringify plus 9–18 ms to
  hash in one task; the hash now splits into 256K-char slices. A single entity's `JSON.stringify` remains one block.

### 6 Dec 2026: hidden static scenery skips the render-time matrix walk

A device trace (large save, Cloud Forest, WebGPU, menu open) put 541 ms of
`updateMatrix` / `updateMatrixWorld` / `multiplyMatrices` self time inside
three's own `_renderScene` scene walks over ~80 world frames (~6.8 ms a frame),
unlike the headless town measurement above, where the walk was small. Headless
Cloud Forest census: ~3,300 of 6,200 scene nodes sit in hidden subtrees (the
distance cull's hidden chunk vegetation groups, hidden dense-wall and
path-brick chunks, mesa tiers replaced by their render batches), and no chunk
node moved in 25 s. `js/hidden-static-matrix-skip.js` (render hook, world
scene only) walks static producer roots itself and skips a hidden subtree
once its matrices have been computed; actors, effects, visible nodes and
custom `updateMatrixWorld` overrides keep the native path, and every 30th
walk is a full one. Headless: `updateMatrix` calls 12,451 → 6,877 per frame,
one walk 1.6 → 1.15 ms, and all 3,225 nodes under static roots matched a
native full walk exactly. A/B: Settings → Render optimizations → "Skip matrix
work for hidden static scenery", or `HiddenStaticMatrixSkip.setEnabled(false)`.


### 7 Dec 2026: enchantment motes drawn as one batch per emitter

A main-pass draw census on the player's device (Cloud Forest, WebGPU) put the
largest group of unnamed transparent draws on the held weapon: 96 draws a frame
from `weapon_enchantment_dead-light-orb` Sprites. Each mote was a separate draw
with its own material, and the held-gear replay drew them again. Nests and
wildlife were not the cause: 20 creatures, 1 nest tree and 6 dens in the zone.
`js/combat/weapon-enchantment-vfx.js` now writes every live mote of an emitter
as a camera-facing quad in one indexed `MeshBasicMaterial` mesh per texture
(child of the emitter group, same layers and render order). The vertex colour
holds the dye and the opacity. The pooled Sprites stay as invisible logical
particles, so the integrator, the replay scissor padding and the tests read the
same fields.

Headless pixel A/B on WebGL and on WebGPURenderer's WebGL2 backend:
sprite and batch renders differ by at most 2/255. Draws go from N per emitter
to 1 per emitter per texture.

A/B toggle: `WeaponEnchantmentVFX.setBatchedMotes(false)`.
Test: `scripts/test-weapon-enchantment-mote-batch.js`.

Follow-up the same day: in live play, turning batching on made the motes vanish.
- The cause: gameplay calls `faceEmittersTowardCamera()` with no arguments, so it
  uses its default, `EMITTERS.values()`. That is a one-shot iterator. The
  face-flip loop consumed it, and the batch-write loop that followed saw no
  emitters. The sprites were hidden and no batch was written.
- The tests and the Loadout preview pass arrays, so none of them caught it.
- The fix: the function now copies its input into an array, and the test
  drives a one-shot iterator.
- The lesson: a function that loops over its emitter argument twice must not
  take a raw `Map#values()`, and its tests must cover the default argument that
  gameplay actually uses.

Native WebGPU A/B: the first capture came out blank only because it was
launched with the WebGL flag `--use-angle=swiftshader`. Relaunched with the
skill's WebGPU flags, the sprite and batch renders differ by at most 2/255.


### 9 Dec 2026 — Stillwater SW-01A: native coat recolor cache admission

Unpaired Southern Cloud Forest lunge recording (tested SHA not present in the export): 78 pending animal compositions, 25,074,000 / 25,165,824 estimated recolor bytes, a Grehlr Run2 composition taking ~21 s elapsed, and a Drenkirra Run2 waiting ~40 s. These are queue/service wall times, not continuous CPU. A full cache alone does not establish thrashing. The prior cache implementation admitted an oversized resolved canvas and evicted older entries until the total fit; a single 3000×2250 RGBA layer (27,000,000 bytes) cannot fit the 24 MiB default, so it could flush unrelated entries before evicting itself. Reject only the oversized resolved entry before accounting its bytes, while returning the original canvas to its callers. No pixel, resolution, queue or GPU texture-residency change.

Existing hitch export `animalAppearance.recolorStats` now reports cumulative hits (including joins of pending promises), misses (new recolor requests), evictions (ordinary pressure removals), oversized admissions rejected, oversized bytes and peak retained estimated bytes. The page-local `?recolorCacheMiB=96` experiment changes only the native recolor byte limit (24–128 integer MiB; invalid/missing values fall back to 24); the entry count remains 96. Compare default vs 96 MiB with the same save, path, renderer settings and preload state. Measure hit/miss/eviction deltas, compose queue/service time and memory; do not assume a speedup or raise the default without device evidence. The 384 MiB full-boot finished texture pin budget and 24 MiB idle texture budgets are distinct and unchanged. The targeted fixture covers oversized admission, ordinary byte pressure, invalid input and the experimental budget. Full regression and device testing are pending.


### Stillwater SW-01B — bounded worker transfer bursts

The same unpaired trace reported ~46.3 s cumulative reply-copy elapsed and ~7.6 s preparation elapsed, versus ~8.3 s actual worker compute; queue waits are also large. These counters accumulate over the session and overlap other work; do not add them to calculate a frame. The old copy loop re-entered the shared fairness queue after each 1 MiB chunk, even when the copy consumed almost none of its 6 ms budget, whenever other waiters kept the queue occupied. The new loop enters through the shared scheduler, copies bounded one-MiB atomic chunks synchronously until either its own burst or shared slice reaches the existing time budget, then re-enters arbitration. Covered loading screens retain their existing 32 ms allowance. One worker slot, intact fallback buffers, priority rules and canvas-job serialization are unchanged. Wider typed arrays now obey the same byte cap rather than treating one million elements as one MiB.

Hitch export `pixelWork.workerTiming.copy` reports aggregate bytes, chunks, checkpoint checks, synchronous copy CPU wall time and checkpoint elapsed wait. These are measured only while copying and do not represent GPU time. Isolated deterministic execution of the production loop: 9 MiB at a modeled 1 ms per chunk and 100 ms per contended checkpoint goes from nine old-loop checks to two new-loop checks (900 vs 200 ms modeled waiting); byte-for-byte output, nonzero destination offset, wider arrays and empty input verified. This is a fixture, not measured browser acceleration. Run existing scheduler/worker/fallback/byte-parity tests and repeat the same on-device route to quantify the improvement; remaining worker/canvas contention and full-preload residency are separate follow-ups.


### Stillwater SW-01C — prepare first appearances before animation variants

Full startup originally enumerated the pet/hostile registries before the normal arrival synchronization, then exhausted every eye and movement variant of one animal before preparing the next. The 384 MiB finished-texture budget could therefore be spent before later animals received even an idle frame. It also used the inherited genotype instead of the scarred veteran render genotype, and enumerated only named eye-cycle states rather than the boolean first-idle key requested by ordinary playback. Synchronize equipped pets through the existing owner before the census, start the authored shoulder preparation under cover, and order the unique live sprite requests by owned / current-area distance / other areas. Prepare every initial idle key before optional variants; use the actual render genotype and initial eye state. Reuse the existing compositor, texture cache and pin lifetime; do not increase the 384 MiB admission threshold or introduce a second cache. Cache hits can be pinned without adding estimated allocation. Failure and in-flight cancellation release the unsuccessful reservation. The existing later arrival gate still checks real visible shoulder/local appearances.

The existing full-preload art report now splits first/extra prepared, failed and budget-skipped counts and records preexisting cache hits. Deterministic production-function fixture passed with a modeled cache budget sufficient for six initial appearances but no extras, including absent-until-synchronized pets, proximity order, duplicate genotypes, veteran scars, boolean Nelk idle, failed compose and cancelled generation. This is not a device benchmark. Full CI, cache-bust verification, actual browser loading/visual readiness and the impact on gameplay queue latency remain unverified. Remaining limitations: a finite budget/deadline cannot guarantee all animation variants of all animals, newly spawned actors can still require composition, and the existing full-boot pins are not redesigned in this change.


### Stillwater SW-02 — between-scheduler attribution

The unpaired Southern Cloud Forest lunge trace had 105 adjacent frame pairs, median scheduler-start spacing 103.5 ms and median scheduler-end-to-next-start gap 51.4 ms. Those gaps are not proven CPU work or GPU synchronization. Existing trigger-only browser attribution did not preserve the pre-input and full recovery timeline's native entries. SW-02 retains up to 256 recent native Long Task/Long Animation Frame records while the existing recorder is armed, lazily decodes matching entries once, and stores up to 256 compact evidence entries per retained report. Late observer delivery can enrich completed recovery windows. Normal gameplay with the recorder off is unchanged; no new RAF, timer, GPU synchronization or per-frame scene scan.

The mobile recorder's existing Copy output now includes `timeline.frameGaps`: deduplicated adjacent completed same-area scheduler frames with exact end-to-next-start gap, previous recorder-tail time, clipped browser long-task/LoAF envelopes, top reported script spans and names, render-phase and style-to-end intervals, producer activity and uncovered time. Interval unions avoid double counting overlapping sources. LoAF envelopes may include waiting; render/style intervals are not GPU measurements. Unsupported APIs and potentially truncated evidence are explicitly marked. The reported uncovered time may include short tasks, idle pacing, GC, GPU/OS work or missing browser attribution, and does not prove any of them.

Isolated production recorder fixtures passed for existing trigger attribution, lazy script reads, overlapping script and API intervals, pre-input evidence, late recovery delivery, recorder-only tail cost and repeated export. Syntax verified. Full CI, generated cache-bust checker and on-device validation remain pending. Capture the same forest route with lunge recording armed; use gap breakdowns to decide which actual runtime to optimize next rather than reducing visual quality or changing frame cadence on speculation.


#### SW-02 follow-up audit

Reopened the seven original lunge records: both browser APIs were supported, but the largest LoAFs principally named the scheduler and long tasks had unknown attribution; e.g. a 228.6 ms LoAF included a 40.9 ms style-to-end tail. Merely covering a gap with a LoAF envelope is not an explanation. Export now distinguishes union of reported task/script/producer/recorder intervals from broad LoAF coverage, retains bounded raw timestamped evidence (48 script spans per LoAF, omitted count), and reports named producer spans and RAF timestamp deltas. Commit-pinned URL SHA, renderer/backend, pixel ratio, full residency and profiler/GPU-sync flags accompany each report. Timestamp synchronous animal coat draw/readback/writeback, measured weaving/raster steps and copy bursts of at least 2 ms through the existing activity journal; never count cooperative/worker waits as CPU execution. Browser observer self-cost is separately named. No extra RAF or forced GPU readback. Existing fixture cases and new per-gap and copy-span cases passed in isolated V8 (9 MiB copy retained two checkpoints and exact bytes; synchronous spans 6 and 3 ms exclude 200 ms modeled waits). Full browser/CI validation is still required. Short uninstrumented callbacks, GC and GPU/OS/presentation delays remain indistinguishable where browser evidence is absent; use a controlled render A/B or native browser trace if the new capture still leaves a material residual.


### Stillwater SW-03A — combat bucket ownership and recurring camp placement

The unpaired trace's frame 2801 reported 105.1 ms scheduler wall time, 48.5 ms mesh/visual updates, 46.2 ms combat/reticle visuals and 46.0 ms Combat.update, during an ordinary Forehand Swing completion rather than a lunge. These are inclusive nested buckets. The core Combat.update advances staged actions and trails, but its existing Shattercasks and quick-condition adapters also advance Burden flight, crate pickups, witch bombs, ropes, key statues, emitters and a 140 ms simulation-time placement/prompt poll. The coarse label is not proof that hit detection or the weapon strike was the culprit. The existing strike callback profiler was gated on overlay-only isEnabled(), so the passive lunge recorder missed the breakdown. Use isTimingActive() (legacy fixture fallback isEnabled()), and existing opt-in profiler labels for staged progression, trail/collider lifetime, and Burden physics/world objects/presentation/placement. Do not sum inclusive child and parent rows. No changed combat cadence, weapon mechanics or visuals.

Each camp poll previously ran nearestOpen for every camp, even after its persistent charge ID was consumed or the existing charge was present. Skip those identities before searching, and skip the poll while that area's placement promise owns the operation. Keep dynamic camp discovery, retry unplaced charges, and revalidate placements after async model load. Counters campPlacementSearches/Skips are exposed through the existing Shattercasks debug snapshot. Deterministic production-planner fixture with three camps and 21 polls: 63 old candidate searches versus one new search (62 skipped), with later camp discovery and unconsumed removal still processed. This is a work-count reduction, not a device FPS benchmark. Production combat-core fixture verifies an actual staged strike appears in the passive timing recorder with the overlay disabled, and idle combat adds no timing rows. Syntax and targeted fixture execution passed in isolated V8; full Node CI, cache-bust checker and browser gameplay remain unverified. Inspect the next trace before claiming the 46 ms spike is resolved; especially check Burden world objects and actual strike callbacks.


### Stillwater SW-04A — auxiliary-pass pruning allocation reuse

The initial forest trace showed median ~943 draws and ~823k triangles, with the main scene and screen outline mask as the largest render buckets. Current pipeline already reuses main-pass matrices, batches props/forest geometry and prunes static auxiliary roots. Preserve those rendering contracts. AuxPassRootPrune was allocating a new traversal stack, layer-union result, cached record and child identity array for every revalidated root, and a fresh last-prune record per pass. Reuse the synchronous traversal scratch and per-root weakly held records/identity buffers, with failure invalidation; keep every descendant layer check, node budget, direct-child identity/count fail-open rule, and visibility restoration. No draw counts, outlines, depth ordering, culling distances or shader changes. Counters unionRecordsCreated/unionRecordsReused quantify actual work reduction. Production fixture: 2 roots over 21 revalidation frames, 2 records created, 40 reused, 84 nodes revalidated, same visible-root decisions including changed layers and replaced direct children. Original behavior fixtures passed in isolated V8. This reduces transient allocation, not a proven reduction in draw submissions or GPU time. Full CI, cache-bust checker and browser visual/FPS verification remain pending; larger submission savings need evidence from a native pass/owner capture rather than blindly disabling passes.


### Stillwater SW-05A — unoccupied snowfield NPC isolation

Full preload makes the Western Slope layout available even while the local player is in Southern Cloud Forest. Ordinary wildlife already filters its simulation roster by area and ordinary NPC schedules have shared dormant reconciliation, but Nohuknuk owns a special schedule override: once attached to his walker, his native update and custom roam/dig/relocate loop still execute against the resident Slope layout even when the player is elsewhere. This is a real route to unnecessary pathfinding, terrain validation and unobserved hunting/foraging work; the old recording's zero-ms named NPC labels alone do not establish the size of this cost. At the existing named walker adapter, suspend only confirmed Western Slope updates if neither the local player nor any registered guest occupies the zone. Preserve serialized location, activity, pose and timers; resume with the next normal dt (no catch-up spike). Other-area travel and explicit external movement ownership keep their native update; absent local-area information fails open. Existing guest-specific perception limitations are not redesigned. Expose inactiveTicksSkipped in the existing named NPC snapshot. Production fixture: 100 updates with a valid fully resident layout in another area cause zero native updates and zero walkability queries, with identical saved state. Guest entry, guest exit, local arrival, external movement ownership and other-area travel tested. Original named-NPC behavior fixtures also passed in isolated execution. Full Node CI, cache-bust checker and browser/device confirmation remain unverified. This is one special-controller fix, not a claim that every global roster scan or inactive scene effect has been removed.


### Stillwater SW-01D — visible animation dependency scheduling

The SW-04A forest trace (commit 2ff130ab3e591c27df70384d7be007e067b9488b, nine forest captures, different scene/time/enemy load from original trace) showed the same active Grehlr run2 composition aging from ~4.5 to ~22.9 s, 46 waiting cooperative continuations and no worker job completion during that interval. Browser/worker elapsed durations are not continuous CPU time. In code, priority 2 (owned movement frames) was treated as ordinary at shared yield, worker and weaving raster queues; a background turn also irrevocably selected its waiter before the browser ran it. Rank 2 now gets user-visible tasks and queue precedence over rank 0, with rank 3 still higher. One oldest lower-ranked fairness turn after four preferred grants, one browser turn per waiter, and unchanged 6/32 ms slice budgets. Select the real waiter when the posted turn completes, and promote an already posted background turn when an eligible higher rank arrives. Existing dynamic priority subscription cleanup is retained.

Propagate rank 2/3 through the actual active animal composition, serialized weaving raster, shared canvas owner and worker slot holder (prepare/reply copy); scope inheritance to that owner, not every background job. Fish, item and animal canvas callbacks now explicitly carry their granted source into their existing cooperative math and worker calls. Keep one worker, single canvas/raster owners, existing fallback buffers and original pixels; no quality reduction or new parallel canvas allocations. Initial appearance alone retains the high network-fetch hint. New hitch fields yieldRanks, waitingYieldRanks, canvasSlotPriority, canvasDependencyPromotions, workerSlotPhase, workerSlotPriority, workerDependencyPromotions and weavingRaster expose queue progress and owner attribution.

Executed isolated production-code fixtures for a 46-ordinary-waiter backlog (late rank 3 then rank 2 receive first two grants; all 46 ordinary requests also drain), six animation requests with an ordinary fairness turn after four, active animal/texture promotion and retry, weaving raster owner promotion/serialization/fairness, shared canvas owner donation and worker owner reply-copy donation/cleanup. Syntax and those targeted cases passed. An attempted complete scheduler test under a custom simulated timer harness stalled; the exact committed backlog and canvas tests subsequently passed in isolation. Full Node CI, real browser task timing, pixel parity across the full consumer suite, cache-bust checker and on-device FPS/art latency remain unverified. The 65–76 ms weaving base readbacks are separate synchronous operations: do not claim this priority change removes them. SW-01E should investigate worker-owned canvas readback and SW-02B unidentified callback attribution, followed by SW-06 consolidation against current main.


### Stillwater SW-01E — worker-owned base and shade readbacks

Large weaving base/shade snapshots can use createImageBitmap and the existing serialized pixel worker to read RGBA on an OffscreenCanvas. Preserve private synchronous source snapshots, exact output dimensions, local fallback and inherited rank. The worker returns its own RGBA buffer, avoiding a dummy input and full reply copy. Tiny assets, unsupported browsers and failed optional bitmap transports retain local getImageData; a readback-specific worker error does not disable normal pixel compute. The existing hitch export records transport counts, bytes, elapsed bitmap/reply times and fallback failure; the synchronous bitmap request is separately measured. Mask and motif readbacks and final upload remain unchanged. A local Chromium synthetic bitmap transport test covered 65,536 pixels spanning all alpha levels with zero RGBA differences; this does not establish full game asset parity or device speedup. Full repository CI and device performance still need validation.


### Stillwater SW-02B — bounded lunge callback attribution

Reuse the existing RAF, MutationObserver and interval wrappers during lunge recording without enabling the overlay or profiler. Add a one-shot timeout wrapper only while armed; preserve IDs, receiver, arguments, return/throw behavior and restore the original API on disarm. Exclude the inclusive main scheduler RAF. Capture synchronous spans of at least 2 ms, cap new stack walks at 12 per second, cache successful labels by weak callback identity and mark budget-limited closures. Keep 256 recent and per-report spans independent of the producer journal; report truncation. Export callback interval unions, named sources and residual time not covered by identified work (unknown long-task envelopes alone do not identify work). No new RAF or recurring timers, GPU synchronization, event listener or Promise monkeypatch. Early callbacks and timers scheduled outside capture are incompletely covered; synchronous durations are inclusive. Isolated production wrapper and interval-union fixture passed; full CI and actual browser/device overhead remain unverified. This is diagnostic work, not a demonstrated FPS improvement.


### Stillwater SW-06 — consolidation against current main

Reconciled the ten open Stillwater PRs (#2594, #2595, #2596, #2597, #2598, #2599, #2601, #2602, #2603, #2604) against main at 1ab45ff6a91583131bf9ba8d6df5ca0d4e7e8175. Compared both sides against the common ancestor 4bb43aeab4a9b62897ea2c4992544e6481096acb: 47 Stillwater files, 31 main-side files, 12 overlaps. All main-side changes in overlapping files are loader-version-only; preserve world-loot progression, fishing-minigame and fishing-events references while keeping the newer Stillwater shared worker chain. Preserve all 19 main-only file blobs, including tests. The #2604 regression run finished 1612/1614 with four slow checks skipped: the recolor cache fixture mixed host promises with VM Promise.resolve (introducing additional assimilation microtasks), and the browser fixture had two literal cache-version pins. Share the host Promise constructor with that fixture and construct the synthetic query suffix separately; retain all assertions and production code. Syntax checks passed; consolidated CI and real device performance are pending. Original stack retained; nothing pushed to main.


### Stillwater post-merge review — optional transport isolation and attribution precision

Reviewed the merged #2605 stack, including recolor admission, copy/yield queues, preload ordering, camp placement, auxiliary render-pruning, named NPC suspension, readback and recorder changes. All 11 completed #2605 workflows passed. Found that optional bitmap preparation could retain the sole worker slot indefinitely, a queued bitmap read could still dispatch after transport disablement, and synchronous bitmap transfer errors or malformed readback-only replies unnecessarily disabled ordinary pixel computation. Bound bitmap preparation to 10 seconds, close late bitmaps, release the slot before local fallback, recheck the transport after queue admission and isolate transport-specific failures. Actual worker execution timeout still terminates the stuck worker. Include readback slot wait in shared diagnostics and provide a page-local ?weavingReadback=local A/B override. Also separate browser script time with an identified source URL from unattributed script time; unknown spans remain measured but cannot reduce the named-work residual. No new gameplay polling or rendering; timeout exists only during optional readback preparation. Full device pixel parity, actual browser overhead and follow-up CI remain unverified.


#### SW-06 second audit

The first follow-up still had a fixed-background scheduler fallback on hosts exposing postTask without TaskController or scheduler.yield: that unpromotable task could hold the shared slice queue under continuous higher-priority work. Use a user-visible task only in that compatibility path; retain the normal 100 ms background promotion, rank arbitration and 6/32 ms budgets. Guard advisory shade diagnostics after a valid worker reply so a throwing hook cannot leave the promise unsettled after its timeout was cleared; ignore stale worker events and isolate cleanup exceptions. Export compatibility grants and diagnostic failure counts. Extended fixtures cover fixed-priority fairness and worker completion despite throwing diagnostics. Separate real Chromium 144 headless synthetic bitmap/OffscreenCanvas round-trip tested 65,536 pixels (262,144 RGBA bytes, all 256 alpha values) with zero differing bytes versus direct canvas readback. This confirms that synthetic case, not full garment/animal visual parity or device performance. No additional recurring tasks. Full follow-up CI remains pending.

### March performance follow-up — sheltered ecology and spectral replay

Input: ten lunge captures from 89d9e5a75b39b4b4ed66416eb3e1952f610b6dd3; 200 unique frames, all in Southern Cloud Forest, in-game hours 5.307–5.511, no active ordinary enemies reported. Frames 2254/2269 contained 50.2/58.5 ms inclusive bandit+wildlife spawn costs, not proof of individual producer. Found the territorial, Grehlr and Cloud Forest behavior wrappers continue after the base spawner returns for a Harlyao march. Stop the native wildlife scans/schedules during the suppressed regional interval, retain fruit maintenance, preserve cave/puzzle updates and camp retirement. Fruit selection previously sampled terrain height for every branch each 0.5s even while selected keys remained valid. Fast path checks selected keys only, reselects with original algorithm if no selected branch remains eligible; synthetic test reduces 500 height calls to 3 on a stable selection. Ghost replay uses native traverseVisible to prune hidden subtrees while retaining transforms, materials, frustum tests and depth rules; no draw-call reduction claimed. Add spawn-owner and darkness-piercing preparation/replay timings and capture-only Harlyao complexity snapshot. Existing tests extracted from actual production functions pass in isolated V8; full CI and device measurements pending. Extracted from #2607 onto current main, which already contains #2606.

### Bounded desktop sprite residency (extracted from #2607)

Keep desktop 8 GiB/unknown non-coarse cache estimates: 1024 MiB decoded sources (48 MiB reserved for the portrait cache), 768 MiB aggregate generated art, 96 MiB per-cache idle texture pairs and 128 MiB native recolor; low-memory budgets remain smaller. Shared decoded source LRU replaces indefinite duplicate source retention; generated startup textures become evictable warm entries, with live material bindings protected and in-flight reservations released on cancellation/deadline. Animation Author's bounded image-request shim remains intact; sequential mirror selection includes shared-cache lookup. Source and editor regression tests retained. These are cache-owned estimates, not process or VRAM limits. No claim of sustained FPS improvement.

Keep existing main loading policies, streamed default, saved-mode key, four modes, 60-second settle, 120-second terrain and 10-minute full boot safety deadlines. Adaptive mode, extended deadlines, and mandatory fallback confirmation remain experimental in #2607. Existing explicit full mode benefits from the cache ownership fixes.

### 10 Dec 2026 — Post-Stillwater weather, status effects, and cliff checks

The merges through #2616 added recurring character enumeration for Windblown tilt, capped gust writes, off-camera status emitters, and repeated triangle index queries during cliff checks. The tilt compositor now skips character enumeration when its area has no affected non-player actors. Storms still renew their direction and audio at the start of a gust, including at cap. In a 30-tick capped-gust fixture, writes drop from 30 to one. The existing status tick now releases NPC blood and exhaustion emitters outside a padded camera frustum and reacquires them on reentry. The fixture observes two off-camera emitters dropping to zero and both returning in view. Cliff footprint checks reuse the sampled cells. An empty footprint uses one lookup instead of five within a cell and three instead of five near two cell edges. The fixture compares the result with all five original probes across cell boundaries and at multiple radii. Reticle and target HUD paints also avoid redundant status-list scans. These are work counts from production-code fixtures. Device frame time has not been measured.

### Northern Cliffs tile-transition audit

Capture ead51706fec5885e37f26210d166d8117ff4c432, one empty-combat lunge near the northern entrance, 359 ms worst scheduler interval. PlayerTileEvents already samples the final tile once per WildernessChunks.update, not every intermediate crossed tile. Four direct consumers were found: fog dirty flag, transition prompt dirty flag, static Sense landmarks, exact Sense ore query. All listeners are synchronous invalidations, not eager world scans. Transition prompts and ore keep their exact tile semantics; chunks already key their neighborhood on chunk coordinates. Fog frontier and immediate persistence remain tile-accurate. Separate static scenery's identity check from tile motion using its one-second safety cadence plus immediate area/init changes. Use the existing guarded save-meta revision for known-locale checks, with live reads on unsupported hosts and copy only on discovery. Sense static providers now use a four-tile cell with conservative center-to-corner padding and unchanged precise 150-ms distance/visibility checks; membership TTL remains one second, and area, scene, range-buff and toggle invalidation remain intact. The larger cache can delay newly changed static membership within a cell until the existing TTL; no movement, collision, spawn, render pass or simulation cadence changed. Passive profiler labels separate dispatcher/listeners, fog scope/frontier/persistence/locale/scenery and Sense provider/query work. No timer, RAF or synchronous GPU read added. The 223 ms previously unattributed gap is not proven to be tile events; compare a new lunge capture before claiming a device speedup.


#### Post-merge correctness audit of #2629

The fifth subscriber in the real capture, `onTile`, is FestivalBlossomHunt (calendar, visible trees, petal context, start cue and exact pick prompt). It was not an invalidation-only subscriber; retain its immediate semantics because its measured cost was at most 0.1 ms in the supplied capture and festival interactions require timely claims/colliders. Revert the extra scenery throttle: the scenery owner already checks scene, layout, world/year and group attachment, and also registers physical collision. Preserve tile/idle checks so same-area scene replacements cannot be skipped on a tile crossing. Fog frontier still skips identical tiles; locale discovery retries on the existing idle cadence, including failed writes and same-tile layout changes. Discovery readers use the full guarded metadata revision (compass retains the existing narrow revision); writers merge only new records into a fresh canonical world and announce only a successful canonical update. No new timer or frame loop. This protects against stale cached records overwriting unrelated discovery data; localStorage remains nontransactional across concurrent tabs.
### 10 Dec 2026 — lunge spikes are major GC pauses (headless, Southern Cloud Forest)

Setup: main at be8e97f, 480x320, software GL (WebGPURenderer on its WebGL2 backend), resumed save, player moved 25 tiles into the forest, real `Combat.input.pressStart/End(1)` combo taps. Per-frame scheduler timing via `RuntimeFrameScheduler.registerTimingObserver`, CDP CPU profile aligned to frames by maximising `runFrame` sample overlap (a naive `performance.now()` alignment was ~270 ms off and made every slow frame look like `(program)`; measurement trap).

- Stationary lunges cost almost nothing extra in JS (frame median ~45 ms either way). Lunging *while moving* produced 172 ms and 379 ms frames; the profile shows 90 ms and 239 ms of `(garbage collector)` inside them, i.e. major GCs, not combat logic. A third run had a 149 ms GC in a lunge window. No GC over 20 ms appeared in idle or walking windows (small sample). Browser Long Task/LoAF attribution cannot name GC, which fits the "unattributed" Stillwater lunge gaps.
- Allocation (CDP sampling heap profiler incl. collected objects): ~2 MB per frame standing still, lunges +15–30%. Steady sources: world render passes ~40% (three's `getMaterialCacheKey` strings ~6%), `updateHostiles`/`findPath` ~13%, `ZonePropRenderBatches.suspendForRender` ~9% plus `refreshStagedGroups` ~5%, `PorakanekiCampPlacementPolicy.activeCampIdsForZone` building `debugSnapshot()` of every camp every frame ~6%, `refreshActionBar` ~4%.
- Lunge-only: the environmental reverb regenerated its impulse and re-ran the ConvolverNode FFT (setting `convolver.buffer` is synchronous) on the first sound per AudioContext after each area change (4 builds, 31.8 ms main thread on a desktop CPU), and continuous random grunt pitch made the pitch-preserving render cache miss on most swings.

Changed: reverb keeps one bus per (context, room shape), shares impulses across contexts (`impulseCache`), and prewarms the new room's bus for every known context in idle time on area change (`EnvironmentalReverb.debugSnapshot()` → `impulseBuilds/busBuilds/prewarmedBuses`); random voice pitch snaps to five steps (−span, −span/2, 0, +span/2, +span) like the skeleton shriek; camp runtimes expose `activeCampIds(zoneId)` and the clutter sync uses it; zone prop batches reuse their hidden-member list/restore closure and iterate batches without per-entry pairs. Measured after: camp-id garbage 19.5 MB → 0.1 MB per 3×10 s, reverb garbage in lunge windows 10 MB → 0 (both buses prewarmed), combat vocal render garbage 14 → 8 MB. Whole-frame totals are within run noise (±20%), so this is a work reduction, not a demonstrated FPS change.

Diagnostic: the hitch/lunge recorder rows now carry `majorGcBefore` (a promoted WeakRef canary; true when a full GC finished during the previous frame or the gap before this one) and `majorGcTotal`; `GameplayHitchRecorder.majorGcCount()`. `performance.memory` cannot be used for this: without a browser flag it stays frozen. Next: capture a device lunge with `?recordLunges=1` and check whether the slow frames sit next to `majorGcBefore: true`; if so, keep cutting the steady per-frame garbage above (three cache keys need a `scripts/three-vendor` patch, never a bundle edit).

Follow-up (same day): the material cache-key strings come mostly from frozen portraits. `png-plane-avatar.js` freezing swaps each frozen portrait's geometry, clears `isSkinnedMesh` and toggles `material.skinning` with a `needsUpdate` bump on the way in and out of every world pass (~22 bumps per frame in the forest, 4 per animal), so `RenderObjects.get` rebuilt `getMaterialCacheKey` for those objects every frame. Frozen on/off A/B on the same frozen save (3 pairs, 10 s CDP heap sampling): on 2.04/1.93/1.85 MB per frame, off 1.81/1.72/1.55 MB at the same frame rate; it saved only ~760 triangles. Frozen portraits are now off by default (`RenderOptimizationSettings` toggle and `PngPlaneAvatar.setFrozenEnabled(true)` still turn them on). `TilePathfinding` A* now uses numeric node keys instead of `"c,r"` strings (`scripts/test-tile-pathfinding.js` checks it against a Dijkstra oracle; 0 differences from the old implementation over 3000 random grids).

### 11 Dec 2026 — CPU→GPU offload pass: animal coat recolor, portrait silhouette, a once-a-second tint re-sync

Request: move as much CPU work to the GPU as possible. Base 0758147, headless (software GL), so everything below that is about *what the code does* was measured and everything about *how fast a real GPU is* was not. Design and decisions: [gpu-offload.md](gpu-offload.md).

Survey result. The game is main-thread submission bound (GTX 1060 reports: GPU 8–14 % busy), so most GPU-shaped candidates were not worth moving. What is genuinely per-pixel CPU work and had a clean GPU form: the animal coat shade fill (`getImageData` → worker `shade-fill` → two ~27 MB transfers → `putImageData`; the Stillwater logs show multi-second queues and 46 s of cumulative reply-copy time) and the portrait silhouette loop. Measured and left alone: the authored emitter (0.054 ms/frame, 40-particle cap), NPC portrait and weaving/item recolors (synchronous readback into CPU-read canvases; no real GPU here to prove a saving), `maskedRegionCanvas` (an extra 4 B/px mask canvas per sprite), tree instancing (net loss on device).

Changed:
- `js/gpu-color-fill.js` runs `ColorFill`'s shade fill as a fragment shader in its own WebGL2 context (hardware only; start-up parity check; 3-failure breaker; `?gpuRecolor=0` A/B). Integer maths mirrors `ColorFill` exactly (new `LUMA_WEIGHTS`, `LUMA_UNIT`, `AUTHORED_WHITE_MIN`, `sourceKeyParams` exported from `color-fill.js`, v10). `CreatureGeneticsRender.paintRecolor` tries it first and falls back to the unchanged pixel-worker path.
- `PNGPlaneAvatar.drawVariantCanvas` silhouette: per-pixel loop → `source-in` composite fill.
- `SeasonalVegetationTint`: see the last item below.

Parity (what is proven). Node: the shader's integer maths against `ColorFill.shadeFillPixels` over 4,608,000 pixel comparisons (authored references, auto reference, masks, empty-selection fallback, the 1/255 floor, an exhaustive rounding grid). Chromium WebGL2, six production sprites (gar-wolf idle/run2, dabinggi-hound, grehlr idle/run2 keyed, whole-sprite): opaque pixels byte-exact (309,513 opaque pixels on one of them), translucent edge pixels within one premultiplied level (the browser's un-premultiply rounding). Whole-animal `composeFrame` A/B against `?gpuRecolor=0`: grehlr bit-identical; gar-wolf and dabinggi differ in 1–34 of 825,000 pixels (≤ 0.004 %, max delta ≤ 5), all on translucent edges. The GPU run submitted 0 pixel-worker jobs for the animal layers versus 27 on the other path. In a booted game (`webgpu-webgl2` backend): `GpuColorFill.status()` 36 jobs, 0 failures, 0 fallbacks, 0 declined.

Speed (what is not proven). In SwiftShader the GPU path is about 1.5–2× *slower* per recolor than the CPU path (`baseMs`/`patternMs` in the `composeFrame` A/B), which is why software GL is refused in production (`failIfMajorPerformanceCaveat`). The saving on a real GPU is expected from the removed readback, worker transfer and write-back and from the unblocked pixel-worker queue; compare `animal recolor *` main-step timings and the worker queue with `?gpuRecolor=0` on a device.

Seasonal tint re-sync (found while profiling a forest, fixed on the CPU). `SeasonalVegetationTint`'s drift scan reported drift on every scan in Southern Cloud Forest right after entry (32 corrections in 32 scans over 35 s; Town: 0 in 79) and each correction re-ran `syncAll(true)`, which sets `needsUpdate` on every tracked material (4,568 here: 7–14 ms in this headless run, about 27 ms in an earlier busier capture, plus the version bump every material then pays at the next draw). Cause, from the new `diagnoseLastDrift()`: the offending leaf card (`leaves_shadewood.png`) shares one `Color` object with a `MeshBasicNodeMaterial` — the WebGPURenderer's conversion copies properties by reference; observed on its WebGL2 backend in the headless run — and both register as leaf cards. The base colour was recorded per *material*, so the original blended its authored `#308a28` with the tint (`#2f721e`) while the twin blended the original's already tinted copy (`#2f711e`); they overwrote each other on every sync and the scan always saw one of them a level off. Fix: the base is recorded per `Color` object, so materials sharing a colour agree; `dispose` no longer deletes it (the Color may be shared with a live material, and a dispose-then-reuse previously re-captured a tinted colour as the base). A correction that does not hold now backs the scan interval off (1 s → 32 s, `driftUnresolved` counts it) instead of repeating every second. After the fix, the same scenario shows 0 corrections in 32 scans with 36 leaf cards registered. `scripts/test-seasonal-leaf-shared-color.js` reproduces the old behaviour exactly (`#2f711e` vs `#2f721e`) and passes only with the fix. The drift sample (`status().watch.lastDriftSample`, `driftReasons`) stays so the next repeating correction names itself.

Not done, with the reason: x-ray replay replacement, render bundles and MRT consolidation are the structural levers that would move submission cost; each changes what is drawn or depends on three internals and needs a real GPU to validate (see gpu-offload.md).


### 11 Dec 2026 — local attack cadence and input latency audit
The prior local player melee clock was advanced by an audio callback using wall time while the weapon pose, lunge and ranged actions advanced by a 40 ms capped simulation delta. At 13 FPS a 40 ms delta represents only 52% of elapsed time; the visual gate could therefore outlast the staged attack. Move local melee eligibility and speed composition into Combat, with a common attack delta scoped by the existing game frame (bounded to 250 ms and scaled by existing hit-stop). Player melee stage, visual, lunge and ranged action use the same delta; a phase's monotonic start timestamp prevents charging it for time before its input arrived. Preserve world, hostile, projectile flight and non-combat tool simulation clocks. Use one speed calculation for shape/material, exhaustion/alchemy/Sluggish, trinkets and separately funded special effects; charged releases publish the new pose timeline to their stance consumer. Existing Pixel Probe combat vocalization diagnostics expose attack phase/gate timestamps, speed contributors, input transitions/queue waits and existing controller poll gaps. No new poll loop or timer: browser Gamepad sampling can still miss taps shorter than a frame; higher-frequency sampling and real hardware latency remain unmeasured. The separate single-buffer PR is already present in the base commit. This is a source-level timing fix, not a measured FPS improvement.

### 2026-12-19 — World simulation continuity audit
- Fixed a deterministic off-area herd combat cadence defect: one-, three- and four-second scheduler calls now process the same one-second combat rounds (regression compares the complete surviving Health vector and strike count). A scheduled pass still admits at most two path searches total; explicit calendar skips use at most ten additional bounded passes per real second, with pending debt exposed by the herd census and saved in the existing world ledger. Catch-up uses the current civil schedule rather than reconstructing every historical day, and is not replayed under an observing player. No new animation/frame loop.
- Navigation reads sparse authoritative wilderness edits only on a cache miss. Tree/rock work, due regrowth and den-footprint changes invalidate the corresponding layout. Resource-only regrowth rebuilds affected resident chunks rather than regenerating the whole mesa/apron; cached meshes are refreshed, and unbuilt zones stay data-only.
- Farm and town now advance at eight logical water ticks per represented hour regardless of camera location. Flood emergency uses the same median eligibility and hysteresis thresholds without constructing meshes or allocating/sorting depth samples. Measured Node headless synthetic storm: 40×40 farm and 60×50 town, 40 timed represented hours after 5 warmup hours. Original farm-only median 8.35 ms/hour, p95 13.02 ms/hour; corrected two-grid median 41.31 ms/hour, p95 46.05 ms/hour (approximately 5.2 ms per regular paired tick, not a frame-rate measurement). Correctness intentionally adds town CPU work; long clock skips can still aggregate that synchronous work. The two workloads are different and this is not a speedup claim.
- Predator candidate lists are built only when a certified stable frame roster is supplied; actual positions, health, species, fleeing state and original tie order are checked at each perception query. Sleeping bandits retain real area identity and are skipped explicitly in the native hostile roster. Neither change has been device-profiled.
- Tothal replacement only disposes unoccupied source-generation residents/terrain (including den occupancy, guest occupancy and old corpses); unrelated town/interior hostiles and companions remain. The retained old layout is used by shared herd combat. Forced same-cycle rerolls explicitly invalidate the herd ledger.
- Fishing cooldowns start for all authored wilderness areas at the same world-clock observation, existing patch coordinates/expiry persist logically across local travel, and re-entry reconstructs only the markers. Newly generated patches retain the authored nearby-water placement rule rather than doing global shoreline scans.
- Not addressed by this pass: fully scene-independent den/predator/forager/faction ecology, consumable grazing biomass, wild birth/aging and long-term regional consequences, globally precomputed resource/frenzy placement, exact historical replay through time skips or full low-memory/browser/GTX 1060 profiling. These require additional design and integration rather than increasing the per-frame workload or fabricating simulation outcomes.

### 2026-12-19 — Simulation detail follows observability
World-simulation design rule: maintain the illusion of a complicated, living world, not its every intermediate calculation. Persist the small set of state that affects visible outcomes, downstream systems or player choices. Use coarse logical progression for unoccupied areas, and instantiate/reconcile local details only when relevant; occupancy includes co-op guests. Avoid historical replay on entry and do not substitute expensive hidden work for believable results.

Town hydrology is the first application of this rule in the World Simulation audit. The farm retains its detailed simulation because crop water and player-made earthworks matter even while away. Unoccupied town instead advances representative pools classified by terrain, edge drainage and starting wetness, with weighted water level and shelter thresholds shared with the detailed model. Membership is built once at departure/first absent tick and reconciled once when needed (arrival, explicit grid/render access or clock reset); there is no full-grid backlog or mesh work in the absent water tick. Permanent waterways are excluded from the flood decision, and the existing hysteresis applies whether observed or not. The approximate model intentionally does not reproduce individual hidden neighbour-flow paths. The existing mobile water/flood diagnostics report the logical mode, pool count, pool updates and materializations.

Measured in Node with the same 40×40 farm, 60×50 initially uniform grassy town, strength-3 storm and 40 timed represented hours following 5 warmup hours: previous always-detailed farm+town median 43.80 ms/hour (p95 84.49); new absent-town median 12.13 (p95 13.07), about 72% less combined simulation time; new occupied-town median 41.48 (p95 58.51). The absent run used 6 representative pools, 2,160 pool updates over 360 ticks, zero detailed town solves and one initial summary. Reconciliation on arrival took 2.38 ms, with no extra clock ticks; flood emergency was active in both models, and their final weighted water levels were approximately 96% (coarse) and 91% (detailed). This is a synthetic CPU-only workload, not actual gameplay FPS or a claim of exact spatial parity.

### 2026-12-19 — World-simulation verification follow-up
- The full-asset CI run on the first coarse-water commit passed 1,697/1,699 but caught two masked sparse-checkout failures: shifted RAF ownership line anchors and the Western Slope axe fixture missing the new terrain invalidation callback. Both now pass with the actual vendor/texture assets fetched from the repository.
- Shared herd perception previously returned on every sub-quarter-second live frame without banking elapsed time; the whole observed herd decision loop could never run at normal FPS. Accumulate by area and retain the quarter-second cadence; pass night state to the same live owner. Synthetic Node exercise (6 groups/84 animals, 3,600 frames at 60 Hz after 600 warmup frames): previous group count 0, mean 0.00043 ms/frame (not doing the work); corrected group count 6, mean 0.00438 ms/frame, p99 0.0663 ms, maximum 0.381 ms. This is isolated CPU logic, not a game-frame or real-device measurement.
- Explicit herd skip debt now uses a separate catch-up cursor so extra passes do not starve regular region rotation. Cap accumulated skipped activity at 240 represented minutes per region, including ledger restore; excess historical activity is intentionally omitted. Per-pass A* budget remains two. No new per-frame timers.
- Stage replacement Tothal layouts, gates and research station declarations together until the region and its dens are unoccupied. A retained scene is ready for remote players, and a missing exterior can still be rebuilt from the retained authoritative layout. Unknown guests conservatively pin their region. Park town-scheduled civilian walkers before disposing old scene geometry; retained-zone bandit wake checks continue. Forced same-cycle regeneration clears the obsolete persisted herd ledger in the existing seed-save transaction.
- Clock restores reset the hydrology cursor without crediting elapsed time; fractional actual skips reach that cursor immediately. Frenzy deadlines rebase across restores within the same generation, and forcing/casting uses the current area's logical event before the next animation frame. No hidden exact town hydrology replay added, and no change to the earlier measured coarse water workload.

### 2026-12-19 — Regional ecology and faction follow-up
- Ordinary den and roaming-forager cohorts retain stable identities, latent adult counts, one age counter and a scalar regional food reserve; the native spawn factories materialize only the remaining adults on arrival. One shared census counts existing living actors (including cavern residents) so a latent count cannot duplicate them. A single authoritative daily edge advances hidden conditions; a failed/blocked placement retains the reserve. Observed regions, unknown guest locations, pending layouts and shelter/march conditions prevent invisible hunting or maturation. Existing special dens/nest owners, named combatants and quest encounters remain native.
- Established tribal hunting expeditions contribute pressure; intact bandit camps or rival parties reduce success. The model can account for at most one ordinary prey loss per unobserved region/morning and defer at most one existing expedition cohort after a contested day. No unseen exact battles, leader deaths, loot, bounty credit, or newly generated camps. Food availability can modestly reduce newly placed berry clusters (80–100% of native density); placed berries remain untouched. Fixed migratory herds add a three-qualifying-morning maternal brood age and one pending recruitment below initial herd size, retaining placement/visual ownership in the existing native factory. Daily save commits clock and ecology/age together; generation changes discard obsolete cohorts.
- Synthetic isolated Node planner: 4 regions × 32 cohorts, 5,001 mornings: median 0.120 ms/morning, mean 0.148 ms, p95 0.172 ms; serialized snapshot 10,957 bytes. Excludes the shared native roster scan and rendering; not actual device FPS. No new RAF or hidden scene builds. The existing Wildlife dev panel exposes region food, live/latent/young counts, hunt losses and the scheduled expedition deferral.

### 2026-12-19 — Combat audit first implementation
- Unify accepted contact and 3D melee probes for player techniques, including
  compound rider/mount checks; rejected damage no longer receives secondary
  mastery, enchantment or ammunition effects. Projectile sweeps stop at their
  actual 3D range and evaluate falloff at the contact, not the end of the frame.
- Passive fractional recovery carries sub-tenth increments across frames and
  resets with life history. Tests exercise identical elapsed time from 10 to
  144 Hz. Target-specific NPC search memories are invalidated on area/target
  changes; observed duel staging accounts for co-op guests. Blocked attack-slot
  retries and stationary separation reuse a 125ms lease, with immediate slot
  release wake-up and rear-slot specialist priority retained.
- Decorative lunge stamps now use a single instanced draw per scene, with growth
  and fade driven by a GPU clock. An isolated actual-vendor Three.js test emits
  24 stamps in one scene and one in another, verifies 24 instances in one mesh,
  observes zero instance attribute rewrites on the subsequent stationary update,
  and checks expiry, pooling and both material paths. Projectile lane batching
  cuts the mesh count per trail from one per lane to one; no GPU readbacks or
  changes to authoritative collision. Exact-shape resource ring buffers are
  ref-counted and shared. Pixel Probe reports the new diagnostic counters.
- These are verified operation counts and invariants, not measured gameplay
  FPS; the local Chromium executable was unavailable for live pixel checks.
  Larger-scale crowd broad phase, GPU trail extrusion, and the remaining
  presentation workloads require separate measured follow-up before claiming
  the full audit is complete.

### 2026-12-19 — Combat audit continuation: sparse projectile broad phase, GPU ribbons, crowd rotation
- In a synchronous update with more than 32 hostile actors and at least four non-staged flying shots, use a lazy three-tile grid of exact world-space actor hitbox bounds (rider/body union for admission only). Return candidates in the original roster order, retaining oversized/invalid bounds as conservative overflow and using the linear query for very wide sweeps. Exact per-component/terrain/cover collision still decides the hit. The index is discarded for the remainder of the update after any impact, retirement, fire callback or known roster mutation, including a same-count actor replacement after an impact. Single-flight and smaller encounters remain on the native direct path; no new RAF or cross-frame actor ownership.
- Deterministic isolated Node stress fixture: 703 spread-out actors with compound bodies, equal-contact ties, negative coordinates, wide and zero-length sweeps; 1,504 sweeps match the original ordered nearest-contact result exactly. Across two runs, candidate checks were 8,352 vs 1,922,112 (99.56% fewer) in this deliberately sparse layout. The timed CPU-only comparison was 20.16 ms indexed (includes one index build) vs 671.30 ms linear for 1,504 sweeps. A second benchmark rebuilt the grid for each of 80 simulated frames per shot count: 4 shots, 1.652 ms direct vs 1.044 ms indexed; 8 shots, 3.504 vs 0.963 ms; 16 shots, 7.956 vs 1.109 ms. These are isolated, synthetic collision workloads, not whole-game frame speed or a promise for dense, contact-heavy fights; impact invalidation intentionally sacrifices reuse for correctness.
- Move the existing 14-point projectile comet extrusion into a dedicated renderer. Static vertex attributes describe sample order, color lane and edge; TSL and GLSL derive the tangent, cross-section, lane offset, tip/tail taper and color intensity from a circular position uniform buffer. Once acquired, each moving step writes one center sample rather than per-sample per-lane positions/colors; before the first visible segment or a nearly stationary step no extra geometry upload occurs. Retain the original muzzle sample, lane spacing, additive opacity, render order and 16-entry detached pool. Actual-vendor Node tests verify wraparound, immutable vertex attributes, tint and reuse; extend the existing CI readback test to compare all three color lanes with the previous CPU extrusion for a bent history after wraparound. Native WebGPU and real-device performance remain separate checks.
- Four directional melee slots now transfer directly to an eligible queued fighter after the current holder finishes its sequence and retreats. Do not transfer an active action, continuing combo or held charge. Waiting order is stable within the preferred role, rear specialists retain their distinct priority, and invalid/dead/other-target reservations are pruned. This makes large gangs rotate without increasing the one-committed-attack limit; no exact offscreen fights or extra pathfinding.
- Resource HUDs skip scene-node allocation for healthy, unselected actors and retire existing nodes at homeostasis; selection still exposes the red halo. Cached per-resource affliction definitions eliminate repeated catalog filter/sort allocations, and signatures read the authoritative immutable afflictions. Two rim strokes are one draw; all radial seams are a separate single draw, keeping the original translucent stroke order, exact angles and ground-projection bindings. Pixel Probe reports avoided draws, idle HUD skips, projectile candidate counts, handoffs and GPU ribbon sample writes. Dynamic colored resource-arc tessellation and portrait afterimage skinning remain CPU-owned pending a measured visual-parity migration.

### 2026-12-19 — Combat audit continuation: parametric HUDs and frozen GPU portrait poses
- ResourceRings retains one resource group and stable draw batches instead of replacing its mesh tree on every whole-point recovery signature. A fixed indexed strip and a four-float angular/radial range plus elevation per instance generate the exact original tessellation in TSL and GLSL. The CPU still resolves affliction precedence, risk, capacity, exhaustion, angle intervals and draw ordering. Preserve the authored segment counts, reverse footing sweep, glow blend, radial seam widths, dash elevation and surface projection; target indicator remains independently shared. Batch only consecutive same-style intervals at each render priority, never reorder different translucent styles. Reuse bounded style materials for legacy GLSL, and retain TSL material/attribute bindings within the resource batch. Mark only changed instance streams dirty; the fallback uses the old exact CPU geometry for unsupported isolated runtimes.
- Actual shipped Three vendors: compare every triangle of the GPU range plan versus CPU tessellation, multiple afflictions, exhaustion, health risk, changing radius/target, repeated recovery and disposal. Stable recovery performed zero new GPU batch creations or position attribute writes. Isolated 40-HUD/40-frame recovery benchmark in this container: 11.671 to 6.360 ms legacy, 7.631 to 5.798 ms TSL CPU-side mesh preparation (not renderer/FPS; sample-to-sample timings vary). Pixel Probe exposes created/reused draws, parameter writes and avoided CPU tessellation vertices.
- Blink/ordinary dodge/lunge afterimages now use the ordinary Three SkinnedMesh GPU skinning path on their independently frozen local-space bone palettes. Compose inverse bind * bone world * bone inverse * bind into ghost bones once per snapshot; identity ghost bind matrices prevent the translated ghost transform from re-skinning it. The detached skeleton never follows the live actor, and the renderer does not recompute or re-upload its unchanged bone palette on subsequent frames. Decimated bind-pose position, UV, normal, skin weights/indices and optional breathing field copy only on creation or actual source attribute revision. Keep unsupported CPU rigs on the previous bake path, opt-in preference, both faces, opacity, sampling, per-root/global caps, and idle/disposal lifecycle. Canonical torso wrap/shrinkwrap shader values and GPU breathing amount are captured through their existing owners, not alternative deformation formulas.
- Both actual vendors: every posed corner of a 3,024-vertex, two-sided decimated ghost matches the old CPU skin calculation, including mixed weights, source parent transform, source motion independence and pooled renewal. Fixture snapshots update two bone matrices rather than 3,024 skinned positions; real rigs vary in bone count. Frozen PNG TextureSource is independently owned (modern Texture.clone shares Source); skip pool texture redraw when image identity and version are unchanged. This avoids mutating the live expression and unnecessary unchanged canvas copies. New pixel tests extend the existing Chromium combat shader check to compare GPU resource rings and frozen skinned ghosts against CPU references. Native WebGPU on a physical GPU and gameplay frame timings remain unverified locally; afterimage raster work moves to GPU but changed portrait pixels still need a frozen copy/upload.

### 2026-12-20 — Cross-system audit regression corrections
- Real enemy target acquisition with 30 observers, four occluded targets and 60 frames: 7,200 LOS probes before (alternating candidates evicted the single-target lease), 1,200 after (83.3% avoided); 1-target crowd budget and cross-map invalidation still pass. The leases are weakly keyed by observer and target, use simulation time, and never defer range/cone rejection. These are query counts rather than a device FPS measurement.
- Town-water checkpoint projects existing representative pools at the existing clock save boundary rather than materializing the town or replaying weather. A 60×50 severe-storm fixture serialized 9,296 bytes; 200 warmed snapshots measured median 1.49 ms and p95 3.58 ms in isolated Node, with zero materializations per save. Maximum depth quantization error is one part in 4,095 of MAX_WATER; the broad water level and flood hysteresis flag are retained directly. Match the authored terrain signature and restore once when a deferred map becomes available. Checkpoints are not an every-frame or every-water-tick operation.
- The dormant boundary now considers registered guest areas and reconciles once on a guest transfer, while close guest-observed residents run their native social planner. Unknown guest locations conservatively disable parking. In the real-registry four-resident fixture, 120 calls at an unchanged game minute issue no additional dormant schedule decisions. Unobserved flood shelter assignments use the existing door graph and do not request interior scenes or reserve real chairs; observed emergency routines retain native behavior. Adult relationship history advances only on completed observed encounters and belongs to the same world snapshot as the clock/member state; no megabyte metadata write per encounter.
- Production/compound barn relocation compensates rejected layout/member/attachment writes and restores collision/cleared terrain. Compendium references retain semantic source identity through a rerender, and special ammunition exposes its selected description outside the native tooltip. Regression tests exercise the actual domain owners. Browser GPU frame timing on physical GTX 1060 hardware remains unmeasured.

### 2026-12-20 — pre-/post-audit frame pacing and weapon swing traces

Three Chrome CPU performance recordings on the player's machine, with the game
callback identified by `runFrame` (not the display compositor's frame count).
The last recording is explicitly a historical build from the December 16
hatchet/grip merge #2823 (`f608e7f6d1fdff15414a66865898d6a35712b12f`),
115 commits behind the post-combat-audit merge
`e41ff7ee16d128c19dd94843ef91f81d1066640c`. These were not controlled identical
scenes, weapon actions or inventory interactions; no causal audit attribution
or measured improvement from this patch follows just from these numbers.

| Capture | Build | Callbacks | Callback interval p50 / p95 | Callback wall p50 / p95 | Render inclusive sample mean |
| --- | --- | ---: | ---: | ---: | ---: |
| 080927 | post-audits | 87 | 70.54 / 106.52 ms | 56.37 / 74.70 ms | 35.52 ms |
| 081224 | post-audits, combat + Pack | 73 | 90.27 / 172.91 ms | 66.99 / 106.92 ms | 40.04 ms |
| 082749 | pre-audits | 107 | 77.34 / 111.79 ms | 57.39 / 78.77 ms | 32.75 ms |

* The combat trace has nine sampled swing grip transitions; median inclusive
  12.83 ms, peak 24.18 ms, dominated by a synchronous global hand solve.
  The pre-audit capture has five such transitions (14.59 ms median, 17.93 ms
  peak), so the cause predates the recent audits. Unchanged modes no longer
  notify/solve; actual gameplay changes use the existing scheduler's pose
  checkpoint, including its usual late-rig sentinel, while standalone tools
  retain immediate updates.
* Two terrain UV bakes took about 45–47 ms each on the combat trace; the existing
  staged entry point fell through to the manual synchronous solver. Extend CPU
  staging admission to ordinary mapped surfaces, including pending textures
  with the same input/source revision checks, and pace wall loops. GPU upload
  admission stays restricted to the previous ready grass case. Unsupported
  owners, small/unstable/forced cases still have intentional fallback paths;
  count initial fallbacks too.
* Portrait alpha checks reached 21.8 ms. Reuse a positive exact-envelope proof
  only for detached immutable cached expressions and an unchanged versioned
  rear texture. Keep full checks on changed dimensions/cosmetics/untrusted
  sources. Do not redraw the unchanged back for front-only cached expressions.
* Pack open had a separate 2.876 s callback interval with synchronous PNG
  encoding and UI layout work. Share asynchronous PNG data-URL encoding per
  immutable icon canvas, retry failures, and retain existing stale-request
  guard; group controller stepper layout reads before writes and avoid redundant
  navigation visibility checks. Inventory layout auditing is a Dev Mode action.
* Prop collection reached 10.88 ms in combat and 11.52 ms in the older trace.
  Pace owner and member discovery by 128-node checkpoints, 1.5 ms target /
  16 blocks maximum per invocation, leaving current valid batches and original
  mesh rendering intact until complete. Scene changes, disable and eviction
  cancel provisional discovery. Final membership validation/publication remains
  synchronous; time targets are cooperative, not hard deadlines.
* The audited off-area herd path spent time repeatedly validating indexes; reuse
  the exact resolved indexes with no change to its navigation/cadence rules.
  Sampled combat ring HUD and other new GPU combat JS work were small in these
  captures. GPU/native queue cost cannot be inferred from JS CPU samples alone.
* Remaining scene render submission is a substantial cost, including peak
  105.72 ms in the post-audit combat capture. No claims that all renderer stalls
  or persistence spikes are eliminated. A same-scene before/after on the user's
  hardware, including an older known-smooth commit and repeated swings, is
  required to identify any further audit-specific regression. The Pixel Probe
  now exposes grip skip/defer counts, icon encoding stats and prop discovery
  slices/peak/cancellations; portrait mesh snapshot includes reused proofs.

### 2026-12-20 — Historical smooth-build comparison and second targeted pass

Benjam reported the #2831 build (4b26907b4b05aa626776fa9f73f6e155b49f7f60) felt
substantially smoother, possibly smoother than the originally smooth build.
No follow-up trace has been captured yet. Preserve that exact commit as the
control, rather than changing the already-playtested branch.

* December 14 PR #2786 (f75989dae553fd494c934b846602114f74250591)
  had 159 pre-menu world callbacks, median 47.58 ms / p95 67.79 ms; 15 swing
  callbacks median 56.96 ms, inclusive grip median 6.88 ms (max 8.79).
  December 17 #2823, December 19 #2825 and December 20 #2829 captures had
  grip medians of 14.59, 13.54, 12.43 and 12.83 ms respectively (different
  capture sizes, scenes and background activity). Inclusive
  shoulderAimUseIdlePose rose from 4.02 to roughly 9.28–11.61 ms per swing.
  PR #2804 introduced live skin-following shoulders: preserve this visual
  requirement, but remove duplicate shared ancestor updates in one pixel
  sample and reuse the already-computed body-local shoulder coordinate.
  Never cache bone transforms across poses/draws. Custom matrix methods
  retain the recursive refresh path. The native Three.js fixture compares
  current skin positions with the original per-bone walk across animated,
  mirrored, reparented, manually matrix-authored and detached skins.
* Prior traces included a passive stable XP timer with ~84 ms synchronous
  character metadata persistence. Stage passive XP in the canonical shared
  character queue instead of a separate 30-second write timer. Direct
  stable operations remain immediate; failed writes retain their pending
  receipts. Portable captures include unflushed XP; character IDs retain
  separate receipts. Standalone hosts retain the legacy trailing timer.
* Pack inventory blueprint checks repeatedly parsed the entire metadata
  (approximately 18 ms of sampled CraftingMasterySystem.hasUnlock work in
  083545). Reuse WorldMetaStore's revision-aware field reader, retaining
  migration, world isolation, and read-error diagnostics. Tests show 200
  repeated queries at a stable revision require zero new storage reads.
* Controller reconciliation had ~225–232 ms initial stalls in earlier
  traces. Reject explicit hidden ancestors before CSS/geometry queries.
  Do not change focus eligibility or the CSS-based visibility fallback.
* Remaining synchronous first-time wilderness discoveries, loot/member
  commits, folder integrity serialization and GC are not addressed by
  this pass. There is no claim of a measured post-#2831 frame-time reduction
  until a same-scene trace of the new build is available.

### 2026-12-20 — Deferred save spikes (post-#2833)

Oobmir's `Trace-20261220T142408.json.gz` on #2833 was substantially smoother
during attacks (inclusive grip median 0.57 ms; prior comparison 12.42 ms).
The 133 ordinary world callbacks had median 46.57 ms / p95 65.12 ms.
Two separate main-thread save tasks remained:

* 71 ms automatic folder snapshot capture (43.4 ms self in captureSnapshot,
  15.5 ms JSON parse and ~8 ms gameplay serializers).
* 67.3 ms deferred loot/member save (23.9 ms self in saveMemberWorldData,
  27.9 ms self in commitWithPending, plus storage/guard overhead).
* Subsequent ruin/discovered-locale readers parsed the full save again
  (15.3 ms and 19.4 ms sampled). Seed those exact small JSON fields at the
  revision of the committed browser write; invalidate on any later revision.

The supplied checkpoint contains 4,081,350 characters of canonical metadata,
including a 2,447,310-character active world and 803,039-character active
character. On this development host (Node, 25 measured iterations after five
warmups, synthetic one-field modification of the supplied data), median full
parse / stringify was 14.31 / 17.65 ms. Serializing only the active world
took 10.81 ms; the active world plus character 15.63 ms; posting immutable
baseline and scoped record strings to a worker 1.47 ms (p95 4.77 ms).
Full active-world clone took 21.23 ms; split stringify and detach-parse
were 10.81 and 11.76 ms, respectively. Worker output was byte-identical to
full native JSON serialization on all 30 iterations. These timings are
not browser frame-time measurements.

Deferred loot commits now parse, yield, freeze exact record JSON, merge on
the existing autosave worker, then compare the original browser bytes and
owner again before the canonical write. Newer progression/loot generations
are not acknowledged by an older capture. Quota failures retain pending
state. Manual/quit/transaction paths remain synchronous. Automatic folder
capture freezes the affected records/layout together and yields between
detachment parses; conflicting baselines retry once before the original
synchronous path. Unscoped mutation callbacks keep their original full-save
semantics. Save diagnostics expose worker merges, conflicts and stage timing.

Remaining indivisible work includes large active-record serialization,
browser storage/locale guard writes, primary-folder mirror serialization and
recovery history. A same-character/same-scene browser trace is required to
measure the actual hitch reduction, not extrapolate Node timings.

### 2026-12-20 — Consolidation review of #2830, #2831, #2833, #2834

Rechecked the combined save/optimization sequence against the exact published
parent trees before opening a single PR against main. A raw-byte equality
check alone cannot detect an intervening browser write followed by restoration
of identical bytes. Deferred member workers now compare the guarded storage
revision and the character save owner's own write generation as well as the
exact bytes. Folder capture and mirror guards carry a transient revision,
including the startup/fallback browser snapshot. No change to on-disk format.
Unscoped pending mutations fall back before a speculative capture; duplicate
worker replacements are rejected. Explicit wilderness map reads retain the
live raw-string freshness check, while gameplay/compass queries still reuse
the guarded post-save seed.

Retry handling must treat the separately persisted farm layout and member
metadata as independent dirty receipts. A failed layout write with a successful
member write now schedules a layout-only retry; it cannot rewrite the member
again or fabricate another loot generation. Tests drive the actual quiet timer
and retry as well as same-byte ABA conflicts before and after the worker,
unguarded same-byte canonical commits, and a same-byte write during the
folder mirror wait. The combined cache-bust check was rerun against the actual
main ancestor rather than just the previous performance PR.

Residual risks: browser storage still has no cross-tab atomic compare-and-swap;
the guard detects observed revisions and exact changed bytes, not an
unobservable cross-process race inside the final synchronous setItem.
Large JSON record serialization, synchronous storage and folder/recovery
publication remain measurable operations. Runtime trace comparison on Benjam's
hardware remains necessary.

The consolidation branch was integrated with main at f473f586 (PR #2832's
animation-author and authored shoulder/pet work). All 14 conflict hunks were
cache references; both functional changes to procedural-hand-shoulder-aim
auto-merged: opposite/mirrored authored anchors when the portrait is flipped,
and reuse of the body-local coordinate already computed by the live-skin
sampler. Existing definitions and author assets from main were retained.
The cache reference check was run against this new main parent.

### 2026-12-20 — Second combined-branch verification

All 13 GitHub Actions workflows at f6024936 succeeded, including the
regression workflow's real Three.js, WebGL, browser and render-budget checks.
A further save migration review found a legacy-only NPC familiarity receipt
could be deleted by a normal folder mirror before that world had ever been
opened. Portable browser capture now folds those bounded ledgers into each
world without mutating storage, and the exact legacy bytes participate in
the normal asynchronous mirror guard. Startup folder saves use the same
capture adapter. Native legacy data is retained if migration merely stages
metadata under quota pressure; the durable folder publication can consume
the receipt. Canonical saved histories take priority over stale legacy ones;
full checkpoint restores remain authoritative. This is save-boundary work
and adds no per-frame checks.

### 2 Jan 2027 — Weapon-swap save and resource-arc shader rebuilds

Device report (GTX 10-series, WebGPU, Southern Cloud Forest fight, 11.9 FPS): Y presses took 73–82 ms and resource arcs
caused 64 of 81 node builds (81 ms over 20 s, up to 24 builds in one frame).

- Swapping melee/ranged rewrote the whole save blob inside the press. `setActiveTool` now queues it
  (`saveEquipmentSlots(true)` → `CharacterMetaSave.schedule`); equipping gear still saves immediately. The write moves
  to the shared quiet-time save.
- That quiet-time save now uses the worker path loot saves already had (`flushInBackground`; the two take turns).
  Exit, hide, conflicts and worker failure still use the synchronous `flush()`. Running game, save padded to 3.5M
  characters, headless: one 49–59 ms block became parse 21–31 ms, capture 2 ms, write 15–17 ms in separate tasks. The
  parse and `localStorage` write cannot leave the main thread while `localStorage` is the canonical store.
- Each WebGPU arc batch had its own `instancedBufferAttribute` node graph. three.js keys built shaders by node id, so
  every new arc rebuilt the same shader. All styles now share one graph that reads attributes by name. Isolated page,
  6 HUDs × 40 changing frames, software GPU: 827 → 7 node builds, render submission about 1950 → 700 ms,
  pixel-identical on both WebGPURenderer backends. Arc meshes are still created at the same rate (730).
- `lunge-trail-renderer.js` and `movement-streak-renderer.js` still use `instancedBufferAttribute`; check for the same
  pattern if they show up in node builds.
- Steady frame rate is unaffected: the report's main cost is ~35 ms/frame of render submission.

### 2 Jan 2027 — Roadside hedges, ore-rock rims and fort banners

Same device report: ~547 draws and ~35 ms/frame of CPU render submission. A Southern Cloud Forest draw census grouped by
owner found three static groups no batcher covered.

- Koma roadside hedges are not in the zone cullables, so the tree instancer never saw them (2 meshes each, one drawn
  again in the outline mask). `ZonePropRenderBatches` now owns them (`hedge`).
- Ore-rock grass rims: 83 draws in one view, 83 material clones with identical state and one shared texture. They now
  merge by material state, and the batch stamps the rims' seam-ID colour.
- Fort banner cloth had `frustumCulled = false`, so all 24 cloths of the nearby forts drew wherever the camera looked.
  They now carry a bounding sphere about the rod that holds the cloth at every swing angle. Rods and brackets are batched.

Headless WebGPU, one frozen frame per spot, all passes; "before" is the same scene with only these three turned off:

| spot | before | after | differing pixels | control (props hidden) |
|---|---|---|---|---|
| camp (104, 80) | 496 | 475 | 0 | 3,463 |
| outside a fort (125, 67) | 542 | 498 | 0 | 7,813 |

With batching fully off against on, a hedge road (101, 30) differed by 10 pixels of 73,080 (at most 3/255) and a fort
with 63 rims on camera by 0. The saving depends on the view. **No frame time on a device yet.**

Measurement traps: stubbing `queue.submit` to settle batches faster loses real uploads and blanks the canvas; the game
loop outruns a software GPU and blocks the page, so make `requestAnimationFrame` wait for `onSubmittedWorkDone`.

Still open: partly faded trees were the largest group left (17-74 draws by view; see the next entry). Broken-pillar landmarks
draw each part and its engraving separately (~54 draws beside them; see the entry after next).

### 2 Jan 2027 — Partly faded wilderness trees

`js/wilderness-tree-instancer.js` now batches fading trees too. Each part is an instance with its own opacity (the alpha
of `BatchedMesh.setColorAt`), sorted back to front; a batch covers one 6-tile slice of view depth and is placed mid-slice
among the other transparent objects. Order can differ from separate draws only inside a slice. three.js builds a shader
per `BatchedMesh` (its cache key holds the matrices texture), so a slice coming into use takes over an idle slice's mesh.

Frozen-frame comparison, software GPU, 360×203, spot (60,40): 293 → 219 main-pass draws (88 faded parts in 14 batches).
2,572 of 73,080 pixels differ, 28 of them by more than 8/255, maximum 20; repeat of the old frame 0; faded trees hidden
12,373. The scope costs about 0.2 ms more per frame there. 1,800 frames of wide camera sweeps built 12 meshes and reused
30. No device timing yet. Switch: Settings "Batch fading trees too" / `WildernessTreeInstancer.setFadingEnabled(false)`.

Rejected: also batching the colour of partly *inked* trees and leaving only the outline to the source mesh. Main-pass
draws at a camp fell from 571 to 503, but the near trunk showed dashed streaks up to 60/255, which went away when those
trees drew themselves whole again. Likely cause: the two vertex paths round differently and their depths fight. The faded
trees in the dense view carried no outline, so little is lost.

### 2 Jan 2027 — Broken pillars and their engravings

Plain broken-pillar parts already merged; the ~54 draws seen beside them were engraved parts, which the prop batcher
refused because each carries its engraving as a child, plus the engravings, one atlas texture each. Now:

- `zone-prop-render-batches.js` batches an engraved part and clears its layers instead of its `visible`, so the engraving
  child keeps drawing. Parts of one placement use the placement's own cell, so a cell border no longer splits them.
- `engraving-render-batches.js` (scope order 620) draws one pillar's engravings as one mesh with a packed atlas.

A fully batched pillar with n engraved stones goes from 2n main-pass draws (n = 4-5) to 2, and its stones also leave the other
passes that draw them one by one. Frozen frames, software GPU, 360x203, camera aimed at two pillars, *all* prop batches off
-> on: 428 -> 309 and 183 -> 152 main-pass draws; 758 and 419 of 73,080 pixels differ, 19 and 14 of them by more than
8/255 (max 86, 34). Merging the engravings added no difference to those counts. Engravings hidden: 2,158 and 2,921 pixels. No device timing.

Caught on the way: unbatched stones are transparent and depth-sorted, so one engraving mesh drew before some of them and was
painted over (6,451 pixels). The merged mesh is used only while the prop batcher draws every stone of that pillar.

### 2 Jan 2027 — Western Slope: snow sheets, and three merges that did not pay

Settled main pass near 100,90: 435 draws. The largest same-material family was the 16-tile snow sheets (47 draws, one
material). Wilderness snow is now cut into 32-tile sheets (`environment-surface-micro-plateau.js`,
`WILDERNESS_SNOW_CHUNK_TILES`). Sheets in the camera frustum, summed over four fixed headings: 219 -> 79 and 211 -> 75 at
two spots (about 35 fewer draws per view) for ~25% more snow triangles. Same triangles and UVs, so nothing looks different.
Slush keeps 16 tiles (distance limit, wet footprints) and so does farm snow (trench edits rebuild a sheet). One wilderness edit
that changes cover rebuilds in 3-20 ms headless. No device timing.

Measured and not kept:

- Path ground cells of 48 tiles: 90 -> 39 draws over four views but 54% more triangles; 36 tiles: 58 draws, 37% more.
- Prop batch cells of 16 tiles (8 now), with 48 for berry bushes: about 5 fewer draws per view, a third more prop triangles.
- Log benches and stump chairs (4-5 draws each, shared materials) carry a different seam-ID colour per part; merging them as
  they are would remove the lines between parts.

Ridge rocks are left alone: `distant-scenery-view-cull.js` hides them one by one. Nelks and bandits near that spot drew 76 of
the card draws in two passes, half of them facing away; that is the existing, off-by-default `portrait-backface-skip`.

## 2 Jan 2027 — Southern Cloud Forest, standing still

Report: 18.4 FPS, 54 ms frame interval, 43 ms scheduler frame, `render: main scene` 13 ms.

- The camera boom cast the same wall ray every frame. `js/camera-ray-cache.js` now reuses it for up to 200 ms (83% reused in a
  headless run). The report's `camera pose and collision` was 0.95 ms, so the gain on that device is under 1 ms.
- Wilderness cull distance is not a lever here: 112 → 40 tiles removed 8 of 325 main-pass draws at the measured spot (headless).
- `wilderness-distance-cull` (3.2 ms in the report) is inflated by the capture itself: its settled-entry shortcut is off while profiling.
- ~100 ms timer callbacks from `npc-farm-plots.js` (every ~5 s) and `controller-ui-nav.js` were not reproduced; both now record
  `npc farm plots: …` / `controller UI: reconcile panels` so the next report names the step.
- Weaving pixel jobs were still running (27 waiting), which takes frame time in this window.

## 2 Jan 2027 — generated animal art at 512 px

- Animals were recoloured, assembled and pattern-painted at native size (up to 1617×1000), then shrunk for display.
  Assembly and painting now run at a 512 px long edge; recolouring stays native because shrinking the source art moves the
  auto-detected shade peak (up to 0.5 luminance on some layers), which changes tints.
- Side by side at 600 px on screen: no visible difference from 600 upward, very slight softening at 512, visible at 448.
- Headless (GPU fill off), repaint of a painted animal, median ms: moot 163→57, voorg-ass 118→51, gar-wolf 148→122, nelk 62→52.
  Unpainted animals are dominated by recolouring and barely change.

## 2 Jan 2027 — why a new bandit restarts weaving

- Patterned ranks roll a random frame size and rotation, so each one misses the composite cache. Headless, GPU fill off:
  identical rebuild 17 ms; same outfit with only the rotation changed 377 ms, about 250 ms of it dye recolouring.
- A shared pattern library alone would therefore save little. Repeats only become near-free if pattern, pattern dye and cloth
  dyes all come from a small per-session set of looks (not implemented: it reduces colour variety).
