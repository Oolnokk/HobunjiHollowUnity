# Game feel: impacts, solve feedback, lock-on and the ruin HUD

One owner per effect, so new content gets the same feel by calling one function
instead of re-implementing shake/sound/camera tricks locally.

## `js/game-feel.js` (`window.GameFeel`)

| Effect | How it works | Who triggers it |
| --- | --- | --- |
| Camera shake | Trauma model (shake = trauma²), smooth multi-sine noise, camera-space offset + tiny roll. Applied at the `RuntimeFrameScheduler` **pre-render** checkpoint and removed in **post-game**, so `updateCameraPosition()`'s smoothing/collision never integrates it. | `addTrauma(a)` — melee hits (`CombatAttackEvents 'hit'`), `WorldEvents 'blast'`, `playerHurt`, moving stone, solves, chests, sinking gates |
| Controller rumble | Same events (≥ 0.12 trauma), throttled, through `ControllerInput.frame().pad` | `addTrauma` |
| Hit-stop | `gameLoop` asks `GameFeel.frameDt(dt)`; for 55–100 ms the simulation runs at 7 % speed | melee hits, player damage |
| Hurt flash | Fixed red vignette div, DOM written only on the event | `game.js damagePlayer` → `playerHurt(amount)` |
| Solve motif | Kurraya pluck recording pitched into the existing five-note solve motif (bell fallback if asset unavailable) | `RuinInteractionAudio.puzzleComplete()` → `puzzleSolved()` |
| Progress notes | One rising pitched Kurraya pluck per partial success | `RuinInteractionAudio.progress(step, total)` |
| Reveal shot | If a mechanism starts moving ≤ 1.9 s after a solve, `CinematicCameraRuntime.activate()` pans to it for 2.3 s with letterbox bars and a `CharacterActionLocks` movement lock. Skipped in combat, mid-traversal (jump/ladder/rope/dodge), when already on screen, or on another floor/too far. | `RuinInteractionAudio.mechanism(object)` → `mechanismMoved()`; `beginReveal(object)` directly (Great Door waking) |
| Sinking stone | Presentation-only slide-down + hide + restore of a gate whose collision the caller already opened | `sinkAway(object)` / `cancelSink(object)` (shaft wing + native chamber gates) |
| Treasure motif | Kurraya pluck run → chord, richer for tier 3+/boss | `DevRandomRuinDungeonChests.open` |

Settings → Camera → **Screen Shake** turns off shake, rumble and hit-stop
(`localStorage hobunjiScreenShake = '0'`).

To make a new puzzle feel right: call `RuinInteractionAudio.progress(n, total)`
for partial steps, `RuinInteractionAudio.puzzleComplete()` once on the solve,
and let the door/bridge report its motion through `RuinInteractionAudio.mechanism`
or `watchMovement`. Duplicate solve reports within 500 ms play once.

## Lock-On (`game.js`, beside the mobile auto-target)

`lockOn` input (desktop middle click, controller Y/Button3) toggles
`desktopLockOnActive`. It reuses the mobile auto-target end to end — the same
`manualAutoTarget`, red lock ring, `updateMobileAutoTargetCamera` tracking and
`swapAutoTarget` — via `autoTargetPlatformAllowed()`. Acquisition: hostiles
within 10 tiles and 80° of the camera bearing, visible. It releases when the
target is lost or the weapon is put away. The optional Auto-target setting is available on keyboard/mouse and mobile too, initially off. Manual camera look takes priority; mouse idle (100 ms), controller neutral, or touch-stick neutral/release performs one screen-space capture scan. The closest visible valid target within a circular 0.35 NDC-height radius transfers the existing lock. If no aura contains the reticle, the previous lock resumes. Right stick remains camera look; wheel and existing explicit controls remain optional. Menus, cinematic ownership, focus loss and pointer cancellation discard pending capture; wheel falls back to zoom if no target can be selected. Passive acquisition uses a broad bearing cone, not the exact attack-hitbox check; attacks continue to resolve against the actual reticle. The mounted heading-follow owner yields during a manual capture gesture or retained lock and resumes from a fresh heading baseline when assist releases. The touch target button keeps its shared GameplayInputRouter gesture owner. Do not add a second targeting path.

## Ruin HUD

* `js/ruin-objective-tracker.js` — top-left checklist + one-line next step,
  built from `DevRandomRuin.getShaftNetworkState()` and
  `DevRandomRuinSanctum.getState()`; 4 Hz, DOM writes only on change.
  Settings → Camera → **Ruin Objective Tracker**.
* Every ruin announces a seeded title card (`DevRandomRuin.getTitle()`).
* With Dev Mode off the ruin Map tab is a parchment dungeon map with the same
  checklist; Dev Mode keeps the collision/occupancy diagnostics.
* Ruin camera obstacles include raised daises, push blocks and upper-story
  walls (`registerUpperStoryCameraObstacles`); gates are excluded because r128
  raycasts ignore `visible`.

Tests: `scripts/test-game-feel-and-ruin-tracker.js`, desktop lock-on section of
`scripts/test-mobile-autotarget.js`.

## Frame-time cap (`GameFeel.maxFrameDt`)

`gameLoop` clamps each frame's `dt` (`Math.min(GameFeel.maxFrameDt(), elapsed)`), then `GameFeel.frameDt` applies hit-stop on top. The
default cap is 40 ms: the world runs in real time down to 25 fps and in slow motion below it (about 63% speed at 15.9 fps, 26% at
6.5 fps). `SimClock` is wall-clock, so below the cap combo, charge and stamina timers keep real time while movement and AI do not.

`GameFeel.setMaxFrameDtMs(ms)` (25-250, stored as `hobunjiMaxFrameDtMs`, default removes the key) is a per-device lever, not a setting:
a larger cap keeps the simulation real-time at lower frame rates but takes larger steps (thin-target tunnelling, coarser AI), which can
only be judged by playing. Do not change the default without playtesting a fight at 10-20 fps. A fixed-step loop would first need
`gameLoop` split into simulation and presentation (see `aaa-architecture-comparison.md`).
