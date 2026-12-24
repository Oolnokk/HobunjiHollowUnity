# Parser-ordered classic script groups

The static game page needs classic, synchronous scripts in strict order. To reduce
unrelated PRs editing `docs/index.html`, compatible *late* scripts can move to
separate manifests in `docs/js/bootstrap/classic-groups/`.

Currently migrated:
- `pre-game-render.js`: Weapon x-ray owns the shared surface policy and held-overlay renderer; no icon-HUD coupling.
- `pre-game-item-art.js`: HUD action icons and item sprites, in their original parser order.
- `pre-game-services.js`: Mounts, companion movement, sound effects and music (AudioSystem before its consumers).
- `pre-game-diagnostics.js`: Rig inspection utilities followed by mobile-friendly Pixel Probe diagnostics.
- `qol.js`: toast, arrival, hotkeys, inventory search.
- `guild.js`: guild progression, magic checkpoint, vault signal.
- `render.js`: actor/mesh/grass culling and depth snapshot.
- `farm-buildings.js`: barn construction, barn troughs and the modular house bootstrap. The house bootstrap and its natural-surface UV stack retain separate cache versions.
- `festival.js`: ancestor figures, activities, festivals, offering rituals and festive UI.
- `npc-schedule.js`: NPC agendas, social relations, seating, pathfinding, routes and Nohuknuk wilderness AI.
- `combat-main.js`: weapon shape stats, combat runtime, attack abilities, input, progression and enchantments.
- `combat-enemies.js`: ranged weapons/reticles and authored enemy combat variants.
- `ruin-puzzles.js`: melody camera/plate systems, V50 mechanisms, puzzles and checkpoints.
- `dialogue.js`: cinematic/dialogue camera support, text/voice runtime and dialogue content.

The stable index entry is:
```html
<script src="js/bootstrap/classic-script-group-loader.js?v=20261114classicGroups3" data-classic-group="qol"></script>
```

The loader runs while the HTML parser is active, writes a uniquely queried
manifest script, and that manifest writes its versioned child scripts in order.
`document.write` is intentional here: *async* dynamic insertion changes the
initialization semantics of the existing classic-script runtime. **Never invoke
this loader on DOMContentLoaded, asynchronously, or after parsing**.

To register a new script in an existing group, use an evaluation-time
prerequisite, a downstream consumer, or both as placement anchors:

```sh
node scripts/register-classic-script.js pre-game-services js/my-audio-extension.js --after js/audio-system.js --before js/music-system.js
```

The command checks order against the expanded game page, generates a cache
version from the script's content, and verifies the manifest's actual parser
output before saving it. Use parser-blocking classic scripts as anchors.
Anchors may be outside the group when the group's parser position can satisfy
them. Use this command for scripts owned directly by a classic group. Feature
loaders still own their nested dependencies and runtime initialization.
Keep `game.js` at its existing startup entrypoint.

For updates to existing scripts, run `node scripts/check-cache-busts.js --fix`.
Run `node scripts/test-classic-script-groups.js` and the regression suite to
check the resulting startup. The group test discovers members from the
production manifest output and keeps the existing dependency order checks.

For mutable branch previews and local development, the manifests are fetched with
`?load=<Date.now()>` per navigation so manifest edits do not require touching
a common index cache token. For commit-pinned GitHack URLs, the loader instead
fetches the immutable manifest from `rawcdn.githack.com` at the exact same
commit. GitHack ignores cache-busting query parameters and recommends its
production CDN for immutable paths; child scripts continue to resolve against
the original page and keep their independent cache versions. Child modules retain
their usual versioned cache URLs; this costs one tiny extra manifest request per
group. The loader itself remains cache-versioned in `index.html` and should
rarely need changes.

Tests that need the **effective** shipped script list can import
`expandClassicScriptGroups` from `scripts/classic-script-group-index.js`.
This replaces each group loader tag at its parser position in the HTML string.
Do not silently assume a moved script is missing because it no longer appears
literally in `index.html`.

This first migration intentionally leaves early startup scripts and inline
boot handoff scripts in place. They have stronger parser/side-effect coupling.

## Stable feature entrypoints (buff-menu conflict prevention)

These frequently changed entrypoints now live in parser-ordered manifests;
their cache-version bumps do not require changes to `docs/index.html`:

| Manifest | Child module | Position |
| --- | --- | --- |
| `combat-config.js` | `combat/combat-config-loader.js` | After bounty board, before buff/skill systems |
| `cooking-runtime.js` | `cooking-system.js` | After food processing, before key items |
| `alchemy-runtime.js` | `alchemy-system.js` | After key items, before tea grinder |
| `farm-buildings.js` (existing on main) | `house-pieces.js` | After farm troughs, before creature death |
| `romance-runtime.js` | `romance-system.js` | After spouse kiss motion, before NPC command wheel |

The cache repair command updates each of these child URLs in its owning manifest.
The existing `farm-buildings.js` group also owns farm buildings and troughs.
Its house URL retains a separate `surfaceUv=` generation, equal to
`house-pieces.js`'s default. Emitted HTML uses `&amp;surfaceUv`, which
the browser decodes into a second URL parameter.
Add or remove shared UV scripts through the `naturalSurfaceScript(...)` entries
in HousePieces. Run `node scripts/check-cache-busts.js --fix` after editing
one of those scripts or changing membership. It derives the shared generation
from the member files, synchronizes the launch URLs and fallback tokens, and
refreshes the HousePieces bootstrap for callers using its fallback.

Four new tiny parser-blocking manifests are fetched fresh per navigation.
HousePieces reuses the existing farm-buildings manifest rather than adding
another request. Child scripts remain cacheable and the existing mobile
startup-failure display applies. See `scripts/test-active-buff-entrypoint-groups.js`
and `scripts/test-natural-surface-loader-cache.js` for regression checks.

## Independently owned pre-game startup manifests

Four parser-ordered classic groups occupy the original tool-icon position:
`pre-game-render.js` (surface composer and held x-ray), `pre-game-item-art.js`
(HUD icons and object sprites), `pre-game-services.js` (mount, companions,
voices and music), and `pre-game-diagnostics.js` (rig inspection and Pixel
Probe). Each manifest owns its own versioned child script URLs: changing the
held shader no longer conflicts with changing an inventory icon or an audio
system's cache token. Do not put individual module cache versions in
`docs/index.html` or re-add the renderer's loader to `tool-icon-render.js`.

The shared surface policy must load before the held renderer, and both before
the HUD adapter. AudioSystem must precede animal/audio consumers, and transform
dump helpers must precede Pixel Probe. All groups use blocking `document.write`
during normal HTML parsing; there is no async dependency race or per-frame
polling. The existing `scripts/test-classic-script-groups.js` and
`scripts/test-pre-game-services-script-group.js` test the expanded load order.

**Tradeoff:** compared with one pre-game manifest this adds three small,
parser-blocking manifest fetches during startup. Resist further subdivision
without mobile startup profiling. The existing per-navigation manifest refresh
still prevents stale module tokens without changing the shared index page.

## Dependency notes for migrated festival and NPC systems

- `festival.js` preserves the existing order from ancestor figures through festival UI. It loads after the combat tutorial modules, before tutorial unlock visitors and before `game.js` initializes festival systems.
- `npc-schedule.js` preserves the four agenda/activity/planner modules before `npc-scheduling.js`. `npc-scheduling.js` must come before the farm worker bridge and social seating bridge.
- Authored `config/npcs/social-relations.js` must load before the social seating bridge; both `NpcActivities.resolveDestination` and `NpcScheduling.findStationsByRole` must exist before that bridge executes. `npc-pathfinding.js`, `nohuknuk-wilderness.js` and the route graph load before the cutscene preview handoff and `game.js`.
- The original long HTML explanations were moved here so no new registration edits are needed in the shared entrypoint. Add or update scripts in one manifest only.
- `scripts/test-festival-npc-classic-script-groups.js` enforces the original 22-module subsequence. Future modules may be inserted but must not reorder the original required dependencies.


## Startup load failures (mobile)

The classic-script-group-loader installs one capture-phase error listener when the first group loads. If a manifest fails to download or evaluate, it records the name in window.HobunjiClassicScriptGroups.failedGroups and shows a single on-screen role=alert message. Normal startup adds no DOM elements, no polling, and no duplicate listeners. The new test-classic-script-group-failures.js exercises the actual loader with a simulated browser.

## Combat, dialogue and ruin-puzzle migration (third stage)

- These four groups deliberately occupy their *original* positions in the parser. Combat foundational systems remain after weapon assemblies and before movement collision. Enemy/ranged combat remains after swept movement and before bandit camps; it therefore does not change the bandit/bounty dependency chain.
- The dialogue group stays after Pixel Probe and before combat tutorial content; cinematic camera, collisions, framing, text, character voice ownership, and dialogue content retain their evaluation order.
- The ruin-puzzles group stays after ruin-layer defense and before WildernessMap. Melody camera framing must precede puzzle melody, glyphs, and challenges. Native V50 floor modules must precede connector/checkpoint consumers.
- Ranged reticle and weapon scripts share the `combat-enemies.js` manifest because they are adjacent to the authored enemy combat group and must still precede bandit combat.
- `scripts/test-combat-dialogue-puzzle-script-groups.js` checks manifest ownership and the original dependency-order anchors, not merely whether a module appears somewhere in the HTML.
- This stage adds four parser-blocking manifest fetches. A successful static-order test does not measure mobile startup latency; profile it before considering more broad migrations.

### Early parsing failures

Combat and puzzle groups may load in the document head, before `document.body` exists. The manifest-error listener queues exactly one `DOMContentLoaded` callback on the first such failure. It then displays all accumulated failed group names in the existing on-screen alert. Successful loads install no additional listener or UI. `scripts/test-classic-script-group-failures.js` covers head-time failures and duplicate reporting.
