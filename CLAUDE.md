# HobunjiHollowUnity — notes for AI agents

The game is `docs/index.html` + `docs/game.js` (a single ~28k-line IIFE) plus
feature modules under `docs/js/*.js` that are loaded before it. See
`README.md` for the feature-level history/architecture notes.

Read `AGENTS.md` too: its "Recurring mistakes" list, test-running rules, and
cache-bust tooling (`node scripts/check-cache-busts.js --fix`) apply to every
agent working here.

three.js is bundled locally (`docs/vendor/three/three.global.min.js`, built by
`scripts/three-vendor`) as a current release with an r128 compatibility layer,
on the way to WebGPU. Read
[docs/architecture/webgpu-migration.md](docs/architecture/webgpu-migration.md)
before writing shaders, texture color-space code, or anything that depends on
three.js version behavior — and never edit the generated bundle by hand.

## Mandatory visual authoring rules

**Read [docs/architecture/visual-authoring.md](docs/architecture/visual-authoring.md) BEFORE modifying or making furniture, 3D meshes, scenery, avatar parts, PNG billboards, or fire VFX.** It defines the four-part portrait/pants/3D-feet/3D-hands body, authored-ink vs. generated-outline split, farm-cliff-style detected-surface PNG stretch, no generated outlines on any PNG billboard, and the single player-campfire VFX source. **Repair old violations as well as avoiding new ones.** The full rules and verification checklist are in that document; do not rely on this summary alone.

## `game.js` is being decoupled incrementally — keep pushing that forward

`game.js` started as one monolithic closure and is being carved down over
time. Grep it for `now lives in js/` / `now live in js/` (currently 50+ hits)
to see the pattern already in place: a self-contained piece of behavior gets
pulled out into its own `docs/js/<name>.js` file, exposed as
`window.<Namespace>`, and wired back into `game.js` via one `init(deps)` call
that hands it exactly the state/functions it needs (see
`docs/js/wilderness-chunks.js`, `docs/js/zone-terrain-features.js`,
`docs/js/dev-spawner.js`, `docs/js/natural-surface-materials.js` for
reference shapes — some export plain functions, some wrap an existing
`window.Foo.someMethod` in place to add behavior). A one-line comment is left
behind at the old location pointing to the new file.

**Whenever you're touching `game.js` for any other reason and you notice a
function, or a cluster of closely-related functions, that could be safely
extracted the same way — do it as part of that work, not just when
explicitly asked.** "Safely" means: its dependencies on `game.js`'s closure
state are small enough to thread through an `init(deps)` call cleanly, it
doesn't require also moving a large web of tightly-coupled callers in the
same change, and you can verify it still works after moving it (headless
test via the `headless-game-test` skill, or at minimum a syntax check plus
tracing every call site). Don't force an extraction that would require a
large, risky rewrite just to hit this goal — opportunistic means low-risk
and incremental, the same size/shape as the 50+ extractions already done,
not a big-bang refactor. Leave the same kind of breadcrumb comment at the
old call site that the existing extractions do.

This is a standing instruction, not a one-off: it applies to every session
that edits `game.js`, not just the one it was added in.

## Visual code

Any change that affects what is drawn starts at two documents:
`docs/architecture/visual-authoring.md` (the mandatory contract for what each
component may look like — see the top of this file) and
`docs/architecture/visual-render-pipeline.md`: pass order and owners
(`js/world-render-pipeline.js`), render-time hooks (`js/render-hooks.js` —
never wrap `renderer.render` yourself), named layers (`js/render-layers.js`),
render scopes, and the capture/debug calls that show what each pass drew.
Extracting more visual clusters out of `game.js` into owners listed there is
exactly the kind of opportunistic decoupling described above.

Character visuals are written for every character, not just the player:
NPCs, enemies, creatures, companions and shoulder pets get the same held-item,
body, terrain and weather presentation through `js/character-visuals.js`
(enumeration + coverage table) and `js/character-held-tools.js` (holder-scoped
weapons). See §6 of `docs/architecture/visual-render-pipeline.md`.

## Headless testing

Use the `headless-game-test` skill before claiming a rendering/behavior
change works — it documents the three.js CDN workaround and the debug hooks
(`window.__hobunjiFurnitureDebug`, `window.DevSpawner`, `window.PerfProfiler`,
`window.WildernessChunks`, `window.HobunjiCacheAudit`, etc.) needed to drive
and inspect the game from Playwright without a real browser session.

## Multiplayer is coming — don't assume a single local player

Co-op is planned. `js/time-consensus.js` (`TimeConsensus.shouldGate()`, true with 2+ players) already switches off the
local-only shortcuts: `worldPaused()` in game.js stops pausing for menus *and* for area loaders, and the loader's
arrival warm-up is skipped. When a feature leans on "the world is paused" or "a loading screen covers everything"
(ruin entry does: see docs/architecture/ruin-tiers-and-jump-shaft.md), say what happens with two players and guard it,
rather than assuming nothing else can act on the player meanwhile.
