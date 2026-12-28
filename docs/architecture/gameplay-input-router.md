# Shared gameplay input router

The canonical device-neutral owner is `window.GameplayInputRouter`, implemented in
`docs/js/world-action-input-claims.js`. The exported
`window.WorldActionInputClaims` object is **the same object**, not another
input registry. The old name is preserved for established world-action providers.
This does not replace `InputBindings` (which supplies physical bindings and action contexts) or each gameplay system's action executor. `resolveBindingAction` owns contextual remap precedence. `ActionPromptUI` delegates slot packing to the router; it does not decide winners.

## One press, one owner

1. `InputBindings` maps keyboard, mouse, touch arch and controller events to
   semantic action IDs (`action1`, `action2`, `action3`, `interact`, etc.).
2. Interaction providers declare actions via `setClaims(ownerId, claims)`.
   The highest-priority advertised claim owns that semantic input. Navigation providers claim `enterTravel`. Prefer a named `priorityClass` (`festivalPickup`, `npcCommand`, `mounted`, `equippedUtility`, `ruinControl`, `ruinNavigation`, `areaNavigation`) instead of choosing a global numeric priority. Numeric `priority` remains a local offset for a named category, or a legacy absolute value. `route(actionId, phase, detail, fallback)` offers
   the event to the current owner, and calls the optional fallback only when
   no active claim consumes the event.
3. A claimed **press stays owned through release** even after its provider
   clears the claim or the reticle leaves the object. Each adapter passes a
   stable `detail.source` on both press and release (for example,
   `keyboard:Space`, `controller:7`, `desktop-mouse:0`, `touch-arch:42`).
   Ownership is keyed by **physical source plus semantic action**, so releasing
   one device never releases a second device's claim. Legacy callbacks remain
   active until the last physical owner releases. A new press from another
   device cannot inherit an already-withdrawn claim. Repeats never fire
   `onPress` again. `cancel` releases the original owner with
   `{ canceled: true }`.
4. Interact A and Interact B are independently remappable. Their defaults are
   E/R on desktop and X/Y on controller. A live world action wins over other
   uses of the same physical binding. Enter / Travel defaults to Space on
   desktop and A on controller. It takes priority over Interact A, Interact B,
   and gameplay fallbacks when an eligible target is available. The touch
   arch projects those actions onto its existing buttons.
   Floating prompts color the displayed binding blue for Interact A and
   yellow for Interact B. A shared binding is shown on the row that owns it.
   The legacy controller Interact binding (A by default) offers explicitly
   assigned interactions and otherwise falls back to Jump/Climb.
   A world prompt alone does not cancel an independent equipment press.
   World holds suppress attacks for the lifetime of the original press.
5. Melee tap, hold and queued callbacks, ranged firing and thrown windup share
   `isAttackBlocked()`. An interrupted attack stays canceled when its
   contextual target disappears.
6. `canOfferWorldAction(button)` allows loot and collection holds (corpse, nest,
   hive and legacy tent), direct companion revival and chest interactions in combat.
   Unrelated holds, including Root Totem recall, retain their combat restrictions.
7. `canContinueHold(kind, held)` latches combat interruptions only for restricted
   holds. Corpse, nest, hive and revival timers capture the exact target on the
   physical Interact press; actual damage, invalid aim, action locks or release
   interrupt the attempt. A weapon hold or stale arch row cannot acquire loot.
   `beginContextPress` and `endContextPress` preserve the original owner across
   changes to the target, action arch and bindings.

## Provider example

```js
window.GameplayInputRouter.setClaims('my-world-object', [{
  actionId: 'interactA',
  label: 'Inspect glyph',
  priorityClass: 'ruinControl',
  onPress: () => inspectGlyph(),
  onRelease: ({ canceled } = {}) => { if (canceled) cancelGlyphInspection(); },
}]);
// When interaction is no longer available:
window.GameplayInputRouter.clearClaims('my-world-object');
```

**Contextual HUD rule.** New nearby-object gameplay actions must populate the
existing five-button action arch rather than create an additional fixed-position
HUD button. The shared router supports this using `showInArch:true` plus a
`hudIcon` on an Interact A/B, Action 3, or item-action claim:

```js
window.GameplayInputRouter.setClaims('tree-example', [{
  actionId: 'action3', label: 'Pick blossom', hudIcon: '🌸',
  showInArch: true, priorityClass: 'festivalPickup', onPress: () => pickBlossom()
}]);
// Clear on moving away, quest completion and world/character switch.
window.GameplayInputRouter.clearClaims('tree-example');
```

`ActionPromptUI.createActionArchLayout` puts the current winning opt-in
claim into its actual action slot, and the shared pointer bridge routes that
slot back through `GameplayInputRouter` for touch and desktop. Keyboard and
controller use the same semantic input. Do **not** add a parallel touch-only
button, click handler or input loop for such gameplay actions. Dialogue,
debugging controls and dedicated modal menus are separate surfaces.

Call `route` for physical press/release/cancel pairs; do not synthesize a
second weapon press after the action was claimed. For ordinary touch-arch
contextual actions, retain the **press-time meaning** through pointer release.
The module's `snapshot()` reports owner claims, active press ownership,
interrupted world holds, latest route and current attack suppression. Mobile
Pixel Probe includes the same summary.

## Checks

`node scripts/run-tests.js gameplay-input-router` covers claimed presses,
repeat/release, priority, simultaneous physical sources, withdrawn prompts,
contextual Action 1/2 versus Action 3, combat hold
latching and the actual combat tap/hold input machine.

## Area transitions and manual doors

Ordinary area entry/exit, farmhouse thresholds, authored interior doors and
manual ruin doors use Enter / Travel. The game and ruin provider advertise
their validated targets through the canonical router. Touch places that action
in physical slot 3. Keyboard and controller keep a separate Action 3 for
equipment. A and Space fall through to their configured actions when no travel
target is available. Area changes require a validated Enter / Travel press.
Scripted cutscenes, fast travel, respawns and NPC movement are unchanged.
The router snapshot exposes the owner and input for mobile diagnostics.

## Physical device boundary

`routePhysical(actionId, phase, {source,event}, executor)` captures the semantic action and executor at press time. It ignores repeated presses and unpaired releases, accepts release without a fresh binding lookup, and cancels held input on focus loss. Keyboard/controller/viewport mouse use the same semantic executor in game.js; the touch arch supplies its existing drag gesture executor because aiming and tap-on-release need pointer information. That executor still uses `route` for contextual claims. `snapshot().physicalPresses` and `lastPhysical` expose physical edges even for ordinary unclaimed actions. `cancelPhysical('controller:')` or a single cancel edge never commits a held attack, consumable or selector.

Mounted Dodge/Jump are ordinary router claims, not a second key/pointer/controller listener. The desktop E/Q/C selection gestures retain their tap/hold semantics while the physical router owns their original binding and cancellation. Movement/look axes, modal menus and authoring-only tools retain their respective continuous-input/UI owners; those are not contextual gameplay action claims.

## Specialized input adapters

Immediate crop mutation now lives behind the ordinary semantic dispatcher; the two independent crop pointer interceptors are gone. Legacy keyboard-rendered arch gestures, sleep/wait, carried-burden drag aim, spyglass, social selection and touch tool/item/utility selectors retain their feature-specific callbacks but submit their physical edges to the same router. The router's `routeClaimInput`, `tapPhysical` and `bindPointerGesture` APIs centralize edge pairing and cancellation. Device-specific gesture math and menu navigation remain distinct from gameplay ownership. Utility Menu exclusively owns its physical gesture across devices: a short release stows the drawn melee or ranged weapon via the shared arch, while holding opens the utility entries with Character View initially highlighted. Cancellation never commits either action.

## Ownership audit

Ordinary gameplay and native action-arch input opt into exclusive semantic ownership at the router, so a keyboard/mouse/controller press cannot steal the release of an already held action. Synthetic taps reject an occupied source. A press failure unwinds its original executor, and changing controllers, opening the main menu, hiding the page or losing focus cancels physical ownership without committing a held action. Thrown ranged weapons no longer listen for pointer input themselves; the shared ordinary and native-arch executors explicitly own their charge from press to release/cancel. The mobile target stick uses the shared pointer-gesture adapter. Continuous movement, look and selector navigation retain their gesture/axis math.

## Controller snapshot consumers and runtime masks

After startup, `ControllerInput` is the single hardware polling owner. Settings binding capture reads `frame().pads` (all connected pads) on its existing bounded UI timer, never the browser API. A runtime gate registers `registerPadFilter(id, filter)`; the filter returns the unchanged pad array when inactive or projected controls using `projectPad(pad,{axes,buttons})` without mutating native input. Masks compose in registration order before button edges and movement/look are resolved. The disposer is identity-safe. The guest Testing Arena uses this path and reads `frame().rawPads` to drive its preview camera. World-action eligibility is not a hardware mask: `executeAreaNavigation` calls `DevZoneGate.allowTransition(transition)` before starting the scene fade, so any Action 3 binding follows the same destination rule without synthesizing releases or blocking unrelated combat and menu actions. Those snapshots are reused and must not be retained or mutated. The early title gate remains an explicit bootstrap exception: its title can receive a press before ControllerInput and the scheduler have loaded. Do not migrate it by merely deleting its startup poll. Pixel Probe exposes registered filter names, errors, and raw/filtered pad counts.

## Interaction geometry versus input policy

The camera/cursor interaction ray and the ground-tile reticle probe are target-discovery inputs, not precedence rules. Providers must validate reach, floor, occlusion, and target identity where applicable and revalidate on press. The router consumes their offered actions; it does not cast a new ray per claim or select the nearest mesh. Navigation row selection, harvest promotion, physical binding conflicts, selector claim conflicts, visible-slot resolution, and arch projection now live in the router. The remaining mode-specific dispatch and lazy candidate discovery in game.js still need migration; do not treat this pass as a complete raycast or modal-input rewrite.

### Shared interaction targeting authority

`window.InteractionTargeting` owns the immutable camera/cursor ray sample, box focus and filtered nearest-mesh selection. It reuses the ray only when the exact camera world matrix, inverse projection matrix and reticle coordinates agree, not merely because two input edges happen in the same frame. RangedWeapons supplies its existing box intersection, hostile geometry and sight/cover backend once during init; interaction queries do not use projectile launch convergence. Furniture and ruin providers already consume the neutral authority. Providers remain responsible for area, physical reach, floor/elevation, authored hit volumes and alpha masks. The input router arbitrates shared bindings. No global scene traversal or extra frame callback is introduced.

Farm livestock, individual nest contents and bandit tent canvases now use the same mesh-hit ordering and normalized raycaster setup, retaining their distinct alpha and reach validation. The tent and livestock queries also reject intervening solid geometry using the existing setting-independent sight backend. Climbing uses the neutral box API, and Pixel Probe reports camera samples/reuses, box/mesh queries and sight queries. Ground-tile crops, rubble and existing intentionally tile-addressed world objects retain their own targeting contracts; this is not a conversion of every tile action into a mesh interaction.

Audit: the furniture focus cache also keys on the immutable live ray and player position, so an input edge inside a rendered frame does not use an earlier cursor target. Mesh visibility now runs nearest-first after cheap shape, alpha and reach tests. Legacy proximity/ground-tile providers remain explicit migration work.

Physical arch audit: provider-owned fixed ruin controls keep their explicit slots instead of compacting into an earlier empty slot. Item Action 1/2 are presentation aliases for the existing action4/5 physical bindings and claim ownership; no new keybinding or duplicate input handler is introduced.
