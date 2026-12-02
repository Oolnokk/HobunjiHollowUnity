# World collision asset census — 2026-12-02

Scope: the 39 checked-in map definitions and 25 locale templates listed in their indexes were read for placed furniture and locale objects, plus all 101 keys in the authored furniture index were assigned a review category. The three indexes and the producer audit are the scope of this report, not every PNG, GLB, dynamic mesh, or possible generated world. Some generated ruin-specific furniture JSON is not in the general furniture index; its native voxel/footprint owners were audited by producer instead.

Run `node scripts/census-world-collision.js > collision-census.json` from the repository root to enumerate the exact current map furniture/decor/object records, locale objects and collision modes, and all indexed furniture keys. The role labels are review categories, not a blanket runtime rule: placement context, explicit walkable flags and mechanism ownership take precedence. A new indexed furniture key appears as `review` until classified.

## Findings and disposition

| Asset family / producer | Existing authority or gap | Action |
| --- | --- | --- |
| Farm and exterior buildings, den mouths, locale structures | GridTileAccessors authored footprints, with door/entrance exceptions | Retain; never fill entry tunnels or cave mouths with a global box. |
| Tree trunks, harvestable dead trees, beehive stumps, rock tiles and boulders | Solid SHRUB/ROCK terrain; projectile tile height / tree-root provider | Retain; preserve harvest/mining removal. |
| Five Blossoms trees | Authored narrow trunk rectangles | Shared finite declaration from the preceding migration, now with sight owner identity. |
| Root/Life Totems | Generated root-totem ROCK overlay and native cover metadata; placed furniture uses normal furniture authority | Retain existing body ownership rather than adding a duplicate whole-canopy collider. |
| Large tree roots, ruin debris, cairns, landmark stonework | NearbyVolumeCollision root spines and WildernessLandmarkScenery footprint provider | Retain; foliage culling must not disable physical roots. |
| Generated fallen logs, sitting stumps and camp benchlogs | Old coarse ground footprint; authored seat proxy was not a common finite body/projectile collider | **Fixed:** one finite standable collider from the authored invisible seat proxy, shared ray and movement bounds; fallback only until mesh readiness. |
| Camp/cave destructible crate stacks | Interaction, combat and runtime visibility existed, but no matching ordinary finite body blocker | **Fixed:** one declared collider per surviving authored box; drop it on removal, clear all on unload/world change. The same index serves projectile and sight intersections. |
| Porakaneki tribal supply crates | Visible 0.75 × 0.65 × 0.75 wooden boxes, absent from tent-only blocker | **Fixed:** finite standable box; cleanup on camp retirement and scene replacement. |
| Burnt bandit tent's revealed chest | Interactable chest mesh with no own footprint | **Fixed:** finite body/lid box, removed on claim/retirement. |
| Buried treasure chests | Visible/exposed mesh and interaction with no physical body authority | **Fixed:** register only on dug trench; remove on reburial, claim, regeneration, eviction. |
| Ordinary cave cache chest and gated puzzle reward | Authored mesh without registered physical volume | **Fixed:** actual finite authored bounds; gated reward owns collider only when visible; visible ordinary opened cache remains solid. |
| Exterior processing stations | Spawned in town/zone but skipped FurnitureTableSystem registration | **Fixed:** use existing rotated furniture footprint/height index, not a separate static AABB. |
| Ordinary placed beds, wardrobes, shelves, desks, benches, chairs, tables, barrels, buckets, chests, mill/loom/processing furniture | Interior grid and FurnitureTableSystem / existing farm processing collision | Retain native owner. |
| Exterior researcher desk and artifact pedestals | SpawnZoneDecorFurniture registers decorative furniture; display ornaments are not separate blockers | Retain; artifact interaction identity must not become an extra floor wall. |
| Bandit tent canvas and Porakaneki tent perimeter | Grid marker and authored thin wall provider with entrance opening | Retain; no solid fill of sleep/entry space. |
| Bridge decks, stairs, balconies, ramps, ladders, elevated furniture | Native support/traversal and narrow railing owners | Retain support and rail distinctions. |
| Jail bars, doors, gates, push blocks, collapsing stairs, elevator, pressure plates | Interior door grid, furniture puzzle runtime, ruin voxels and DynamicSurfaces | Retain stateful native ownership; do not replace with static blockers. |
| Generated ruin pillars, walls, coffins, cave separators and nest spike clusters | Ruin/cave solid footprint and voxel owners, specialized cave/coffin/nest systems | Retain existing geometry; need representative generated playthroughs to prove every variation. |
| Nest branches/perches, ropes, hanging burdens, tripwires | Support, traversal, carried/trigger/impact owners | Do not turn every attachment into a floor blocker. |
| Bonfires, campfires, braziers, flames, witch bombs and loose carried/throwable burdens | Existing fire, hazard, combat and burden lifecycles | Do not fill flames or carried objects with static boxes. Resting burden bodies remain a specialized follow-up. |
| Grass, herbs, mushroom sprites, berries, leaf canopy, thin decorative Koma hedges | Intentional walk-through or low-detail terrain clutter; Koma preset has a small .08-tile woody radius and .55-tile trunk | Preserve cosmetic shoulder vegetation and sprite pass-through; native SHRUB tiles remain solid. |
| Rugs, wall windows/torches, signs, banners, festival bunting, tabletop items, lights, particles, weather/water/slush, clothing | Decoration, surface or interaction—not independent body walls | Retain non-solid status. |
| Festival stage/arch/feast/gifts and other event variants | Existing placed furniture/temporary festival ownership and event floor/decoration roles | Preserve native placement; avoid blocking dance floors or overhead ornaments. |

## Authored exceptions

The explicit non-colliding and raised entries in the map furniture lists reviewed were rugs, wall-mounted torches/windows, the IKMC ceiling ladder, the town walkable stream bridge and the inn's elevated long table. These have intentional decorative or traversal semantics. No broad removal of authored flags was made. Locale custom rectangles are authored for den entrances and the five blossom trees; unset locale collision metadata is **not** proof of a missing collider, because camps, structures, cave doors and other props have specialized runtime owners.

## Runtime rules

Register static solid geometry at spawn/build or real state changes only. Use existing mesh-independent semantic geometry whenever possible; crate/chest/seat-proxy bounds are calculated on creation, reveal or consumption, never per gameplay frame. Live state is authoritative even if an object is visually culled. Do not create a second collider for an object that already has equivalent native geometry. For declared solid boxes, WorldCollision now provides exact indexed segment/AABB queries for projectile and sight checks; the old semantic-cover recipe must not retain invisible removed crate parts.

## Validation and limits

`scripts/test-world-collision-assets.js` exercises the actual crate registration and mutation, shared segment queries, authored seat proxy registration, and buried treasure reveal/rebury/claim lifecycle with isolated geometry fixtures. The existing integrated ruin workflow runs it. Full live browser, desktop, performance and randomly generated asset variation validation remain necessary. The census is repeatable and covers the indexed definitions and audited runtime families, not an exhaustive per-rendered-instance walk of every possible world. Small cosmetic brush and resting/moving burden collision semantics were intentionally not indiscriminately changed.
