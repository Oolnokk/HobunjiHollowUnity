# Adventuring jug — draft integration contract

**Draft runtime integration.** The jug is now selectable and uses the live action slots, save metadata, physical traces, consecration and fire APIs. Browser and full CI verification remain required.

- Water holds 12 units; Life Water holds 6. Fill only from a validated ordinary water source or the Life Totem basin's authored liquid surface. Empty before switching liquid types.
- Action 1 releases one unit; trace from the held jug mouth to the first physical tile or receptacle, including lower elevations. Action 2 releases one unit in a forward cone, with no receptacle transfer. Action 3 releases the remaining contents into a receptacle or a ring of validated surface cells. Receptacle capacity limits accepted units; overflow is lost. Resolve each action only once.
- At a successful moving dodge start, spend one unit of belt-stowed ordinary water. Pass the accepted swept movement cells to dodgeTiles, not requested or blocked movement. End the roll on every interrupt, death and transition. The final unit still protects the entire paid roll. Life Water never participates.
- Life Water extinguishes flames, clears plasm and registers elevation-specific consecration for 20 simulation seconds. Query isConsecrated before every new plasm deposit, including timed spells, skeleton drips and bombs. Apply healing or undead damage via existing actor/resource authorities, once per second, without faction checks. Undead retreat and surface visuals still need integration.
- Use the simulation clock in milliseconds and existing frame scheduler. Clear area effects on teardown. Persist only getState/restore values with the character, never actor references or in-flight tokens.
- PersistentGroundFire currently represents circles, not individual tiles. Migrate the owner to individually extinguishable surface cells with floor separation and authored campfire VFX. On an actual ground/support impact, a burning thrown torch must ignite an exact 3x3 footprint, not walls/actors.
- AdventuringTools registry and game.js own equipment and action routing; CharacterHeldTools owns shared PNG rendering. Existing jar_liquid.png is possible temporary art; dedicated jug and belt rig art preferable. Provide a third action without taking Interact. Pixel Probe should expose jug units, hit surface/vessel, roll protection and consecrated tile count.
- Temporary jar art, belt visual and consecration decals are integrated. Authored puzzle graph supports activator behavior liquidVessel with requiredLiquid, requiredLiquidUnits and liquidPartId (opening mesh ID). No generated puzzle template has been authored yet. Runtime input, physics, rendering, actor AI, and full CI remain unverified.

## Follow-up audit

Refill failure no longer expends a unit. Paid belt-water dodges clear current burning and kindling and reject duplicated roll-start notifications. Neutral noncombat NPCs have no Health resource yet; no artificial combat pools were added.

Arena spell plasm now uses separately removable cells sharing one geometry/material. Both ruin and arena deposits consult consecration before creating or refreshing covered surfaces. Tests exercise floor isolation, removal, contact and prevention.

Furniture Avatar Author exposes the required liquid, unit count, and intake part ID. The runtime bridge uses gameplay elapsed time rather than wall-clock time for consecration; paused updates no longer advance effects.

## Aiming and fallback support audit

The pour resolves a nearby sight-line target with a gravity-compensated trajectory and sweeps the actual trajectory again for obstruction. Retired receptacles cannot receive delayed liquid. The standalone plasm fallback respects ruin support height, floor coverage and solid/protected tiles, and consecration clears it through the same tile API.

Finite projectile radius may contact shaft floor voxels before the center crosses a dynamic support. Jug and burning-torch ground effects now recognize actual descending top contacts without treating wall and ceiling hits as floor impacts. The new test executes the shared production classifier.

## Jug gesture animation

The jug has a dedicated upright idle and three smooth holder poses. Pour tips forward (0.34 s strike), Splash flicks across the body (0.29 s strike), Empty fully inverts (0.46 s strike). The gameplay held-tool owner samples the gesture, applies species-relative positioning, then releases from the animated aperture. Stow, locks, dodge, death and scene changes cancel pending gestures; spent liquid and airborne droplets survive tool switches. No weapon idle fit may overwrite the jug pose. Pixel Probe exposes gesture phase, elapsed time, release status and sampled transform.

Switching into the jug also retires any previous weapon/torch swing, held-charge and procedural grip state; both stow adapters cancel pending liquid release immediately. The regression exercises cancellation even between strike sampling and release.

## Hronal refill basins

Small permanent ordinary-water bowls appear in approximately two thirds of eligible Hronal rooms, including stacked wings and native V50 stories. A bowl uses an actual exposed water mesh, never the stone rim. Candidate selection gives existing objects priority: all four corners, then adjoining wall tiles, then skip. Support, height-aware solid occupancy, hidden/low prop bounds, checkpoints and puzzle control reservations are checked at generation only. The Hronal Great Door receives the same gated wall checkpoint as Kanthic, and a refill bowl on the opposite flank whenever a clear supported position exists. Static shared resources are disposed with their owners; upper-story bowls use checkpoint visibility.

The follow-up placement audit indexes reserved prop bounds by tile and checks both possible checkpoint orientations before selecting the sanctum pair. Hidden chests and low plates retain their space; actual floor geometry and props on other stories do not falsely reserve the candidate. A fully obstructed door flank is skipped rather than overwriting geometry, and the debug list exposes the resulting basin count and location.

## Thorough basin audit

Merged upstream main into the feature branch (no main mutation). Exact reticle rays now select small water and vessel openings before physical mouth sweeps; added a test with deliberately divergent default aim. Floor checks verify center and four footprint points. Native V50 basins may use all actual rooms, and base room basins only use static generated support. Ordinary wall thickness no longer rejects true corner tiles. Semantic instanced furniture participates in the generation-only reservation index. Gesture release remains safe across synchronous HUD cancellation.
