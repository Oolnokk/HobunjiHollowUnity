# Vehicles: the wagon (plan)

Status: **phase 0 prototype only.** A dev-only box wagon (developer settings →
Wagon Prototype; furniture-textured parts, real creature sprites in harness) drives on outdoor maps: gaits, hitch physics, collision, road
speed, canter stamina, four seats and camera follow (`docs/js/vehicles/`,
`scripts/test-wagon-sim.js`). It has no final model or hitching and does not
cross map exits. The fit check (0b) is not done.
Numbers below and in `vehicle-defs.js` are starting values to tune by playing.

**The parked wagon: a second portable base.** Only one wagon stands in the world. An owned one is saved with the
world, not a character (`parkedWagon` in `WorldMetaStore`: wagon, animal, area, hinge position, heading), when it is
called, when it comes to rest and every few seconds on a long drive; it is rebuilt when someone enters that area.
Utilities → Travel to Wagon takes anyone there from anywhere. Calling it and sending it home need the world owner or a
farmhand with the `wagon` permission (Farm → Farmhands → Call wagon); sitting and taking the reins are open to
everyone. Calling another wagon moves the one presence in the world. The dev wagon is never saved. Each owned wagon also saves its own cargo slots in its garage record across reloads,
recalls, and sending it home. The developer wagon remains unsaved. In co-op, one window runs it and the others follow: see "Wagons" in `MULTIPLAYER.md`.

**Unstuck.** Whoever holds the reins has it on the Action 3 wheel: the rig hops to nearby clear ground, turned toward
the longest open run.

**Seats.** Each seat is used like any chair: aim at it, Sit, and Stand to get up (which leaves you on your feet in the
bed). There is no boarding button. Only the reins seat (`drives`) hands over the driving camera and controls; the others
run game.js's ordinary sit interaction (`beginMovingSeat`), following the moving seat. The reins remain accessible
while tipped through a gap, including direct passenger-to-driver transfers; standing in the bed and boarding
ordinary passenger seats still require the wagon to level. Holding Action 3 in any seat, reins included,
offers a direct swap to every other seat (`swapSeat` in `wagon-prototype.js`): passenger destinations need a
level wagon, the reins stay reachable while tipped, cruising survives a driver swapping to the back, and a
refused moving-seat start rolls back to the original seat. The reins seat has its own camera profile
(Settings → Camera → Reins Zoom/Offsets, defaults 100% / 0.70 / 0.35 in regular camera terms, persisted by
`js/camera-profiles.js`); it applies only while driving and replaces the old hidden pull-back/lift. Taking the reins seats following NPCs
(date partner first, then companions in follow order) into free passenger seats; extras follow on foot.
Occupancy is session state in `wagon-prototype.js` (`occupants`, index-aligned with seats): prompts, boarding
and seat swaps all refuse an occupied seat, the wagon pins a seated follower's root/pose in walker update,
and exits (player leaves the reins, dismissal/wait/date end, combat at a stop) queue until the wagon settles
— never an ejection at speed. Seated followers travel through road crossings with the wagon.

**Drawing.** `wagon-batches.js` bakes each rigid piece (bed, wheel, shafts) into one mesh per look once it is built, and
shares finished materials between wagons. Whatever needs separate parts (the solid body, camera obstacles) takes them
in `buildModel` before that; a new consumer must do the same. Painted overlays still draw per part.

**Several wagons.** `rig` in `wagon-prototype.js` is the wagon being worked on: always the player's own, except inside
`withWagon`. State that belongs to one wagon (riders, boarders, reins input, wall climb, draft swap) lives on it as
`cart()`; `seat`, `passenger` and `deck` are the local player's body and only ever refer to their own wagon.
`WagonPrototype.spawnDriven({ at, kind, record, drive, onGone })` adds a wagon steered by `drive(wagon, dt)`, which returns
the simulation's intents (`steerToward` makes them for a point). It shares the simulation, model, solid body, shoving and
sound, and moves with game.js's hostile pass (`tickDriven`). `record` dresses it (finish, paint, upgrades). It has no seats or cargo for the player, is never saved, does not climb
cliffs or take roads out of the map, and leaves when the player changes maps (`onGone` says why). Settings →
developer → Driven Wagons adds some that follow the player.

**Standing on somebody else's wagon.** The player can jump, or leap from a mount, into any wagon's bed. `deck.on` names
the driven wagon they stand on (absent on their own), and calls about the player run there through `underPlayer`. Riding,
walking, the camera, knockback, lunges and being thrown over the side are the same code as on their own wagon
(`bedTurn`, `bedSettle`); seats, reins and `location` stay with their own.

**Enemy wagons** (`enemy-wagons.js`). `EnemyWagons.spawn({ tier, fighters })` puts a bandit driver and fighters on a driven
wagon with every upgrade up to that tier. Crew are boarders marked `crew`: nothing but their owner sends them off. The wagon
waits until one of them notices the player; pulls up near a player on foot, where the fighters jump down; draws alongside a
player's wagon, where they leap across (`considerBoarder`, two at most, shared with the barrel raiders); and keeps rolling
while the player fights in its bed. The last one standing drops the reins to fight. Knocking the driver over the side or
blasting the wheels to pieces stops it. 
They come as a random wilderness encounter once Town Value reaches 8: `bandit-camps.js` rolls encounters as before, and
`encounterShare` turns 25% of them into a wagon, rising to 50% at Town Value 12. Crew and wagon are at least tier 3,
otherwise the tier of a living camp in the zone, or of that distance from the entrance. One at a time, never
during a barrel raid, and on foot instead when there is no room for a wagon. Settings →
developer → Bandit Wagon sends for one anywhere.

**Solid body.** `wagon-body.js` gives the cart one box per built chassis piece and a round-topped one per wheel, turned
with the wagon, and `wagon-prototype.js` registers it with `AreaFootprintBlockers`, so the player, NPCs, animals, shoves
and shots all collide with the cart's actual shape. A body off the ground may vault an edge up to `VAULT_REACH` above it
(the boards stand just over a jump's peak). Landing on it puts you in the bed. A moving cart shoulders aside whoever it
drives into. The draft animal is not part of this shape.

**Owning and calling wagons.** Hold the mount button for the vehicle arch (wagons left, boats right and empty for
now); tap still mounts. The carpenter sells wagons for gold, wood and copper bars (`VehicleDefs.wagon.cost`). Farm →
Wagons names a wagon and picks its draft animal (`wagon-ui.js`, `wagon-garage.js`, `vehicle-summon.js`). Records are
world data. A hitched animal is hidden from the farm while its wagon is out.

**Draft animals.** Any adult Large farm animal of a mountable species. Uumkao'ii, Nelk and Nazgraku have their own
draft stats in `VehicleDefs.wagon.drafts`; every other species uses the default profile. Wheels are sized to the
animal's standing height (`VehicleDefs.wagon.wheel`), and the bed, shafts, seats and cargo sit that much lower.

**The Workshop** (`wagon-workshop.js`, `wagon-workshop.css`). Opened from a Farm → Wagons card or the carpenter shop.
A GTA-style customization screen in a log barn that exists only for this screen
(`config/maps/map_i_wagon_barn.json`, built with the interior scene builder and two ceiling gables). It chooses the
draft animal, dresses each part (sides, bed, hull, wheels, hitch, shafts) with a varnish or paint dye and a painted pattern,
and sets overpass patterns on the four outer sides. Rows preview on hover or focus and apply on selection. While open,
it replaces the world render and holds the local player; with 2+ players the world itself keeps running.

**Patterns in the workshop.** Besides the motif and ink, each painted surface has a size, randomize/reset framing and
the pattern editor. A record is `{ patternId, pattern, dyeId, size }`; `pattern` holds a reframed or newly drawn motif.
A repaint is built off screen and swapped in once its atlases are ready, and ink changes only re-tint a cached mask.

**Editing the chassis.** `config/vehicles/wagon-chassis.json` holds the hull, bed, boards and bench pieces (each with the `wagonGroup` it is painted as), the walkable
bed area and the attachment points: seats (and which hold the reins), cargo spots, each axle's wheel position, the hitch
hinge and the shaft gap. A seat's `yaw` (degrees) turns the sitter; 180 faces back. Edit it in the furniture editor (`tools/furniture-avatar-author`) with the header's Wagon
Chassis switch. The hitch and wheel points also set the sim's `hitchToAxle` and `wheelTrack`. Wheels, hitch and
shaft meshes are still built in code, and `VehicleDefs.wagon.seats` is only the fallback.

**The bed.** Standing from any seat, or jumping onto the cart, puts you in the bed (`wagon-deck.js`). Position and footholds are wagon-local, so
planted feet follow its pitch and roll; the leg IK reaches them while the body stays upright, and attacks and aim stay
in world space. No gravity or lunge up there. A jump ungrounds you: the game's own air physics takes over from bed
height with the wagon's momentum, and coming down over the bed stands you in it again, anywhere else puts you on the
ground. A roll is a sudden duck in place with a smooth rise: the usual cost and i-frames, no travel. The mount button hops you off.
A driver who gets up leaves the animal carrying on at its pace. Four cargo spots take burdens: the normal drop action
loads one when aboard or beside the wagon, pick-up takes it back. Owned cargo stays with its individual wagon when it is sent home or swapped, until retrieved
or destroyed. The garage stores only slot IDs, burden kind, display name, local seating height and any remaining fuse;
Shattercasks rebuilds live models through the existing burden factories when called, and retires the original procedural
source to prevent duplicates. Cargo and source retirement commit in the same metadata write; a failed write leaves
loading or retrieval uncommitted, and a failed destruction save retries before stowing the wagon. Source retirement
lasts until the next Tothal cycle. Actor- and puzzle-owned burdens (babies, key statues) retain their own lifecycle instead
of being stored as cargo. The developer wagon still sets its load on the ground when removed. All of this is local-player
only: co-op will need deck and cargo state owned by the host.

**Riding (prototype; replaces the gait and stamina controls described below).** Autorun, braked by default: one
push forward keeps it going until a back input or hopping off settles it. It turns much harder than a mount, brakes then reverses on back, surges on Dodge and hops on Jump (one wheat
each; a pad's confirm button stands in for Jump). Holding Action 3 aboard opens a wheel. The camera
follows the rider (not the draft animal), turns after the heading lazily (`followRate` 3/s against a mount's 14/s)
and takes only 35% of a jump's height. The map's boundary tiles are sealed: no jump, squeeze or walk-out crosses them. Reverse with the stick straight rewinds the path just driven.

**Getting round things.** It swerves slightly round obstacles (`scan()` in `wagon-sim.js`) and tips over low rock
tiles under one wheel. The animal still treats rocks as solid. A one-tile gap is read from tile data (`findGap`):
an open tile with a blocked tile on both sides rolls the wagon 90° about the drawbar and lines the rig up on that
row of tiles until it is through. While threading it is no longer a hinged trailer: the animal leads and the
shafts and wagon sit on the exact line it walked (`thread()`). A hard stick cancels the line-up. Crouch tips it by hand.

**Feel (mount-like).** The sim moves every frame by the frame's own time (split above 1/60 s). The driver holds a
`course`; detours steer away from it and back, so automatic swerves do not swing the camera. Walls bleed speed and
leave autorun on. The rider takes the same shake as the bed, faces along the wagon and never gaits or bobs.

**Never wedged.** Only the draft animal's footprint (under one tile) can stop the rig. The wagon tips when
something solid is on both sides of it, and otherwise rides through whatever it clips: gameplay comes before
realism here. Only a drift still asks for room.

**Hinges, drift and jump.** The shafts pivot at the hitch and point at the animal; the wagon trails behind.
Animal, hitch and axle each have their own height (`heights()`), leave the ground in turn and bounce on landing.
Holding the stick hard over at speed swings the rear out (`VehicleDefs.wagon.drift`). No other physics is wanted.

## What should make it fun

1. **Weight you can feel.** The animal pulls, the wagon follows. It swings wide
   on turns, settles on roads and rattles over rough ground.
2. **Every seat does something.** A passenger is never just waiting to arrive.
3. **It is a place, not a speed buff.** A mount is the fast, nimble option. The
   wagon is the one you load up, sit in together and leave parked as a camp.
4. **The animal matters.** Which beast you hitch changes how it drives.

## Player experience

### Getting and hitching
- Bought from the Carpenter (built or delivered to the farm), behind a Town
  Value requirement like the larger barns.
- It belongs to the **world**: one record, one place, stays where it is left. It
  cannot be whistled to you.
- Draft animals are **world livestock** (farm animals), adult and of a
  mountable size (`CreatureGenetics.creatureSizeTrait` role `mount`, i.e.
  Large), whatever the species. Personal stable mounts are excluded: they are
  character-scoped and would disappear when that character left.
- Hitch by interacting with the empty shafts and picking an eligible animal. It
  walks over and backs in (skippable after the first time). Unhitching sends it
  home.
- A hitched animal keeps its barn, feeding and produce. Only its wandering actor
  is removed.

### Driving
- **Gaits instead of an analog throttle:** stop, walk, trot, canter. Push forward
  to go up a gait, pull back to go down, hold back to brake and then reverse
  slowly. The wagon holds its gait with the stick released.
- Steering turns the **animal**; the wagon trails it on a hitch. Turning is
  sharp at a walk and wide at a canter.
- **Canter** spends the animal's stamina. Reuse the mount's wheat HUD as the
  indicator, recovering at a walk or halt.
- **Roads** (`path` tiles) give full speed and a smooth ride. Off road is about
  25% slower, with bounce, creaks and dust.
- **Follow the road:** toggle on a road and the animal keeps to it until a
  junction, obstacle or enemy. The driver can look around, use an item or move
  to the back. This is the main comfort feature for long trips.
- **Bumping into things** gives a jolt, a complaint from the animal and a loss of
  speed. Only blast damage hurts the wagon: at 0 HP its wheels shatter and it
  is repaired by holding interact anywhere on the chassis, 0/10 wood in
  permanent stages. Blueprint upgrades (fort/cave/tent chests; jump springs
  super-rare in buried chests) set speed (base 1.10xRUN, max 1.32 to match a fully trained
  unbuffed mount at both cruise and wheat-boost speeds), jump
  height (max x2.4), cargo, handling and health; the draft animal is
  cosmetic for stats, though a stable mount in the shafts earns mount XP.

Speeds, as multiples of the player's run speed on a road: walk 0.55, trot 1.0,
canter 1.25. A ridden mount (1.1, plus wheat surges) stays better off road.

### The animal changes the drive

| Draft | Character | Perk |
| --- | --- | --- |
| Uumkao'ii | Slow, very steady | Hauls more, barely spooks |
| Voorg-Ass / Moot | Middle of the road | Longer canter |
| Nelk | Light, quick | Fastest, handles slopes well, spooks easily |
| Nazgraku | Strong swimmer | Can ford shallow streams |
| Grehlr | Heavy puller | Keeps speed uphill, enemies hesitate |

Heart level adds a little stamina and calm, so looking after your animals pays
off. A species without a row uses a default profile.

### Riding (up to 4, matching `ActorRegistry.MAX_PLAYERS`)

| Seat | Can do |
| --- | --- |
| Driver (bench) | Reins, gaits, lantern, a bell or call that shoos wildlife |
| Bench partner | Free look, spyglass, ranged weapons, map, take the reins if the driver leaves |
| Two in the bed | Free look in any direction, ranged weapons, eat, drink, play an instrument, sleep, sort cargo |

- **Jump to board, jump to leave**, including while it moves. The interact button
  also works. Jumping off at speed is a short roll, not damage.
- An empty driver seat does not stop the wagon abruptly: it eases down a gait at
  a time, or keeps following the road if that was on.
- The active companion hops into the bed. It is a small thing that sells it.
- Camera: the normal shoulder camera from the seat, pulled further back for the
  driver and widening slightly at a canter, as mounts do.

### Reasons to take it
The bag has no carry limit I could find, so "more storage" alone is not a
reason. In order of value:

1. **Rolling camp.** Lantern, bedroll rest and a shared chest wherever you leave
   it. It gives wilderness trips a base.
2. **Gun platform.** One drives while others shoot from the bed.
3. **Big hauls.** Things too large to bag, such as whole creature carcasses to
   butcher at home, felled logs and boulders.
4. **Delivery runs** (later). Bulk orders from townsfolk that must arrive by
   wagon, paid better than the Shipping Box.

### Danger
- Riders can be hit and can shoot back. A heavy hit knocks a rider out of the
  seat.
- The draft animal **never dies** from this. Enough damage spooks it: the wagon
  halts, or bolts briefly and then halts, until someone calms it by petting or
  feeding.

## Technical plan

### Modules (`docs/js/vehicles/`, each wired by one `init(deps)`)

| File | Owns |
| --- | --- |
| `vehicle-defs.js` | Data: dimensions, seats, gait speeds, draft profiles |
| `vehicle-state.js` | World records, load/save, hitch and seat ownership |
| `wagon-sim.js` | Kinematics and collision. No THREE or DOM, so it runs in Node tests |
| `vehicle-riders.js` | Boarding, seat poses, input routing |
| `wagon-visuals.js` | Mesh, wheels, shafts, harness, cargo, sound |

Record, saved through `WorldMetaStore` next to `livestock`:

```js
{ id, type: 'wagon', areaId, x, y, heading, hitchHeading,
  draft: [livestockId], cargo: {}, gait, follow }
```

`draft` is a list so a two-animal team can come later. Seat occupancy is session
state and is not saved: on load everyone stands beside the wagon.

### Motion
Tractor and trailer. The animal has a heading and speed (same turn-rate-falls-
with-speed idea as `js/mount-system.js`). The wagon follows:

```
wagonHeading += (speed / hitchToAxle) * sin(animalHeading - wagonHeading) * dt
```

Clamp the angle between them so it cannot jackknife. Simulate at a fixed step so
it behaves the same at any frame rate.

### Collision
- Sample circles along animal and wagon through `WorldCollision.blocksBox` plus
  tile rules: no rock, cliff face, water (except fords), trench or planted crop.
  Ramps and bridges are fine.
- Make the collision body **narrower than the art** (about 1.3 tiles for a wagon
  drawn about 1.8 wide) and nudge it past near-misses. Snagging on corners would
  ruin the feel faster than anything else.
- If a step is blocked, slide along the obstacle and lose speed. Never push
  through, never leave the wagon stuck: reversing must always free it.
- Expose the parked and moving wagon to on-foot and creature collision as a
  dynamic blocker.

### Riders
A seated player's position is **derived** from wagon pose plus seat offset every
frame, never simulated separately. Reuse the pinning approach of
`pinMountedRiderMesh` and the existing seated pose. `updateMovement` gets one
early branch beside the mounted one. Walking freely on a moving bed is left out:
moving-platform physics is a lot of risk for little gain.

### Areas and saving
- Drivable areas are the ones mounts allow: farm, town and wilderness zones.
  Interiors are not.
- Driving through an exit moves the wagon, animal and all riders together. The
  arrival point must fit the whole length; search inward for a clear pose.
- If the wilderness regenerates (Tothal Shift) under a parked wagon, or its
  saved pose no longer fits, return it to the farm with a notice.
- Offer the same "bring it home" recovery from the Farm tab, for a small fee.

### Visuals
Follow `docs/architecture/visual-authoring.md`: the wagon is a real 3D mesh with
generated outlines; riders and animals stay PNG planes with none added. Add a
per-species `harnessPoint` anchor beside the existing saddle anchors, with a
fallback from model width. Shafts and simple rope traces avoid needing to deform
the head art for reins.

### Multiplayer
No networking exists yet, so build it in the right shape now:
- Seats take **intents** (`{ steer, gaitUp, gaitDown, brake }`) from a player id,
  never raw local input. The host will run `wagon-sim` from those.
- Guests need only the wagon record and seat map; rider positions follow.
- Seats are claimed atomically, so two players cannot take one.
- Riders in different seats must be hittable through `DamageAuthority`.
- A sleeping passenger must not have their rest cancelled by the ride:
  `TimeConsensus` cancels after moving 48 px from where they lay down, so anchor
  that rest to the wagon. An awake driver still blocks the time skip.
- A guest driving into a zone the host is not in depends on the unfinished
  multi-area simulation in `MULTIPLAYER.md`.
- Test with `DevDummyPlayer` in each seat, including a dummy driving while the
  local player rides.

## Build order

| Phase | Delivers | Done when |
| --- | --- | --- |
| 0. Feel prototype | Box wagon in the dev arena: gaits, hitch physics, collision, camera | Driving it is enjoyable for five minutes. Tune here before anything else |
| 0b. Fit check | Script or debug overlay testing the footprint against town paths, zone ramps and border gates | We know where it cannot go, and fix width or maps |
| 1. Real wagon | Art, hitching, farm livestock, saving, purchase | Buy, hitch, drive, reload, and it is where you left it |
| 2. The world | Area transitions, road follow, terrain feel, sound, recovery | A farm to town to wilderness round trip works |
| 3. Riding together | Four seats, boarding, passenger actions, dummy players | Dummy drives while you shoot from the bed |
| 4. Purpose | Camp, chest, hauling, ambush danger | Players choose it over a mount for some trips |
| 5. Later | Delivery orders, two-animal teams, other vehicles | |

Phase 0b matters early: tile widths of ramps and gates have not been measured,
and they decide the wagon's size.

## Decisions to confirm

| Question | Recommended |
| --- | --- |
| Draft from farm livestock or the personal stable? | Farm livestock |
| Can the wagon be destroyed? | No |
| How many wagons per world? | One to start; the save format allows more |
| Time skip while travelling? | Not at first; road follow covers the tedium |
| Which purpose ships first? | Rolling camp, then carcass hauling |

**Wagon audio.** The live rig owns a `WagonAudio` controller. Rear-axle displacement and ground contact determine
whether the wheel recording plays; the existing axle impact counter triggers the landing recording, including
falls without a jump command. Both use the axle's actual world position and the standard object SFX mixer.
`AudioSystem.startObjectSfxCrossfadeLoop` bakes and caches the half-overlap wheel waveform and tracks the
moving emitter through its existing directional audio scheduler. Removing the wagon or leaving its area stops
the loop (including pending decodes). A skipped simulation frame (menu, dialogue or other movement lock)
also stops the loop through the same audio scheduler. The wagon debug snapshot includes wheel-loop state and landing count.

**Leaving by road.** A moving wagon with the local player aboard that reaches the travel spot at the end of a road
takes itself, its animal, load and riders to the other map and keeps driving (`js/vehicles/wagon-road-crossing.js`
for the geometry, `seekRoadEnd`/`finishCrossing` in `wagon-prototype.js`). It uses the same travel spots and gates
as walking. An unattended wagon never leaves. Seated follower NPCs travel with it; co-op riders are not handled yet. The farm exit corridor is
paved visually but deliberately not PATH tiles, so the wagon road predicate also asks
`FarmPathBricks.pavedAt` (via the `isPavedRoadAt` dep) — driving north out of the farm crosses like any
other road end.

**Looking over the side.** From inside the bed, walking to a side board climbs it like a
barricade's back ramp — the body rises until the hips are just over the boards — and pulls the camera in.
Speed does not gate it: getting up from a seat and walking to the board while the cart rolls still peeks
(only a tipped, braced cart suppresses the climb). The
outside of the boards is plain solid wagon: no climb or peek from the ground. Walking and dodging never cross the
side, and an intentional jump clears it.

**Wagon combat** (`js/vehicles/wagon-combat.js` rules, rig state in `wagon-prototype.js`). Chasing bandits and
ground wildlife with a bite/pounce attempt to jump into the bed (decision tick, at most two boarders, only onto a
spot clear of cargo/seats/bodies and only when the cart is slow enough to catch; flyers, swimmers, swarms,
oversized and scripted-post enemies never board). Aboard, their ordinary AI melees whoever is on the wagon —
seated and reins occupants included — with movement clamped bed-relative by `pinBoarders`; ranged/flask/dodge
actions are suppressed in the bed. The player must stand unseated in the bed to melee back: seated weapon input
is refused with a "Stand to fight back" prompt, never an auto-stand. A grounded lunge is contained by the boards;
it leaves only from a max-height peek or when its arc is already above the board top at the side. Knockback
treats every board as collision (slide, stop, existing wood collision profile on the lost travel) for player and
enemies, bed or seated. A prone knockdown aboard — any seat or the bed — instead launches the body over the side
with added vertical movement (player through `js/wall-tumble.js`, enemies through the ledge-fall owner), keeping
wagon momentum and normal prone recovery outside. Boarders hop off when nobody is aboard and the cart settles,
come to rest beside it on death/unload, and are left behind by road crossings and zone changes.

**Camera collision in the bed.** While the local player stands unseated in the bed, the chassis sides and
bottom (bed group plus the hull underside, cached on the model at build time) join the shoulder/aim camera
boom's obstacle list (`WagonPrototype.addCameraObstacles`, the `BattleBarricades` pattern), so aiming a
ranged weapon cannot sink the boom through the far board or under the bed. Seated/reins framing is
unchanged, the follow camera stays outside the boards (its minimum-distance-plus-lift solve would zoom
overhead; the peek frames that view instead), and the boards stay out of the enemy-sight/auto-target
lists, whose centre-to-centre rays the front board would otherwise eat.

## Draft swap & liveries (reins menu)

Holding Action 3 at the reins offers **Draft & Livery**: swap the draft
animal for a mount-role stable entry, or temporarily wear a saved livery.
Both are session-only overrides on the live rig (`rig.draftOverride`,
`rig.tempLivery` in `wagon-prototype.js`); the farm draft assignment and the
wagon's current livery (its manually edited finish/paint/overpass) are never
overwritten from the reins, so parking, sending home or reloading reverts.
The transition (outgoing veers forward-side, incoming runs in to the hitch
slot, wagon auto-brakes and resumes cruise) lives in
`js/vehicles/wagon-draft-swap.js`; the latched panel in
`js/vehicles/wagon-reins-menu.js`. Liveries are finish/paint/overpass
snapshots (motifs materialized) in a 5-slot collection on the character save
(`js/vehicles/wagon-liveries.js`); the workshop Liveries page saves/renames/
duplicates/deletes them and can apply one permanently as the current livery
through `WagonGarage.applyLivery`. Stowed mounts are excluded
(counted in a footer row), matching the stable panel's available roster.

## Trade barrels and mounted boarding

Raiders after a trade barrel can jump into the bed from an animal's back, and so can the player (Jump while riding beside
the wagon). A blast close by jars the wagon and cuts its speed, on top of the damage blasts do to its health. Cargo with a `payloadId`
is a world-saved burden. See [deliveries-and-trade-barrels.md](deliveries-and-trade-barrels.md).

## Weapons carried in the bed

`wagon-weapon-rest.js` swings a weapon at rest up about the grip until it clears the planks and the side boards, for the
player (from the stance hook in `weapon-tool-stances.js`) and for anyone else riding in a bed (from `pinBoarder`). Swings
keep their authored path and may still cross a board. `PlayerJump.heldPoseGroundY` is the planks, not the road, while the
player stands in a bed.

**Blows and the sides.** Melee never registers through the side boards, or over them from the floor of the bed: whoever
stands in it must be at the top of the peek on that side (or lunging above it), and can then be hit from there too.
Bandits peek too:
a fighter after someone outside goes to that side (`peekBoarder`) to strike or, with a ranged weapon, shoot over it, and
can be hit there; whoever drives does not. Seated riders sit above the sides; anyone mounted or in the air reaches over. `stopsSwing` in
`wagon-prototype.js` decides, asked by `js/combat/melee-cover.js`, which also cuts a swing short at fences and at whatever stops shots (`RangedWeapons.swingBlocked`).
