# Wildlife food web (October 2026)

The wildlife food web extends the existing `updateHostiles` and `WildlifeSpawn` simulation, rather than adding a second combat or animation loop.

## Rules instead of three food factions

`docs/js/wildlife-food-web.js` exports `window.WildlifeFoodWeb.PROFILES`. A species may independently declare `hunts`, `forage`, `particles`, `fleeFrom`, and `guardFood`:

- **Nelk:** hunts Puktuk only. It acquires the nearest eligible live Puktuk within 13 tiles at a throttled interval, regardless of foliage-patch assignment. Being a carnivore does not mean it automatically targets every creature or player.
- **Puktuk:** non-hostile, grouped Western Slope foragers. Their food is *small burrowing animals in snow*, represented by a repeatedly generated nearby dig site, without spawning or allocating an actual prey actor. Puktuk flees when approached by predators or struck by Nelk, using collision-aware panic rather than an ordinary counterattack. Even when cornered it continues attempting escape; temporary nest defense remains a separate behavior.
- **Nazgraku:** non-hunting Northern Cliffs gatherers, in one extra three-to-five-animal forager group, independent of the two daily rotating Moot/Voorg-Ass herd slots. They seek existing wild berry bushes first (using `WildBerries.nearestAvailableBerry`, reservations, and `removeBerryBush`); otherwise, they assign a hidden tuber tile. They fight animals, bandits, and players that approach their food site and stop pursuing after the intruder leaves.

The old `diet` and `wildlifeRole` values remain compatibility hints for barn fodder, earlier species, and Porakaneki faction logic. They do **not** define the new selective hunting relationships.

## Forage cycle and visual parity

On a per-animal random stagger:

1. Choose a nearby collision-safe destination and bolt toward it using `moveCreatureToward`.
2. Play the **first Grehlr burrow dive** (0.5s), sharing its authored tilt/easing/squash through `HobunjiGrehlrBurrow.applyForagingDivePose`.
3. Reverse that dive (0.43s). Never transition to Grehlr's hidden underground attack, telegraph, or emergence.
4. Chew with two downward head bobs and staggered gaps (1.7–3.2s).
5. Repeat with a small independent pause.

The snow and dirt use the same `canvas.png`/shade-fill basis as Western Slope snow and Grehlr's dirt clods, but with separate white and dark tinted shared materials. Snow clods originate above the raised 0.22-unit snow micro-plateau. Per-burst clod count is capped at 14, with 200 particles maximum across all animals; all particles are updated through the existing per-frame wildlife tick even when their origin actor is visually streamed out.

During combat, fleeing, overnight den retreat, or herd sleep, normal creature state behavior wins; the dig pose is canceled rather than surviving across a fight. Inactive/distant actors advance the state machine without allocating clod geometry or GPU textures.

## NPC limitation

Actual combat-equipped NPCs (bandits/Porakaneki) use the existing actor-vs-actor damage route. Ordinary scheduled `npcWalkers` currently have **no creature Health/resource system**, so a defending Nazgraku **pursues and bites them nonlethally**, causing the existing collision-aware walker movement to flee the attacker until the threat expires. Their authored schedule then resumes. A full injury/death system for scheduled NPCs still needs a separate NPC-combat model.

## Integration and diagnostics

- `game.js`: food-web targeting before ordinary aggro, optional foraging branch after overnight den behavior, sprite pose before mesh sync, global particle tick, and cleanup on death.
- `wildlife-spawn.js`: independent forager group slots, Puktuk flight skirmish callback, and Western Slope Puktuk/Nelk den registration.
- `creature-genetics.js`: Puktuk no longer occupies the generic predator/farm-meat-diet category.
- `scripts/test-wildlife-food-web.js`: no-WebGL behavioral checks.
- `window.WildlifeFoodWeb.getDebug()` and `window.__farmLog` report hunting, defense, diving, chewing, and particle count for mobile-safe inspection.

**Future extension:** Convert additional species' inherited foliage-patch predator logic to explicit `hunts` / food-resource declarations when their biological food relationships are authored. Do not replace them with invented diets.

## Experimental activity-gated ambient hunts

Enable with `?activityGatedWildlife=1` on the game URL (default off; reload without it to restore the baseline). This first slice keeps existing acquisition scans and their order intact. Only after the native Nelk, grazing-predator or veteran path chooses a real opponent can it defer a new ambient encounter. Both actors must be uncommitted, ordinary data-only wildlife, outside the existing combat visual-release radius plus the search radius from all same-area players and ground companions. Special actors, active/committed targets, missing coordinates, remote-area scopes, unregistered maps and spyglass aiming retain the legacy path. No replacement target is selected when a hunt is deferred. The next native search interval retries normally. Resource ticks, movement, defensive reactions, existing attacks and projectile completion are unchanged directly; later world state can diverge intentionally because a new hunt did not start. The debug snapshot reports `wildlifeFoodWeb.ambientHuntGate` with counts of **actual encounter starts deferred**, not scan counts or measured milliseconds.

This removes subsequent pursuit/combat work, not acquisition scans. The gate only runs on a selected target when opted in; it adds no new actor-roster scan or frame loop. The effect and its overhead require matched native A/B before default-on: compare median/p95/p99 frame times, CPU (especially hostile update, attack/VFX and movement), deferred starts and visible behavior in Cloud Forest and Western Slope, day/night and near-player combat. Avoid comparing divergent evolving worlds without fixed seeds/routes and equivalent active populations. Disable if performance or visible behavior regresses.
