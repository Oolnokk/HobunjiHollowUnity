# Hobunji Hollow — Coding Agent Notes

This file records project-specific implementation rules that are easy to miss when working from an isolated bug report. Treat these as repository invariants unless a task explicitly calls for changing them.

## MANDATORY visual-authoring preflight

**Before editing ANY furniture, mesh, prop, avatar/body visual, billboard/PNG plane, terrain/cliff, or flame/fire effect, agents MUST read [docs/architecture/visual-authoring.md](docs/architecture/visual-authoring.md) in full.** Its rules are repository invariants for **existing** content as well as new content: PNG portrait (head/torso/shoulders) and pants already carry black ink; generated outlines are for 3D curved hands, feet, trees, and similarly rounded meshes; hard-edged surfaces use the farm-cliff-style per-surface outlined PNG stretch and **no** generated outlines; PNG billboards NEVER get generated outlines; all flames reuse player-built campfire authored particle VFX, with optional palette changes. Audit and fix preexisting violations in the code you touch instead of silently copying them. Do not confuse a PNG depth-occlusion replay with permission to outline the PNG.

## Consolidation acceptance rule

One semantic owner and one documented extension point per shared capability. Callers ask that owner; species and prop producers supply their authored data and lifecycle instead of adding caller-specific type switches. Preserve native geometry ownership; avoid a second registry of the same state. Let each diagnostic domain own its report formatting while retaining one mobile-facing Pixel Probe. Prefer tests against real production APIs and measure hot-path changes before optimizing. State which repeated integration steps a refactor eliminates and which remain intentionally producer-specific.

## Running tests

- Run only the tests related to what you changed: `node scripts/run-tests.js <name-fragment> [...]` (e.g. `node scripts/run-tests.js livestock`). Run the whole fast suite (`node scripts/run-tests.js`, ~10s) once before finishing, not after every edit.
- Don't fix tests that were already failing before your change, and don't touch the `KNOWN_BROKEN` list in `scripts/run-tests.js` unless the task is about those tests.
- Don't add a new `.github/workflows/*.yml` for a new test. `scripts/test-*.js` files are picked up automatically by `.github/workflows/regression-suite.yml`.
- Prefer tests that execute the code over tests that assert exact source text with `includes(...)`/regex. Source-text assertions break on harmless refactors.

## Driving the game headlessly

- Use the `headless-game-test` skill. A new world opens with a long, input-gated introduction: skip it with `?skipIntro=1` on the URL or `window.LoadingScreenRuntime.skipIntroduction()` (dev/test only; the loading work still completes). Add `&skipRescue=1&skipMeeting=1` to also skip the opening rescue and Hunundi meeting cutscenes.
- Don't wrap `THREE.WebGLRenderer` from an init script to find scenes — the game's own renderer hook breaks on it ("reading 'bind'" in `dynamic-surfaces.js`). Hook `window.__hobunjiGameRenderer.render` after it exists instead.

## Recurring mistakes — check these before finishing

Drawn from the commit history (~9k commits) and the periodic review-fix commits. Each has shipped more than once.

1. **Cache-bust tokens.** Every file under `docs/` is loaded as `file.js?v=<token>`; a changed file whose token did not move ships to players as the cached old copy. Many modules load through other modules (`combat/combat-config-loader.js`, the `*-bootstrap.js` files, `index.html`), so bumping one token changes a loader, whose own token then has to move too. Don't do this by hand: run `node scripts/check-cache-busts.js --fix` after editing — it bumps every stale reference up the chain — and commit the result. CI runs the same check on PRs. When resolving a merge conflict on a `?v=` token, take either side and re-run `--fix`; don't glue both tokens together.
2. **Tests that pin an exact `?v=` token or exact source text.** Any later PR that touches the file breaks them. To check a module is loaded, match any token (`/foo\.js\?v=[A-Za-z0-9_-]+/`); to check behavior, run the code. `scripts/test-no-cache-token-pins.js` rejects new token pins.
3. **Writing a file from a stale copy.** Re-read a file from the current branch head right before writing it, and change only the lines you mean to. Whole-file rewrites from an older snapshot silently undo other people's work (see the many `Reapply … after latest main` / `Restore …` commits).
4. **Bypassing an existing single authority.** Input goes through `ControllerInput` / `WorldActionInputClaims` (never `navigator.getGamepads()` directly), per-frame work through the owners in `docs/architecture/runtime-frame-scheduler.md`, creature/species data through its one registration helper. Search for the existing owner before adding a second path that does the same job.
5. **Stacking patch files instead of fixing the module.** `*-fix.js`, `*-fixes.js`, `*-v2/v3/v4/v5.js`, and wrappers that replace `window.Foo.method` add another layer and another loader entry every time. Edit the module that owns the behavior; add a wrapper only when that module is genuinely off-limits, and say why in its header.
6. **Per-frame waste.** In anything called every frame: no `new THREE.Vector3/Matrix4` (reuse scratch objects), no `scene.traverse` (cache or scan shallowly), no `JSON.stringify`/`localStorage` or other re-serializing, and no unconditional DOM writes — `textContent =`, `setAttribute`, `classList.add/remove` all queue MutationObserver records even when the value is unchanged, which has repeatedly created self-sustaining 60 fps refresh loops. Compare before writing.
7. **Mutating shared definitions.** Objects like `CREATURE_DB` entries are shared by every creature of a species. Put per-instance changes (slows, buffs, overrides) on the instance or a per-instance overlay, never on the def.
8. **Code that is never wired in.** A new module or builder function isn't done until something calls it. Trace the call from `index.html` / the loader / `game.js` to your code, and cover it with a test that executes it.
9. **Missing-key math.** Inventory/stat lookups that can be `undefined` become `NaN`, and every `NaN < cost` comparison is false — which makes things free. Default missing keys to `0`.
10. **New CI workflows.** Don't add them; `scripts/test-*.js` is picked up by `regression-suite.yml` automatically (per-feature workflows and ones scoped to scratch branches have gone stale before).
11. **Forking attack-pose math.** The swing timeline, per-style rest poses, mirroring, legacy thrust/chop/sweep arcs and Light/Heavy stance baking live once in `docs/js/combat/shared-attack-pose.js` (`window.SharedAttackPose`) and drive the player *and* every `BanditCombat` humanoid (bandits, ghouls, skeletons, …). Change them there; don't re-implement a lerp or a neutral table in `game.js`, `combat-bandit.js` or a stance adapter. See `docs/architecture/shared-attack-pose.md`.
12. **Wrapping `renderer.render`.** ~20 modules used to monkey-patch `WebGLRenderer.prototype.render`; each wrapper ran on every one of a frame's ~17 render calls and their nesting depended on load order. Register a hook with `RenderHooks.register` (`scope: 'frame'` for anything that should apply once per frame), hide/merge draw-only objects with `WorldRenderPipeline.registerRenderScope`, and name layer bits in `js/render-layers.js`. See `docs/architecture/visual-render-pipeline.md`.
13. **Assuming the local player is the only player.** The game is being prepared for 4-player co-op (see `MULTIPLAYER.md`). New gameplay code must not read the `player` singleton as "the" player: get players from `ActorRegistry.getPlayers()`/`nearestPlayer(x, y, { areaId })`, damage a specific victim with `DamageAuthority.hit(target, ...)` (not `deps.damagePlayer`; a co-op guest is neither `deps.player` nor `isPlayer`, so test `ActorRegistry.isPlayer(target)`), skip a player on another map with `ActorRegistry.isElsewhere(target, attacker.areaId)`, resolve a companion/projectile's owner with `ActorRegistry.ownerOf`, and read gameplay time from `SimClock.now()` (presentation-only timers stay on `performance.now()`). Don't store entity ids on entities that get saved.
14. **Writing the world clock directly.** `calendar.day` / `calendar.time01` are plain data owned by the world clock in `docs/js/calendar-system.js`; nothing else may assign them. Time that *passes* (a frame, Sleep/Wait, a dev skip, a blackout or any other forced skip) goes through `CalendarSystem.tickNatural` / `advanceClock({ hours|minutes, source })`, which runs every hour/day effect it crosses exactly once (a raw write silently skipped crops, weather and the hourly ticks); a load, reset or debug jump uses `restoreClock`, which runs none. Don't poll `calendar.day` waiting for `game.js` to finish a rollover, don't add a `time01` accessor, and register a hold such as a review screen with `registerClockGate`. New hour/day world effects belong in `game.js`'s `onClockHour`/`onNewDay` (or a registered handler), never in a caller's own loop. See "World clock" in `MULTIPLAYER.md`.

15. **Deciding sleep/rest eligibility from ambient state.** A finished Sleep/Wait/dev passage is ONE record (`hobunji-time-passage` detail / `CalendarSystem.onPassageComplete`, see "Passage completion" in `MULTIPLAYER.md`). A consumer reads its own `participants.find(p => p.local)` entry (kind, bed, seat, character) and `actualHours`; it never checks a global flag, "the current area" or a live seat query, never trusts `kind` alone (a zero-hour cancel has `kind: 'sleep'`), and applies a passage once by `id`. New code that needs the bed a sleeper used asks for it in the record, not in a new global.
16. **Suspending the zone build in the wrong place, or collecting from the wrong scene.** `buildZoneScene` is the synchronous entry over the generator `buildZoneSceneStages` (`js/zone-build-driver.js`; see "Stepped guest-zone build" in `MULTIPLAYER.md`). Only add a suspension as `yield* phaseBreak()` and only BEFORE `_zoneScenes.set`: a registered zone must never be visible half-built. A stepped build lets frames pass between phases, so anything added to the scene by an asynchronous load can land mid-build; its occlusion/canopy/cull registries are collected per phase (`createPhaseCollector`), never by traversing the finished scene, or path-brick chunks (own culling) and late ruin furniture get registered that a one-call build never registers. A new phase must not assume the previous phase's microtasks have not run yet. `scripts/test-zone-build-wiring.js` pins the structure.

Before finishing: `node --check` the files you touched, `node scripts/check-cache-busts.js --fix`, then `node scripts/run-tests.js`.

## Performance work

Before investigating a lag, memory or "slow after fights" report, read [`docs/architecture/performance-investigation-log.md`](docs/architecture/performance-investigation-log.md). It records the causes already found and fixed (bandit/tribe corpse rigs that never go away, zones that could never be evicted), the suspects that were measured and ruled out (character data, wilderness terrain, outline toggles in an empty scene), the measurement traps that produced wrong conclusions, and the leads that are real but not yet fixed. Add to it when you rule something in or out.

## Game feel and ruin feedback

Camera shake, controller rumble, hit-stop, the hurt flash, puzzle progress/solve audio, the reveal shot that pans to what a solve opened, sinking gates, and chest fanfares all live in `docs/js/game-feel.js` (`window.GameFeel`); desktop/controller Lock-On reuses the mobile auto-target in `game.js`. Read [`docs/architecture/game-feel.md`](docs/architecture/game-feel.md) before adding impact or puzzle feedback, and call those owners (`RuinInteractionAudio.progress/puzzleComplete/mechanism`, `GameFeel.addTrauma`) instead of adding local shakes, beeps or camera moves.

## Ruin size, shaft traversal and witch-bombs

Generated ruins are sized by rarity (cave / hole / lich) through `RuinLayerPlan.TIERS`; the central shaft defaults to spaced-out slabs with swing ropes (`docs/js/ruin-rope-shaft.js`, `RuinLayerPlan.DEFAULT_SHAFT_PUZZLE`); the free-jump platform staircase (`docs/js/ruin-jump-shaft.js`) stays selectable via `shaftTraversal`, and neither is the old obelisk timing puzzle; witch-bombs are three variants (Hronal / Tothal frost / Kanthic plasm) of one pipeline that follow the ruin's tradition. Read [`docs/architecture/ruin-tiers-and-jump-shaft.md`](docs/architecture/ruin-tiers-and-jump-shaft.md) before changing wing counts, shaft size, platform hazards or bomb behaviour, and extend `TIERS` / `VARIANTS` / `SHAFT_PUZZLES` rather than adding another special case.

## Visual changes: render pipeline, hooks and layers

Before changing anything that draws — outlines, passes, sprites, billboards, culls, batches, render-time poses — read [`docs/architecture/visual-authoring.md`](docs/architecture/visual-authoring.md) (what each component may look like; mandatory, see the top of this file) and [`docs/architecture/visual-render-pipeline.md`](docs/architecture/visual-render-pipeline.md) (how and when it is drawn). The pipeline doc lists the frame's passes in order, who owns each visual system, the named `THREE.Layers` registry (`js/render-layers.js`), the render-time presentation hooks (`js/render-hooks.js`) and render scopes (`js/world-render-pipeline.js`), plus the debug calls (`WorldRenderPipeline.captureFrame()`, `RenderHooks.getDebug()`) that show what each pass actually drew.

Character visuals are one system: anything the player's character can show (held items, hands, pants, shoulder pets, terrain/weather response) is written for any character — NPCs, enemies, creatures, companions — and never decorates someone else with the player's state. Enumerate characters with `CharacterVisuals.forEachCharacter` (`js/character-visuals.js`), build held tools with `CharacterHeldTools.makeToolPlaneMesh(key, { holder })`, and keep the `CAPABILITIES` coverage table there accurate (§6 of the pipeline doc).

## Runtime frame ownership

Before adding, removing, or migrating permanent `requestAnimationFrame` work, read [`docs/architecture/runtime-frame-scheduler.md`](docs/architecture/runtime-frame-scheduler.md). It defines which work belongs to `gameLoop`, `RuntimeFrameScheduler`, Three.js render hooks, timers/events, or an isolated animation context. Feature modules register their own scheduler callbacks; do not add feature-specific behavior to the scheduler itself.

## Canonical PNG-plane rendering path

For authored PNGs that become Three.js planes or other sprite-like 3D surfaces, **reuse the shared PNG-plane pipeline instead of recreating texture/material settings locally**.

Canonical API:

- Defined in `docs/js/portrait-utils.js`.
- Exposed as `window.HobunjiSpritePngSurface` (legacy fallback: `window.HobunjiPngPlaneUnlit`).
- Prefer `HobunjiSpritePngSurface.makeCanvasTexture(THREE, canvas, debugName)` for canvas-backed PNG textures.
- Prefer `HobunjiSpritePngSurface.makeMaterial(THREE, texture, debugName, overrides)` for the matching unlit material.
- Use `HobunjiSpritePngSurface.alphaTest()` rather than inventing a new cutout threshold.

The avatar **portrait and pants PNG planes**, held tools/weapons drawn on PNG planes, and other authored sprite-like planes should share this appearance path. **Modeled 3D hands and feet are not PNG billboards**: they still need their own 3D-generated outlines even if their textures are sourced from PNG art. If a new PNG plane behaves differently from existing sprites, compare it against this API before adding special-case material flags.

## Canvas/WebGL image loading: CORS is required

If an `Image` will ever be drawn to a canvas that is later read with `getImageData()` or uploaded to WebGL as a `CanvasTexture`, set CORS **before** assigning `src`:

```js
const image = new Image();
image.crossOrigin = 'anonymous';
image.src = url;
```

This is already how the normal portrait image loader in `docs/js/portrait-utils.js` works.

Do not omit `crossOrigin` just because an image visibly loads. With raw.githack/CDN/redirected asset URLs, an image can load and even draw correctly in ordinary 2D canvas while still **tainting the canvas**. A tainted canvas cannot be read with `getImageData()` and may be rejected/blank when WebGL tries to upload it.

Typical symptoms of a tainted image/canvas:

- `image.onload` succeeds and reports sensible dimensions.
- 2D preview can look correct.
- `context.getImageData(...)` throws a `SecurityError`.
- diagnostics that initialize alpha counts to `-1` stay at `-1` because the read failed.
- a canvas-backed Three.js plane may disappear or fail to show the PNG while independently drawn text still renders.

When debugging this class of issue, distinguish **asset load success** from **canvas origin cleanliness**.

## Avoid hand-rolled sprite materials

Do not copy a nearby `new THREE.CanvasTexture(...)` + `new THREE.MeshBasicMaterial(...)` block and assume it is equivalent to the sprite pipeline. Small differences in color management, alpha testing, or loading provenance can make a plane behave differently even when the visible material flags look similar.

Only hand-roll the material when the surface is intentionally not a normal authored PNG/sprite, and document why.

## World-space transient icon + text effects

For effects conceptually similar to ambient chatheads, prefer a grouped layout of independent billboard children instead of baking unrelated pieces into one large rectangular texture:

- square icon/portrait child plane
- independent text child plane
- one parent `THREE.Group` for positioning and billboarding

When the effect is supposed to behave like an existing popup animation, reuse that presentation's **actual placement/motion/fade rules** instead of inventing a second near-duplicate animation. Rapport/Favor popups currently use a chathead-style heart + signed-value group, but their parent follows the same Float+ offset, sway, rise, lifetime, and late-fade behavior as ordinary Float+ popups. Keep those settings synchronized with `docs/config/ui/world-popup-settings.json`.

## Debugging rule

When a PNG-backed child fails but a canvas-text child works in the same group, inspect in this order:

1. image load URL and dimensions
2. `crossOrigin` set before `src`
3. whether `getImageData()` can read the composed canvas
4. nonzero alpha pixel count / max alpha
5. use of `HobunjiSpritePngSurface.makeCanvasTexture`
6. use of `HobunjiSpritePngSurface.makeMaterial`
7. only then investigate scene ordering, camera, or animation

This ordering avoids re-debugging transforms/materials when the real problem is a tainted or blank source canvas.

## Live hostile area ownership

Use `window.ActorRegistry.setActorArea(actor, areaId)` for every runtime change to a live hostile's literal area, including temporary sleep/park identities and physical transfers. Scene/grid/position changes remain with the producer. Never assign/delete/redefine an enrolled hostile's area field, bulk-copy it via Object.assign, or bypass the canonical hostile Set methods. Initial construction may use ordinary area data. Only audited producers may grant `areaIndexOwned` / `markHostileAreaIndexable` provenance. See [hostile-area-roster.md](docs/architecture/hostile-area-roster.md) and the source ownership regression; do not add per-frame polling or accessor properties to compensate for an unknown writer.
