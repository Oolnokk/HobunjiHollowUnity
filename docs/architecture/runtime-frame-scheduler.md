# Runtime frame ownership

Use one obvious cadence owner for each kind of work:

| Work | Owner |
| --- | --- |
| Gameplay simulation, movement, resources, and hostile AI | `gameLoop`, invoked as `RuntimeFrameScheduler`'s one frame driver |
| Permanent once-per-browser-frame visual/runtime work | `RuntimeFrameScheduler` subscribers |
| Final transforms that depend on Three.js render order | `onBeforeRender` |
| Genuinely low-frequency work | Timers or events |
| One-shot layout or focus deferral | A documented one-shot `requestAnimationFrame` |
| Isolated editor/preview animation | Its isolated animation context |
| Animation whose established ordering relative to `gameLoop` is not yet representable | Its documented existing RAF until it is migrated to a scheduler phase |

## The browser owns exactly one `requestAnimationFrame`

`RuntimeFrameScheduler` is that one `requestAnimationFrame`. Everything else — subscribers and `gameLoop` alike — is invoked *by* the scheduler, once per browser frame, in this fixed order:

```
requestAnimationFrame
  -> input        subscribers (earliest browser-frame work)
  -> pre-game     subscribers (after input, before gameplay simulation)
  -> frame driver (gameLoop: simulation, AI, movement, resources, ...)
       -> pre-render checkpoint (the driver calls
          RuntimeFrameScheduler.checkpoint('pre-render') itself, at the
          exact point simulation/state mutation has finished and
          gameplay rendering is about to begin)
       -> renderer.render(...)
  -> post-game    subscribers (after the frame driver/render has completed)
```

Within one phase, subscribers run in stable registration order.

`gameLoop` is registered once, near the bottom of `docs/game.js`, via:

```js
window.RuntimeFrameScheduler.setFrameDriver(frameContext => gameLoop(frameContext.timestamp));
```

`setFrameDriver` accepts exactly one driver; calling it again with a *different* function throws, since having two gameplay RAF cadence owners is exactly the bug this contract exists to prevent. Calling it again with the same function (e.g. a dev reload of the same script) is a no-op.

## Testing a browser-frame subscriber

Use `scripts/lib/runtime-frame-scheduler-fixture.js` to load the actual scheduler and feature modules into a fresh VM with a deterministic native RAF queue. Assert observable registration IDs, phases, callback counts, lifecycle and teardown, not private callback names or exact register-call spelling. Keep independent startup-order and raw RAF ownership audits: those are architectural contracts, not implementation-name tests. Existing feature tests should own detailed gameplay behavior (for example, Quick Attack's animated fallback).

## Adding a browser-frame subscriber

Keep the implementation in the feature module. The scheduler coordinates callbacks; it must never acquire feature-specific gameplay knowledge.

```js
const SCHEDULER_ID = 'example-runtime'; // Used for scheduler ownership, disposal, tests, and on-demand diagnostics.

function updateFrame({ timestamp, deltaMs, frameId }) {
  // Feature-owned visual work.
}

RuntimeFrameScheduler.register(SCHEDULER_ID, updateFrame, {
  phase: 'post-game', // One of: input, pre-game, pre-render, post-game.
  owner: 'ExampleRuntime',
  description: 'Short statement of the visible responsibility.',
});
```

`phase` must be one of `input`, `pre-game`, `pre-render`, or `post-game` — `register()` throws on anything else. Omitting `phase` defaults to `post-game`, since most subscribers so far are HUD/presentation work with no ordering dependency on gameplay simulation. Use `pre-render` only for work that needs this frame's already-mutated gameplay state but must run before Three.js traverses the scene; that phase is dispatched exclusively via the frame driver's own `checkpoint('pre-render')` call, never automatically.

Use `setEnabled(id, false)` when a registered feature is temporarily inactive. Use `unregister(id)` when its module is disposed. Registration IDs must be stable and unique.

Prefer registering permanently-relevant work `enabled` (the default) and registering context-scoped work `enabled: false`, then driving `setEnabled` from whatever already tracks that context. Two shapes have shown up so far:

- **Event-driven**: the module that owns the context transition (start/stop, open/close) calls `setEnabled` directly at that transition. Precise, but only safe when the owning module has a small, well-understood set of transition points.
- **Polled**: a low-frequency `setInterval` (not a scheduler subscription — see "Genuinely low-frequency work" in the table above) re-checks one or more context flags and calls `setEnabled` accordingly. Appropriate when the authoritative signal has many/scattered mutation points (unsafe to hook exhaustively) or is cheap to read directly (e.g. `!!window.Fishing?.state`), and when a few hundred milliseconds of lag turning a subscriber on/off is harmless. `fishing-presentation-debug.js` is the reference shape: its old combined per-frame callback did two DOM-lookup-gated things that are relevant in two unrelated contexts (a live Gullet encounter; the mobile fishing debug panel), so it split into two subscriptions, each registered `enabled: false` and toggled independently by one shared polling function.

Either shape only pays off when the context is genuinely inactive most of the time - don't add gating to a subscriber that's relevant in most frames anyway.

Do not add frame throttling while migrating an existing runtime. First move ownership with identical cadence and behavior; optimize the subscriber in a later, independently testable change.

The frame-context object is reused to avoid a permanent allocation. Read its values synchronously inside the callback; do not retain the object for later use.

## Ordering and error behavior

Subscribers run in stable registration order within their phase. One subscriber must not rely on another subscriber's incidental order; a real dependency belongs in a shared owner API.

A subscriber registered while a frame is already dispatching first runs on the following browser frame. This keeps one frame's participant set stable and prevents recursive registration from extending the active dispatch indefinitely.

The scheduler isolates subscriber errors and schedules the next browser frame before dispatch. A broken feature therefore cannot stop unrelated visual runtimes, the frame driver, or later phases in the same frame. The frame driver itself is isolated the same way: if `gameLoop` throws, the scheduler still dispatches `post-game` subscribers that frame and still schedules the next frame. Errors and subscriber state — including a failing frame driver's own error count/message — are available through `RuntimeFrameScheduler.getDebug()`.

`checkpoint('pre-render')` may only be called from inside the frame driver's own execution, and at most once per frame; both misuses throw immediately, as does an unrecognized checkpoint name. These are contract violations in the calling integration code, not an isolated subscriber failure, so — unlike a subscriber callback — they are not caught and silenced.

Render-order sentinels such as procedural hands at `-100000` and social dancing at `-99990` stay in their Three.js render hooks. They are not scheduler candidates.

`QuickAttackBonusIndicator` was the scheduler's one `temporary-order-exception`: its historical RAF ran before `gameLoop` (via independent RAF registration order), while the melee and ranged HUD reticles historically ran after it. It has since been migrated to `phase: 'pre-game'` — the first thing to actually depend on the `pre-game`/`post-game` ordering contract above rather than just a nicer label, and the proof that the phase system represents real historical ordering. There is currently no `temporary-order-exception` in the manifest; a future one needs its own fresh justification.

## Ownership audit

Every direct `requestAnimationFrame(` call site reachable from `docs/index.html` (the shipped runtime dependency graph — game.js plus every `docs/js/*.js` module it loads, statically or dynamically, transitively) must have an explicit ownership entry in `scripts/runtime-frame-ownership-exceptions.json`. `scripts/test-runtime-frame-ownership.js` crawls that graph the same way a browser would, finds every direct call site, and fails if one has no manifest entry, if a manifest entry is stale (its file no longer exists, is no longer reachable, or no longer contains the call it describes), or if a classification isn't one of the documented values (`scheduler`, `game-loop`, `render-hook`, `timer-event`, `one-shot`, `bounded-animation`, `isolated-context`, `temporary-order-exception`).

Each manifest entry for a named function also has a `line`. The test finds the entry's call
by looking for `requestAnimationFrame(` within 64 lines after the recorded line. Code added
above that point (common in `game.js`, and after a rebase) can push the call out of that window.
The test then reports it as a "stale entry", even though nothing about the call changed.
Fix it by moving the entry's `line` to the function's current position. Do not delete the entry.

This does not ban `requestAnimationFrame` — it bans an *unclassified* one. A future change touching one file should never require reconstructing this whole document's history to know whether its RAF is intentional; the manifest entry says so directly. Editors and previews under `docs/tools/` load their own `panel-ui.js`/scene setup and are never reachable from `docs/index.html`, so they are outside the audit entirely and need no manifest entries.

## Diagnostics

`getDebug()` allocates its report only when requested. Per-subscriber duration measurement is disabled by default because detailed timing itself costs frame time. It can be enabled temporarily with `setProfilingEnabled(true)`.

When modifying a subscriber, read:

1. The feature module containing its registration.
2. `scripts/test-runtime-frame-scheduler.js` (bootstrap/HUD migration contracts) and `scripts/test-runtime-frame-scheduler-ordering.js` (the phase/frame-driver/checkpoint ordering contract — the source of truth for frame order; re-run it alone after any change to `runtime-frame-scheduler.js` itself).
3. The feature's focused regression test.

No search through `game.js` should be required merely to discover who drives its browser-frame update.


### Pixel Probe report providers

Diagnostic domains register a text formatter through
`PixelProbeReports.register(id, format)`. A formatter receives the probe's
existing ray and mesh hits. It returns text or an array of text lines.
Use `{ atClick: true }` when the formatter needs to sample the world before
probe-only rendering or async screenshot work. Other providers format when
the report is ready to publish. Each tap has its own snapshot, and a formatter
failure appears in the report without preventing the other sections.

The projectile-cover, ruin-footprint, water-overlay, seasonal-surface and
Harlyao march domains use this path. Add section contents at the domain owner.
Pixel Probe owns the pointer listener, raycast, and copyable report, so these
providers need no extra raycaster, report observer, or frame callback. The sample
also identifies the tapped area. Mine floor encounters register a tap-time report
using existing descent, planar hazard, Skeeri flock, genotype cache and nest state.

Character-rig diagnostics use the same tap ray to select the nearest visible
owned surface. The rig formatter also handles carried children and can take a
player dump inside the body composer's render scope, including the separate tool
holder. Pixel Probe adds the resulting section before publishing. Detailed
shoulder-pet checks are available under the explicit runtime rig dump button.

### Bounded timing observers

`registerTimingObserver(observer)` registers one optional diagnostics
observer and returns its removal function (or null when occupied). Its
callbacks are `beginFrame(timestamp, frameId)`,
`subscriber(id, phase, ms)`, `driver(ms, completed)` and `endFrame()`.
Exceptions are isolated; no observer changes scheduler order, starts a
new RAF, or enables the existing overlay profiler. Pixel Probe uses this
only while armed, excluding non-world/failed frames and the warmup frame
from its aggregate. Pre-render subscriber time is part of driver time;
do not sum overlapping timing categories.

## Cadence and perception gating (opt-in)

Subscribers run every browser frame by default. Work that no player can perceive every frame should declare
that instead of doing its own early-out:

```js
RuntimeFrameScheduler.register('example', ({ sinceLastRunMs }) => { /* integrate with sinceLastRunMs */ }, {
  everyMs: 100,                         // At most once per 100 ms; sinceLastRunMs is the accumulated time.
  when: () => somePlayerCanPerceive(),  // Return false to skip this frame; a throwing when() fails open.
});
```

Skips are counted per subscriber (`getDebug().entries[].skippedCalls`) so Pixel Probe and tests can show how
much work was avoided. Gating changes only when your callback is called; ordering between phases is unchanged.
For multiplayer, `when` should mean "no player can see or hear this", not "off screen for the local player".

## Startup installer lifecycle

Use `SceneReadyPoller.installWhenReady('static-feature-id', install, {timeoutMs, intervalMs})` for a bounded, idempotent dependency installer. Return true only after every required dependency/hook is available. Duplicate requests for a pending ID reuse its lease. Success, timeout, cancellation and exceptions retire the timer and release the captured predicate. A lease exposes `checkNow()`, `cancel()` and `snapshot()`; an actual dependency-ready handoff can recheck immediately instead of waiting on the timer. On a later explicit init, call the named installer again to retry a terminal lease. Use static IDs, not scene/entity IDs. Pixel Probe reports pending and terminal startup status, attempt count, elapsed time and last failure. `pollUntilReady` remains the existing unnamed scene-wait Promise API (resolves on ready/timeout; rejects on failure). Do not migrate legitimate recurring gameplay updates to a one-shot installer. Devotion/rest retains the core's gameplay sync; only its compatibility installer stops. Banubu still receives live quest dependencies from game initialization.

Harlyao march music and Terror also use named installer leases. Game initialization rechecks immediately before Music.init and Mounts.init. Terror retains its authored slow cached-proximity/HUD sampling interval, but that gameplay interval never retries startup hooks.

Use `SceneReadyPoller.ensureInstalled(id, predicate, options)` for repeated explicit handoffs: it checks a pending lease immediately, does nothing after success, and retries a timed-out or failed lease. Environmental reverb, animal voice and faction hooks use this owner. The ambient dialogue editor loads its voice editor directly after its bindings are declared; standalone preview does not wait for game audio. Native scene waits remain on the Promise API.

Contextual potion selection and livestock genotype persistence use named leases too. ActionArcUI publishes its dependency-ready event after publishing the actual shared arch; game initialization retries the genotype installer before FarmAnimals.init. Removed the redundant Stable Compendium DOM rewrite: current copy is already authored directly in CompendiumUI.

Counter Shield reads its authored `HeldActionAnimations.counterShield` directly when raising the guard, preserving the shipped authored duration and standalone fallback. No delayed installer or temporary mutation of `Combat.deps.triggerWeaponHoldVisual` remains. The hand domain provides `HobunjiHandPixelProbeDiagnostics.formatReportLines()` to Pixel Probe's capture boundary; it no longer creates a MutationObserver or startup timer. The report owner isolates provider failure and publishes once.

### Pixel Probe tests

`scripts/lib/pixel-probe-fixture.js`loads the entire diagnostic module in a minimal VM and centralizes temporary test-only closure hooks. Prefer real provider/public API tests when available. Retain full-tap wiring guards until equivalent end-to-end capture coverage exists; never expose fixture hooks in gameplay or extract function bodies using formatting-sensitive regular expressions.


### Relative hitch subsystem timings

While Gameplay Hitch Recorder is armed in an active scene it leases the existing bounded timing observer. Two reusable frame slots retain only the latest completed scheduler frame and active frame, with at most 192 distinct subsystem and subscriber labels each. PerfProfiler begin/end reuse the existing game and render brackets, without enabling the overlay, stack tracing, scene census or GPU synchronization. An outlier copies the matching previous frame ID only; the full scheduler frame and pre-to-pre capture interval differ at their edges. Inclusive nested rows and pre-render subscriber durations overlap the driver; do not sum them. Pixel Probe and explicit A/B runs release the passive lease before acquiring theirs. Normal gameplay has no leased observer or extra timing calls. Failed driver frames are explicitly marked incomplete.
