# HobunjiHollowUnity

Portrait system scaffold imported from `Oolnokk/ScratchbonesGame` (source commit `c5253f18223b425ec0ebbb39295b7b3fae452d8e`) with game-specific runtime/screens excluded.

## Imported portrait scaffold

- `docs/js/portrait-utils.js` and `docs/js/portrait-breathing.js` runtime code.
- `docs/config/species/**`, `docs/config/cosmetics/**`, and `docs/config/animations/breathing-default.json`.
- Portrait-related assets under:
  - `docs/assets/fightersprites/**`
  - `docs/assets/portraitsprites/**`
  - `docs/assets/cosmetics/**`
  - `docs/assets/hud/spriteopacitymask_cloud.png`

## Dev tools (docs/tools/)

The game is `docs/index.html` (+ `docs/game.js`, `docs/onboarding.js`). All tools target the game's real data interfaces:

- `docs/tools/map-editor/` — agnostic grid map editor with two categories (exterior / interior) for the farm, town, wilderness zones, and house interiors. Supports tiles, crops, world objects, processing furniture, decor, shared NPC Routes, legacy NPC path import compatibility, and map-to-map transition spots. Sends linked maps to the game as `hobunji_farm_layout_v3` (localStorage) and exports `hobunji_map.v1` JSON. The game consumes `routes` as shared navigation infrastructure, keeps `npcPaths` only as legacy data, and uses NPC schedules to pick target positions; NPCs beeline unless blocked, use Routes around blockers, and leave Routes once they stop improving progress toward the target. `transitions` remain gold ring markers that warp the player between maps.
- `docs/tools/character-studio/` — merged appearance + NPC database editor. Edits `appearance`, `equippedCosmetics`, `appliedDyes`; can write directly to the game's `hobunjiPlayerProfile` ("Set as my player"); manages `hobunji_npc_database.v2` records with live portrait and 3D PNG-plane previews.
  Selecting an NPC from the tools hub opens its Appearance pane. **NPC expressions & clothing patterns** edits the default expression and independent primary/overpass patterns per cloth layer, with a separate pattern dye. Use **Apply to NPC**, then **NPC Database → Save as Local Override** or download the database. These settings also survive appearance JSON export/import. After **Load player**, importing an NPC export restores its NPC target by ID, or by unique name for older exports; if no unique match exists, select the destination NPC before importing. NPC records store pattern overrides in `clothingPatterns.defaultClothing` and `clothingPatterns.forcedOverpassBySlot`; existing uniform emblems remain until explicitly edited. Multi-sprite garments expose the same inherited/fallback variant and separate cloth/trim roles as portraits. Metal garments offer a verdigris removal pattern instead of cloth dye, saved as the existing `smithTreatment` on the default clothing item and rendered in world and cutscene portraits. Each selected cloth or metal pattern has Placement controls for relative scale, X/Y offsets in raw sprite pixels, horizontal/vertical flip, rotation and Tile/Single repeat. Placement edits belong to that piece’s saved pattern snapshot and preserve repository frame/crop settings.
  NPC records may also set `restingExpression` to one of the expressions configured in `game.portrait.expressions.available`. World avatars, dialogue and cutscene stand-ins share this default. Dialogue lines or cutscene stages with an authored `expression` temporarily override it; subsequent lines and animation cards return to the default. The Cutscene Director uses saved local NPC overrides, including changes made while it is open.
- `docs/tools/house-piece-author/` and `docs/tools/wall-builder/` — asset-pipeline tools producing modular house pieces and FBSE6 wall GLBs/recipes consumed via `docs/js/WallBuilder.js`. Piece faces normally render via `wall`/`roof`/etc. tags mapped to brick/shingle materials in `docs/js/HousePieceGen.js`'s `buildGroupFromPiece`; two more tags, `canvas` (flat unshingled/unbricked cloth) and `doorOpening` (flat unlit black, for a dark cutout showing through), were added for `docs/config/pieces/researchers-tent.json` — a hand-authored A-frame tent piece (two full-height sloped canvas panels + a closed back gable + a front gable with a black door triangle bordered by four canvas frame quads) referenced from the `housePieces` asset index. Both new tags are also authorable from the tool's own face-tagging UI, not just hardcoded for this one piece.
- `docs/tools/locale-editor/` — authors "locales": small, irregular hand-painted footprints (e.g. the Great Fey shrines for Banubu, Hiki-hiki, Mother Rahayobi, and Old Man Nohuknuk, plus Leaf & Pahu's House and the Researcher's Tent) meant to be stamped into the procedurally generated wilderness zones without overlapping generated terrain. Only painted cells belong to the locale — unpainted cells inside the working canvas are "open" so the wilderness generator's own terrain shows through there; the amber outline in the tool marks that blend seam. Exports `hobunji_locale.v1` JSON (tiles use the same tile-type vocabulary as `docs/tools/map-editor/`'s exterior maps) plus objects, named NPC anchors, wilderness-path connectors, and placement rules (allowed zones, clearance buffer, flat-ground requirement). Starter locale files for the six named story locations live under `docs/config/locales/`, indexed by `docs/config/locales/index.json`.
- `docs/js/wilderness-map-generator.js`'s `stampLocales` places every `great_fey_shrine`- and `story_poi`-category locale into a zone during a Tothal Shift: it reserves a flat, clear rectangle (footprint + clearance buffer) via the generator's existing occupancy system so nothing else can overlap it, paints the locale's own tiles into the live grid, and registers a `structure` object with a `pathAnchor` so `generatePaths()` routes a path to it like any other landmark — exposed as `workspace.localeInstances`. `docs/game.js`'s `performTothalShift` feeds each zone the locales not yet successfully placed elsewhere this shift, so a singleton locale lands in exactly one of the four zones. A locale's `placement.allowedZones` can restrict it to specific zones, and `placement.sameSectorAsEntry` (used by the Researcher's Tent, restricted to `map_northern_cliffs`) constrains it to the same one of nine equal sectors as that zone's entry gate that shift — exact-sector placement isn't always possible on genuinely cliff-choked terrain near the entry corridor, so it falls back to the closest available spot in the whole zone rather than a uniformly random one. Leaf & Pahu's House is the one locale **not** stamped this way — it already had a fixed, non-relocating anchor via `TOTHAL_PRESERVED_TRANSITIONS` (a real building interior is meant to be authored there later), so it's listed as a constant in `FIXED_LOCALE_LANDMARKS` instead. The Researcher's Tent's own preserved transition now instead tracks wherever `stampLocales` actually placed it that shift. `requiresFlatGround` only verifies the *raw* generated height was uniform across a locale's footprint — it says nothing about whether those tiles carry a `plateauGroupId` from whatever terrain was there before, or what's just outside the locale's own edge. `docs/js/terrain-preview.js`'s `mergeZoneTilesInto` (which every zone scene's terrain actually renders from) reclassifies a plateau-tagged tile as a sloped/incline "ring" cell purely from adjacency to a differently-grouped (or ungrouped) neighbor, regardless of its own raw height — so a locale placed on/against a plateau (which "Northern Cliffs" terrain is dense with) could carry a stale tag straight into that reclassification and render as solid cliff geometry the flatness check never would have flagged. Rather than always flattening a locale to ground level to dodge that (which would visually sink it below a real plateau it's genuinely sitting on top of), `stampLocale` samples the ring of tiles just outside its placement rectangle for the majority matching-height `plateauGroupId` and adopts it on every locale-painted tile, folding the locale into that plateau's own mask as interior cells — the ring boundary `mergeZoneTilesInto` computes then lands on the locale's own outer edge instead of cutting across its middle. A locale can opt out via `placement.groundOnly` (exposed as a checkbox in the locale editor) to always render at flat ground level regardless of what it lands on, for content deliberately meant to read as a cut into the landscape.
- Garanki Gabu (the Researcher's Tent's NPC) only has schedule stations that get registered once the (fire-and-forget) Tothal Shift finishes stamping his tent, which hasn't necessarily happened yet when `spawnScheduledNpcs()` runs at module init. `spawnScheduledNpcs()` defers any NPC with no resolvable schedule target and retries via `_retrySpawnDeferredNpcs` (every 1s, up to 30 attempts) until the shift catches up, so an NPC is only ever *created* once there's a real station to spawn at — but this only works if an unresolved schedule actually reports back `null`. Garanki's `scheduleHooks` used to carry a `defaultPosition: {c:20, r:20}` safety-net fallback (added to fix an earlier, different bug: he wasn't spawning at all) — but a fallback that always resolves to *something* means `resolveNpcScheduleTarget` never returns `null` for him, so the deferral above never triggered: he'd spawn immediately at that arbitrary tile before the tent even existed, and once his schedule re-resolved to his real (and correct) station a moment later, he'd have no way to actually get there — same-zone movement only knows how to beeline or follow an authored route, neither of which spans ~150 cliff-choked tiles with no route network in a wilderness zone, so he'd sit there permanently `idle`, correctly *aware* of where he should be but physically unable to path there. `defaultPosition` has been removed entirely — now a `null` target defers him properly, so he's never created until his real, already-nearby station is available and no pathing across the map is ever needed. (One station still had its own registration gap: `station_researchers_tent_sleep` lives in `config/maps/map_i_researchers_tent.json`'s own `npcStations`, only registered once `loadBuildingScene('map_i_researchers_tent')` runs — normally lazily, the first time a player walks in. `performTothalShift` now proactively calls it itself, right after registering the tent's desk/statue stations, so that station is never the one left unregistered either.)
- The wilderness map: a per-zone fog-of-war (`_zoneLayouts`-scoped, revealed in a radius around the player, wiped whenever that zone's Tothal year goes stale) drives a top-left minimap widget (visible only inside a wilderness zone — this corner is otherwise empty while the player's Health, Stamina and Footing use the on-screen vitals bars rather than ground-projected resource rings) and a full "🗺 Map" tab in the pause menu (press `M`), both in `docs/game.js`/`docs/index.html`/`docs/style.css`. Discovering a locale (walking within the reveal radius) permanently flags it as found in `hobunjiSaveMeta` — the map always draws discovered locales from their *live* current placement rather than a remembered position, so a shrine's marker still tracks it correctly after a later Tothal Shift moves it. A locale can also set `placement.alwaysVisibleOnMap` (used by the Researcher's Tent) to show up on the map from the start, without needing to be discovered first. Garanki Gabu specifically is drawn as his own live portrait (the baked head-with-cosmetics canvas from `makeNpcWalker`'s `avatarFrontCanvas`, the same image his dialogue portrait uses) rather than a plain dot, on whichever zone tab he's actually in right now.
- **Root cause of the tent/Garanki bugs surviving several rounds of fixes**: `_loadTownFromWorkspace` (loading `config/town-workspace-v1.json`) had its own legacy code, predating the Tothal Shift procedural generator, that also called `_zoneLayouts.set(zoneId, ...)` for all four of `EXTERIOR_ZONES`' zones — using a hand-authored layout from *before* the locale-stamping/tent-piece/NPC-schedule system existed (that layout's own "Northern Cliffs" data included a fake placeholder tent building and a hand-placed "Garanki's Bluff" plateau submap with no real NPC). `performTothalShift`'s own `_zoneLayouts.set` for the same zones ran later at world start, so the two competed for the same map with no visible sign a conflict was even happening — depending on load timing, the player could easily end up standing on (and testing bug fixes against) the stale hand-authored version the whole session, explaining why fixes to the dynamic placement/rendering code appeared to have zero effect. `_loadTownFromWorkspace` now skips building a zone layout entirely for any `EXTERIOR_ZONES` id (`performTothalShift` owns those completely); every other exterior map still goes through the static path unchanged, and town's own authored gates into the four wilderness zones are unaffected since the zone-id set they're classified against isn't the thing that changed. Separately, `config/town-workspace-v1.json` also still carried a stale `map_i_researchers_tent` map-editor stub (6×6, no furniture) whose one transition sent the player through `enterBuilding('map_northern_cliffs', 0, 0)` on exit — treating the wilderness zone as if it were a building interior and landing them at the zone's raw origin corner, almost always inside boundary/escarpment terrain. `loadBuildingScene`'s `_wsOverride` mechanism (source-of-truth override for building interiors, keyed by map id) unconditionally preferred that stale stub's transitions over the real authored `config/maps/map_i_researchers_tent.json` interior's own `exits[]`, regardless of anything fixed on the dynamic-generation side. Removed that stub entirely (and its now-orphaned reference from the static Northern Cliffs entry) — `loadBuildingScene` now uses the authored interior's own exit untouched.
- The Researcher's Tent's exterior mesh is rendered via `zoneData.buildings` (`docs/game.js`'s `performTothalShift`), keyed off `locale_researchers_tent.json`'s `obj_structure` (now `w:3,h:3`, matching `researchers-tent.json`'s actual 3x3 footprint — a smaller authored footprint here used to let the desk/statues overlap the rendered tent). The player-facing "enter the tent" trigger tile is derived from that structure's own footprint edge (one step off whichever side `TENT_DOOR_ROTATION_BY_SIDE` turns the door to face), not from the locale's path connector — the connector only marks where the wilderness path enters the *locale* (see `stampLocale`'s `pathAnchor` use of it), which can sit several tiles away across a clearing, so using it directly as the interior-transition trigger used to place that trigger nowhere near the actual door. The interior itself is a real authored `hobunji_building_interior.v1` map (`docs/config/maps/map_i_researchers_tent.json`) with a new `wallStyle: "canvas"` (flat cloth-colored panels via `buildCanvasWalls`, alongside the existing `"cavern"` rock-wall style) instead of falling back to the generic brick-walled placeholder room every other unauthored interior gets. Garanki's `station_researchers_tent_sleep` lives inside that interior file (not the exterior zone) so his 20:00–08:00 sleeping rule doesn't stand him inside/behind the opaque exterior tent mesh. His `scheduleHooks` also carries a `defaultPosition` fallback now — `spawnScheduledNpcs()` runs at module init, before the fire-and-forget Tothal Shift has registered any of his dynamically-stamped stations, and previously had no resolvable target at all at that point, so he was silently skipped and never spawned; the fallback just needs to resolve to *something* until the shift finishes and his `update()` loop (which re-resolves his schedule every frame) retargets him to the real station on the very next frame.
- `docs/tools/index.html` — hub that embeds the tools with an NPC database sidebar.

## Runtime NPC avatar demo pipeline

- `docs/js/npc-avatar-preview-utils.js` turns an NPC export or profile into a portrait profile and renders it to an in-memory transparent canvas through `renderPortraitProfile()`.
- `docs/js/png-plane-avatar.js` feeds that canvas through the PNG reference pipeline's single-plane path, building a temporary Three.js `Group` with a front portrait plane and a rear silhouette plane. It does not export a GLB; the generated object is meant to stand in as a demo NPC model at runtime.
- Three.js module URLs and temporary plane defaults live in `docs/config/scratchbones-config.js` under `game.assets.pngPlaneAvatar`.

## Tools (pinned)

[`docs/tools/index.html` @ 8eb721d](https://rawcdn.githack.com/oolnokk/hobunjihollowunity/8eb721d477016c11b55c2c9df5d4c9b3177157ec/docs/tools/index.html)

## Setup note

Serve this repository as static files and load portrait scripts from `docs/js/` so the runtime can fetch configs from `docs/config/` and image assets from `docs/assets/`.

## Rendering: start at the visual render pipeline map

[docs/architecture/visual-render-pipeline.md](docs/architecture/visual-render-pipeline.md) is the map of a frame: every pass in order, who owns each visual system, the named layer registry (`js/render-layers.js`), render-time presentation hooks (`js/render-hooks.js`, which replaced ten of the ~25 `renderer.render` monkey-patches; the rest are listed there) and render scopes (`js/world-render-pipeline.js`). `WorldRenderPipeline.captureFrame()` then `.lastCapture()` lists every native render of a frame with its pass, layers, target and draw count.

Character visuals (held items, hands, pants, shoulder pets, terrain and weather response) are written for every character — player, NPCs, enemies, creatures, companions — through `js/character-visuals.js` (enumeration + coverage table, `CharacterVisuals.audit()`) and `js/character-held-tools.js` (weapons use the holder's own mastery and metal). To measure rendering on a real device, use Settings → Dev Tools → **Render A/B benchmark** (copies fps and render time for as-shipped / hooks-per-pass / outlines-off).

## Rendering: ground x-ray and translucent water (regression contract)
Shell outlines for registered held/foot x-ray objects inherit the same ground-visibility exception: they can show through classified walkable ground, while walls, furniture, rocks, snow and water remain occluders. The shell replay restores the ordinary depth buffer before later outline passes.


Use the shared [Surface Occlusion Composer](docs/js/surface-occlusion-composer.js) for surface categories and effect policy. Held-object and shell-outline replay are the first consumers; hats, portrait planes, chatheads and other x-ray effects should migrate to it rather than define new per-effect exceptions.

Read [Held-object/water depth compositing](docs/architecture/held-object-water-depth-compositing.md) before changing the game renderer, water/slush materials, terrain depth, PNG-plane hands/weapons/feet or outline passes. **The ordering is essential:** draw held objects against reconstructed solid depth, restore base grass/path depth **without color**, then tint submerged held pixels with foreground water/slush, then restore water/slush depth without color. Restoring grass depth *after* tint previously caused ragged teal floodwater to appear through elevated opaque grass despite otherwise-correct water and terrain materials. The architecture note includes the two confirmed Pixel Probe examples, diagnostics and a regression checklist; `scripts/test-town-render-hotpaths.js` enforces the stage order and the shared surface rules.

## Wilderness bedrock: no see-through holes

`docs/js/wilderness-bedrock.js` (`window.WildernessBedrock`, called from `buildZoneScene` right after the plateau mesas) adds one persistent, one-draw-call cliff-material mesh under each wilderness zone. Plateau mesas, the route apron and carved water beds are top-only heightfields streamed in 16x16 chunks, so anything they don't cover used to show the scene background: hairline cracks between cliff-face quads, the empty column under a river/stream/waterfall bed where it drops to a lower tier (behind the water sheet), and unstreamed chunks seen through water, which is a map-level mesh. The bedrock is a stepped heightfield (one cell per tile, the 3x3-neighbourhood minimum ground height minus 0.9, so it never reaches a real surface) with risers wherever neighbours differ, plus a backing wall on the shared edge behind every water cell that sits above a lower neighbour. It uses the plateau's cliff-slot material (repeating world-UV carved PNG, slightly darkened, `polygonOffset` so coplanar real surfaces always win). To check for holes, render a zone with a magenta `scene.background`, no fog and a steep camera, and count magenta pixels (wait for `WildernessChunks.snapshot()` to report an empty queue first, or unloaded chunks read as holes). `scripts/test-wilderness-bedrock.js` covers the geometry invariants.

## Camera: Shoulder Cam is the default

The over-the-shoulder camera (`Settings → Camera → Shoulder Cam`, `docs/game.js`'s
`s_shoulderSurf`/`SHOULDER_SURF_MODE`) shipped as an experimental toggle and has
graduated to the standard camera — it now ships on by default and is no longer
labeled experimental in Settings. It's a close, near-eye-level view: mouse looks
around freely (Pointer Lock on desktop), WASD moves relative to where you're
looking rather than the camera's fixed azimuth, and separate horizontal/vertical
framing offsets (also in Settings) ease between a default and a combat stance so
a drawn weapon/tool doesn't sit in the middle of the screen. The plain fixed
follow camera is still reachable by unchecking the toggle.

## Southern Cloud Forest fog

The Southern Cloud Forest (`map_southern_cloud_forest`) uses denser white
fog and a **shorter camera-forward vegetation corridor** than the other wilderness
zones. The Cloud Forest-specific corridor remains configurable for performance tests:

- **`fogDensity: 0.055`** vs. every other zone's shared `0.018`, read by
  `buildZoneScene`. Thematically, a *cloud* forest with no clouds in it was an
  obvious gap. `fogColor` is white (`0xffffff`) instead of every other zone's
  dark tint, so the mist reads as bright overcast weather rather than gloom.
- **`vegCullRadiusTiles: 30`** is the initial dev slider setting. With the
  short-directional toggle enabled, it produces a 21-tile forward corridor,
  9.6 tiles on either side and a 2-tile rear margin (versus the normal
  42-forward / 15-per-side corridor). The visibility gate uses XZ bounds for
  tall trees instead of extending the horizontal reach by their full height.
  The outer corridor bands fade tree opacity and omit their outline passes.
  Disabling the toggle restores the ordinary camera-forward corridor; it
  does **not** enable the old player-centered 30-tile circle.
  `CloudForestTreeBatcher` uses the same corridor gate in baked-tree mode,
  so its fog-frame refresh cannot restore groups hidden by the vegetation
  culler. Fog-cylinder radii remain independently adjustable.
- **`docs/js/cloud-forest-fog.js`** (`window.CloudForestFog`) adds three
  large, translucent white cylinders centered on the player — scaled to
  0.42×/0.70×/1.00× `vegCullRadiusTiles` — that the camera always renders from
  the inside (`THREE.BackSide`). A flat per-pixel `FogExp2` alone reads as
  computed haze; real geometry the camera sits inside of gives the mist actual
  visual presence, drifting and layered on top of (not replacing) the
  ordinary fog. Each layer is textured with a procedurally-painted white
  "spray paint" `CanvasTexture` (soft random blotches, wrap-seamless) used as
  a fallback — the module also tries `assets/textures/cloud_forest_mist.png`
  first and upgrades to it transparently if that asset ever shows up. Follows
  the same self-contained `window.<Namespace>` + `init(deps)`/`update(dt)`
  module shape as `docs/js/rain-planes.js`, and is wired into the same
  per-frame update tick in `docs/game.js`.

## Outlines are fog-aware; the furniture seam pass is off

`shellOutlineMat` (`docs/js/world-render-pipeline.js`, formerly in `game.js`; the inverted-hull "Shell Outlines" pass —
the dark border on rocks/crops/terrain steps) now declares `fog: true` and
merges in `THREE.UniformsLib.fog`, so it mixes its black line toward whichever
scene's actual `fogColor`/`fogDensity` is active based on distance, by hand in
its own vertex/fragment shaders (the built-in `fog_vertex`/`fog_fragment`
chunks assume a view-space variable named `mvPosition`, which this shader
calls `viewPos`, so the same math is written out explicitly instead of using
`#include`). In the Cloud Forest specifically, this means an outline far
enough away to already be swallowed by the white mist now actually fades
into it instead of staying a crisp black line poking through.

Two other, separate outline sources existed alongside the shell pass:

- **Screen-space depth-edge outlines** were removed in September 2026.
  The PNG occluder pass writes silhouettes into the depth buffer so 3D
  shells behind sprites are hidden. It has no color output.
- **Furniture material-seam outlines** (`_markFurnitureEdgeId`/the
  composite shader's `idEdge` — catches boundaries between two touching
  parts of the same furniture group, e.g. a chair leg against its seat) had
  no Settings toggle at all and simply ran unconditionally whenever Shell
  Outlines was on. It's now gated behind a new `s_furnitureSeamOutlines`
  flag (`docs/game.js`), defaulted to `false`: it isn't fog-aware like the
  shell pass above, so leaving it on would keep drawing crisp seam lines
  straight through the Cloud Forest's mist. The render pass that builds its
  source buffer is skipped entirely while off (not just hidden), and a new
  `uSeamOutlinesOn` uniform zeroes its contribution in the composite shader
  regardless of that buffer's contents.

Outline numeric/color tuning — shell/target-highlight line
thickness, the ally/hostile highlight colors, the furniture-seam ID palette
(hue step/saturation/lightness), the seam color-distance and occlusion-depth
thresholds — now lives in
`docs/config/outline-rendering.json` instead of being baked into the shader/
material literals, following the same pattern `atmosphere-lighting.json`
uses for `CloudForestFog`: `docs/game.js` creates every outline material with
built-in defaults (`OUTLINE_RENDERING_DEFAULTS`) so rendering never blocks on
the fetch, then `loadOutlineRenderingConfig()` overwrites the live uniforms/
materials in place once the config loads.

## Enchantments, Immundanity, Attunement, Harlyao relics

- `docs/js/combat/combat-attack-events.js` — every player attack module
  publishes one context (`prepare` → `hit` per target → `defensive` for real
  blocks / iframe near-miss dodges). Cross-cutting systems read or scale that
  context instead of re-deriving combo steps, Quick Attack bonuses, full
  charge, flurry hits, or near-hit proximity.
- `docs/js/combat/combat-enchantments.js` — data-driven Base (≤2 per weapon)
  and Flourish (≤1 per loadout slot) enchantments, planar alignment,
  Immundanity (`|Tothal−Hronal| + |Kanthic−Ohthic|`), enchantment/mastery
  power multipliers, and all balance constants in `TUNING`. Stored in
  `gearInventory.weaponEnchantments`; Garanki's unlocks in
  `gearInventory.enchantmentUnlocks`.
- `docs/js/combat/resource-system.js` — Enhanced Resources
  (`ENHANCED_RESOURCE_DEFS`: conversion rate, priority, action-specific
  benefit/tempo) resolved by one `resolveEnhancedResourceTransaction` used by
  Stamina spending, Footing loss, direct damage and DoT ticks. Also the
  stat-modifier provider hook trinkets use for max/regen.
- `docs/js/combat/companion-offense.js` — one multiplicative aggregator for
  companion damage/Footing/affliction (Engraved Whistle × Sicced).
- `docs/js/trinket-system.js` — trinkets share an 8-point Attunement budget
  (no slots). Definitions are data: `stats`, combat `perkRanks` (bonus ranks in
  the existing perk tree), `companion`. Stored in `gearInventory.trinkets` /
  `equippedTrinkets`. Town Icons sell at Funji's; Harlyao trinkets drop from
  ruin dungeon chests (`trinket_<id>` loot entries); the Engraved Whistle is a
  Porakaneki daily-gift return (high Favor gains can roll unique rewards).
  Trinket percentage effects, whether bonuses or drawbacks, add relative to
  their unmodified baseline rather than multiplying each other (minimum final
  multiplier 0.1 for stacked reductions); other stat providers retain their
  separate stacking. BanditCombat draws enemy trinket loadouts once per spawn
  from this same catalog using `config/bandits/bandit-gang-config.json`
  rank/tier odds, up to three on captains. Enemy modifiers are cached per
  actor; the normal resource system and shared hit scaling apply them in combat,
  and the Testing Arena log exposes `trinkets=` for mobile inspection. This
  changes enemy combat equipment, not their guaranteed corpse loot.
- `docs/js/combat/combat-bandit.js` and `docs/js/combat/ranged-weapons.js` —
  ordinary bandits now see foes from farther away, pursue them more decisively,
  and maintain short coordinated standoff rings rather than drifting at 55 px/s
  when a foe retreats. Chase speed starts at 290 px/s plus 6 per wilderness
  danger tier and rank bonuses, before existing armor/debuff movement modifiers;
  aggro begins at 8.5 tiles and leash at 16 tiles (plus rank bonuses). Ranged
  bandits close ground beyond projectile range and between shots. Backstab
  Flick fighters actively orbit behind their foe, with a two-second attempt and
  retry timeout so a continuously turning target cannot stall combat. Exhaust
  Cutter and Mercy Spike only roll when *their own* bonus condition holds,
  scaling from 20% at tier zero to 83% at tier seven; Backstab Flick takes the
  hit when it earns the behind condition. Non-bandit special humanoids and mine
  encounters retain their existing chase/orbit behaviors. Four stable melee
  approach sectors (front, left, right, rear) follow the opponent's facing,
  with the rear preferentially claimed by Backstab Flick wielders. Only one
  fighter per target may run a committed melee windup/strike at a time; its
  turn frees immediately after the resolved hit, without waiting for the
  weapon's cosmetic recovery. One other fighter may prepare a visibly held
  Charged Breaker alongside that attack. Its charge uses the existing shared
  weapon pose, then converts to the actual staged Charged Breaker when the
  turn opens, with a timeout so blocked preparers cannot starve the gang.
  A ready charge only gets priority within its actual safe strike reach.
  Canceled charges restore authored idle weapon/hand stances, and both the
  Light/Heavy stance adapter and dodge AI recognize the separate charging
  phase. Fey Hyped double-strikes keep the turn through their second physical
  hit. Counter Shield ripostes obey the same attack serialization. Both
  close-in slots and outer waiting rings use WeakMap actor lookups with
  frame-batched stale cleanup rather than repeated global scans; changing
  to ranged/flask/staged combat releases stale melee assignments immediately.
  Non-bandit special humanoids still use the original two-angle slots.
  Testing Arena logs `tactic=`, `quickChance=`, `chasePxS=`, `flankT=`,
  `sector=`, `attackOwner=`, `chargeOwner=`, and `chargeT=` for mobile diagnosis.
- `docs/js/harlyao-relics.js` — boss-vault chests can drop a *bound* Harlyao
  Longsword/Broadsword with random, partial enchantments into the world
  inventory. Garanki Gabu (researcher's tent, "Shop") unbinds it for a fee,
  which moves it to gear and teaches him its enchantments (Flourishes per
  enchantment × slot) so he can apply them to other weapons for more.

## Town Value perks: Slagothim caravans, carpentry tiers, sale prices

Town Value (raised by extending the mine ladder, `docs/js/town-mine.js`) now pays off in three ways:

- **Slagothim trade caravans** (`docs/js/slagothim-traders.js`). From Town Value 1, a seeded daily roll (15% at TV 1, +6% per TV, capped at 70%; one caravan on the roads at a time, two from TV 5) brings 3–4 Slagothim up the **southern road**, a second road mouth that `wilderness-map-generator.js`'s `chooseTradeExit` carves on the Southern Cloud Forest's south border (`tradeExitSide`). That border is where the playable region ends. A caravan follows the roads: it stops at a Porakaneki camp near the Cloud Forest road, sets up at the town market for four hours, then usually travels out to one other zone's Porakaneki camp and back before heading home. It walks only between 06:00 and 20:00. Routes come from a weighted A* over each zone's folded tiles: road tiles are cheap, open ground costs more, fords and cliff walls cost much more, and trees and rocks block. The simulation is abstract everywhere; members become real `makeNpcWalker` walkers (Talk + **Trade**) only when the player is in the same area within 70 tiles. Stock is rolled once per caravan: out-of-season fish and seasonal produce, sometimes ordinary metal bars, and bars above the Town Value metal ceiling (usually 0, sometimes 1, rarely 2). Rarely it includes a Harlyao trinket or a bound enchanted Harlyao blade, which Garanki unbinds. Everything is priced at about 2.2× sale value.
  - *Why nobody needs to hunt them:* arrival is announced at the region entrance with an ETA to the market, and the market stop is long and announced. Stock is fixed for the trip, so catching them on the road gets nothing the stall wouldn't. In the same zone you are told when they pass your nearest stretch of road, and a ⚖ compass marker appears within 60 tiles.
- **Carpentry tiers.** Larger barn plans, incubator additions and Medium/Large processor plans need Town Value 1/2 at Dzibim's (`minTownValue` in `config/shops/shop-stock.json` and `config/farm-specializations.js`). Farm presets still grant any tier.
- **Sale prices** rise +3% per Town Value, capped at +30% (`TownMine.salePriceMultiplier`/`applySaleBonus`). This covers the shipping box, store sales, and livestock and Nursery sales.

## Town Mine depth: headroom, keystone chambers, planar bands

Cavern ceilings rise gently with depth (`TownMine.ceilingHeightForFloor`: floor 1 = 1.00x, floor 61 = 2.40x, ~3.08x at 90) and deeper bands add local vaults; keystone floors (10..90) vault the chamber sanctum so the Great Door fits. `CavernGenerator` flattens the floor band of tall sculpts back to baseline height (`flattenTallFloor`) and exposes `roofHeightAt`/`floorHeightAt` for generation-time sampling. `scripts/test-mine-cavern-headroom.js` raycasts real carves.

Floors 61..90 are planar bands. `js/underground-environment.js` (`window.UndergroundEnvironment.describe(areaId)`) is the one descriptor every darkness/hazard system asks for `{ kind, tradition, mineFloor, mineTier }`; ruins report their lich tradition through it, so `cloud-forest-fog.js` applies the same Tothal/Hronal/Kanthic darkness, tint and lantern policy to both. `js/planar-surfaces.js` holds the ice caps, icicle clusters, ice traction, lava shader/geometry and plasm surface/immersion math extracted from the ruin lich themes; `js/mine-planar-environment.js` plans (pure, in `TownMine.synthesizeFloorMapData`) and runs Tothium ice + roof-hung icicles, Hronium lava streams that a plain unbuffed jump (`PlayerAirMotionConfig.BASE`) always clears, and Kanthium plasm puddles (pull, visible sink, fire/holy-water cleansing). Hazard tiles never receive rocks, enemies or descent holes. `scripts/test-mine-planar-environment.js` covers all three bands on real carves.

Planar floors replace the ghouls with **tradition-themed Mao'ao skeletons plus a planebent Skeeri flock** (9–15 enemies in all on 61–70, 12–18 on 71–80, 15–21 on 81–90). The skeletons go through `MinionCombat.makeEntity({ ruinTheme })`, so they get exactly the ruin Harlyao skeletons' tradition paint, Tothal/Hronal back stalagmites, Hronal lunge fire and Kanthic plasm drips (`MinePlanarEnvironment.addTimedPlasm`, 5 s), applied to the Mao'ao body. Floors 11–60 add **natural (non-planebent) Skeeri** beside the ghouls: earthy coats, no glowing eyes, one genotype per floor, and one nest of 1–3 babies of that genotype (`DenNestSystem.registerExternalNest` hold-to-take; taking a baby alerts the floor's brood via `SkeeriRuins.alertFlock`, a den without a mother). Planebent nests never appear in the mines. `TownMine.encounterPlan` rolls the total and the humanoid:Skeeri split (20–80 %) per visit. `js/mine-skeeri-flock.js` plans it once per visit: per-tile flight clearance (carved floor + local roof from the real mesh), 2–4 spread-out roost regions away from the arrival tile, validated hover points with a clear line to their region, and exactly three genotypes assigned one per bird. Its cave adapter (ground, roof, rock walls, straight-segment test, safe recovery, corpse landing) is the only collision authority the flock uses; `SkeeriRuins.mountFlock` runs it on the ruin's shared flight engine (no ground AI), staggering dives (≤3 at once, ≥0.45 s apart). Baked Skeeri sprites/GPU textures are now cached per genotype+pose and reference counted (`FlyingAnimalRig.create` accepts caller-owned `sharedTextures`), so birds sharing a coat share textures. Floor encounter spawning (Grehlr, the Ghoul roster and the flock) lives in `js/mine-floor-encounters.js` (extracted from `game.js`; `scripts/test-mine-floor-encounters.js`). Kills count toward descent like ghouls; `SkeeriRuins.flightLandingY` lands downed birds on the carved floor. `scripts/test-mine-skeeri-flock.js`.

## Downed companion, downed player (Second Wind), companion resilience perks

- `docs/js/companion-downed.js` (`window.CompanionDowned`): a player companion at 0 Health is *downed*, not killed (`transitionCreatureToDeath` asks `tryDown` first). It rises on its own after 60 s (Quick Rally perk: up to 50% sooner) beside its master, or by a held Interact on it (shared `corpse_hold_loot` hold contract; base 4 s). The owner dying and respawning, Return to Camp / Return to Farm, or a held Interact on a Root Totem (base 3 s; only offered while a companion is down) revives it and brings it to the owner. A downed owner can do the held revive too, but only from right beside it (1.3 tiles). State is keyed by Stable id so it survives area changes.
- `docs/js/player-downed.js` (`window.PlayerDowned`): lethal combat damage and bleeding/burning/poison ticks put the player down (10 s bleed-out, 20 s bar) instead of respawning. Enemies disengage from a downed player (`player._downed`), and nothing that hits them shortens the timer. While down: crawl at 30% speed, ranged weapon only (`useActiveAction`, `performDodge`, `Combat.input` are gated), and the death of a hostile creature damaged by the player or their companion gives Second Wind (half Health), even if an NPC lands the final blow or a lingering affliction kills it. A ranged hit while down focuses the companion on that enemy. Drowning/hazard/scripted deaths still call `respawnPlayer` directly.
- `docs/js/companion-command-wheel.js` (`window.CompanionCommandWheel`): while downed, holding Action 3 opens the shared command wheel to order the companion to **Fight** (get a kill for Second Wind) or **Revive me** (run over and fill the bar: 1.4 rally-seconds per second against a countdown of 1; Nursing Instinct, Urgent Paws and Warm Vigil improve it). The order is remembered for the session.
- `docs/js/player-crawl.js` (`window.PlayerCrawl`): the downed player's procedural **left-side lean crawl**. A player-only composer channel (`crawl`) sets the body's absolute yaw so the head points along the crawl heading and rolls the body 68° onto its left flank; the equipped tool only gets a translation-only world channel (`crawl-weapon`), so neck and weapon aim stay on the camera. The left hand is claimed through `HobunjiFreeHandPose` (read by `procedural-hand-frame-driver.js`; the right hand keeps the weapon) and runs a reach -> grab -> pull cycle built on the Overhead Punch dance arm (two resting arm lengths of reach, sin^0.45 snap, ~20 degree tilt at full extension; the hand stays planted while the body slides toward it), the legs are posed with `applyRecordedLegPose` (top leg tucks and kicks, bottom leg trails). Speed follows the arm pull (one stride per cycle); inputs more than 55° off the reach axis cannot be crawled, so the body pivots first (a 180° input is a u-turn).
- Recorded ragdoll/prone leg poses are avatar-local, so channels flagged `absoluteLegs` (the `ragdoll` channel) tilt only the body: the composer keeps the leg group's orientation and applies just the summed translation. Before this the legs were rotated twice and the feet hung ~0.7 above the ground.
- `docs/js/stable-companion-resilience.js` (`window.CompanionResilience`) owns the offense/defense/revival/Guardian Fury/owner-rescue perks appended to the companion training tree and every number they produce. Held-revive perks multiply: Heel to Master (owner only) x Rallying Presence (anyone) = 0.5 x 0.5 = 75% shorter at max.

## Honeyfuzzle swarms, hive stumps and the Honeyfuzzle House

Honeyfuzzles are hummingbird-like swarms: one creature entity drawn as an instanced flock with the new fly1/2/3 sprites softly blended together at staggered wing phases. Each bird's tailfeathers always layer underneath the body (primary pigment unless an expressed tailfeathers allele provides secondary color), with optional spectacles drawn above. They are always Medium (companions), live in hollow hive stumps in the wild (one long hold gives exactly one queen plus honey, then the stump collapses) and, on the farm, in a 1x1 Honeyfuzzle House bought from the carpenter instead of a barn or incubator. See [docs/architecture/honeyfuzzle.md](docs/architecture/honeyfuzzle.md).

## Dev Companion window

Settings → **Dev Companion Window** (or `window.DevCompanion.open()`) opens
`docs/tools/dev-companion/` as a second window tied to that one play session
(a per-tab session id carried on a BroadcastChannel; it reconnects across the
game tab's reloads and ignores other tabs). A separate read-only discovery
channel supports **Find Games**: it lists other same-origin game tabs and the
build URL each is running, including commit-pinned GitHack builds. Switching
is **always manual** — even if just one game is found, the companion stays on
its current session and URL until you press **Switch**. The selected game
supplies the exact companion URL and session ID; the companion navigates to
that build when switching. Disconnected companions can still use Find Games.
Only game builds with discovery support, on the same browser origin/storage
partition, can be found; ordinary websites cannot enumerate arbitrary tabs.
On loading a selected session, the companion also adopts its popup window name
so the game's launcher can reuse it when browser window-group rules allow it.
If two game tabs share the same cloned sessionStorage ID, discovery marks the
session as ambiguous and disables Switch to avoid sending commands to both tabs;
open the intended game in a fresh tab and scan again.

It is laid out around context: the header always shows who/where/when you are
and what's active (conversation, Map Edit session, paused autosave) with
⚡ Quick Save / ↺ Load buttons, and "Follow game" jumps to the tab that matches
what just started.

- **Now** — the dialogue on screen (or that just ended): node text/choices,
  source config, and the condition checks that picked its tree
  (`ConditionRegistry.explainEntry`); the last ambient line and its source;
  and context panels contributed by game modules — *Conversation state*
  (favor ±1 heart, forget heard trees) and *Time & weather* (skip to the next
  dawn/day/dusk/night/weekday/season through the real hour-by-hour passage,
  force clear/rain/storm) — the knobs dialogue conditions read.
  *⚖ Town Value & caravans* (`js/slagothim-traders.js`): Town Value −1/+1
  and presets (0/1/2/5/10, written through `TownMine`), the current sale
  bonus and daily caravan odds, *Spawn caravan* (ignores the daily roll and
  cap), and per caravan *Go to* (travels/teleports you beside it), *Skip to
  next stop*, *Open trade* and *Dismiss*.
- **Saves** — quick saves for the current farmer/world (`js/quick-save.js`:
  IndexedDB save states with exact area/position/facing/doorway/time; loading
  reloads so edited config is picked up, applies the snapshot at the start of
  the next boot, auto-plays the same save and restores placement), one-click
  recovery-backup swaps, and the autosave pause (`js/autosave-pause.js`:
  tab-scoped; blocks automatic folder syncs and rolling recovery autosaves).
- **Map** — the in-game Map Edit panel's controls plus numeric nudges; while a
  companion is connected the 🗺️ button drives the session from there. Shows
  why it's unavailable (Dev Mode off / area not editable) instead of dead
  buttons.
  **Map › Furniture** (`js/dev-map-furniture.js`, Dev Mode, town + building
  interiors): a searchable palette of every furniture piece in the repo
  (wall-mountable pieces first). *Place* / *Wall* arm a piece; aim with the
  reticle in the game — a green/red ghost shows whether it fits, Action 1
  places (or mounts on the wall you're aiming at), Action 2 cancels, the
  mobile arch shows Place/Cancel, and placement stays armed for repeats.
  *Placed here* lists authored and dev-placed pieces with Move, Rotate 45°,
  Remove/Restore/Revert and wall nudges (along/up/out). Pieces with authored
  `wallOrnament` data mount by that face; anything else mounts by its back.
  Edits live in a dev overlay (`localStorage`) merged into the map whenever it
  builds (the room rebuilds in place after each change); *Copy changes*
  exports patch-ready merged `furniture`/`decor` arrays for
  `config/maps/<map>.json` and the town workspace, and the overlay is also
  included in Map Edit's Copy Edit Diff. The Map Edit gizmo fine-tunes
  dev-placed pieces too.
- **Files** — every config/JSON the game has read (fetch wrapper + resource
  timing) and which databases come from local editor overrides.

Extending it (`js/dev-companion-bridge.js`): `registerPanel({ id, title,
when, render, onAction })` adds a context panel to **Now** with no companion
changes; `registerCommand`, `registerStateProvider` and `trace` are the lower
level hooks the built-in tabs use.

## Quality-of-life layer: volume, hotkeys, message log, pack search

- **Audio mix** (`js/audio-mix.js`, Settings → Audio): Master / Music /
  Effects sliders and *Mute in Background*. Loaded before every other audio
  module: it gives each `AudioContext` an effects → master bus (so existing
  `connect(ctx.destination)` calls land on Effects) and wraps
  `HTMLMediaElement.volume` (the getter still returns the requested value).
  Music code routes to `HobunjiAudioMix.musicDestination(ctx)` and tags its
  elements with `markMusic`.
- **Keyboard** (`js/qol-hotkeys.js`, called from game.js's keydown handler):
  menu tabs on I/K/M/N/P/J/L/O (press again to close; a key bound to a
  gameplay action in Settings → Input wins), F1 or `?` for a controls cheat
  sheet built from the live bindings, H for the Message Log, F2 to save a
  PNG screenshot of the 3D view.
- **Message log** (`js/toast-notifications.js`): `showToast` /
  `showZoneBanner` moved out of game.js and keep the last 80 messages, with
  repeated identical toasts collapsed into one row.
- **Pack search** (`js/inventory-search.js`): a search box beside the
  inventory category tabs narrows the grid by item name.

## Future plans: multiplayer

Eventual multiplayer support (one world-owner host + guest players joining
with their own character saves) is a design goal, not yet implemented. See
[`MULTIPLAYER.md`](MULTIPLAYER.md) for the intended model, a review of what
in the current save/combat/AI architecture already lines up with it, and the
desync risks (NPC/creature transforms, combat timing, animation state) that
will need addressing.

## Dating, marriage & children

- **Hold Action 1 on an NPC** (`docs/js/npc-command-wheel.js`) opens a radial
  command wheel; a tap still Talks exactly as before. The press is owned via
  `WorldActionInputClaims`, so touch/mouse/keyboard/controller share one
  tap-vs-hold path. NPCs with no commands leave Action 1 unclaimed.
- **Dates** (`docs/js/romance-system.js`): ask a romanceable NPC out (2+ hearts),
  then Follow / Wait / Dismiss until the in-game-hour limit runs out. Dates
  drive the NPC through `NpcScheduling.registerTargetOverride`.
- **Romance** is a date-only sibling of Rapport stored by `NpcRapport`
  (`getRomance`/`adjustRomance`): range −100..400, settles into Favor at
  midnight at 5× Rapport's rate, shown in the Day Review. Each NPC's likes and
  the short list of things that *lose* Romance live in
  `docs/config/romance-config.js`, scored from `window.HobunjiActivityEvents`
  (`docs/js/activity-events.js`), a generic "player did X" bus emitted from
  fishing, felling, mining, foraging, harvesting, cooking, brewing, chests,
  kills, petting (new farm-animal Pet button), drinks, dancing, Kurraya and
  nest theft.
- **Marriage**: propose on a date (10 hearts, 3 dates), meet at the Life Temple
  (`map_i_temple`) from the next day, Father Hunundi officiates, and the spouse
  moves to the farmhouse. The ceremony (`docs/js/romance-wedding.js`) switches
  the temple to its third layout, `wedding` (flag `templeWedding`: 16 north-facing
  pews tagged `wedding_pew`, a clear centre aisle), seats every villager's live
  walker in the pews behind one fade (household first, then by Favor), and
  plays an authored Director-format scene through `AuthoredCutsceneRuntime`:
  couple one tile apart at the altar, Hunundi between and one tile north, a
  vow choice that can postpone, a pronouncement Continue that completes
  the marriage (the pews cheer), and a recessional down the centre aisle. Guests stay an hour for the reception; the layout reverts once
  you leave. The scene is also in the Cutscene Director's repo list ("Marriage
  — Life Temple Wedding"). After the wedding the spouse moves to the farmhouse (sleeps in your bed, sits
  in your chairs, potters around the farm, some afternoons back on their old
  town schedule).
- **Children** (`docs/js/romance-family.js`): 3 months after the wedding a
  pregnancy/egg is announced for biologically compatible opposite-gender couples; the
  first sleep in your farmhouse bed after 4 months brings the birth/hatching
  (or, for any other pairing, a dream in which the real character creator —
  `HobunjiOnboarding.openCreator`, the same creator UI plus its redesign/life
  preview add-ons re-armed through the `hobunji-creator-session` event — picks
  the child's species, gender, cosmetics, colors and clothing, followed by
  Father Hunundi at the door via `DoorstepVisits` with an orphan to name). Newborns sleep a
  month in a `babyBasket` fixture, then toddle on the farm with hidden Toddling
  Footing (99 → 0 over 5 months). Toddlers can till, seed, harvest and dig family
  plots or squeeze dew, but cannot visit town; after 5 months they become child
  villagers, greet you, and can visit friends. Births recur no sooner than every
  six in-game months after the previous baby (`romance.family.birthSpacingDays`),
  with pregnancies/eggs lasting one month. Spouses, children and toddlers each
  have one persistent usefulness level (starting at 2★, 1★, 1★). Work advances
  usefulness at intelligence multipliers 1×, 0.5×, and 0.25× respectively,
  and completed family harvests and squeezing jobs use that level for actual
  product stars. Delegated crop harvests, livestock goods and processing outputs go to quality-aware Farm Storage; squeezing retains its
  configured output quantity bonus.
- Saved per character per world as `member.romanceState`. Executable coverage:
  `scripts/test-romance-dating.js`.

### NPC agendas: fixed posts vs. deciding in the zone

- Fixed tiles are for posts only: shopkeepers at their counters, smiths/carpenters/farmers/the Watch at work, Father Hunundi at the altar for prayers and Temple Service, Eldress Teacup at the communion fire during the Spirit Counsel, musicians performing, and everyone's own bed at night.
- Everything else (meals, visits to the inn, days off, evenings at home, time in the square, attending services) is an `activity: "spendTime"` agenda beat naming only an **area** (`destinationArea`), what the NPC came for (`wants`: sit/eat/drink/chat/music/wander/visit) and optional `preferRoles`/`arrivalStationId`/`arrivalRole`. The NPC heads for an arrival spot there; once inside, `NpcActivityPlanner.runZoneLife` (`docs/js/npc-activity-planner.js`) picks from what the place actually offers (free seats, seats at tables for eating/drinking, people to talk to, a performance, role spots, room to wander), weighted by wants and personality, and holds that choice for 20–150 s before deciding again. People and performances are judged while the player is in the area; off-screen NPCs choose only among places.
- Chairs named by tile in agenda data (`furniture_chair_<area>_<col>_<row>`) resolve to the chair registered on that tile even when it registered under its furniture instance id (`NpcScheduling.resolveNpcStationTarget`). Before this, seats such as Aliri's inn chair were never found and she wandered wherever she stood. A `spendTime` arrival seat that is missing or taken is only a preference; the NPC picks another spot in the area.
- Long bed-only "home" windows were split into an evening at home (`spendTime` in the household's main room) and a shorter sleep. `scripts/test-npc-agenda-data-integrity.js` rejects a new leisure/plan beat pinned to a station.

### Family roadmap and hybrid schedules

- An adoption dream now offers a direct decision before opening child creation. You may accept, or postpone until a later farmhouse sleep after **1, 14, or 28 in-game days**; the chosen earliest day persists through saves. Biological pregnancy and eggs also apply between the Yubashi, Slagothim, Oliphanti and Kenkari/Rakako’an subspecies; the newborn randomly inherits either parent's species ID. On the pregnancy/egg announcement day, one month before the first eligible adoption dream, Father Hunundi queues a separate Pingdort letter (body intentionally unauthored), without replacing his doorstep visit. The letter body and biological groups are authored in `docs/config/romance-family-reproduction.js`.
- `romance.family.maxChildrenPerMarriage` defaults to zero (unlimited), with optional positive caps. Siblings share the current household routines and individually saved usefulness XP; unique sibling conversations are not yet authored.
- Once children finish toddlerhood, they become tagged villagers, form a social friendship with **Gantami Ginju**, and may visit town between 11:00 and 16:00 on a stable roll of 65% of days. They react to live village-child locations, prefer their listed friends, or use valid public stations; they stay at the farm when no safe town spot exists. Vat work has priority.
- Spouses continue their existing authored NPC agenda during town visits (normally noon–17:00 every third day), returning to the farm routine for the other hours. `romance.spouse.townVisitsByNpc` permits authoring visits by weekday/time per spouse. The Farmwork manager assigns spouses, children, and toddlers to plots; only children and toddlers can be assigned to squeezing vats through the character command wheel. Work levels are visible beside worker names.

## Child proportions

NPCs marked as children (`role`/`tags` `child`, e.g. Gantami and the family's
children) are scaled down by `pngPlaneAvatar.childScaleMultiplier` (body)
while their head only shrinks to `childHeadScaleMultiplier` of an adult head:
`PNGPlaneAvatar.childScaleFor` resolves both (a record may override them with
`childBodyScale` / `childHeadScale`, which `romance-family.js` uses for babies
and toddlers), and `character-rig-scale.js` re-enlarges just the head at the
neck rig's head-scale bone by head ÷ body — the same bone the rig editor's
head scale drives. `character-dimensions.js` accounts for it.


### Enchantment formula research

Garanki studies a bound weapon when unbinding/re-registering it. Every enchantment has five distinct formulas; the number discovered determines its available level (I–V), independent of discovery order. Reapplying a learned enchantment upgrades that weapon to the highest known level using the normal service fee. Flourish-slot permissions remain independently learned. Level I retains the original effect. Affliction buildup, enhanced resource grants and Sicced companion power gain 50% of their Level I magnitude per additional level (1×, 1.5×, 2×, 2.5×, 3×); Spirit Heal, Living Gust and False Bearing retain 25% per level (up to 2× at V). Self-costs, affliction rules, trigger probabilities (except False Bearing's existing rank scaling) and planar alignment counts do not increase. Legacy saves and bound keys retain level/formula I.

Formula roll per enchantment on a recovered weapon:
- Bandit captains: I or II for every non-Fey enchantment; II chance 10%, 25%, 40%, 55% at 5–8 stars.
- Solitary wall-coffin skeletons and non-final Harlyao chests: II/III/IV; III chance 12/24/36%, IV chance 1/2/3% at cave/hole/lich rarity. Ordinary skeletons do not enter this reward pool.
- Lich corpses and final Harlyao chests: IV (96%) or V (4%).
- Ordinary relics: I. Fey weapons have a separate I–V pool; Boney prioritizes still-missing Fey research.

Every Harlyao chest (including secret and final chests) awards one equipment item: 50% bound weapon, 50% tier-weighted trinket. Artifacts, metal bars, mastery rewards and lockpicking material bonuses remain separate. The separate dev Hachutu temple retains its authored reward rules.

The formula is part of the bound pack key, so pickup, custody, save/load and registration preserve its identity. Applied levels persist alongside the actual weapon enchantments and are visible in Garanki's services, the combat loadout and mobile diagnostics.

## Delegated work: points, wages and the Messenger Bird Coop

Family farm work has no shift timetable. Family workers earn work points by eating, every finished job spends some, and a worker who can't afford another job goes back to their ordinary schedule (`docs/js/work-budget.js`; jobs still only happen 07:00–20:00). Usefulness sets how many points they can hold (`10 + 20 × level`). Taku'a can be hired the same way, paid 2g a point from wages deposited in advance at the Messenger Bird Coop (`docs/js/messenger-coop.js`; also his command wheel → Hire). He can also mine ore from floors a mine ladder reaches. Married to him, the mining order still works and costs his work points instead of wages. The coop is a fixed farm fitting: movable in the farm layout editor, never removable.

## Household meals

Meal hours are 07:00, 12:00 and 18:00 (`docs/js/family-meals.js`). Anyone in the household who sits down at a table during that hour is served: the spouse serves one dish, taken from the meal pot's queue for that meal or else cooked from the farm pantry. By default the spouse only uses ingredients no saved favorite needs, and makes whichever dish from them is worth the most work points (potluck score), filling optional slots too. While the player is on the farm or in the farmhouse, the spouse asks once before each meal whether to make a favorite instead, and offers the cookable ones in a list (`docs/js/meal-prompt.js`, drawn over any open menu without closing it). A player with a food buff running chooses between the new dish's buffs (replacing the running ones) and resetting the running ones to 24 hours. A missed meal can be eaten as leftovers from the pot until the next one is served (at most 24 hours). Cooking at the farmhouse hearth can also use pantry ingredients, marked "Pantry". Players get the dish's food buffs; family get work points equal to its Gorkunash potluck score. Meals crossed by Sleep/Wait are cooked and served when their hour starts, and the dish is left in the pot as leftovers. A newborn is carried to a chair at the family's table (or any free one) before serving; its bowl comes last and earns no work points. The Household tab lists what each family member did over the last seven days and the work points it cost. Family head for the assigned dinner table, else the largest table or any with a free chair (chairs must be attached to the table), and are fed when the hour ends if they never reach one. The meal pot (and its pantry panel) appears in a married household's farmhouse. The pantry is separate from Farm Storage, and the spouse cooks spare meals from the pantry alone; only a favorite you agree to (from the offer) also draws what the pantry lacks from Farm Storage, taking any butter or margarine for a butter or margarine slot.

Processors you fill by hand also send finished goods to Farm Storage. Farmwork stations can be given an "Any …" order (any raw fish, smoked fish, fish oil, heftroot or needlegrain), so one assignment per station carries a catch through smoking, squeezing and churning. Each station takes a priority list: the first choice in stock is used, and "Any …" can sit anywhere in it, usually last. "Any" never processes away the quantity a saved favorite needs as it is.

Farm work also happens during hours skipped by Sleep/Wait (up to 8 jobs per worker per hour, within points or wages), and a job only advances, watched or not, when the worker's schedule actually chose it.

## Ruined fort loot (`docs/js/ruined-fort-loot.js`)

Fort rooms have a purpose: an armory, a larder with casks, a spit over a kitchen fire and an alchemy room. The kitchen is its own room with the fire against a wall. `RuinedFortFurnishing.purposes()` picks the rooms per site: a fort shuffles all four between its spare rooms, a lone tower gets any mix. Loot lies on authored furniture (`config/furniture-authored/fort*.json`) through the Furniture Author's surface placements and is taken by aiming at it (`FurnitureTableSystem` service `fortLoot`).

- Standing art (listed in `STANDING_ART`) is bunched in mixed clusters, rests on its widest opaque row, faces any way, and never passes paint through paint. Everything else lies in single-item heaps.
- Size varies by category: wildly for pouches and loose piles, moderately for grown things, barely for made vessels.
- Looted weapons are recorded in `gearInventory.foundWeapons`, which smithing and modular-part unlocks skip.
