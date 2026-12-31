# Deliveries, trade barrels and barrel raiders

Four modules, each usable without the ones after it.

| Module | Owns |
|---|---|
| `js/persistent-burdens.js` | Burdens the farm save remembers: contents, map, tile, and whose hands they are in |
| `js/burden-deliveries.js` | Delivery points, their circles, and the reusable delivery quest |
| `js/trade-barrels.js` | Orders by mail, the pingdort courier, the filling menu, the sale |
| `js/barrel-raiders.js` | Bandits who ambush a barrel on the road and carry it off |

They are wired in one place: `initTradeBurdens()` in `game.js`.

## A saved burden

`PersistentBurdens.registerKind(kind, { build, label, interaction })`, then `create({ kind, tag, label, data, area, x, z })`.
The record lives in world storage under `__persistentBurdens`; the model is an ordinary `Shattercasks` burden that
carries the record's id as `payloadId` through hands, back, wagon cargo and map changes.

- **Nothing is ever lost.** Only `remove(id)` ends a record. A burden left in a den, mine or ruin (rebuilt on every visit)
  turns up again where it was last seen outside.
- **Change contents through `transaction(change, undo)`.** It saves the records, Farm Storage, the pantry and the Pack
  together, or puts everything back.
- **Stolen burdens belong to a bandit camp.** When that camp goes, the record moves to a random other camp, fort or
  hideout, with its contents. A cave hideout keeps it at the back of the cave.

## Delivery points and the quest

`omgurkuChief`, `porakanekiChief` (the road beside the chief's current seasonal camp), `ikmcDepotA`, `slagothimPost`.
Add others with `registerPoint(id, { label, resolve() })`. The two depots are placed by `js/wilderness-roads.js` (`DEPOTS`)
beside the road near the gate they are named for; the road tile in front carries the anchor the circle is drawn on.

```js
BurdenDeliveries.start({
  id: 'tea_for_the_chief', title: 'Tea for the Chief', pointId: 'omgurkuChief', need: 3,
  cargo: { label: 'Tea Chest', area: 'town', x: 30.5, z: 20.5 }, reward: { gold: 250, items: { stone: 5 } },
});
```

The circle is three tiles across and exists only while the player has something for it: held, on the back, or in the bed
of a wagon on the same map. Systems with their own books add `registerSource({ id, match, deliver, list })` instead.

## Trade barrels

One roll each morning; the chance rises with Town Value (`dailyChance`). At most two offers are open at once and each lapses after six
days. An accepted barrel never lapses. Orders are for any ingredient category a recipe uses, raw cloth, raw secretions,
alcohol or timber. Metal bars are left out on purpose: at three times their price one barrel would pay for a farm.
A barrel sells only when full, for `PAY_RATE` (3) × each item's own price and quality.

`TradeBarrels.devOrder({ sender, category, amount })` sends a letter at once.

## Raiders

Rolled by distance travelled with a barrel in a wilderness zone (`RAID` holds the numbers), never near a delivery point
or while sheltering. They come on foot if the player walks, mounted if the player rides or drives. `BarrelRaiders.start({ mounted, tier })`
springs one.

Roles are set in `assignRoles`; fighting is the ordinary bandit AI. `drive(c, dt)`, called from the hostile loop, takes over
movement only for fetching a barrel, running with it, or walking round an obstacle.

- **Flasks** have charges (`tickFlaskCharges` in `combat-bandit.js`): three for a flasker, one for anyone else.
- **Coming off a mount** is `BanditCombat.dismount(c)`. A rider and its animal are one compound avatar, so the on-foot
  avatar is built ahead with `prepareDismount(c)`; without it a rider cannot be unseated. `c.onDismount` gets the animal.
- **Mount to wagon:** `WagonPrototype.leapFromMount()` for the player (Jump, beside the wagon), `considerBoarder` for enemies.
  Two boarders at most.

## Co-op

Each client springs raids only for barrels its own player has. Records are saved by the farm's storage writer, so a guest
needs the same storage permission as for Farm Storage. Nothing here relies on the world being paused: the filling menu
re-checks stock at every transfer.
