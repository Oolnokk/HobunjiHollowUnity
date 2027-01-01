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
- **Carry ownership survives logout.** `where: 'carried'` records the exact `carrySlot` (hands or back) and the
  character that owns it. Older carried records without a slot restore to the back. A committed wagon cargo slot
  takes precedence over a stale carry/ground record; the wagon alone rebuilds its attached model.
- **Registry eviction is not a loss.** The persistent ledger validates live physical models at its existing
  reconciliation cadence, rebinds a still-held burden, and retires/rebuilds an orphan instead of treating it as
  loose cargo. Pickup, stow, retrieval, drop and successful wagon loading persist their completed changes.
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

## Trade barrels and crates

One roll each morning. Town Value drives the whole system (`offerLimits`): daily chance `min(.70, .12 + .06·TV)`,
open offer slots `2 + floor(TV/5)` (cap 4), active containers `2 + floor(TV/3)` (cap 6), containers per order
`1 + floor(TV/4)` (cap 4; writings 1, pelts 2), and cover weeks `1 + TV/8` (cap 2.5). Offers lapse after
`6 + 3` days per extra container; accepted containers never lapse. Terms snapshot Town Value at roll time.

Categories cover every sellable family — recipe ingredients plus meals, drinks, alchemy, seeds, dairy, preserves,
feed, stone/ore, metal, dyes, worked materials, furniture, clothing, trinkets, tools and more — with an
oddments catch-all (Jubmir only) guaranteeing anything sellable and not quest/key or `tradeBarrel:'never'` has a
home. Dry/fragile families travel in crates (`looseCrate` model), wet/bulk in barrels; both are the same
`tradeBarrel` burden kind with `data.container`.

Generation never reads the player's inventory. Each category has an authored supply profile (sources ×
opportunities/week × yield); odds follow `sqrt(supplyPerWeek)`, quantity follows supply × cover weeks split across
the order's containers. Pelts (hides plus uumkao'ii shell) pack specimen-safely: lowest value first, exact records
ride in the crate and return on take-back. Writings (plans, manuals, scrolls, tablets, blueprints) are always
Jubmir's for the Slagothim traders, bound for the monks' library at the Monastery of the One-Thousand-Year Sloth
on Slagahu; surplus filling never auto-packs a sole unlearned copy.

A container sells only when full. The first half of each item (by count) pays `PAY_RATE` (3) × its price and
quality, the rest plain sale value, so one shop-bought staple cannot print money and mixed decluttering pays best.

`TradeBarrels.devOrder({ sender, category, amount, containers })` sends a letter at once.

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

## Orders tab

Inventory gains an **Orders** tab between Pack and Gear (`docs/js/orders-panel.js`), with **Active / Unread /
Read** subtabs and no Completed tab. Letters of all kinds live there instead of Key Items (ownership/read state
still in `KeyItemSystem`/`MailDelivery`; only presentation moved, no save migration). An order starts as an
unread letter, becomes a read letter, and once accepted — from the letter row or the Messenger Bird Coop — the
letter leaves the letter lists and the containers show under Active alongside delivery quests. The Orders tab
carries an unread-count badge; the unread pulse targets it.
