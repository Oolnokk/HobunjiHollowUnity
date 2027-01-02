# Multiplayer intent & architecture review

Status: **two windows on one computer can see each other (stage 1, below); the shared world is not implemented.**
There is no online play and no server. Creatures, NPCs, crops, items and combat are still simulated separately by
each window. This document tracks the intended shape of multiplayer, what already lines up with it, and what will
fight it.

## Target: 4-player co-op, built single-player-first

Goal: up to 4 players (`ActorRegistry.MAX_PLAYERS`), host-authoritative, no
deterministic lockstep. Single-player is the same game with zero guests, not a
second code path. Order of work:

1. **Multiplayer-compatible single-player** (in progress — see below).
2. Dev-controlled dummy second player (walk, take damage, go down, change area) — logic done (`DevDummyPlayer`), avatar mesh/equipment pending.
3. Two connected clients: session, movement, appearance, equipment, animation state.
4. Shared simulation: NPCs, combat, farming, inventories, world mutations.
5. Independent exploration: simulation residency vs asset residency vs render visibility (`WildernessChunks`).
6. Reconnect, cutscenes/festivals/sleep consensus, permissions, latency, mobile.

### Foundations that exist now (step 1)

| Module | Replaces | Use it for |
| --- | --- | --- |
| `js/actor-registry.js` (`ActorRegistry`) | the `player` singleton / `[player]` | stable entity ids (kept off the entity, never saved), `getPlayers()`, `getLocalPlayer()`, `areaOf()`, `isElsewhere(entity, areaId)` (a registered player known to be on another map: attacks must not strike them by x/y coincidence), area-aware `nearestPlayer()`, `ownerOf()` for companion `master` / projectile `owner` |
| `js/damage-authority.js` (`DamageAuthority.hit(target, …)`) | `damagePlayer(...)` having no target | one entry for attacker→target; local player → `damagePlayer`, remote player → registered handler (never the local player), else `damageCreature`; emits id-tagged hit events for a future host broadcast |
| `js/sim-clock.js` (`SimClock.now()`) | `performance.now()` in gameplay timers | host-synced time; offset is 0 today so it is identical |

| `js/remote-player-state.js` (`RemotePlayerState`) | `damagePlayer` + `PlayerDowned` being local-only | health, downed/bleed-out timer, Second Wind (`noteKillBy`) and respawn for every non-local player, no HUD; registered as `DamageAuthority`'s remote handler |
| `js/dev-dummy-player.js` (`DevDummyPlayer`) | — | dev stand-in second player: `spawn({x,y,areaId})`, `walkTo`, `follow`, `setArea`, `despawn`. Has a real body via `RemotePlayerAvatar` |

Migrated to `DamageAuthority.hit`: hostile bite, companion bite, enemy ranged
projectiles (test every player, nearest first), animal pounce/guard-charge/leap,
bandit swings, Voorg kick, swarm attach ticks/swats/rescues, Tzatzul dives and pecks,
Grehlr burrow bites, Drenkirra caustic pellets, Shattercask and Soursap-fruit blasts,
knockback-collision impact; combo/charged-breaker/resource timers use `SimClock`;
hostile target acquisition is area-aware (non-strict).

Try it in the console: `DevDummyPlayer.spawn(); DevDummyPlayer.follow(true);
DamageAuthority.hit(DevDummyPlayer.get(), 40, 0, 0, 100, {}); RemotePlayerState.debugSnapshot()`.

The Rootledoot encounter is participant-aware (`rootledoot-encounter.js`): activation, bait/reward dormancy,
"player escaped locale", ambush start, spawn anchoring and victory use every player in the zone
(local always counts; a remote one only when `ActorRegistry.areaOf` says it is there), and a local defeat only resets
the fight when no other participant is still standing. Picking the root (`action`/`pick`) stays the local client's own
interaction.

### Time rules (`js/time-consensus.js`, `window.TimeConsensus`)

With 2+ registered players, nothing advances the world clock on one player's say-so:

- **Sleep / rest / Wait** needs every player resting. The first sleeper waits (bed pose holds; Wait/Sleep menu closes with a toast). Walking away withdraws the vote.
- **Forced skips** (alcohol blackout, fey/Rootledoot defeat, Ikthi later) knock the victim out for **60 s** (`REVIVE_WINDOW_MS`). Another standing player within ~2.5 tiles revives them (`TimeConsensus.revive(target, by)`), which cancels that player's skip. Otherwise the skip happens. Each knocked-out player has their own window; a second skip while out does not extend it.
- **Several queued skips**: the longest (in game minutes) wins and is applied **once**; every participant still gets their own side effects (wander travel, healing).
- **Resting while someone is knocked out** counts them as asleep: when everyone else is resting (or nobody is left awake to revive), the skip fires immediately.
- Single player (`shouldGate()` false) keeps the original immediate paths untouched.

New skip sources call `TimeConsensus.knockOut(player, { kind, source, minutes, run, onResolved, onRevived })` (forced) or `requestRest` (voluntary) when `shouldGate()`; `run` applies the time change and is only called if that skip wins.
Dev: `DevDummyPlayer.sleep(min)`, `.knockOut(min)`, `.reviveLocal()`, `.reviveDummy()`, `.wake()`; `TimeConsensus.snapshot()`.

**Countdown HUD** (`js/time-consensus-hud.js`): "Out cold — a friend has 0:54 to revive you", "<name> is down — revive them within 0:54", and "Waiting for the others to sleep (n/m)"; verified live in the game.

While knocked out the local avatar is flagged `_downed` (enemies and `nearestPlayer({aliveOnly})` skip it) and `damagePlayer` ignores hits, so nobody dies mid-window.

**Not done yet:** a revive interaction prompt for the local player (only the API and dev hooks exist), live-testing the bed and Wait/Sleep menu paths with a second real player. Natural real-time clock progression is deliberately not gated; only skips are.

### World clock (`js/calendar-system.js`, "World clock" section; issue #2190)

`TimeConsensus` decides *who may* advance time; the world clock is *the one place that does*. Until this change the clock had
seven writers and three stacked `calendar.time01` accessors (CalendarSystem's 3/7 scale, `day-progress-review.js`'s midnight gate,
`sky-dome.js`'s extra 2/3) that each guessed "natural frame tick vs explicit skip" from a `delta <= 0.02` heuristic, so a host
could not own the clock and a guest could not follow it. Now `calendar.day`/`time01` are plain data and only these write them:

| Call | Who uses it | Runs hour/day effects? |
| --- | --- | --- |
| `tickNatural(dt)` | the game loop (`updateCalendar`) | yes, for each edge crossed |
| `advanceClock({ hours \| minutes, source })` | Sleep/Wait (`'sleep'`/`'wait'`, hour by hour), dev skips (`'dev'`), blackout and other forced skips (`'blackout'`) | yes |
| `restoreClock({ day, time01, source })` | loading a world, farm reset, `__farmDebugTools.jumpTime`, a guest applying host time | **no** (not time passing) |

- **Exactly-once boundaries.** Every whole represented hour reached runs the registered `onHour` handlers once; the 06:00 rollover runs `onDay` once, *then* that morning's `onHour` (the old frame order). `game.js` registers `onClockHour`/`onNewDay` (`registerClockHandlers`); the same two functions serve a 5 ms frame and a 24-hour blackout, so a skip can neither omit nor double a callback. No polling: the 30 ms/1.8 s "wait for `game.js` to finish the rollover" loops (two copies) are gone.
- **One natural speed.** 1440 real seconds per represented 24-hour day at 1x (one real minute per represented hour), `CalendarSystem.constants.TARGET_DAY_LENGTH_SECONDS`. `getNaturalGameHoursPerSecond()` (water) is now the true clock rate; it used to ignore sky-dome's 2/3 and ran water 1.5x too fast. The full-day clock (`NIGHT_HOUR = MORNING_HOUR + 24`, wrapped `getHour`, `getRepresentedHour`, snapshot fields) moved from `sky-dome.js`'s `CalendarSystem.init` patch into `CalendarSystem` itself.
- **Holds are gates, not writers.** `registerClockGate({ id, natural(ctx), beforePassageHour(ctx) })`. The midnight Day Review is one: it holds natural frames at 24:00 and is awaited before the Sleep/Wait hour that crosses it. `day-progress-review.js` lost its own accessor and its second copy of the whole Sleep/Wait runner (it hijacked the Confirm button in the capture phase, so a **co-op queued passage skipped the review entirely**; it now goes through the same gate).
- **Co-op seam.** `setClockAuthority('guest')` makes `tickNatural`/`advanceClock` refuse (a guest renders host time delivered through `restoreClock`; the host relays a decided advance with `{ authoritative: true }`). `onClockAdvance(fn)` publishes every applied advance/restore as `{ seq, source, kind, requestedMinutes, actualMinutes, from, to, hourBoundaries, dayBoundaries, boundaryHours, errors }`: the record a host broadcasts and the basis for #2191's completion event (the `hobunji-time-passage` event now also carries `requestedHours` and `from`). A passage cancelled before its first hour reports `hours: 0, cancelled: true`.
- Tests: `scripts/test-world-clock.js` runs the shipped module (natural vs skipped equivalence, multi-day, dawn/midnight, landing exactly on an edge, pause/dev speed, gates, restore, guest refusal, re-entrancy, handler errors) and drives the **real Sleep/Wait modal** with virtual timers (cancellation, gate order, a co-op vote).

**Behaviour that changed on purpose** (all were silent omissions; reproduced in the real game before the change): skipped hours now credit the hourly effects (morning storm check, pending supply orders at 06:00, `FarmAnimals.tickBreedingProgress`) and a blackout across a day boundary now runs the day rollover (crops, weather, regrowth, Tothal check). So **sleeping now advances livestock breeding** per skipped hour, as the old code comments said it should. The dev festival preview now starts at 15:00 (its `getHour(1) - getHour(0)` formula divided by zero under the wrapped hour, saved `null`, and booted at 06:00).

**Not done / noticed, not changed:** nothing broadcasts the records yet (needs the transport); `game.js`'s aging-job `elapsedToday` still multiplies `time01` by 16 (`NIGHT_HOUR - MORNING_HOUR` of its own constant) on a 24-hour clock; `farm-animals.js` `GESTATION_HOURS_PER_DAY = 16` against 24 hourly edges a day (gestation takes ~2 days, not 3); every skipped hour runs `_saveWorldCalendar()` (24 `localStorage` writes for a day skip); `devAdvanceHours` keeps its 168 h cap; `map-layout-system.js` still wraps `timeDebugSnapshot`; #2191 (the one authoritative completion event) is done: see "Passage completion" below, which is built on the record above.

### Passage completion (`js/calendar-system.js`, "Passage completion"; issue #2191)

Sleep, Wait and dev skips finish with ONE record, delivered as the `hobunji-time-passage` event's `detail` and through `CalendarSystem.onPassageComplete(fn)`. Each consumer used to re-decide eligibility from ambient state (a global bed flag, "what area am I in now", a live seat query), which is why a **zero-hour cancelled sleep delivered a baby / opened the adoption dream** (reproduced), why a passage cancelled before its first hour still settled the shipping box, and why a co-op sleeper whose vote lost got nothing.

```
{ version: 1, id,                    // unique, increasing: the dedupe key
  kind: 'sleep'|'wait'|'dev',        // the owner's / winning vote's passage
  source: 'menu'|'dummy'|'dev'|...,  // who asked
  requestedHours, actualHours,       // chosen vs really elapsed
  result: 'completed'|'cancelled',   // cancelled with actualHours > 0 is a genuine partial; 0 changed nothing
  from: { day, time01 }, to: { day, time01 },
  participants: [{ playerId, characterId, local, kind, location: { areaId, x, y }, bed, seat }] }
```

- **Context is captured, not read later.** The bed interactable (`game.js`) is the bed: it hands `{ id, key, areaId, col, row, ownerPieceId }` to `openTimePassage('sleep', { bed })`; an intercepted Sleep press asks the registered provider for the bed under the reticle. At confirmation `CalendarSystem` freezes the participant's context (character, location, bed or seat). It travels with the vote through `TimeConsensus` (`desc.context`, returned in `resolution.participants[].context`), so a superseded sleeper still appears **with their own bed**; the passage that happens lists everyone who took part. `local` is relative to the client reading the record.
- **Consumers read their own participant entry and `actualHours`**: rest buffs (Rested for any real rest; Well Rested only for a bed and >= 8 actual hours; a Wait needs its captured seat), the family birth / adoption dream (a farmhouse bed, the day the sleeper woke), the wake yawn, shipping settlement and the town layout swap (both need `actualHours > 0`). The rest buffs and the dream each apply one passage once (`id`). Health/stamina restoration moved into completion handling, so it also reaches a sleeper whose vote lost.
- **Removed:** the global `__hobunjiOwnedBedSleepPending` token (armed by the bridge, restored by hand through the co-op queue, consumed before the duration check) and its diagnostics; the old event fields (`hours`, `cancelled`, `day`, `time01`). The "animation counter polling" from the issue was already gone (#2187). Beds have **no per-player owner** today: ownership is the participant (`characterId`) plus the house piece the bed is in (`ownerPieceId`).
- Tests: `scripts/test-passage-completion.js` (real modal; capture at initiation and immutability, a menu closed without confirming leaks nothing, partial vs zero-hour, a co-op vote the dummy wins and one the local player wins), plus each consumer's own test (`test-player-rested-tiers`, `test-romance-dating`, `test-npc-yawn-rest`, `test-pending-animal-sales`, `test-sleep-passage-action-bridge`). Each consumer test fails against the old consumer.
- **Not done:** broadcasting the record (needs the transport; a remote client would rebuild `local` for itself); a revive/blackout is still not a "passage" and emits no record; `DevDummyPlayer` carries no bed, so a remote participant's bed only exists once a real remote client supplies its own context.

### Cutscenes (`js/shared-cutscene.js`, `window.SharedCutscene`)

Design decisions: a cutscene **pauses everyone** and **everyone can watch it, no matter where they are**.
If it is a **crowd scene** (a wedding, an announcement, the Five Blossoms crowning - anywhere the villagers
gather as an audience) the **other players are placed in the crowd** too.

- `runCutscenePreview` (the one runner every authored/live scene goes through) is wrapped: `SharedCutscene.begin()` first, `end()` in a `finally`. Scenes nest (depth-counted), so a scene owner can open the session earlier than the runner.
- Every registered player is a participant for the whole scene, in any area; a late joiner watches, a leaver is released. Remote participants are frozen, untargetable and invulnerable (`_inCutscene`; honoured by `ActorRegistry` alive checks, `EnemyPetTargeting.viable`, the hostile bite check, `RemotePlayerState.applyHit`, the dummy). `viewAreaFor(player)` is the scene's area for everyone (each client shows it).
- The player who triggered the scene (`controller`) makes the dialogue choices; the others watch.
- Time-skip revive windows and sleep votes are held for the length of the scene (`TimeConsensus.pause/resume`) and pick up where they left off.
- **Crowd scenes opt in**: the scene owner lays out its villagers, then asks `crowdMembers()` (everyone but the controller) and calls `joinCrowd({ area, slots })` with the next slots of the **same layout** (`{ c, r, rotY, pose: 'stand' | 'sit', seatTarget? }`). The player's entity is moved to the slot (area, position, facing) and put back exactly afterwards. `RemotePlayerAvatar` draws crowd members only during a scene (standing, or seated through the cutscene runner's own seated-pose solve); other watchers are not drawn.
- Opted in so far: **Five Blossoms crowning** (ranks, after the villagers) and the **wedding** (pews, after the villager guests). New crowd scenes: copy those two call sites.

**Not done yet / not verified:** the local host avatar when it is *not* the controller (the runner places only the controller; `joinCrowd` skips the local entity); a spectator camera for guests whose own client must switch to the scene's area (needs the network layer); who may skip a scene; verified live only for a standing crowd slot and the begin/end/pause behaviour (seated slots and both owners are covered by unit tests with real owner code, not yet seen in a browser).

### Residency: simulation vs assets vs what is drawn

Three things that used to be one ("the area the player is in") and now have different owners in co-op:

| Concept | Meaning | Keyed to | Owner |
| --- | --- | --- | --- |
| **Render visibility** | what this client draws | **this client's own player/camera** | `WildernessChunks` mesh streaming (16x16-tile chunks, load/unload radii), visual LODs (`WildlifeVisualLod`, tree/grass/brick LOD, outline budget), `RemotePlayerAvatar` bodies |
| **Asset residency** | which zone scenes/meshes/textures stay built in memory | **every player's area**, plus the recent-zones budget | `trimZoneCache` in `game.js` (+ `ZoneBanditRelease`, NPC parking) |
| **Simulation residency** | which areas' creatures, bandits, camps, NPCs are ticked | **every player's area** (and, for sleep/wake and ecology radii, the nearest player in that area) | `wilderness-simulation-lod.js`, `porakaneki-camps-runtime.js`, `offarea-npc-tick.js`, `updateHostiles` (see below) |

- `ActorRegistry.occupiedAreas()` is the one answer to "which areas have a player in them". `trimZoneCache` now keeps every occupied zone (they do not count against `zoneCache.maxInactiveZones`), so a zone a guest is standing in is never evicted: its scene, parked NPCs, bandits and camps survive instead of being torn down and re-seeded.
- **Verified live** (headless, three real wilderness zones built, `maxInactiveZones: 1`): with a guest registered in the oldest zone the trim kept all three and evicted none; once the guest left, exactly that zone was evicted. (Harness recipe: `.claude/skills/headless-game-test/SKILL.md`, "enterZoneDebug does nothing in a fresh world".)
- Chunk meshes are pure asset/render state (nothing in the simulation queries `WildernessChunks` for loaded chunks), so **each client streams the chunks around its own player** and the host does not load chunks around a guest.
- **Still single-area (the big remaining item):** `updateHostiles`, wildlife/den spawning, and most world updates only tick creatures whose `areaId === currentArea`, and `currentArea` is a global that also selects the active scene and grid. A zone only a guest occupies is therefore *kept* but not *ticked* by the host. Ticking several areas needs those updates to take an explicit area/scene/grid context instead of reading `currentArea`; do it one system at a time, starting with `updateHostiles`.

#### Ticking more than one area: measurements and plan (not started in code)

Measured on `updateHostiles` (794 lines): only **11** direct `currentArea` references (area filters and targeting arguments) and **1** direct audio call, so the function body is shallow. The risk is in its callees and in global state:

- `GridTileAccessors.getActiveGrid()` / `getActiveScene()` are **pure lookups on `currentArea`** (and `getZoneSceneInfo(areaId)` already gives per-area access), and creatures already carry `areaGrid`/`scene`, with many movement helpers using `c.areaGrid || active grid`. So a bracketed per-area tick (`currentArea = X; tick; restore`, the same swap `runCutscenePreview` already does) is **mechanically viable**.
- Hazards for that swap: `getActiveGrid()`/`getActiveScene()` **build a missing zone scene as a side effect** (never tick an unbuilt zone through them); per-frame caches keyed to the active area (`grazingPreyIndexArea`, `releasePreviousAreaCreatureTextures`, LOS and visibility caches) would thrash or release the wrong textures when areas alternate; sounds and effects triggered by creatures in a remote area would play at the local listener or draw into a scene nobody sees; `updateCreatureMesh` is interleaved with the AI so remote-area creatures would pay for visuals.
- Reach: `currentArea` has 545 references in `game.js`, 213 modules call `getCurrentArea`, 22 of them in `js/combat/` (LOS, projectiles, bandit combat, afflictions).

**Stage 1 is implemented (opt-in, off by default)** in `js/remote-area-tick.js` + `AreaScope` (`game.js`):

- With 2+ players and `?remoteAreaTick=1` (or `localStorage.hobunjiRemoteAreaTick='1'`, or `RemoteAreaTick.setEnabled(true)`), every other **occupied, already-built wilderness zone** gets a coarse creature tick (5 Hz, accumulated dt) inside `AreaScope.with(area, ...)`, which swaps `currentArea` for the call and restores it in a `finally`. An unbuilt zone is never scoped (the active-grid/scene lookups would build it as a side effect). Single-player and co-op with the flag off are untouched.
- While scoped: audio keeps the **listener's real area** (`AreaScope.listenerArea()`, wired into `AudioSystem.init`) so remote creatures are silent; the wildlife visual LOD treats everything as far away so no rigs are built; per-frame local bookkeeping (`beginFrame`, texture release) is skipped; the registry resolves the local player's area to the real one, so the local avatar is never "in" the guest's zone; `updateHostiles` and the food web see only `playersInArea(currentArea)`; `EnemyPetTargeting.viable` uses the registry area for players (the local avatar has no `areaId` and used to be viable everywhere).
- **Verified live** (headless, real zones): with the tick off, 0 of 23 creatures in the guest's built zone moved over 8 s; on, all moved, 0 errors, `currentArea` never left the local zone. Deterministic end-to-end run (spawned wolf in the dev arena, local player in another zone, guest in front of the wolf, 50 simulated seconds): the wolf chased and bit the guest (100 -> 40 health, five remote-hit events through `DamageAuthority` -> `RemotePlayerState`), the local player was never targeted and kept full health.
- **Not verified / not done:** audio silence was not measured (only wired); the wolf was already `chase`-ing when placed (its stale local target is dropped by the scoped targeting); NPC walkers, bandit camps, den spawning, projectiles in flight and a zone nobody has built on the host are NOT ticked yet; no performance measurement of the extra ticks.

**Stage 2 (bandit camps and NPCs) is implemented in the same opt-in tick:**

- `WildernessSimulationLOD.tick` (just the bandit sleep/wake pass, with a **per-area** cadence) runs before the scoped hostile tick, so a camp beside a guest wakes and one with every player in that zone far away sleeps. The base `BanditCamps.updateCampBanners` is deliberately **not** called in the scope: it shows the local player a camp banner from local coordinates, and the Harlyao march planner and Porakaneki clutter sync are wrapped onto it (the march would run twice per frame).
- **NPC walkers need nothing**: the main loop already updates every walker whatever its area; `OffAreaNpcTick` only coarsens, opt-in, and only when no player is in the walker's area.
- **Verified live** (headless, real zones; bandit spawned in the dev arena, local player in another zone): tick off, guest 30 tiles away -> the bandit stays awake (nothing runs for that zone); tick on -> it goes to sleep (parked under `__wilderness_lod_sleep__:<zone>`); guest moves 6 tiles away -> it wakes and chases the guest; 160 ticks, 0 errors, the local player untouched. (A bandit never sleeps while in combat, so it did not re-sleep during the final far-away step; that is by design.)
- **Not done:** the Porakaneki/Harlyao camp *planners* (abstract state for camps nobody local is near), random bandit encounters and den spawning near a guest, projectiles in flight, and zones nobody has built on the host.

**Stage 3 (host builds the guest's zone) is implemented in the same opt-in tick:**

- An occupied zone with no scene on the host is built by `AreaScope.ensureScene(area)` (`buildZoneScene` + reagents/berries/treasure, i.e. `enterZone` minus the player move, loading screen and `currentArea` change). At most **one zone per round**, and only when the host is calm (no cutscene preview, not paused), because a build is a multi-second synchronous cost.
- Then `WildlifeSpawn.populateZone()` runs scoped (den packs, roaming herds, nest trees, Tzatzul/Pingdort flocks) on the first scoped tick and every 5 s, followed by the normal bandit LOD + hostile tick.
- **Verified live** (headless): local player in town, guest in never-built `map_northern_cliffs`: built once (~5.3 s, one frame), `currentArea` and local position unchanged, 43 creatures present after 30 ticks, 34 ticks / 0 errors. The synchronous build is a visible hitch for the host; the water-outline distance hotspot was fixed (3972 -> 2466 ms for that zone, see `docs/architecture/performance-investigation-log.md`), the rest (mesa meshes ~0.9 s) is future work.
- **Not done:** bandit camps are not stamped for a remotely built zone (`ensureCurrentZoneCamps` keeps its release/re-stamp rules tied to the local entry), honeyfuzzle hives, random encounters, projectiles in flight.

**Host build notice:** the guest-zone build no longer runs inside the tick. `RemoteAreaTick` shows a toast ("A friend is arriving in a new area. One moment..."), waits two rendered frames so it is on screen, then builds; one zone at a time, only when the host is calm (not paused, in a cutscene preview or a dialogue), with a 20 s cap so a host stuck in combat cannot leave the guest in a void. Verified live: toast set at frame 4, build after frame ~6, one 3.97 s frame gap (the build itself), `currentArea` unchanged, 45 creatures, 0 errors. That measurement was of a one-call build; the build is now stepped (next paragraph).

**Stepped guest-zone build (`js/zone-build-driver.js`):** `buildZoneScene` is now a thin synchronous entry over a generator, `buildZoneSceneStages`, that yields between its heavy phases (grid, route network, global path meshes, plateau mesas, bedrock/dens/ruins/totems, border terrain; the final slice registers the zone and builds the arrival chunks). `AreaScope.stepScene(area)` advances the same build one phase and `RemoteAreaTick` calls it once every few frames (`FRAMES_BETWEEN_STEPS = 2`), so the game renders between phases instead of freezing. Rules the design rests on (pinned by `scripts/test-zone-build-wiring.js` and `scripts/test-zone-build-driver.js`):
- **One build per zone.** A synchronous request (`enterZone`, `ensureScene`, a grid lookup) that arrives mid-build *finishes that build* rather than starting a second (`ZoneBuildDriver.run` adopts it, then primes the caller's arrival chunks); a throwing phase clears the record so the next call starts over; a lookup from inside the running build gets an independent build, as before. Every synchronous caller behaves exactly as it did.
- **Never half-built.** The build only suspends before `_zoneScenes.set`; from there to the return it is one slice, so trim, `hasScene`, the tick and the NPC drop-in never see a part-registered zone. If the zone's layout was replaced while the build was suspended, the finished scene is marked dirty and the next request rebuilds it.
- **Same registries as a one-task build.** Assets that load asynchronously (path-brick chunks, ruin-site furniture, animal-den entrances) now land *between* phases, which they cannot in a one-task build. A stepped build therefore collects `occlusionMeshes`/`canopyZones`/`cullables` from what each phase built (`ZoneBuildDriver.createPhaseCollector`), not from the finished scene; collecting from the finished scene registered 105 extra cullables, all path-brick chunks, which have their own culling and which `ZoneVegetationCull` would have started fading (plus tens of extra occlusion meshes: ruin-site furniture and den entrances). A one-task build keeps its original whole-scene traversals.
- **Verified live** (headless software GL, two real zones, real `RemoteAreaTick` with the dev dummy player): stepped and one-call builds settle to the same nodes, meshes, per-name histogram, UV checksum, occlusion (798) and cullables (2); every heavy builder ran exactly once however the zone was requested; a synchronous call after three steps adopted the build (`adopted: 1`, nothing pending); the end-to-end guest build took 6 steps, 0 errors, `currentArea` unchanged. Over three runs the worst long task fell from 3.1-3.3 s to 1.5-1.8 s. Vertex and position sums differ by ~0.02% between *any* two builds of a zone (random scatter), stepped or not.
- **What remains:** the worst slice is now the plateau-mesa phase (~0.6 s of its own work) plus the natural-surface passes `wilderness-cliff-surface-parity.js` and `natural-surface-stretch-post-jigsaw.js` queue as microtasks around it, which run in the same task (that task, with one rendered frame, is the 1.5-1.8 s long task above). Cutting that further means giving those two wrappers an incremental mesa API instead of the complete mesh list from one call. The arrival chunks (`WildernessChunks.createZone`) still build synchronously inside the final slice. Pre-building when a guest nears an exit still needs the transport layer.

**Measured (headless, software GL; 41-47 creatures in the guest's zone, 200 ticks):** a remote-zone tick costs a median ~1.7-3.3 ms (p95 4-8 ms, worst 5-28 ms), i.e. roughly 9-17 ms of CPU per second at 5 Hz (about 1-2% of one core) for one occupied remote zone. Audio: 100-197 `playAnimalVoiceUtterance` calls ran under the remote scope and **none** produced sound (the utterance path compares the creature's area to the listener's real area). One leak was found and fixed: den-pack / herd / nest toasts in `wildlife-spawn.js` were gated on `getCurrentArea()`, so populating a guest's zone toasted the local player and played the error sound; they now compare with `AreaScope.listenerArea()`. After the fix, 0 media/Web Audio starts under the scope (HTMLMediaElement.play + AudioBufferSourceNode.start counted).

Remaining stages:
1. Remove the swap by passing an explicit area/scene/grid into the tick (the clean form), system by system.

### Conversations and menus (`js/npc-conversations.js`, `window.NpcConversations`)

Design decision: an ordinary NPC conversation holds **only the person talking**. The world, the clock and
every other player keep running; the only other thing it freezes is the NPC being spoken to. (A cutscene is
different: it pauses everyone - see above.)

- One conversation per NPC: a second player gets `{ ok: false, by }` and a "<NPC> is already talking with someone else." toast instead of taking over. One NPC per player: starting another ends the previous.
- `openNpcDialogue` asks `NpcConversations.begin(player, walker)` and `closeNpcDialogue` reports `end(player)`. A remote player's conversation (host side) freezes only that NPC and that player (`_inDialogue`) and releases on end, disconnect, or leaving the session. The remote body's own NPC-kind walker is not in `npcWalkers`, so it can never be talked to.
- Dialogue never set `paused`, so the world already kept running; this change only adds the lock.
- **Every UI hold in co-op** (`TimeConsensus.shouldGate()`): the main menu and its panels (shops included), the appearance editor, the town-proposals dialog and the manual pause button all set `paused`, which now means **"the local player is held"**, not "the world is stopped". The local player's controller polling, movement, vitals and own interactions (nest/tent/loot holds, door-transition checks, so a menu can never walk you through a door) are held (`localPaused`); calendar, hostiles, NPCs, weather and other players continue. `worldPaused()` (= `paused` in single-player only) is what world-simulation readers use: the loop gate, the Harlyao army planner (`BanditCombat.isPaused`) and the festival wheel dance. Single-player is unchanged. The ⏸ button toasts that the world keeps running.
- Live-verified in the real game: the clock advances during both the dummy's and the local player's conversation; a second player is refused with the toast; the NPC returns to its schedule after each conversation; in co-op the main menu leaves the clock running and the local player still, while in single-player the same menu still pauses the world.

**Not done yet:** a guest's own client (its dialogue UI and camera) needs the network layer; being hit while talking does not yet end the conversation for a remote speaker; the town-proposals dialog and the appearance editor now leave the world running, so an NPC can wander off mid-dialog (the proposal flow has not been checked for that); `farmEditMode` was not part of this audit (it never set `paused`).

### Remote player avatar (`js/remote-player-avatar.js`, `window.RemotePlayerAvatar`)

Every non-local player gets an on-screen body while they are in the area this client shows. It is the
cutscene player stand-in pipeline, not a new renderer: `makeNpcWalker(syntheticRecord)` (authored PNG
portrait + pants, procedural 3D feet and hands with their generated outlines, per
`docs/architecture/visual-authoring.md`), kept out of `npcWalkers` (no schedule, dialogue or save state),
driven from the simulation entity (`x`, `y`, `angle`), disposed through `despawnNpcVisitor(walker, true)`,
and enumerated by `CharacterVisuals` as an NPC-kind character. A body is built on entry (~1-2 s) and
removed when the player leaves the area or the session. The network layer supplies the look via
`player.avatarProfile = { appearance, equippedCosmetics, appliedDyes }`; with none, the local player's look is used (the dummy).

Verified in the real game (headless): the body builds in town, faces the camera / faces away from the
entity's `angle`, gait follows real speed (feet animate at ~2.5 tiles/s while walking, 0 when stopped),
and despawn leaves no body behind. **Not yet done:** held tools/weapons and bag items for remote players
(needs their equipment ids), a shoulder pet / companion via `ActorRegistry.ownerOf`, a nameplate,
x-ray/outline parity with the local player (`held-xray` is player-only in `CharacterVisuals.CAPABILITIES`),
and close-up checking of feet and the pants seam.

Simulation LOD is player-set aware: bandit sleep/wake (`wilderness-simulation-lod.js`)
and Porakaneki ecology/aggro radii use `ActorRegistry.distanceToNearestPlayer` /
nearest-player tile position, so a camp beside a guest stays awake on the host and a
player in another zone does not hold it awake. **Purely visual LOD** (wildlife
avatar hiding, NPC leg suppression, tree/brick/grass LOD, outline budget) stays
keyed to the *local* player/camera on purpose — each client renders for itself.

### Two-window co-op (`js/coop-session.js`, `window.CoopSession`): stage 4

Play-test co-op on one computer, before anything goes online. Settings → **Co-op (test, two windows)** (developer
mode) has *Host* and *Open second window*; the same by URL:

| URL | Window |
| --- | --- |
| `index.html?coop=host` | hosts, on the real saves |
| `index.html?coop=join` | joins, on a private copy of the saves |
| `&coopRoom=name` | separate rooms |
| `&coopLag=80&coopJitter=40&coopLoss=0.1` | delay/drop what this window sends (ms, ms, 0..1) |

In the second window load the **same world with a different farmer**. Either window may be hidden
(see "Hidden windows" below).

| Module | Owns |
| --- | --- |
| `js/coop-transport.js` | how messages travel. `createLocal` is a `BroadcastChannel`; online play adds another `create*()` with the same `send(message, { reliable })` shape |
| `js/coop-session.js` | join/refuse/leave/reconnect, positions and poses with interpolation (20 a second, 40 while a hand or weapon moves), looks, chat, rescue, host clock, sleep/wait votes |
| `js/coop-indoors.js` | the same ruin, mine floor and cave for everybody: seeds, mined rocks, solved puzzles, levers, gates, doors |
| `js/coop-creatures.js` | one set of creatures for all windows: who runs them, copies, hits both ways, pets, mounts, shots |
| `js/coop-farm-objects.js` | furniture, buildings, land and animals, live from the host to the guests |
| `js/coop-farm-animals.js` | a guest tending the host's animals: what it asks, and what the host runs for it |
| `js/coop-farm-buildings.js` | a guest working the larger farm buildings, the same way |
| `js/coop-world.js` | the shared farm, storage, wilderness ground, townspeople and weather, and saving the guest's farmer |
| `js/player-pose-stream.js` | one player's drawn pose as data, and putting it on their body in another window |
| `js/coop-guest-sandbox.js` | the joined tab's private `localStorage`, `indexedDB` and private files, installed before any save code |
| `js/storage-isolation.js` | the storage stand-ins, shared with `precreator-arena.js` |
| `js/coop-ui.js` | status badge, Settings buttons, start from the URL |

- **Star, not mesh.** Guests talk only to the host and the host relays, although a BroadcastChannel would allow more.
- **One window runs an area's creatures** (farm, town, wilderness zones, dev arena): the host when they are there,
  otherwise the guest there with the lowest id. Nothing changes in that window: its own AI, spawners and deaths. The
  others follow: their own creatures there are parked (hidden, area id set aside), their spawners wait, and they show
  copies. Ruins, mines, caves and buildings work the same way; see "Ruins, mines and caves" below.
- **Handing over.** When the runner leaves, the next one takes over the very creatures on screen (`settle()` in
  `coop-creatures.js`): same bodies, health, statuses and target, with their den, herd or camp ids (`HOME`) so its own
  spawners count them. Somebody better placed who walks in follows for about a second and then takes over the same way.
  `coopId` names a creature for the whole session: a window that ran it before lends its own entity as the copy, and removes
  it without corpse or loot if it died while somebody else ran it. Camp hunters and flyers keep their own per-window driver
  and only take over the health. A new per-creature id that a spawner counts by belongs in `HOME`.
- **A copy is a real creature entity** in `hostileObjects`/`companionObjects` with `coopCopy` set, so aiming, lock-on,
  vitals and projectiles work on it. Code that *changes* a creature must go through `damageCreature` or `ResourceSystem`
  (`addAffliction`, `applyTimedDebuff`, `bleedOut`, `spendFooting`, `applyHealthRecovery`), which send it to the window that
  runs it. Writing to a copy directly does nothing: the next position update overwrites it.
- **Hits.** Hitting a copy applies the attacker's own bonuses, then sends the hit; guard, resistance, stagger, knockback
  and death are decided where the creature runs. The attacker's copy loses the estimated Health at once
  (`estimateHealthLoss`), because Spirit Heal, Mirrored and the like read "damage dealt" off it; the real number follows.
  A creature hitting another window's player
  (`RemotePlayerState.applyHit`) is sent to that window, which judges dodge, counter and damage. The runner says when a
  creature died and where its body comes to rest (a random roll, `deathRestAt`); each window then makes its own corpse, loot and XP.
- **Companions and mounts** are run by their owner's window everywhere and copied to the others, where enemies can attack them.
- **Shots** are redrawn in the other windows with `showOnly`: they hit nothing there.
- **What creatures know of another window's player:** place, Health, Stamina, prone, riding, rolling (and whether the roll was
  fully paid, which shakes off grips) and brief invulnerability travel with the position (`bodyFlags` in `coop-session.js`).
  Anything else enemy AI reads off a player must be added there.
- **Presence only.** `presenceOnly` is a function: a remote player is a target here only while this window runs the
  creatures their window shows (`CoopCreatures.simulatesFor`).
- **Poses are copied, not replayed.** Each window reads its own player right after drawing them (body height, yaw and
  lean, both hands, the planes of the held weapon or bag item) and the others put that on their body for that player. So
  every swing, combo, stance, aim, jump, dodge and crawl is carried without sending what the player *did* and without a
  second copy of any pose math. Read `matrixWorld` as drawn; do not refresh it (weapon stances live in the tool holder's
  own `updateMatrixWorld`).
  A window that draws less often than it sends (an open menu) repeats its last pose for up to a second: a state without a
  pose makes the others put the weapon away, and build it again with the next one.
- **Downed and revive.** A player's own window owns their health and bleed-out. Others mirror it
  (`RemotePlayerState.mirrorDowned`), which gives the normal Hold to Revive prompt; the pulses go to the owner's window,
  which checks distance and applies them.
- **Chat.** Sent from `PlayerChat`, relayed by the host, shown in the log and over the speaker's head (a toast when they
  are in another area).
- **Clock.** The guest runs `setClockAuthority('guest')` and gets the host's time four times a second through
  `restoreClock`. That runs no day/hour effects: crops and weather come from the host, and `onGuestMorning` runs the few
  personal ones (orders, regrowth).
- **Sleep/Wait.** A guest's vote joins the host's `TimeConsensus`; the host advances the clock and sends the finished
  passage back, which the guest replays with `CalendarSystem.receiveRemotePassage`.
- **The farm is the host's grid.** The host compares it with what it last sent four times a second and sends the changed
  tiles, whoever changed them. A guest sends only its player's own edits: code that changes a farm tile for a player's
  tool, seed or harvest must call `CoopWorld.noteFarmEdit(col, row)`, or the change is undone a second later. The host
  refuses an edit when the tile is no longer what the guest saw, or without the farmhand grant.
- **What a guest may do on the farm** is `GUEST_MAY` in `coop-world.js`: plant, harvest, storage and tool work
  (`alterSoil`, the `alterFarm` grant without buildings), `ownHome`, `stations` and `livestock`. Outdoor furniture,
  farm buildings and expansion are the host's for now. A farmer is a visitor until accepted in the Farm menu; the grant reaches a playing guest at once.
- **Furniture, buildings and animals** (`coop-farm-objects.js`) go from the host to the guests, as the records the save
  uses (`FarmEditor.placedRecords`), compared about once a second by id. A guest rebuilds only the pieces whose record
  changed, and its private copy of the save gets the same records. Anything new that can be placed on the farm must be in
  `placedRecords`, or guests only see it after rejoining. Nothing on that path may pay out, refund or save. The batches in
  processors are shown to guests but worked out by the host only (`FarmProduction.tick` does nothing for a guest).
  The animals stand where the window that runs the farm says (`w:herd`); `FarmAnimals.followTo` walks the others there.
  A player a building lands on is moved to free ground; one inside a barn that changes is shown out.
- **A guest's own cabin.** A farmhand furnishes their built cabin by the single-player rules (no grant needed). The change
  happens in their window first; the layout save at the end of every furniture edit (`FarmEditor.saveFarmLayout`) makes
  `coop-farm-objects.js` send the pieces that differ (`w:home`). The host checks each piece belongs to that farmer's home,
  puts it on the real farm, saves, tells everyone and answers. Until the answer the guest's own version is left alone;
  afterwards the host's farm decides and the bag follows, so an item is never both placed and carried. Walls, doors and
  windows are still the host's.
- **Processing stations.** Any farmhand may use them. Loading one takes the ingredient and shows the batch in the guest's
  window at once, rolled with the guest's own skills; the request (`w:work`, with an id) goes to the host, which starts the
  real batch on its own clock or refuses, and then the ingredient goes back. Finished batches go to Farm Storage on the
  host. One that cannot (no storage grant, hides, potions) carries `job.coopOwner` and waits for that farmer's own window to
  collect it. The host remembers answers, so asking again after a lost connection runs nothing twice. A guest's window
  never finishes a batch that is not its own: code that completes a job must ask `ownBatch()` first.
- **Tending the animals** (`coop-farm-animals.js`). Everyone may pet; a farmhand with the livestock grant may collect, feed
  and empty troughs, house, assign vats, add animals from the bag, grow up, rename, pair and give potions. A guest's window
  never changes an animal, trough or pair: it asks over the same `w:work` messages and the host runs the single-player
  function. What the guest gives leaves their bag when they ask and returns if the host refuses; what they receive comes
  with the host's yes, graded with the guest's skills. Functions the host runs for a guest take `given` and then must not
  touch the host's bag. A new way to change an animal must ask through this module or refuse guests.
- **Taking an animal.** One the owner marked "Farmhands may take it" can be taken by any farmhand, without the livestock
  grant (`take` in `coop-farm-animals.js`, `releaseStableableLivestock` in `farm-panel-core.js`). It leaves the host's farm
  and its breeding pairs, then goes into the stable in the guest's window, which saves that farmer at once.
- **The larger farm buildings** (`coop-farm-buildings.js`: mills, smokehouse, jerky house, compost bin, Seed Maker). A farmhand
  with the storage grant may queue, collect and deliver, and with the planting grant spread compost. Same rule as the animals:
  `farm-production.js` changes nothing in a guest's window and asks the host. Ingredients leave the guest's bag with their
  exact grades and return with them if refused; ready goods leave the building only as far as the guest's bag had room.
  `FarmProduction.familyStorageAccess()` is null for a guest: family chores and deliveries run in the host's window.
  The record of which crosses were observed stays in the host's world; a guest sees it after rejoining.
- **Storage and world records** (`SHARED_FIELDS`: storage, crafting mastery, museum, map discoveries, key items) travel as
  what was added or taken, never as the whole value.
- **Wilderness** edits go out one by one: call `CoopWorld.noteZoneEdit(kind, zone, col, row)` where a tree, rock or plant
  goes; digging is caught in `recordWildernessChunkTileDelta`.
- **The Tothal Shift.** Every window rebuilds the maps itself from the same seed. The host's clock handlers start it there;
  a guest has none, so `CoopWorld` starts it when the host's time enters a new cycle. Edits that arrive while the maps are
  being replaced wait for them. A zone somebody stands in keeps its old map in every window until it is empty: players
  tell each other which cycle's map they stand on (`coopMapCycle`), so one who is already on the new map holds nobody back.
- **Changing a wagon is the host's.** A guest cannot order, paint, name or upgrade one. Driving, riding, cargo and
  repairs are shared: see "Wagons" below.
- **Loot is per player, on purpose:** corpses, chests, dig spots, berries, herbs, and progress inside ruins. Do not
  share their state. The shipping box and supply orders are per player too (`member.coopPrivate`).
- **Townspeople** run everywhere; the window that runs an area (same rule as creatures, indoors too) sends where they
  are and the others pull theirs there. Whoever follows, romances or guides one player stays that player's.
- **The guest's farmer is saved by the host** into the real save: at joining, then at most every 30 seconds, and when the
  guest leaves. World-level fields always stay the host's. The farmer who owns the world can only host it.

**Not done yet:** Guests see outdoor furniture, buildings, processors and animals change but cannot place
or build them outdoors, cannot sell or buy animals, pair one from their stable, use
incubators or Honeyfuzzle Houses, and cannot change
the walls of their cabin. Farm plot plans are not
sent live.

#### Ruins, mines and caves (`js/coop-indoors.js`, `window.CoopIndoors`)

Messages start with `i:`. A place that is built afresh per visit must first be **the same build** in every window:

- **Seeds.** Whoever goes in second asks `CoopIndoors.seedFor(mapId)` and builds with the seed of the player already there.
  The area name on the wire carries the build (`area#seed`, `instanceOf()`); two players on different builds of one place
  are not in the same area, so nothing of one appears inside the walls of the other. `link.areaOf(id)` gives the plain name
  only when the builds match, `link.netArea(area)` the name on the wire.
- **Shared:** creatures, sanctum bosses and their coffins, mined rocks, the hole down, solved puzzles, lit shafts, levers,
  gates, opened entrances. Each goes out once from the function that does it (`noteRock`, `noteSolved`, ...) and is applied by
  a quiet `take*` function of the same module. Whoever walks in is told what has already happened.
- **Per player, on purpose:** chests, loot and what was already looted.
- **On arrival** the player stands in a place before it is built; messages about it wait until its grid exists. Creatures a
  place spawns late (mine birds: `SkeeriRuins.hatchFlock`) must still be made by a follower, or they double at a handover.
- **Who is who.** Every window builds the same creatures itself, so they are named by place, kind, rank and home tile
  (`nameIndoors`), and a window taking over uses its own. Creatures the runner never reported are offered to it
  (`claimArea`) instead of vanishing. A ruin room stays awake while any player is in it.

Not shared: loose casks and fruit, jug consecration, burned camps. Two players entering a fresh mine floor within the same
few hundredths of a second can get different floors; they then do not see each other until one re-enters.

#### What a fight leaves lying around (`js/combat/coop-combat.js`, `window.CoopCombat`)

Messages start with `c:`. The rule: **everything stands, burns and flies in every window of the area, but each window
only acts on what it runs itself** (its player, its pets, its creatures), so nothing happens twice. Code that burns,
splashes or catches actors asks `CoopCombat.runsElsewhere(actor)` (or `c.coopCopy`) and leaves those alone.

Boss magic (`c:magic`, `noteMagic` / `seeMagic`) follows it too: lich bolts, erupting earth, pillars, icicles, the plasm trail
and shockwave, the radial throw, the guardian's stage, and a headtaker's landing mark and thrown head. The caster's window sends the cast, the
others perform it with their copy as the caster. A new boss spell needs a line in `MAGIC` and a show function.

- **Traps and barricades** (`battle-tactics.js`, `battle-barricades.js`): the window that runs a creature springs the trap;
  every window counts all hits on a barricade. A barricade is named by its tile. Charges are paid by whoever placed it.
- **Flasks** fly in all windows and shatter where the thrower's does. **Blasts** hit creatures from the window that set
  them off; every other window decides for its own player (`blastOwnPlayer`).
- **Hooks:** the hooking window places the creature; its runner holds it still and follows (`holdForOther`). If the runner
  says no (`c:grab-no`) or hears nothing for 1.2 s, it lets go. The landing's damage is an ordinary hit.
- **A Tzatzul carrying a guest:** the bird flies in its runner's window; the guest's window hangs its player on the copy of
  the bird (`hangOnCopy`), and only after the dive really hurt them. The guest enters the nest in their own window.
- **Swing trails, lunge stamps, sounds and voices** are only for show and may be lost. A sound that every window already
  makes for itself must be wrapped in `CoopCombat.quietly(...)`, or it is heard twice.
- **Shoulder pets** (`js/coop-shoulder-pets.js`): the profile says which animal it is; each window builds and seats it. The
  pose (`p`) says which of its two perches it is on, its heading and its head, as drawn in its owner's window. Perches are
  authored from the floor: seat it on the walker's rig root, never on `avatarGroup` (origin mid-body). Perch artwork (curl,
  split frame, Small head) comes from `PlayerBodyAttachmentBridge.presentPerched`, the same code as our own pet.
- Whoever walks in is told what stands and burns (`greet`).

#### Wagons (`js/vehicles/coop-wagons.js`, `window.CoopWagons`)

- **One window runs the farm's wagon**, its *owner*; the others place theirs where it was 120 ms ago, the same delay as
  players and creatures have. Taking the reins, calling the wagon or sending it home makes you the owner. If the owner
  leaves the area, the best-ranked window still there takes over. Every change raises `epoch`, and the higher one wins,
  so two players grabbing the reins at once cannot both keep them. `parkedWagon` goes to everybody, wherever they are.
- **Riders say where they stand in the wagon**, not in the world (`k` in a player's state, and in a creature's), and each
  window puts them on the wagon it draws. Seats taken by others are taken. Nobody can send a wagon home from under
  somebody.
- **Roads:** when the driver reaches a road's end, everybody aboard makes the same journey and gets their place back once
  the wagon has arrived. Who cannot go there (a story gate) stays behind.
- **Garage and cargo are the host's record.** A guest's load, unload or repair shows at once and is checked by the host;
  if two reach for one load, the later one has to let go. A blast is told to whoever runs the wagon, so it hurts once.
  Wild things a guest loads stay gone from that guest's own maps (`coopPrivate.cargoOrigins`).
- **Enemy wagons follow the creatures** (`js/coop-creatures.js`): whoever runs those drives them, the others show a
  `mirror`. When the creatures change hands, the mirror becomes the real wagon where it stands, crew and riders aboard,
  and the former runner's becomes a mirror. Crews chase, board and leap at any player.
- **Arriving at a moving wagon.** `parkedWagon` is up to four seconds old while it rolls, so fast travel waits (at most
  five seconds) for the owner's word of where it is now before it puts you beside it (`CoopWagons.placed`).
- **After a break in the connection** a guest asks again how things stand (`g:ask`, answered with `g:sync`). If it is at
  the reins and nobody took them meanwhile, it keeps the wagon, where it has it.
- **Building a map can hold a window still for over ten seconds.** That is no lost connection: messages from behind a
  loading screen carry `busy` and buy 90 s of patience, and a window that was held up itself reads its waiting messages
  before it gives up on anybody (`beat` in `js/coop-session.js`).
- **A hidden window** holds its player but keeps a followed wagon rolling. If the player at the reins hides their window,
  the wagon stops, and somebody else can only take the reins once that seat is free.

### Online co-op (`js/coop-online.js`, `coop.html`): stage 5

The same session over a direct WebRTC connection between two computers. There is no game server and no lobby service.

1. Host: Settings → **Play online with a friend** → *Invite*, and sends the link (`coop.html#<code>`) to one friend.
2. Friend: opens it, gets a reply code, sends that back. Or, from inside the game: **Join a friend** (Settings, and the first
   save screen), and pastes the link.
3. Host pastes the code. The friend's page gets the world, starts the game and they pick or make a farmer.

| Module | Owns |
| --- | --- |
| `js/coop-webrtc.js` (`CoopRtc`) | the connection, invite/reply codes, cutting up big messages, `clean()` |
| `js/coop-online.js` (`CoopOnline`) | host: invites, the hub that adds connected computers to the two-window channel, `packWorld` |
| `coop.html` + `js/coop-join-page.js` (`HobunjiOnlineJoin`) | guest: holds the connection and **frames** `index.html?coop=join`, so the game may reload without losing it |
| `js/coop-join-button.js` (`CoopJoinButton`) | **Join a friend**: saves as Quit does, then opens `coop.html`. In the joined game: *Back to my own farm* (`HobunjiOnlineJoin.leave()`) |
| `js/coop-kept-farmers.js` (`CoopKeptFarmers`) | puts a visiting farmer back after a Primary Save Folder loads |
| `CoopTransport.create(role)` | picks: two windows, the framed game's link to its page, or the host's hub |

- **The guest's copy of the world.** `packWorld` sends the world record, every stored value that belongs to this world id and
  the names and looks of its members, but not other members' packs. `install()` puts that in the guest's sandbox *in place of*
  their own worlds. New per-world storage travels by itself if its key contains the world id or it is an object keyed by it.
- **Saving.** The host saves the guest's farmer as in two-window co-op. The join page also writes the farmer (not the world)
  into the guest's own saves, so it can be used elsewhere. Online the guest saves at least once a minute.
- **Save folders.** The guest's folder is not written while they visit, and at the next start it replaces the browser's saves.
  `CoopKeptFarmers` therefore remembers the farmer as they were before the visit and now, and every folder load puts the new one
  back if the folder still has the old one. A farmer who changed in the folder meanwhile is left alone.
- **Desktop app.** Its pages are `hobunji://game/…`, so its invite links lead to the public web copy of the game
  (`joinAddress` in `js/coop-online.js`), and it joins with **Join a friend**. App and browser can play together when both have
  the same co-op version. Electron never shows a "leave this page?" question; `desktop/main.cjs` lets the page go, because
  closing saves first (`desktop/close-save.cjs`, also for the join page).
- **Identity.** A farmer's `playerId` is its secret: it is never sent to other players, a stored member record is only given to
  a computer that knows it, and a save for a known farmer is refused without it. The hub ties one connection to one player id.
- **Everything received goes through `CoopRtc.clean()`**: plain data, finite numbers, no markup characters, no web addresses
  except embedded PNG/JPEG/WebP. Messages travel as JSON, so do not send `undefined`, `NaN`, Maps or typed arrays.
- **Losing the connection** keeps the guest's game open; a new invite link pasted there continues it. A host reload ends
  every connection.
- **Limits.** Without a server in between, some networks (strict company or mobile networks) cannot connect; then use the
  host's own server (next section). Each invite is for one
  friend, up to three. Google's and Cloudflare's public STUN servers are asked for the computer's public address.

#### Your own server (`server/hobunji-server.js`, `js/coop-relay.js`)

A program on the host's computer that passes messages between the host's game and the friends' join pages; players' steps are
in `server/README.md`. The world still runs in the host's browser. One link for everybody, no reply codes, automatic reconnect.

- `server/hobunji-server.js` is one file without dependencies. It listens on 127.0.0.1, starts `cloudflared` for a public
  https address (or takes `--public`), and never reads game messages. The **key** (server code) makes a client the host, the
  **token** (in the link) makes it a friend.
- `CoopRelay.host/join` produce links of the same shape as `CoopRtc`, so `js/coop-online.js` treats a friend at the server as one
  more connection, with the same identity rules and `clean()`.
- When the host's game goes, friends stay at the server and are told; a reloaded host tab goes back to hosting by itself
  (`sessionStorage`), friends say hello again and go on. When the server goes, both sides keep trying.
- Kind `f` messages (positions) are dropped when a receiver falls behind; everything else is delivered in order.
- Not for a friend's computer to trust blindly: a link can point to any https server, like any web link.

### Hidden windows (`js/coop-background.js`, `CoopBackground`)

Browsers stop `requestAnimationFrame` in hidden tabs and minimised or covered windows. While a co-op window with company is
hidden, a worker beats every 33 ms and answers every waiting `requestAnimationFrame`, so the whole game goes on in its normal
frame order. Single-player still pauses when hidden.

- `CoopBackground.running()` is the one question to ask. `game.js` then skips drawing (but updates the scene's matrices, which
  hit checks read, and runs the before-render clients that move ruin doors, lifts and bosses' endings) and holds the local player exactly as an open menu does in co-op (`localPaused`).
- That player is **away**: `player._away`, also on the other windows' copies. Enemies ignore them, `damagePlayer` refuses, and
  `TimeConsensus` does not wait for them at bedtime. They cannot be hurt for two seconds after coming back.
- Nothing may wait for a click in a hidden window: the midnight Day Review counts as read. New blocking dialogs need the same.
- Timers in a hidden tab are rounded to a second, later to a minute. Use `CoopBackground.wait(ms)` for delays the world
  depends on, or count in the frame loop.
- Phones that switch app and sleeping computers stop the page entirely; the others then lose the connection.
- Testing: Playwright pages never become hidden. Use Chrome's new headless mode over plain CDP and bring another tab to the front.

Tests: `scripts/test-coop-session.js`, `scripts/test-coop-creatures.js`, `scripts/test-coop-indoors.js`, `scripts/test-player-pose-stream.js`, `scripts/test-coop-shoulder-pets.js`, `scripts/test-coop-guest-sandbox.js`, `scripts/test-coop-join-button.js`.

### Still singleton-bound (next up)

- **Damage routing sweep (attackers that pick a player themselves).** Done, with `scripts/test-attacker-damage-routing.js` (real modules + real `ActorRegistry`/`DamageAuthority`) and a co-op scenario in `test-shattercasks.js`, each shown to fail on the old code: Grehlr burrow bite and Drenkirra pellet charged a **guest's** hit to the local player's `damagePlayer` (the host took it), and the Tzatzul peck damaged a guest *as a creature* (a remote entity is neither `deps.player` nor `isPlayer`); all three now hurt the player actually struck via `DamageAuthority.hit`. A guest on **another map** is no longer bitten/pecked/pelleted by x/y coincidence (`ActorRegistry.isElsewhere(entity, areaId)`: a registered player known to be elsewhere; the pellet used to area-filter creature targets only). Shattercask and Soursap-fruit blasts never included guests at all (victims were `[deps.player, hostiles, npcs]`); they now hurt every registered player in the radius through the authority. `combat-animal-attacks.js` was already safe (its cone lunge skips a target whose `areaId` differs); that is now pinned by tests.
- **The authority's local route is late-bound to the live `Combat.deps.damagePlayer`** (`game.js`). `DamageAuthority.init` used to receive the bare `damagePlayer`, but three modules wrap `Combat.deps.damagePlayer` after init: blink-dodge near-hit feedback and defensive events, the trinket knockback modifier, and the Shattercask back-burden hook (a carried charge reacting to its carrier being hit). Every hit on the local player routed through the authority (bandit swings, Voorg kick, swarm ticks and the rest, since they were migrated) silently skipped all three. Any new wrapper installed on that dep is now seen by both routes.
- **Deferred on purpose (ruins; needs "every player in the ruin")**: `combat-lich.js`, `combat-special-liches.js`, `dev-random-ruin-lich-themes.js` and `combat-maskbound-headtaker.js`. The lich victim lists are literally `[deps.player, ...hostileObjects]` and their per-victim effects (entrancement, goo slow, puddle sink presentation, `PlayerDowned.dieImmediately`) live on the local avatar, so a guest can never be a victim there and converting only the damage call would be inert and untestable. Net effect today: a guest in a lich or Maskbound room is **ignored/immune** rather than mis-hit (a Maskbound Headtaker whose target is a guest does nothing: `humanoid()` needs a portrait avatar, which a remote body lacks). Azgarlu's warhammer (`special-liches.js`) damages its AI target through `damageCreature` when that target is not `deps.player`, so a guest it targets would be hit as a creature; fix with the Tzatzul pattern when ruins go co-op.
- Deliberately local-only (they are the local avatar's own action): `skeeri-ruins.js` swoop, `combat-camera-alignment-bridge.js` aerial wall impact, ruin/cave-trap deps in `game.js`, `respawnPlayer`/`PlayerDowned`/`GameFeel.playerHurt`. Ruin hazards must become "every player in the ruin" before co-op ruins.
- Other `performance.now()` gameplay timers (`invulnUntil` on the local player, `combat-input.js`, stamina windows set from `game.js`) are still wall-clock.
- `nearestPlayer` callers should switch to `strict: true` once hostiles in other zones are simulated.
- `WildernessChunks` residency, sleep/time advance and cutscenes assume one player.

Rule for new code: **never assume the local player is the only player.** Take a
target/actor, ask the registry for players, and read time from `SimClock`.

## The intended model

- One player is the **world owner**. Their character save is the "main"
  character for that world/save file.
- Other players **join with their own character save** — bringing their own
  gear inventory, levels, and combat loadout/ability choices with them.
- Each joining player's **regular (non-gear) inventory** — resources, crafting
  materials, unequipped stackables, etc. — is scoped to the specific
  `(world save, player save)` pair, not to the player globally. Leave the
  world, and that inventory stays behind; join a different world with the same
  character, and you get that world's own stash.
- Gear/levels/combat loadout travel with the character across worlds; regular
  inventory does not.

## What already lines up with this (good news)

The save schema in `docs/onboarding.js` / `docs/game.js` was apparently already
designed with this split in mind, well before any networking existed:

- `hobunjiSaveMeta` (`docs/onboarding.js:454`) stores `characters[]` and
  `worlds[]` as separate arrays — not one flat blob per save slot.
- A character record carries exactly the "travels with you" data: appearance,
  cosmetics, `gearInventory` (tools/clothing/charms/whistles/toolMastery),
  `combatLoadout`, `abilityProgression`, skill levels, stats, and a hidden
  `playerId` UUID that's explicitly commented (`docs/onboarding.js:469-476`)
  as being there so "a real network identity can be layered in later without
  touching save-slot bookkeeping."
- A world record (`docs/onboarding.js:544-560`) has `ownerCharacterId`,
  `farmhands: [{characterId, permissions}]`, and — this is the important
  one — `members: { [characterId]: memberState }`, where `memberState`
  (`docs/onboarding.js:528-536`) holds `nonGearInventory`, `packClothing`,
  `npcRelationships`, and `questProgress`, explicitly commented as
  "world-scoped: stays behind when a character leaves the world, unlike
  gear/skills/stats which travel with the character." **This is already the
  exact (world, player) inventory scoping described above** — it just isn't
  driven by a network yet, only by switching which world/character the local
  single-player session has loaded.
- A farmhand permission model already exists (`isWorldOwner`,
  `getFarmhandPermissions`, `addFarmhand`/`removeFarmhand`,
  `docs/onboarding.js:563-604`, mirrored in `docs/game.js:3832-3902`), plus a
  content-gating helper `canAccessContent(visibility)` (`docs/game.js:3933+`)
  for owner-only vs. farmhand-only content. This is a reasonable seed for a
  future host/guest **authority** model, but today it only gates UI/content
  visibility — it has no bearing on who's allowed to mutate simulation state,
  because there's only ever one simulation.

So the hard problem isn't the data model — it's that **everything runs in one
browser tab as a pile of module-level singletons**, with no client/server or
host/guest split at all. `docs/game.js` is a single IIFE where `player`,
`inventory`, `gearInventory`, `hostileObjects`, `companionObjects`,
`equipmentSlots`, the active camera, etc. are all plain module-level
`let`/`const` — there is exactly one of everything. Every read/write of
`hobunjiSaveMeta` (`docs/game.js`'s `saveGearInventory`, `saveMemberWorldData`
at `docs/game.js:3911-3927`, `combat-loadout.js`'s `persist()`,
`combat-progression.js`'s `persist()`) is a local read-modify-write against
`localStorage`, not a call to any authority — comments like
`docs/game.js:3852` (`// real multiplayer: window.__hobunjiSetFarmRole(...)`)
and `docs/game.js:3829` ("until networking exists to push a live update")
confirm multiplayer has been anticipated but never started.

## Desync-risk inventory

This is a real-time action game (staged windup → strike → recover melee
combat, dt-driven creature AI), which is exactly the kind of simulation that's
hardest to keep in sync across independent clients. In rough order of risk:

### 1. Combat — highest risk
- All timing is **wall-clock** (`performance.now()`), not tick-counted:
  combo-reset windows (`docs/js/combat/combat-combo.js:91,101-102`), charged
  attack duration (`combat-charged-breaker.js:52-98`), stamina
  regen/exhaustion windows (`resource-system.js:157,218,244-251`), tap-vs-hold
  input disambiguation (`combat-input.js:22-24`). Two peers each running their
  own `performance.now()` will disagree about exactly when a window opens or
  closes. A future netcode layer needs an authoritative clock (host time, or
  a synchronized/interpolated logical clock) that all combat timers read from
  instead of the local wall clock. **Not fixed in this pass** — doing so
  needs an actual shared clock, which doesn't exist without networking.
- Hit detection is geometric cone tests (`inCone()`, `docs/game.js:3056`)
  against live `x/y` positions computed every frame from local input — this
  is classic client-side-prediction territory. Whoever is authoritative for a
  given entity's position needs to resolve the hit; the other side needs
  reconciliation/rollback or must simply defer to the authority's result.
- Each ability module (`combat-combo.js`, `combat-combo-streak.js`,
  `combat-charged-breaker.js`, `combat-blink-dodge.js`,
  `combat-counter-shield.js`) keeps its own module-level closure state
  (`comboIndex`, `streak`, charge `startedAt`, dodge `active`, etc.), and
  `combat-loadout.js`/`combat-progression.js` likewise keep single global
  maps keyed only by weapon. **This turns out not to need per-player
  instancing**, on reflection: the intended model has each player running
  their *own* full client (their own browser tab/process), not one process
  simulating several players at once — so each player's browser already has
  its own independent copy of all this state for free, the same way it
  already has its own independent `player`/`inventory`/`equipmentSlots`.
  Instancing these closures would only matter for a same-process local
  co-op/split-screen mode, which isn't the model described here. What
  genuinely needs multi-entity awareness *within* a single client is
  different: the world owner's client needs to know about every present
  player for NPC/creature AI purposes (aggro, targeting, companion
  ownership) — see the `players` list and companion `master` field below,
  both already generalized.
- `resource-system.js`'s afflict-proc chance/magnitude and every
  gameplay-affecting `Math.random()` call in creature AI (attack selection,
  wander targeting, evasive-orbit side, den-pack spawns, loot rolls) now go
  through a shared seedable RNG (`window.GameRandom`, defined in
  `resource-system.js`) instead of raw `Math.random()` — **done in this
  pass**. It's still seeded from `Math.random()` at session start (so
  single-player feel is unchanged), but every one of those rolls is now one
  seed away from being made deterministic/replicated once an authoritative
  host exists, or from being resolved once and broadcast instead of each
  peer re-rolling independently. Purely cosmetic randomness (particle FX,
  audio pitch variance, death-ragdoll tumble direction) deliberately stays on
  `Math.random()` — nothing downstream depends on peers agreeing on those.
- Enemy/companion targeting hardcoding the single local player as the only
  possible target is **now fixed**: `docs/game.js` has a `players` array
  (today just `[player]`) and a `nearestPlayer(x, y)` helper; `updateHostiles`
  acquires and sticks to a `c.targetPlayer` drawn from that list instead of
  reading the bare `player` singleton, and `combat-animal-attacks.js`'s
  `gatherTargets()` iterates `deps.players` (falling back to `[deps.player]`).
  A second connected player just needs to be pushed into `players` for
  hostiles to notice and chase them too — nothing in the AI itself needs to
  change further. Actually *landing* a hit on a non-local player is still out
  of scope: `damagePlayer`/`respawnPlayer` (`docs/game.js:3043-3067`) remain
  hardwired to the one local `player`, which is harmless today (there's only
  ever one entry in `players`) but is real follow-up work — likely as part of
  whatever remote-player representation a networked guest gets on the
  owner's client, not a standalone "instance combat" refactor.

### 2. NPC/creature transforms & AI — high risk
- Creatures are plain objects (`makeCreatureEntity`, `docs/game.js:2709+`)
  integrated every frame via manual Euler stepping
  (`moveCreatureToward`/`updateCreatureMesh`, `docs/game.js:3218-3312`), with
  render position separately lerped toward simulated `x/y`. NPCs
  (`makeNpcWalker`, `docs/game.js:6973+`) are similar but keyed off
  `resolveNpcScheduleTarget` (`docs/game.js:6839-6889`), which is deterministic
  given shared game time — a good sign, since it means NPC daily schedules
  *could* stay in sync across peers without any position traffic at all, as
  long as clocks and map state agree.
- Movement/collision math uses real `dt` (clamped to 0.04s,
  `docs/game.js:17149`), not a fixed simulation tick — different peers'
  frame timing will integrate slightly differently even given identical
  inputs, which rules out true deterministic lockstep without also fixing the
  tick rate.
- Gameplay-affecting `Math.random()` calls in creature AI (attack selection,
  wander target/timing, evasive-orbit side, pack spawn species/count/
  position) now go through the shared seedable `window.GameRandom` — see
  above; **done in this pass**.
- Animation state for creatures/NPCs has no skeletal
  `AnimationMixer`/clip-blending at all — it's sprite-plane swapping. The
  run-cycle frame index (`runFrame`, `updateCreatureAnimFrame` in
  `docs/game.js`) **used to be** a small persistent per-frame timer
  (`runFrameT += dt`, advance every 0.18s) — the kind of thing that drifts
  once replicated, since it depends on each peer's own tick history rather
  than on anything actually synced. **Fixed in this pass**: it's now driven
  by actual ground covered since the last call (`runFrameDistPx`, same
  accumulator pattern the existing `_footstepAdvance`/footstep-sound code
  already used), so the frame falls out of position — which *is* the thing
  that gets synced/reconciled — instead of needing its own state kept in
  lockstep. The separate mesh-morph "breathing" phase-cycle
  (`docs/config/animations/breathing-default.json`, driven by
  `docs/js/portrait-breathing.js`) turned out to already be fine on this
  specific axis — its phase is `(nowMs / 1000) % totalCycleDuration`, a pure
  function of the timestamp with no accumulated state, so it can't drift from
  missed ticks or differing frame timing. Its remaining gap is the one
  described above for combat timing generally: `nowMs` is each peer's own
  wall clock, not a shared one, so it needs the same future authoritative/
  synchronized clock, not a code fix on its own.
- There is today **no authoritative/client-predicted split whatsoever** —
  every creature/NPC/player is simulated locally, once, by the one browser
  tab running the game. The natural fit given the intended model (one world
  owner) is: the world owner's client is authoritative for all NPCs,
  creatures, and world state; guest clients send inputs and render
  interpolated/reconciled state for everything they don't own locally (their
  own player at least, possibly with owner-side reconciliation on hit
  results).

### 3. Save/inventory writes — medium risk, but the schema already helps
- Every save-affecting function does its own `localStorage`
  read-modify-write of the whole `hobunjiSaveMeta` blob (`docs/game.js`'s
  `saveGearInventory` at `1712-1719` and `saveMemberWorldData` at
  `3911-3927`, plus `combat-loadout.js` and `combat-progression.js`'s own
  `persist()`s). In multiplayer, only the entity that legitimately owns a
  slice of that data should be allowed to write it: a joining player's client
  is the authority for their own `characters[]` entry (gear/loadout/
  progression); the world owner's client is the authority for
  `worlds[].members[characterId]` (the per-world-per-player inventory) and
  for shared world state (farm layout, placed objects, livestock). None of
  today's persistence functions know or care who's allowed to write what —
  that's the gap to close, not the data shape.

### 4. Animal companion "master" reference — now addressed in this pass
Before this change, every companion behavior in `docs/game.js`'s
`updateCompanions()` and in `combat-animal-attacks.js`'s `guardChargeStart()`
hardcoded the single global `player` object as who a companion follows,
defends, and orients away from — explicitly called out in a comment as
"treating the player as its master." That's now been generalized:

- Companion entities carry a `master` field (`docs/game.js`, the object
  literal in `makeCreatureEntity`) — any object shaped like `{x, y, angle,
  climbing}` (the same shape as the real `player`) can be a master.
- `updateCompanions()` reads `c.master || player` instead of `player`
  directly, throughout (climbing-cling behavior, alert-range checks, chase/
  wander-toward-owner).
- `syncCompanionFromWhistle(master = player)` now takes an explicit master
  and looks up/despawns only *that* master's companion in `companionObjects`
  (instead of assuming exactly one companion exists globally), so two
  distinct masters can each have their own whistle-summoned companion
  side-by-side without clobbering each other.
- `combat-animal-attacks.js`'s `guardChargeStart()` reads `c.master` for its
  "shove away from whoever I'm guarding" angle instead of `deps.player`.
- The Cutscene Director's live-combat simulation (`docs/game.js`'s
  `runCombat`, ~line 20835+) now explicitly assigns `c.master = player` when
  registering an authored companion, and clears it back to `null` when the
  cutscene ends, instead of relying on an implicit global.

**What this does *not* yet do:** it doesn't wire up a second player's
companion or an NPC-owned companion — those features don't exist yet. It
removes the code-level obstacle (the hardcoded singleton) so that when either
feature is built, the companion AI itself doesn't need touching — only the
call site that decides who a given companion's master is. One caveat for a
future NPC master specifically: NPC entities (`makeNpcWalker`,
`docs/game.js:6973+`) store position as `root.position`/`rot`, not the flat
`x/y/angle/climbing` shape the companion AI reads — an NPC used as a master
will need a small adapter (or those fields exposed directly) rather than
being passed in as-is.

## Suggested rough shape for the eventual implementation

Not a committed plan, just the shape this points toward given the above.
**Each player runs their own full client** (their own browser tab/process,
own `player`/`inventory`/`equipmentSlots`/combat ability state — none of
that needs instancing within one process, since there's only ever one
process per player). What a client needs beyond simulating its own player:

1. **Authority**: the world owner's client is authoritative for the shared
   world simulation — NPCs, wild creatures, farm/world state, calendar/
   weather. Guest clients send their own inputs and locally predict their own
   player only; everything else (including other players) is
   received/interpolated from the owner.
2. **Multi-entity awareness on whichever client simulates the shared
   world** (the owner's): it needs to know about every present player for
   NPC/creature AI purposes. **Already generalized in this pass**: the
   `players` list + `nearestPlayer()` helper let hostile creatures aggro/
   chase/attack whichever player is nearest instead of a hardcoded singleton,
   and the companion `master` field lets a companion follow/defend any
   qualifying entity instead of hardcoding `player`. What's still missing is
   the remote-player representation itself — a guest's avatar, on the
   owner's client, needs *something* in the `players` array and *something*
   `damagePlayer`-shaped to actually take a hit; today `damagePlayer`/
   `respawnPlayer` are still hardwired to the one local `player` object.
3. **Save authority split**: character-portable data (gear, levels, loadout,
   progression) is written by its owning player's client; world+member data
   (`worlds[].members[characterId]`, farm layout, livestock) is written by the
   world owner's client and pushed to joined guests.
4. **Deterministic timing**: replace `performance.now()`-based combat/AI
   windows with a shared/authoritative clock once one exists to read from.
   Gameplay-affecting `Math.random()` calls are **already seeded** through
   `window.GameRandom` (this pass) so that part just needs the seed itself
   synced/broadcast, rather than each roll being converted individually.
5. **Companion master**: now trivially per-player thanks to the change in
   this pass — each connected player's client calls
   `syncCompanionFromWhistle(theirOwnPlayerObject)`; an NPC-owned companion
   just needs an NPC-shaped master adapter and a call site, whenever that
   feature is wanted.

## Offline residency and independent households (implementation in stages)

The same save-select flow must work without a network: choose character B,
visit character A's existing world, reopen it as A to accept B, then reopen
as B. A visitor may adventure and make ordinary friends but cannot start a
date, accrue Romance, propose or marry. Acceptance is independent of work
permissions. `FarmMembership` owns the pure transitions and `FarmAccess`
owns the live owner-authorized write. Save members store their own stable
`residence` ID; the owner has the farmhouse and accepted farmhands reserve
one cabin each (maximum three). A visitor never creates a cabin entitlement.
Legacy farmhand grants remain accepted to avoid deleting existing family saves.
Leaving/revoking a resident with a spouse, engagement or established home
requires a future explicit household resolution rather than silently deleting
the family. Existing other-member engagements/spouses block romantic actions
in the same world, including when their character is offline. No per-frame
save scans are needed.

**Stage 1 (implemented):** save-select visitor status, owner acceptance,
permission changes, persistent pending cabin entitlement, visitor romance
gates and cross-member reservation checks. Non-owner ordinary logins spawn
on the exterior farmhouse doorstep. Existing marriages are preserved. New
farmhand weddings are intentionally blocked while cabin interiors are pending:
the current spouse resolver, child home and meal service all still point to
the one farmhouse. Stage 2 below adds the physical starter cabin but does not yet make the family runtime household-scoped.

**Stage 2 (implemented; draft):** Owner selects an accepted farmhand's
"Place Cabin" action and chooses an empty 3×2 farm footprint in Farm Layout.
The starter is a 6×4 authored Highland room rendered by the existing house
generator, with x/z scale 0.5 and y unchanged, retaining a 12×8 interior
floor (the ordinary 2× indoor resolution). Only the door is not compressed: it keeps the
farmhouse door's size and fills the middle cell of the south wall.
Cabins placed before they were 3×2 load at their saved 2×2 and grow one cell east after the
farm has loaded (`FarmEditor.widenOldCabins`, on the farm's own computer, never in a
guest's copy). They stay 2×2 if that ground is taken, if the home has extra rooms, or if a window or
ornament is fixed to a wall that would move. A south-facing entrance reserves
a separate approach tile. Cabins never join farmhouse roofs or interior
corridors. The world-scoped layout serializes the stable home ID, cabin
slot, exterior position, and furnishings. The fixed indoor slot is unchanged
by relocating a cabin. The resident enters and logs in at their own cabin
and receives a starter bed; the owner can move each cabin independently.
Resident furnishings and partitions are editable without shared farm
furniture permission; access to shared storage is unchanged. Household
removal or character deletion is blocked while a cabin exists.

This interim implementation allocates three disconnected, full-size cabin
room slots in a reserved strip of the existing interior grid (not three
additional per-frame simulation loops). The area ID is still the shared
legacy interior scene, not a real independent NPC simulation area. Private
door entry is restricted to the resident pending visit/access rules. Sleep
passages carry the cabin home ID. At the end of stage 2, main-house family routines still ignored cabin furniture
and new farmhand marriages were blocked. Partial restore or failed placement
cannot silently discard an established cabin.

**Stage 3 (implemented; draft):** Accepted residents with a built cabin can
propose and marry. The same selected-member family runtime addresses beds,
chairs, child baskets, child home IDs, meal pots, pantry, birth/adoption
passages and adoption doorstep visits by the resident's housing ID. Owner
pantry/meal keys remain unchanged; cabins have their own namespaced meal
metadata in Farm Storage. Shared farm stock is still shared. Farmhouse and
cabin NPC travel use the actual generated door approaches and full-size
interior landing cells, including exiting one disconnected home before
entering another. Furniture/partition edits stay in the active resident's
home. Returning-character onboarding now restores the existing
`npcFarmPlotState.work` ledger instead of silently dropping work points/wages.

Inactive households are indexed from the existing world-member saves once
per local session; no new persistent family registry or repeated save scans.
Inactive spouses retain their own night/egg-bed, ordinary town work and
farm-wandering schedules. Inactive children age against the shared clock,
sleep in their own home and play outside during the day; their ordinary
NPC avatar is only created where observed and discarded once unobserved.
These are deliberately reduced routines, not equivalent to the active
family simulation. Inactive family workers cannot debit the active player's
work budget. Stage 5 enables owner-assigned shared crop plots.

**Stage 4 (implemented in part; draft):** Inactive spouses and non-infant
children eat at represented shared-clock meal boundaries (including skipped
time). Their own saved cooking favorites and recipe unlocks determine food;
shared ingredients can supplement a requested favorite only with that member's
storage grant. One detached world-meta transaction commits the private meal
state, ingredients/grades and that member's work points, without restoring
any other character into live cooking/family/work singletons. Meal stamps
prevent a replay of the same or earlier meal after a crash or character switch.
Assigned inactive livestock workers can collect ready adult animal resources
into shared Farm Storage and pet eligible animals, at most one chore per
represented working hour; the actual animal cooldown, goods/grade, work
points, activity log, usefulness XP and per-hour receipt commit together.
The same job discovery, quality, age and budget rules are reused, with that
resident's own permissions. Receipts remain intact when their character is
loaded and saved again. No per-frame work or new background timers are added.
These chores are logical, not animated service.

**Stage 5 (implemented in part; draft):** The owner can assign spouses and
non-infant children from other established households to shared farm plots.
Inactive workers use the existing job priority, worker lineup, seed blocks,
crop validation, quality and work-point rules. Their own plant, harvest,
storage and terrain permissions govern which jobs are possible. One logical
crop plot job per household per represented working hour (after livestock
chores, outside meal hours) tills, sows, harvests or digs real farm tiles.
Stock, work points, usefulness and an absolute tile patch commit together
in world metadata; the saved farm layout carries a matching receipt.
Recovery replays only unacknowledged patches absent from the durable layout,
so failed layout or acknowledgement writes cannot duplicate payments or
overwrite later saved tile edits. Only clock edges schedule these jobs.
Active family plot work uses the same tile validation and grant rules.
**Stage 6 (implemented in part; draft):** Reconciled the draft with main at
b3282c9db (including the seated camera, meal admission and 30-minute extension,
wagon and combat changes). Inactive livestock workers can refill one compatible
fodder slot in an assigned animal's built barn, requiring both livestock and
shared storage permission; collect, refill and pet retain their usual priority.
Inactive workers assigned to full-sized processing buildings can load an eligible
input from shared storage and collect ready outputs, using their own ordered
ingredients, recipe favorites, pantry and usefulness. Queued batches progress
on the existing world clock and retain actual output grades and yield. The same
durable patch/receipt mechanism used for crops covers both barn troughs and
production queues. An existing active delivery escrow or live claim is never
stolen. Livestock work outranks processing, which outranks crop work; at most
one logical job per inactive household per represented hour, with meals first.
**Stage 7 (implemented in part; draft):** Reconciled main at fbabc34,
including the new livestock breeding and combat changes. Inactive household
assignments now cover ordinary timed processing furniture and aging vessels
using the same recipe resolver, game-hour deadlines, input quality and work
budget as the active station. Mixed furniture/building patches are recovered
together from a single paid receipt; collection removes only the saved job,
not the placement or rotation. Squeezing starts require a housed Small
livestock worker or an available, non-infant saved child assigned to the vat.
Existing collection plans retain their exact amount and grade; otherwise a
detached worker uses the input grade/yield without another character's perks.
Existing delivery escrow is not taken over; multi-input tea remains manual.
**Stage 8 (implemented in part; draft):** The authoritative represented
morning now progresses absent residents' own marriages and family plans,
using their saved character appearance and the actual spouse, never the
loaded player's identity. A biological birth or egg hatch requires a built
resident home with a bed; a qualifying simulated morning commits the exact
birth day and frozen child identity in that member's metadata. The active
player still requires their own real sleep passage. Inactive born children
exist immediately with a provisional name; the original naming prompt
renames the same child on returning to that character (no duplicate birth
or reset of age/usefulness). Adoption letters wait in the recipient's
outbox; dreams, consent, appearance selection and doorstep arrival remain
player-driven. Existing accepted adoptions that are interrupted before
naming can likewise retain the child's identity. Nursery baskets reconcile
from saved child IDs, with exact home ownership, no displacement of inactive
residents' decor, retryable separate layout checkpoints, and age-based
retirement. The inactive spouse follows existing morning/evening nursery
hours; no cross-household carry handles or chores are fabricated.
Dedicated inactive child dew-pile gathering, fuller child carry/social
schedules, cabin expansion, and interactive offline playtesting remain
pending.

**Stage 9 (implemented in part; draft):** Accepted residents can visit any
built cabin; entering does not transfer household authority. The original
farmhouse visit access remains, including for non-resident visitors, but
only the actual household owner may edit its rooms/furniture, use its own
beds or access private wardrobe contents. Shared farm permissions and the
existing household-specific romance, meal and parenting systems remain
distinct. Normal door entry and exact-placement restore use the same visit
gate, while normal login still prefers the active character's own home.
Inactive children use the ordinary observed-area NPC registry and neutral
dialogue, with current saved identity, not parent-only lines. NPC child
friendship/parent/sibling edges are generated for all established families
in the existing social graph; cached roster identity avoids repeated
inactive scans, and no new persistent kinship state is introduced. Authored
NPC kinship and active spouse in-law labels remain intact. Current main's
wagon-workshop changes are integrated.
**Stages 10–11 (implemented; draft):** Accepted farmhands with the owner's
construction grant can consume the existing room deeds in their own home.
Each cabin uses a compact integral exterior rectangle but keeps the deed's
full indoor room size. Built passages, room-local furniture and private wall
partitions follow room relocation and rotation. Invalid edits, occupied or
wall-decorated rooms, disconnected passages and failed saves are rejected or
rolled back. Empty additions may be demolished; unbuilt foundation cancellation
returns its deed. The farm owner may move an entire cabin without changing
its indoor coordinates. The fixed starter door remains protected.

**Stage 12 (implemented; draft):** Exterior roof voting, same-ridge overlap,
partial bridges and cross-gables reuse the farmhouse's single roof planner
inside each separate household. The common authored exterior lattice uses
half-scale X/Z and unchanged vertical dimensions, with exact deed sizes still
used for the interior. Authorized residents can pin the roof direction and
place or remove a chimney on an exposed compact wall cell if the derived
two-cell hearth fits; recovered chimneys are stored per home and both fixture
and roof edits roll back on a failed layout write. The fixed starter door
remains the only cabin entrance. Built-room layout work requires removing
cabins' existing chimneys first (whole-cabin relocation does not change
their indoor positions). Cabin linked windows and wall-mounted decoration
relocation remain pending.

**Stage 13 (implemented; draft):** Linked windows now use the same primary/
derived-peer system for every built household. Each compressed cabin cell
provides one two-authored-tile window slot, preserving exterior vertical height
and full-size indoor frames even for odd-sized deeds. The exterior wall cut is
scoped to its physical room; the indoor cut maps through the private room
planner. Window ownership, construction/furniture grants, occupied slots,
door/chimney conflicts and foreign wall hits are checked before placement.
Switching active characters restores other households' display-only peers
without granting editing rights. Ordinary indoor wall mounts must also target
the selected character's own floor. Cabin window interior offsets, generic
exterior cabin ornaments, whole-cabin relocation with linked windows, and
topology edits with mounted décor remain guarded until their transformations
and save rollback are implemented. No new continuous simulation loop.

**Stage 14 (implemented; draft):** The owner can relocate a whole cabin with
linked windows, preserving its room-local interior, stable pair identities,
chimneys, hearths, furniture and other households. A move that would cover an
existing exposed window is refused. Ordinary interior wall mounts now follow
their room's full-size translation and quarter-turn; all affected mounting
points are checked against the canonical indoor wall panels before saving.
An occupied/furnished room still cannot be demolished. Wall placement changes
are staged with the authoritative farmhouse layout and only published to the
optional sidecar after the layout save succeeds; a cache failure after a
successful layout save retains the committed metadata. Tests exercise the real
layout serializer, planner, wall bridge, and room-edit adapter, including
rejected saves. No new per-frame work. Building an addition with mounts,
individual room changes with linked windows or chimneys, cabin window offsets,
and generic exterior cabin mounts remain guarded.

**Stage 15 (implemented; draft):** Individual cabin room translations and
quarter-turns now preserve linked exterior windows, their full-size interior
peers and wall cutouts, chimneys, their two-cell hearths, and ordinary indoor
wall mounts. The transaction preserves compact wall-slot identity, rotates
the chimney side and exact derived hearth center, and checks canonical indoor
wall support, floor occupancy, connected passages and exposed foreign
household fixtures. Additions and empty-room demolition are allowed with
existing mounts and hearths when those supports remain valid. The layout,
furnishings and wall placements roll back together when an edit or save
fails. Tests exercise combined real-geometry moves/turns, obstructed and
successful additions, empty-room demolition, save failure and reload.
Preview still checks ground and connectivity; exact fixture validation runs
on committing the edit, with no new per-frame work.

**Stage 16 (implemented; draft):** Window interior alignment now supports
cabins through the existing furniture menu. A one-tile shift either way
leaves the exterior frame and cut unchanged; the full indoor aperture must
fit the room's canonical wall without crossing an edge, doorway, adjacent
window, fireplace or another wall-mount contact. Confirmation of a new cabin
window checks those same constraints before inventory consumption. The
primary link, derived peer and layout save commit together; failed layout
writes retain the original window. Ordinary authored exterior wall mounts
use the same piece-local compact wall-slot reservation, retain their aimed
height, and are editable only by the authorized household resident. They
follow room and whole-cabin edits without creating a second furnishing or
brick opening. Covered slots and conflicting architectural fixtures are
rejected; a failed structural save rolls back all affected mounts. Existing
ordinary-wall free aiming is unchanged. Exact cabin mounting checks run
during aiming/confirmation or structural edits, with no new idle frame loop.
Interactive visual checks remain pending.

**Stage 17 (implemented; draft):** A saved non-infant child assigned to a
squeezing vat can work that assignment while a different local character
plays the world, including a visitor. The owning household must have
storage access and a placed home; a carried/following child cannot work.
Each successful workday consumes one actual dew pile and starts the
authored timed milk-and-curds recipe using that child's usefulness and
configured yield. Its day stamp, free work log, usefulness XP and paired
dew/processor after-states share the detached metadata and layout recovery
receipt. Ready batches from inactive households deliver through the same
shared storage transaction without charging a second chore. Successful
daily work is remembered across character switches; an idle/busy/empty
vat may be retried at later represented work hours, with no new frame
polling. The inactive child has an ordinary schedule target at their
unfinished batch; the full inactive stomping pose remains unverified.
Another household cannot silently take, move or remove a reserved vat;
its resident can stop the assignment first. Existing active vat jobs
now identify their owning household for detached collection. The existing
active start still uses its original layout-save sequence; the new paired
receipt is for detached work. Verified metadata/layout/ack interruption,
receipt recovery, permissions, repeated hours, XP/log, both outputs,
and schedule handoff in isolated integration tests.

**Stage 18 (implemented; draft):** Absent spouses and older children
now share their own household's meal-table destinations during the ordinary
meal hour, using the same selected-table/available-chair logic and food
preview as the active household. The preview uses a read-only snapshot of
the resident's kitchen, recipe unlocks and storage grant; existing
clock-edge receipts remain the only detached meal consumption/work-point
authority. A meal forecast is cached per meal/roster, chairs are reserved
individually and moved/occupied seats are revalidated. These are schedule
targets, not a second bowl-serving animation or an invitation for visitors
to eat from someone else's pantry.

Offline spouses share the active home-relaxation routine, with their own
home, nursery, sleep and authored village work hours. Household traditions
use the saved resident's species and their spouse's appearance. Community
service, festivals and Spirit Communion can override ordinary sleep and
work; non-infant children follow the household's event destination. The
four detached farmwork domains also suspend new work during those events,
while already-started timed batches may finish and be delivered. Older
unassigned children can visit the village under the existing daily roll
and visit window. They select stable authored play/social stations, cached
by time block and schedule revision; assigned workers remain near the farm.
Inactive child rigs are still allocated only on an observed home/village
map after the area is settled. Full inactive spouse farm-chore walking,
newborn pickup/carry poses, live meal-pot/bowl service, and dynamic inactive
sibling cliques remain follow-up work. Tests cover meal privacy, chair
selection/movement/contention, no repeated storage reads, empty pantries,
separate traditions, schedule priority/visibility, and detached event
work suspension.

**Stage 19 (implemented; draft):** Visible newborn care for inactive
residents now uses the active infant portrait, limbs, torso carry mount,
hand targets, and rear-view rendering path. The inactive spouse walks to
their own nursery during care hours, picks the newborn up only when both
are close in the observed home, and returns the infant to the actual
basket during a holding break, sleep, meal, egg-care or weekly event.
Only one live visual proxy represents the held infant. It is never
registered as a player-pickable burden, never mutates the saved household
record, and cannot be handed to the visiting character. Ambient speech
follows that visible proxy. Transient handles are scoped to child, parent,
home and member; they are released on visibility/area loss, roster changes,
growth, scene replacement and world restore. The existing family lifecycle
tick owns care, including visitor sessions; no added interval, frame scan,
storage read or save-on-carry. Dev Companion family diagnostics mark
resident-only proxies and their home. Tests exercise active/resident
isolation, repeated ticks, real shared carry mesh/grip lifecycle, roster
refresh, pickup distance, schedule interruption and cleanup. This stage
covers observed nursery pickups/returns, not cross-map inactive baby
transport or back-stow while doing farm chores; live in-game visual
verification, inactive farmwork walking and actual meal service remain.

**Stage 20 (implemented; draft):** A successful natural-clock inactive
crop, trench, livestock or processing job now records one validated
presentation receipt in the same member work ledger transaction. The
receipt is retained through character switches, rejected if its paid
hour does not match, and hidden until any paired layout patch is
acknowledged. Skipped hours still settle real work, not live animation.
Absent spouses and non-infant children use their own paid job's farm
destination before ordinary shifts/play, while meals, events, egg care,
nursery care and dedicated vat batches retain their existing priorities.
The ordinary stand-slot/rotation solver and native hoe/dig tool targets
are reused; livestock and processor chores use their existing standing
work activity (including real moving animals, barn troughs and both
building/furniture processors). No new rig, timer, frame callback,
inventory read or write is performed by presentation. The existing
half-second farmwork tick advances a short work action only after the
observed NPC actually arrives and chooses the target. Completion releases
the resident for their own schedule without charging, granting XP,
mutating the tile, or paying output again. A route is invalidated by
expiration, removed assignment/permissions, replaced field state,
missing animal/station, or changed home membership. There is at most
one presentation per resident worker, and the previous town field
claim cannot compete with that hour's paid household duty. Dev Companion
farmwork diagnostics expose paid tasks, target and presentation progress.
The transaction still settles at the represented clock edge; visible
work is a bounded representation of paid work, not a second economy
or a requirement that the player watch the worker finish. Live visual
verification (especially animals and processor gestures), cross-area
newborn transport/back-stow and meal service remain follow-ups.

**Stage 21 (implemented; draft):** A paid farm-chore receipt assigned to an
inactive spouse can create a bounded nursery-to-farm childcare trip.
The same resident care policy first directs the parent to their own
actual basket, then releases the paid work route after a nearby observed
pickup or a logical arrival at an unobserved nursery. An infant never
appears in a parent's arms merely because the parent is already on the
farm. The existing torso mount stows the infant on the back while the
paid work remains unfinished and frees the hands for normal tools.
Completion, expiry, a conflicting meal/event, or a revoked task returns
the parent to their own cup; the existing arms pose is used on the way
back. The baby follows the carrier's actual tile and area, not the
active player or job destination. Ordinary village shifts are not
childcare trips. A missing or removed nursery prevents a new trip.

Only the observed, settled map may instantiate the infant source rig and
resident-only carry proxy. The original NPC map transfer is used when the
source follows a carrier into view; if observation moves away the grip
is cleared before the invisible rig is retired. An unobserved parent
retains only the lightweight trip identity, and a later observed map
reconstructs the disposable proxy. Native NPC movement and off-area
schedule relocation are suppressed for the attached source; its existing
portrait and limb renderer remains shared. No extra frame loop, authored
pose, burden-registration slot, inventory effect or saved custody write.
Membership, changed home, growth, or world restore release the grip and
logical trip. The active household's physical burden ownership stays
independent; ordinary safe nursery restore remains the reload fallback.
Dev Companion family care reports the pose, map and logical farm trip.
Arbitrary village outings and full live visual and offline save-switch
playtesting remain pending.

**Stage 22 (implemented; draft):** The observed resident household can
serve breakfast, lunch and dinner in its own settled farmhouse/cabin
interior. Its existing floor pot or shared authored hearth pot is visible;
the spouse follows separate pot/table stops, delivers individual bowls
to actual seated children and their own reserved place, and diners use
the existing autonomous eating animation. The first successful pot stop
settles that household only, via the same detached world transaction
used by offscreen meals. The saved dish/fed receipt gates presentation;
failed writes cannot fabricate food or points, and revisiting a paid
meal cannot charge again. Other homes and blocked paths retain the
clock-edge settlement. Leaving, changes of furniture, or the end of the
meal clear resident bowls and service props, independently of the local
player's active family. Only the observed household creates visual props;
no per-frame loop or offscreen simulation rig is added. Dev Companion
meal snapshots report resident orders, paid receipt and delivered bowls.
Owner outdoor tables continue using the logical fallback; real-device
visual and cross-character save-switch playtesting remain outstanding.

**Stage 23 (implemented; draft):** Inactive walking children use the same
temporary proximity-group owner as active siblings. A group is scoped to
the saved household; only currently observed resident children with a
free-play target on that map participate. Older children lead younger
siblings near their own cabin; paid work, meals, sleep, events, observed
map changes and restores release membership. Each eligible older child
retains the authored daily visit roll, but siblings use one cached
household rendezvous per visit block. Only in the observed village may
they redirect toward real authored peers, using the existing reciprocal
child play planner. Toddlers never join independent town visits.
The actual Spirit Communion/festival destination resolver now accepts
the resident's identity rather than relying on the loaded player's
traditions. Optional evening inn visits or visits to the Khibu relatives
use a deterministic, configurable 35% daily chance, 19:00–20:00 after
dinner/work and before children sleep. Actual paid work, weekly events,
weather emergencies, newborn/egg care and weddings take precedence.
These are family destinations, not player dates, and create no new saved
romance, food or payment. Walking children use separated family stops;
physical side-by-side escort between maps and newborn leisure outings
are not implemented. Off-area families use stable logical schedules
without peer scans or new rigs. The existing lifecycle prunes groups;
the Dev Companion resident-family social panel and explicit romance
snapshot expose group membership, observed targets and cached village visits. No added frame loop or separate social registry.

**Stage 24 (implemented; draft):** A failed canonical working-copy write
during Join or Play no longer publishes the attempted change in the
save-selection menu. The selected character/world mutations are prepared
in a detached candidate; only a successful metadata write publishes
them, or emits the playable profile. The existing storage/quota and
primary-folder staging policy is unchanged. A visible retry message
appears on failure. A failed new-world Play also preserves the typed name
and cannot leave a phantom world or duplicate it on retry. No extra
save reads or frame work. The real join/play handlers are tested with
injected storage failures, retries, and owner acceptance failure before
the existing two-character, two-world marriage regression. Full
rendered-world testing remains unverified: this checkout lacks art
assets and the installed Playwright package has no runnable Chromium.
Do not treat the module-level reload fixtures as a live game playtest.

**Stages 25–26 (implemented; draft):** A logged-out player is beyond the
playable map, not a simulated NPC. Dates end at the saved four-hour
deadline even while the player is absent. An NPC spouse has at most six
child slots, including children adopted by a new spouse (legacy existing
children are not deleted). The world owner may evict or report a farmhand
missing through Spearhead before the twins arrive, or Namu'i in the
watchhouse afterward. Both transitions revoke the grant, preserve the
physical cabin as vacant, and detach the spouse and children to town
schedules. An evicted spouse remains married and unavailable; a missing
spouse may court and remarry. Successful Play ends a missing report
without restoring the grant; an unremarried spouse becomes reserved
again. The NPC spouse and children acknowledge the return; remarriage
and adoption transfer custody in the same metadata transaction as the
wedding. Original child and biological-parent identities survive. NPC
pregnancies progress in town, while player pregnancies and pending
adoptions pause. A new grant and built home are required to rehouse a
displaced family. Pending player-origin plans after remarriage remain
preserved but paused; their eventual resumption is not defined.

**Stage 27 (implemented; draft):** Under Farmhands, the owner may explicitly
reassign an intact vacant cabin or confirm whole-cabin demolition. The
owner can retrieve furnishings from a vacant home using the existing
furniture tools, but cannot edit another resident's assigned home. Whole
demolition requires all furniture and wall mounts (including unresolved
saved records and linked-window backups) to have been cleared and saved,
and the relevant interior to be empty of players and NPCs. All cabin
rooms, foundations, partitions, doors and footprints are removed together;
architectural fixtures are recovered into the owner's fixture inventory.
Structural deeds are not refunded. The existing layout capture barrier
allows this only with the one-use preflight plan; a rejected layout write
restores the original cluster. The committed layout records
`demolishedCabins` receipts; metadata moves the matching unassigned IDs
to `retiredCabinIds` and never reuses them. Play and owner membership
actions reconcile receipts after an interrupted metadata write. The
physical slot can immediately be reused without reusing its old home
identity. Save Diagnostics exposes receipts; a former household and
its reunion status are independent of physical demolition. No new frame
callback, furniture renderer, or off-area rig is introduced.

**Stage 28 (implemented; draft):** Farm Plans & Layout already lets the
world owner drag or tap-move any cabin as a single cluster, whether assigned
or vacant. A regression now exercises the actual layout adapter against a
vacant cabin with a furnished starter, finished expansion, unfinished
foundation and exterior chimney. The built rooms keep their interior
coordinates and the saved vacancy remains unchanged. Only the owner may
relocate the cluster, from outside and onto valid ground.

Displaced children use the actual authored Gantami schedule and resolve
their own NPC parent's bedroom, including raw schedule-editor position
redirects. Younger children stay at home, and the existing floor-rest pose
handles napping/sleeping without assigning the adult's bed to every child.
During an observed schedule transition, an absent child can materialize at
the destination entrance along the existing door graph; otherwise it spawns
at the scheduled destination when observed. The half-hour arrival window is
transient and never builds unseen rooms or avatars. Existing walkers retain
native travel and change household metadata when custody changes. In-flight
child portrait builds from a restored world or superseded custody are retired.
Family diagnostics includes transient displaced destinations. Bird Bone and
Khazud still lack authored homes; no permanent home or unsupported bedroom
is invented for them. Physical travel, floor rest and social interaction
remain subject to rendered-game verification.

**Stage 29 (implemented; draft):** The existing occasional, non-romantic
resident family visits now admit one newborn when their NPC parent can
retrieve them from their own reconciled basket. The same nursery trip
planner as paid farmwork fetches the infant before the visit, uses the
shared arms pose through the farm, town, inn or Khibu household, and returns
them before competing obligations or at the end of the visit. Missing
nurseries, multiple newborns, and emergencies prevent leisure trips.
Observed rigs use the existing area-transfer and detached carry path only;
logical custody survives unobserved transitions without creating another
child, exposing player pickup, or writing household state. The debug
snapshot distinguishes farm and outing trips. Live movement/carry rendering
and physical escort of older siblings still need playtesting.

Keep this PR in draft until the remaining behavior is tested.

**Next stages (required before the offline feature is complete):**
- Playtest household visits, kinship, schedules and the existing active-family lifecycle in live cabin play; expand inactive child social/carry schedules.
- Validate displaced child/parent home routing and actual reunion/watchhouse
  dialogue, vacant cabin clearing and demolition in a rendered game. Several
  NPC home locations still lack complete authored stations. Broader physical
  family outings and inter-map escort, newborn leisure rendering and remaining inactive
  work parity need verification. Preserve the existing member-scoped
  authority, world clock and shared agricultural infrastructure/storage.
- Playtest the full sequence in two actual local characters, including dates,
  proposals, cabins/expansions, meals, children, jobs, save/reload, and
  switching back to the owner. Later networking should use these same
  world-member and household operations rather than a different game mode.
