#!/usr/bin/env node
'use strict';
// Runs the real saved-burden, delivery, trade-barrel and raider modules against a small in-memory world.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const TILE = 10;
const clone = value => JSON.parse(JSON.stringify(value));
// Values made inside the vm have that realm's prototypes, which strict deepEqual would tell apart.
const same = (actual, expected, message) => assert.deepEqual(clone(actual), clone(expected), message);

function world({ store = {}, save = {} } = {}) {
  const frames = new Map(), quests = {}, toasts = [], events = new Map(); // Capture the real pagehide handler.
  const state = { area: 'farm', store: clone(store), failSaves: false, player: { x: 50, y: 50, prone: false }, inventory: { gold: 100 }, random: 0.5, ...save };
  class Vector3 { constructor(x = 0, y = 0, z = 0) { Object.assign(this, { x, y, z }); } set(x, y, z) { return Object.assign(this, { x, y, z }); } }
  const factories = new Map();
  let held = null, back = null;
  const shattercasks = {
    registerBurdenFactory: (kind, make) => factories.set(kind, make),
    async createHangingBurden(options) {
      const built = await factories.get(options.kind)(options);
      if (!built || options.isCurrent?.() === false) return null;
      const position = new Vector3(options.x, options.y, options.z);
      const burden = { id: options.id, kind: options.kind, payloadId: built.payloadId, mapId: options.mapId, primaryInteraction: built.primaryInteraction,
        carried: false, group: { parent: {}, position, getWorldPosition: () => position, removeFromParent() { this.parent = null; } } };
      built.onCreated(burden);
      return burden;
    },
    discardBurden(burden) { burden.exploded = true; if (held === burden) held = null; if (back === burden) back = null; },
    isPlayerCarried: burden => burden === held || burden === back,
    isRegisteredBurden: burden => !burden.exploded && !!burden.group?.parent,
    heldBurdenInfo: () => held && { payloadId: held.payloadId, kind: held.kind }, backCarriedInfo: () => back && { payloadId: back.payloadId, kind: back.kind },
    pickUp(burden) { if (held) return false; held = burden; burden.carried = true; return true; },
    stowOnBack() { if (!held || back) return false; back = held; held = null; return true; },
    takeFromBack() { if (!back || held) return false; held = back; back = null; return true; },
    restorePlayerCarry(burden, slot) {
      if (slot === 'hands') return this.pickUp(burden);
      if (back) return false;
      back = burden; burden.carried = true; return true;
    },
    handToCarrier(burden, carrier) { if (held === burden) held = null; burden.carried = true; burden.enemyCarrier = carrier; burden.plinthAttached = false; burden.plinthSurfaceId = ''; return true; },
    setDownAt(burden, x, z) { if (held === burden) held = null; if (back === burden) back = null; burden.carried = false; burden.enemyCarrier = null; burden.group.position.set(x, 0, z); return true; },
    releaseBurdenDownward(burden) { burden.group.position.y = 0; return true; },
  };
  const itemDefs = {
    carrot: { label: 'Carrot', cat: 'food', sellPrice: 10, cookingCategories: ['vegetable'], tags: [] },
    onion: { label: 'Onion', cat: 'food', sellPrice: 4, cookingCategories: ['vegetable'], tags: [] },
    wool: { label: 'Wool', cat: 'material', sellPrice: 6, tags: ['Wool'] },
    venom: { label: 'Venom', cat: 'material', sellPrice: 15, tags: ['Venom'] },
    bar_iron: { label: 'Iron Bar', cat: 'material', sellPrice: 400, tags: ['Metal'] },
    garWolfHide: { label: 'Gar-wolf Hide', cat: 'material', sellPrice: 14, tags: ['Hide'] },
    uumkaoiiShell: { label: "Uumkao'ii Shell", cat: 'material', sellPrice: 22, tags: ['Shell'] },
    techniqueScroll: { label: 'Technique Scroll', cat: 'technique', sellPrice: 50, techniqueScrollTier: 2, tags: ['Scroll'] },
    comboManual: { label: 'Combo Manual', cat: 'technique', sellPrice: 60, combatManualAbilityId: 'x', tags: ['Manual'] },
    cookedStew: { label: 'Stew', cat: 'meal', sellPrice: 30, isCookedFood: true, tags: ['Meal'] },
    chair: { label: 'Chair', cat: 'furniture', sellPrice: 80, tags: ['Furniture'] },
    mysteryThing: { label: 'Mystery Thing', cat: 'special', sellPrice: 9, tags: [] },
    questKey: { label: 'Quest Key', cat: 'key', sellPrice: 10, tags: ['Quest'] },
    seeds: { label: 'Seeds', cat: 'seed', sellPrice: 6, tags: ['Seed'] },
  };
  const window = {
    THREE: { Vector3, Mesh: class { constructor() { this.position = new Vector3(); this.geometry = { dispose() {} }; } removeFromParent() {} }, MeshBasicMaterial: class {}, BufferGeometry: class {} },
    addEventListener: (name, fn) => events.set(name, fn), Shattercasks: shattercasks,
    __hobunjiPlayerProfile: { characterId: state.characterId || 'char-1' },
    RuntimeFrameScheduler: { register: (id, fn) => frames.set(id, fn) },
    QuestProgressStore: {
      getState: id => quests[id] || { status: 'not_started', progress: {} },
      setStatus(id, status, progress) { if (state.failSaves) return false; quests[id] = { status, progress: { ...quests[id]?.progress, ...progress } }; return true; },
    },
    WildernessRoads: { anchors: layout => layout.anchors },
    TribeCamps: { get: tribe => ({ chiefZoneId: () => (tribe === 'omgurku' ? 'zoneA' : null) }) },
    TransitionMarkers: { drape() {} },
    AuthoredFurniture: { load: async key => ({ key }), buildGroup: () => ({}) },
    HobunjiCookingData: { recipes: [{ slots: [{ accepts: ['vegetable', 'cookedDish'] }] }], categoryLabels: { vegetable: 'Vegetable' } },
    CookingSystem: {
      ingredientMatchesSlot: (def, key, slot) => slot.accepts.some(id => def.cookingCategories?.includes(id)),
      isQualityTrackedItem: def => def.cat === 'food', isFarmFoodStock: () => false,
      availableQualityEntries: key => Object.entries(state.quality?.[key] || {}).filter(([, n]) => n > 0).map(([stars, count]) => ({ stars: Number(stars), count })),
      consumeQuality(key, stars, n) { if (!(state.quality?.[key]?.[stars] >= n)) return false; state.quality[key][stars] -= n; state.inventory[key] -= n; return true; },
      addQualityStock(key, stars, n) { ((state.quality ||= {})[key] ||= {})[stars] = (state.quality[key][stars] || 0) + n; state.inventory[key] = (state.inventory[key] || 0) + n; return n; },
      storageQualityEntries: () => [], hydrateStorageDefinitions() {}, admissibleStock: (key, n) => n, valueMultiplierForStars: stars => stars,
    },
    ShippingPanel: { getShipPrice: key => itemDefs[key]?.sellPrice, canShipKey: key => !!itemDefs[key] },
    TownMine: { getTownValue: () => state.townValue || 0, applySaleBonus: value => value },
    AnimalHides: {
      isHide: key => /Hide$/.test(key),
      groupsFor: (key, total) => [{ variant: 'hide:plain', count: total, stars: 3, hideRecord: { itemKey: key, sellPrice: 42, rarity: { tier: 'Striking' } } }],
      consume(key, n, scope, price, available, variant) {
        if (n > available) return { ok: false };
        const records = Array.from({ length: n }, () => ({ itemKey: key, sellPrice: 42, rarity: { tier: 'Striking' } }));
        (state.hideRecords ||= []).push(...records);
        return { ok: true, total: 42 * n, records, count: n };
      },
      restoreUnits(key, records) { state.restoredHides = [...(state.restoredHides || []), ...records]; return true; },
      describe: record => record.rarity.tier,
    },
    InventoryHeldOverride: { hasUnlearnedLesson: key => key === 'techniqueScroll' },
    MailDelivery: { registerSeries(template) { state.letters = template; }, sendSeries: (prefix, instance) => { (state.sent ||= []).push(prefix + '-' + instance); return { ok: true }; }, received: () => (state.received || []).map(id => ({ id })) },
    PingdortRegistration: { createRig: async () => ({ root: { position: new Vector3(), scale: { setScalar() {} }, removeFromParent() {} }, update() {}, dispose() {} }) },
    BanditCamps: { campInstances: new Map(), isCampCleared: camp => camp.cleared === true },
    BanditCombat: { loadGangConfig: async () => ({}), prepareDismount: async () => true, canDismount: () => true, saddleHeight: () => 0.4, discardEntity() {}, cancelLunge() {},
      async makeEntity(cfg, rank, tier, x, y, options) {
        return { id: rank + '_' + (state.made = (state.made || 0) + 1), banditRank: rank, x, y, health: 50, state: 'idle', facing: 0, isBandit: true, areaId: options.zoneId, halfHeight: 0.5,
          def: { moveSpeed: 20, chaseSpeed: 30, banditFlaskLoadout: rank === 'flasker' ? ['blastingFlask'] : [], ...options.defOverride }, ...options.extra,
          avatarRef: { riderMount: options.mountSpecies ? {} : null, group: { position: new Vector3(x / TILE, 0.5, y / TILE), visible: true } }, mountSpecies: options.mountSpecies };
      } },
  };
  const element = () => ({ style: {}, appendChild() {}, setAttribute() {}, addEventListener() {} });
  const context = vm.createContext({ window, console, performance: { now: () => state.now || 1e6 }, Math, JSON, Date, Map, Set, Promise, Object, Array, Number, String,
    document: { head: element(), body: element(), createElement: element } });
  window.window = window;
  for (const name of ['persistent-burdens', 'burden-deliveries', 'trade-barrels', 'barrel-raiders']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs/js', name + '.js'), 'utf8'), context, { filename: name + '.js' });
  }
  same(window.TradeBarrels.openOffers(), [], 'cold Orders render before trade initialization must not throw');
  const commit = next => { if (state.failSaves) return false; state.store = clone(next); return true; };
  const shared = {
    TILE, player: state.player, inventory: state.inventory, calendar: (state.calendar ||= { day: 3 }), camera: {}, showToast: message => toasts.push(message),
    openSpot: (x, z, from = 0, excluded = []) => {
      let col = Math.floor(x) + from + 0.5; // Deterministic alternative for dual travel drops.
      while (excluded.some(spot => spot.x === col && spot.z === Math.floor(z) + 0.5)) col++;
      return { x: col, z: Math.floor(z) + 0.5 };
    }, walkable: () => true,
    getArea: () => state.area, getScene: () => ({ add() {} }), groundY: () => 0, playerTile: () => ({ x: state.player.x / TILE, z: state.player.y / TILE }),
    worldId: () => 'world', loadStore: () => clone(state.store), saveStore: commit, commitStore: commit, ready: () => true, paused: () => false,
    refreshInventory() {}, isZoneArea: id => id.startsWith('zone'), isPlayerInCombat: () => false, areaLabel: id => id, random: () => state.random,
  };
  const hostiles = new Set();
  const travel = (c, x, y, speed, dt) => { const d = Math.hypot(x - c.x, y - c.y), step = Math.min(d, speed * dt); if (!(d > 0)) return false; c.x += (x - c.x) / d * step; c.y += (y - c.y) / d * step; c.avatarRef.group.position.set(c.x / TILE, 0.5, c.y / TILE); return true; };
  window.PersistentBurdens.init({ ...shared, loadWagons: () => state.wagons || [], isExteriorArea: id => id === 'farm' || id === 'town' || id.startsWith('zone'), travelDropOrigin: () => state.travelOrigin || (state.area === 'farm' || state.area === 'town' || state.area.startsWith('zone') ? { area: state.area, x: state.player.x / TILE, z: state.player.y / TILE } : null), zoneIds: () => ['zoneA', 'zoneB'], farthestSpot: () => ({ x: 9.5, z: 9.5 }) });
  window.BurdenDeliveries.init({ ...shared, layout: id => ({ anchors: { chiefCamp: { col: 20, row: 20 }, ikmcDepotA: { col: 40, row: 5 }, slagothimPost: { col: 60, row: 60 } } }) });
  window.TradeBarrels.init({ ...shared, itemDefs, itemIcon: () => '', applySpriteIcon() {}, clampStack(key) { if (!state.inventory[key]) delete state.inventory[key]; }, canUseStorage: () => state.canUseStorage !== false, coopTile: () => ({ x: 5.5, z: 5.5 }) });
  window.BarrelRaiders.init({ ...shared, hostileObjects: hostiles, makeCreatureEntity: (kind, x, y) => ({ kind, x, y, health: 10 }), despawnCreature() {}, travel, travelAim: () => 0 });
  const run = async (seconds, step = 0.1) => { for (let t = 0; t < seconds; t += step) { for (const fn of frames.values()) fn({ deltaMs: step * 1000 }); for (let i = 0; i < 6; i++) await null; } };
  return { window, state, quests, toasts, run, hostiles, pagehide: () => events.get('pagehide')(), hold: burden => shattercasks.pickUp(burden), burdens: window.PersistentBurdens, deliveries: window.BurdenDeliveries, barrels: window.TradeBarrels, raiders: window.BarrelRaiders,
    move: (x, z) => { state.player.x = x * TILE; state.player.y = z * TILE; } };
}
const barrelData = (count, amount = 10) => ({ sender: 'ikmc', category: 'vegetable', amount, contents: count ? [{ key: 'carrot', stars: 2, count, unit: 20, label: 'Carrot' }] : [] });
const camp = (id, x, z, extra = {}) => ({ instance: { id, site: { x: x - 2, y: z - 2, w: 4, h: 4 } }, zoneId: 'zoneB', tier: 0, homeX: x * TILE, homeY: z * TILE, ...extra });

(async () => {
  { // A delivery quest: the circle takes each burden, counts it, and pays at the last one.
    const w = world(); w.state.area = 'zoneA'; w.move(5, 5);
    assert.equal(w.deliveries.start({ id: 'tea', title: 'Tea', pointId: 'omgurkuChief', need: 2, cargo: { area: 'zoneA', x: 6, z: 6 }, reward: { gold: 50, items: { wool: 2 } } }), true);
    assert.equal(w.deliveries.start({ id: 'tea', title: 'Tea', pointId: 'omgurkuChief' }), false, 'a quest starts once');
    await w.run(1);
    assert.equal(w.burdens.list().length, 2);
    same(w.deliveries.debugSnapshot().rings, [], 'no circle while nothing is carried');
    const [first, second] = w.burdens.list();
    w.hold(w.burdens.live(first)); await w.run(0.5);
    same(w.deliveries.debugSnapshot().rings.map(r => r.pointId), ['omgurkuChief']);
    w.move(20.5, 18.5); await w.run(0.5);
    assert.equal(w.quests.tea.progress.done, 0, 'outside the circle');
    w.state.failSaves = true; w.move(20.5, 19.5); await w.run(0.5);
    assert.equal(w.burdens.list().length, 2, 'a delivery that cannot be saved does not take the burden');
    w.state.failSaves = false; await w.run(0.5);
    assert.equal(w.quests.tea.progress.done, 1); assert.equal(w.state.inventory.gold, 100);
    w.hold(w.burdens.live(second)); await w.run(0.5);
    assert.equal(w.quests.tea.status, 'completed'); assert.equal(w.state.inventory.gold, 150); assert.equal(w.state.inventory.wool, 2);
    assert.equal(w.burdens.list().length, 0);
  }
  { // Driving the wagon in counts, with the player standing well outside the circle.
    const w = world(); w.state.area = 'zoneA'; w.move(30, 30);
    w.deliveries.start({ id: 'crate', title: 'Crate', pointId: 'omgurkuChief', cargo: { area: 'zoneA', x: 6, z: 6 } }); await w.run(1);
    const burden = w.burdens.live(w.burdens.list()[0]);
    Object.assign(burden, { plinthAttached: true, plinthSurfaceId: 'wagon-bed' });
    const location = { area: 'zoneA', x: 26, z: 20.5, axleX: 27, axleZ: 20.5 };
    w.window.WagonPrototype = { location, cargoEntries: () => [{ burden, x: location.axleX, z: location.axleZ }] };
    await w.run(0.5); assert.equal(w.quests.crate.status, 'available');
    Object.assign(location, { x: 21, axleX: 22 }); await w.run(0.5);
    assert.equal(w.quests.crate.status, 'completed');
  }
  { // Orders: likelier in a richer town, listed at the coop once the letter is in, accepted into a saved barrel.
    const w = world();
    let orderRefreshes = 0; // Trade owner refreshes the Orders view when its mail lifecycle changes.
    w.window.OrdersPanel = { render: () => { orderRefreshes++; } };
    assert.ok(w.barrels.dailyChance(8) > w.barrels.dailyChance(0)); assert.ok(w.barrels.dailyChance(99) <= 0.7);
    w.state.random = 0.99; w.barrels.onNewDay(); assert.equal(w.state.sent, undefined, 'no letter on most days');
    w.state.random = 0.01; w.barrels.onNewDay(); assert.equal(w.state.sent.length, 1);
    same(w.barrels.openOffers(), [], 'the bird has not arrived');
    w.state.received = w.state.sent.slice();
    const [offer] = w.barrels.openOffers();
    assert.equal(offer.sender, 'jubmir');
    const letter = w.state.letters.compose(w.state.sent[0].slice('trade-order-'.length));
    assert.match(letter.body, new RegExp(String(offer.amount))); assert.match(letter.body, /Slagothim Trading Post/);
    assert.equal(w.barrels.accept(offer.id).ok, true);
    assert.equal(orderRefreshes, 1, 'acceptance from the coop immediately refreshes Orders');
    const record = w.burdens.list()[0];
    assert.equal(w.state.store.__persistentBurdens.records.length, 1, 'the barrel exists from the moment it is accepted');
    same(w.barrels.openOffers(), []);
    await w.run(1.5);
    assert.equal(w.state.store.__persistentBurdens.records[0].where, 'ground', 'saved where it will land, not mid-air');
    await w.run(3);
    await w.run(1);
    assert.equal(w.barrels.debugSnapshot().courier, null); assert.ok(w.burdens.live(record));
    w.state.random = 0.01; w.barrels.onNewDay(); // An outstanding offer can expire without a new letter arriving.
    w.state.received = w.state.sent.slice();
    assert.equal(w.barrels.openOffers().length, 1);
    w.state.random = 0.99;
    w.state.calendar.day += 20; w.barrels.onNewDay();
    assert.equal(orderRefreshes, 2, 'expiry refreshes Orders even without new mail');
    same(w.barrels.openOffers(), []);
    assert.equal(w.burdens.list().length, 1, 'an accepted order never lapses');
  }
  { // What goes in a barrel, and what it is worth.
    const w = world({ save: { inventory: { gold: 0, carrot: 6, wool: 4, bar_iron: 9 }, quality: { carrot: { 2: 4, 5: 2 } } }, store: { onion: 0, __pantry: { carrot: 3 } } });
    const ids = w.barrels.categories().map(c => c.id);
    for (const id of ['vegetable', 'rawCloth', 'rawSecretions', 'alcohol']) assert.ok(ids.includes(id), id);
    assert.ok(w.barrels.accepts('rawCloth', 'wool') && w.barrels.accepts('rawSecretions', 'venom') && !w.barrels.accepts('vegetable', 'wool'));
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(0, 5), area: 'farm', x: 5, z: 5 });
    same(w.barrels.stock('vegetable').map(e => [e.source, e.key, e.stars, e.count]), [['pantry', 'carrot', null, 3], ['pack', 'carrot', 2, 4], ['pack', 'carrot', 5, 2]], 'surplus order: cheapest, lowest quality first');
    assert.equal(w.barrels.add(record.id, { source: 'pack', key: 'wool' }, 1).ok, false, 'only what was asked for');
    assert.equal(w.barrels.add(record.id, { source: 'pack', key: 'carrot', stars: 5 }, 2).ok, true);
    assert.equal(w.barrels.payout(w.burdens.get(record.id)), 3 * 2 * 50, 'three times each item at its own quality');
    w.state.failSaves = true;
    assert.equal(w.barrels.add(record.id, { source: 'pack', key: 'carrot', stars: 2 }, 1).ok, false);
    assert.equal(w.state.inventory.carrot, 4, 'a failed save gives the goods back'); assert.equal(w.barrels.count(w.burdens.get(record.id)), 2);
    w.state.failSaves = false;
    assert.equal(w.barrels.add(record.id, { source: 'pantry', key: 'carrot' }, 9).amount, 3, 'no more than the pantry has or the barrel holds');
    assert.ok(!w.state.store.__pantry.carrot); assert.equal(w.barrels.isFull(w.burdens.get(record.id)), true);
    assert.equal(w.barrels.takeBack(record.id, { key: 'carrot', stars: 5 }, 1).ok, true);
    assert.equal(w.state.quality.carrot[5], 1);
    w.state.area = 'zoneA'; same([...new Set(w.barrels.stock('vegetable').map(e => e.source))], ['pack'], 'farm stores are out of reach on the road');
  }
  { // Only a full barrel is taken, and the save holds the gold or the barrel, never both.
    const w = world(); w.state.area = 'zoneA'; w.move(40.5, 5.5);
    w.window.BurdenDeliveries.registerPoint('ikmcDepotA', { label: 'Depot', resolve: () => ({ area: 'zoneA', x: 40.5, z: 5.5 }) });
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(9), area: 'zoneA', x: 6, z: 6 }); await w.run(1);
    w.hold(w.burdens.live(record)); await w.run(0.5);
    assert.equal(w.burdens.list().length, 1); assert.match(w.toasts.at(-1), /9 of 10/);
    w.burdens.get(record.id).data.contents[0].count = 10;
    w.state.failSaves = true; await w.run(0.5);
    assert.equal(w.state.inventory.gold, 100); assert.equal(w.burdens.list().length, 1);
    w.state.failSaves = false; await w.run(0.5);
    assert.equal(w.state.inventory.gold, 100 + 20 * (5 * 3 + 5), 'first half at 3x, rest at plain value'); assert.equal(w.burdens.list().length, 0);
    same(w.state.store.__persistentBurdens.records, []);
  }
  { // A barrel keeps its map, place and contents through a reload.
    const w = world(); w.state.area = 'zoneA'; w.move(8, 8);
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(4), area: 'zoneA', x: 6.5, z: 6.5 }); await w.run(1);
    w.hold(w.burdens.live(record)); await w.run(1); w.move(33, 12); await w.run(1);
    w.window.Shattercasks.setDownAt(w.burdens.live(record), 33.5, 12.5); await w.run(1);
    const again = world({ store: w.state.store }); again.state.area = 'zoneA'; await again.run(1);
    const [kept] = again.burdens.list();
    same([kept.at, kept.data.contents[0].count], [{ area: 'zoneA', x: 33.5, z: 12.5 }, 4]);
    assert.ok(again.burdens.live(kept), 'and stands there again');
  }
  { // Reload the exact carry slots, even after a stow just before exiting.
    const w = world(); w.state.area = 'zoneA';
    const first = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(9), area: 'zoneA', x: 6, z: 6 });
    const second = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(3), area: 'zoneA', x: 7, z: 6 });
    await w.run(1);
    assert(w.hold(w.burdens.live(first))); assert(w.window.Shattercasks.stowOnBack());
    assert(w.hold(w.burdens.live(second)));
    w.pagehide(); // No scheduler tick after pickup/stow.
    const saved = w.state.store.__persistentBurdens.records;
    same(saved.map(r => [r.where, r.carrySlot, r.carrierId]), [['carried', 'back', 'char-1'], ['carried', 'hands', 'char-1']]);
    const other = world({ store: w.state.store, save: { characterId: 'char-2' } });
    await other.run(1);
    assert.equal(other.window.Shattercasks.backCarriedInfo(), null);
    assert.equal(other.window.Shattercasks.heldBurdenInfo(), null);
    const again = world({ store: w.state.store }); // Login on a different map.
    await again.run(1);
    assert.equal(again.window.Shattercasks.backCarriedInfo().payloadId, first.id);
    assert.equal(again.window.Shattercasks.heldBurdenInfo().payloadId, second.id);
    assert.equal(again.burdens.get(first.id).data.contents[0].count, 9);
    assert.equal(again.burdens.get(second.id).data.contents[0].count, 3);
    assert.equal(again.burdens.debugSnapshot().spawned, 2, 'no ground duplicates');
    assert(again.window.Shattercasks.setDownAt(again.burdens.live(again.burdens.get(first.id)), 8, 9));
    again.pagehide();
    const ground = world({ store: again.state.store }); await ground.run(1);
    assert.equal(ground.window.Shattercasks.backCarriedInfo(), null);
    assert.equal(ground.burdens.get(first.id).where, 'ground');
    assert(ground.burdens.live(ground.burdens.get(first.id)).primaryInteraction, 'ground barrel keeps its trade interaction');
  }
  { // Migrate an older carried record (no slot or owner) to back carry.
    const w = world(); const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(7), area: 'farm', x: 7, z: 7 });
    const saved = w.state.store.__persistentBurdens.records[0]; saved.where = 'carried';
    const again = world({ store: w.state.store }); await again.run(1);
    assert.equal(again.window.Shattercasks.backCarriedInfo().payloadId, rec.id);
    assert.equal(again.burdens.get(rec.id).carrySlot, 'back');
    assert.equal(again.burdens.get(rec.id).data.contents[0].count, 7);
  }
  { // If a slot was already occupied, never displace it or lose the saved payload.
    const w = world(); const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(6), area: 'farm', x: 7, z: 7 });
    const saved = w.state.store.__persistentBurdens.records[0]; saved.where = 'carried'; saved.carrySlot = 'back';
    const again = world({ store: w.state.store });
    assert(again.hold({ payloadId: 'other' })); assert(again.window.Shattercasks.stowOnBack());
    await again.run(1);
    assert.equal(again.window.Shattercasks.backCarriedInfo().payloadId, 'other');
    assert.equal(again.burdens.get(rec.id).where, 'ground');
    assert(again.burdens.live(again.burdens.get(rec.id)).primaryInteraction);
  }
  { // Switching character within the same running world must not inherit the other player's load.
    const w = world(); const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(5), area: 'farm', x: 7, z: 7 });
    await w.run(1); assert(w.hold(w.burdens.live(rec))); assert(w.window.Shattercasks.stowOnBack()); w.pagehide();
    w.window.__hobunjiPlayerProfile.characterId = 'char-2'; await w.run(1);
    assert.equal(w.window.Shattercasks.backCarriedInfo(), null);
    assert.equal(w.burdens.get(rec.id).carrierId,'char-1');
    w.window.__hobunjiPlayerProfile.characterId = 'char-1'; await w.run(1);
    assert.equal(w.window.Shattercasks.backCarriedInfo().payloadId,rec.id);
  }
  { // A wagon slot can commit before the carry ledger is sampled; its durable ownership wins.
    const w = world(); const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(10), area: 'farm', x: 7, z: 7 });
    const saved = w.state.store.__persistentBurdens.records[0];
    saved.where = 'carried'; saved.carrySlot = 'back'; saved.carrierId = 'char-1';
    const again = world({ store: w.state.store, save: { wagons: [{ cargo: [{ payloadId: rec.id }] }] } });
    await again.run(1);
    assert.equal(again.window.Shattercasks.backCarriedInfo(), null, 'never duplicate durable wagon cargo into the back slot');
    assert.equal(again.burdens.live(again.burdens.get(rec.id)), null, 'wagon alone rebuilds the model');
    const kept = again.state.store.__persistentBurdens.records[0];
    assert.equal(kept.where, 'wagon'); assert.equal(kept.carrySlot, undefined);
    assert.equal(kept.data.contents[0].count, 10);
  }
  { // Stolen goods follow their bandits: same camp while it stands, another one when it goes.
    const w = world({ save: { random: 0 } }); w.state.area = 'zoneB';
    const camps = w.window.BanditCamps.campInstances;
    const near = camp('near', 10, 10), far = camp('far', 50, 50);
    camps.set('zoneB', [near, far, camp('empty', 12, 12, { cleared: true })]);
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(4), area: 'zoneB', x: 12, z: 12 });
    assert.equal(w.burdens.nearestCamp('zoneB', 12, 12), near, 'never a camp that has been cleared');
    w.burdens.leaveAtCamp(record, near); await w.run(1);
    same([record.where, record.camp.key, record.at], ['camp', 'near', { area: 'zoneB', x: 10.5, z: 10.5 }]);
    w.burdens.discardModel(record.id); w.state.area = 'farm'; await w.run(1);
    camps.set('zoneB', [far]); w.state.area = 'zoneB'; await w.run(1);
    same([record.camp.key, Math.round(record.at.x - 0.1)], ['far', 50]);
    assert.ok(w.burdens.live(record)); same(record.data.contents[0].count, 4);
    w.hold(w.burdens.live(record)); await w.run(1);
    same([record.where, record.camp], ['carried', undefined], 'taken back');
  }
  { // On foot: the party goes for a dropped barrel and carries it to the nearest camp.
    const w = world(); w.state.area = 'zoneB'; w.move(30, 30);
    w.window.BanditCamps.campInstances.set('zoneB', [camp('den', 60, 30)]);
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(4), area: 'zoneB', x: 30.5, z: 30.5 }); await w.run(1);
    w.hold(w.burdens.live(record));
    const raid = await w.raiders.start({ mounted: false });
    assert.equal(raid.members.length, 2, 'personal cargo attracts half the regular crew, rounded up');
    assert.equal(raid.members.filter(c => c.banditRank === 'flasker').length, 1);
    assert.ok(raid.members.every(c => c.def.banditFlaskLoadout.includes('blastingFlask') && !c.mountSpecies), 'everyone has a blasting flask');
    await w.run(1); assert.ok(raid.members.every(c => c.state === 'chase'));
    w.state.player.prone = true; await w.run(0.4); w.state.player.prone = false;
    assert.equal(w.window.Shattercasks.heldBurdenInfo(), null, 'knocked flat, the player lets go of it');
    const drive = async seconds => { for (let t = 0; t < seconds; t += 0.1) { for (const c of raid.members) w.raiders.drive(c, 0.1); await w.run(0.1); } };
    await drive(8);
    const thief = raid.thief;
    assert.ok(thief, 'one of them has it'); assert.equal(raid.members.filter(c => c._raidBurden).length, 1);
    thief.prone = true; await w.run(0.4);
    assert.equal(w.burdens.live(record).carried, false, 'a thief knocked down drops it'); thief.prone = false;
    await drive(40);
    assert.equal(w.raiders.raid, null); same([record.where, record.camp.key], ['camp', 'den']);
  }
  { // Mounted: at most two try the wagon, and only once their flasks are gone. The rest hold off.
    const w = world(); w.state.area = 'zoneB'; w.move(30, 30);
    const record = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(4), area: 'zoneB', x: 30.5, z: 30.5 }); await w.run(1);
    const burden = w.burdens.live(record);
    Object.assign(burden, { plinthAttached: true, plinthSurfaceId: 'wagon-bed' });
    let inBed = true;
    w.window.WagonPrototype = { location: { area: 'zoneB', x: 30, z: 30, axleX: 31, axleZ: 30, aboard: true }, cargoEntries: () => (inBed ? [{ burden, x: 31, z: 30 }] : []), releaseCargo: () => { inBed = false; return true; } };
    const raid = await w.raiders.start({ tier: 7 });
    assert.equal(raid.members.length, 5);
    assert.ok(raid.members.every(c => ['voorg-ass', 'nazgraku'].includes(c.mountSpecies)), 'they ride when the player drives');
    for (const c of raid.members) c._banditFlaskCharges = 1;
    await w.run(1); assert.ok(raid.members.every(c => c._holdBoarding));
    for (const c of raid.members) c._banditFlaskCharges = 0;
    await w.run(1); assert.equal(raid.members.filter(c => !c._holdBoarding).length, 2);
    const boarder = raid.members.find(c => c._raidBoarder); boarder._wagonAboard = true;
    await w.run(2); assert.equal(raid.thief, null, 'the player has a moment to throw them off');
    await w.run(4); assert.equal(raid.thief, boarder); assert.equal(boarder._hopOffWagon, true);
    w.state.area = 'zoneA'; await w.run(1);
    assert.equal(w.raiders.raid, null); assert.equal(record.where, 'camp', 'leaving the map lets them get away with it, not lose it');
  }
  { // Coverage: every sellable family has a category; oddments only takes what nothing else claims.
    const w = world();
    const ids = w.barrels.categories().map(c => c.id);
    for (const id of ['writings', 'pelts', 'meals', 'metal', 'furniture', 'seeds', 'oddments']) assert.ok(ids.includes(id), id);
    assert.equal(w.barrels.primaryCategory('techniqueScroll'), 'writings');
    assert.equal(w.barrels.primaryCategory('garWolfHide'), 'pelts');
    assert.equal(w.barrels.primaryCategory('uumkaoiiShell'), 'pelts');
    assert.equal(w.barrels.primaryCategory('cookedStew'), 'meals');
    assert.equal(w.barrels.primaryCategory('bar_iron'), 'metal');
    assert.equal(w.barrels.primaryCategory('chair'), 'furniture');
    assert.equal(w.barrels.primaryCategory('mysteryThing'), 'oddments');
    assert.equal(w.barrels.primaryCategory('questKey'), null);
    assert.match(w.barrels.exclusionReason('questKey'), /quest/);
    assert.ok(w.barrels.accepts('oddments', 'mysteryThing') && !w.barrels.accepts('oddments', 'carrot'), 'oddments is a fallback, not a wildcard');
    assert.ok(w.barrels.accepts('pelts', 'garWolfHide') && !w.barrels.accepts('materials', 'garWolfHide'), 'specimens only as pelts');
    for (const c of w.barrels.categories()) assert.ok(c.supplyPerWeek > 0 && c.weight > 0, c.id + ' has a supply profile');
    const writings = w.barrels.categories().find(c => c.id === 'writings');
    assert.equal(writings.container, 'crate'); assert.equal(writings.maxContainers, 1);
    assert.equal(w.barrels.categories().find(c => c.id === 'pelts').maxContainers, 2);
  }
  { // Town Value formulas: frequency, slots, active containers, per-order containers, cover weeks.
    const w = world();
    same(w.barrels.offerLimits(0), { dailyChance: 0.12, offerSlots: 2, activeContainers: 2, containersPerOrder: 1, coverWeeks: 1 });
    const high = w.barrels.offerLimits(20);
    assert.equal(high.dailyChance, 0.7); assert.equal(high.offerSlots, 4);
    assert.equal(high.activeContainers, 6); assert.equal(high.containersPerOrder, 4); assert.equal(high.coverWeeks, 2.5);
    assert.ok(w.barrels.offerLimits(8).containersPerOrder > w.barrels.offerLimits(0).containersPerOrder);
  }
  { // Writings: always Jubmir, crate, Slagahu library lore; sole unknown copy is not auto-packed.
    const w = world({ save: { inventory: { gold: 0, techniqueScroll: 1, comboManual: 2 } } });
    const offer = w.barrels.devOrder({ sender: 'jubmir', category: 'writings', amount: 3, containers: 1 });
    w.state.received = w.state.sent.slice();
    const letter = w.state.letters.compose(w.state.sent.at(-1).slice('trade-order-'.length));
    assert.match(letter.title, /crate of Writings/);
    assert.match(letter.body, /Slagahu/); assert.match(letter.body, /Monastery of the One-Thousand-Year Sloth/);
    assert.equal(w.barrels.accept(offer.id).ok, true);
    const record = w.burdens.list()[0];
    assert.equal(record.data.container, 'crate');
    const stock = w.barrels.stock('writings');
    assert.equal(stock.find(e => e.key === 'techniqueScroll').soleUnknown, true);
    const filled = w.barrels.fillSurplus(record.id);
    assert.equal(filled.amount, 2, 'known manuals pack, sole unknown scroll stays');
    assert.equal(w.state.inventory.techniqueScroll, 1);
    assert.equal(w.barrels.add(record.id, { source: 'pack', key: 'techniqueScroll' }, 1).ok, true, 'manual packing allowed');
    assert.equal(w.barrels.isFull(w.burdens.get(record.id)), true);
  }
  { // Pelts: specimen price and record ride in the crate and come back exactly.
    const w = world({ save: { inventory: { gold: 0, garWolfHide: 3, uumkaoiiShell: 2 } } });
    const record = w.burdens.create({ kind: 'tradeBarrel', data: { sender: 'jubmir', category: 'pelts', container: 'crate', amount: 3, contents: [] }, area: 'farm', x: 5, z: 5 });
    const hide = w.barrels.stock('pelts').find(e => e.key === 'garWolfHide');
    assert.equal(hide.unit, 42, 'specimen price, not baseline');
    assert.equal(w.barrels.add(record.id, hide, 2).ok, true);
    assert.equal(w.state.inventory.garWolfHide, 1);
    const inside = w.burdens.get(record.id).data.contents[0];
    assert.equal(inside.records.length, 2); assert.equal(inside.unit, 42);
    assert.equal(w.barrels.takeBack(record.id, inside, 1).ok, true);
    assert.equal(w.state.inventory.garWolfHide, 2);
    assert.equal(w.state.restoredHides.length, 1, 'exact specimen restored');
  }
  { // Multi-container order: one letter, several burdens, courier queue, active-container cap.
    const w = world({ save: { townValue: 12 } });
    const offer = w.barrels.devOrder({ sender: 'ikmc', category: 'vegetable', amount: 5, containers: 3, townValue: 12 });
    w.state.received = w.state.sent.slice();
    const letter = w.state.letters.compose(w.state.sent.at(-1).slice('trade-order-'.length));
    assert.match(letter.body, /3 barrels/);
    assert.equal(w.barrels.accept(offer.id).ok, true);
    assert.equal(w.burdens.list().length, 3);
    await w.run(16);
    assert.equal(w.barrels.debugSnapshot().courier, null);
    assert.ok(w.burdens.list().every(r => w.burdens.live(r)), 'all containers landed');
    const over = w.barrels.devOrder({ sender: 'ikmc', category: 'rawCloth', amount: 5, containers: 4, townValue: 0 });
    w.state.received = w.state.sent.slice();
    assert.equal(w.barrels.accept(over.id).ok, false, 'active-container cap at snapshot Town Value');
  }
  { // Fast travel: both personal slots are persisted at the original outdoor spot before teleporting.
    const w = world(); w.state.area = 'zoneA'; w.move(12, 14);
    const first = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(9), area: 'zoneA', x: 6, z: 6 });
    const second = w.burdens.create({ kind: 'tradeBarrel', data: { ...barrelData(3), container: 'crate' }, area: 'zoneA', x: 7, z: 6 });
    const wagon = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(5), area: 'zoneA', x: 8, z: 6 });
    await w.run(1);
    assert(w.hold(w.burdens.live(first))); assert(w.window.Shattercasks.stowOnBack()); assert(w.hold(w.burdens.live(second)));
    Object.assign(w.burdens.live(wagon), { plinthAttached: true, plinthSurfaceId: 'wagon-bed' });
    w.state.wagons = [{ cargo: [{ payloadId: wagon.id }] }];
    w.pagehide();
    w.state.failSaves = true;
    assert.equal(w.burdens.dropTradeCargoForTravel(), false, 'do not travel after an unsuccessful commit');
    assert.equal(w.window.Shattercasks.backCarriedInfo().payloadId, first.id);
    assert.equal(w.window.Shattercasks.heldBurdenInfo().payloadId, second.id);
    w.state.failSaves = false;
    assert(w.burdens.dropTradeCargoForTravel());
    assert.equal(w.window.Shattercasks.backCarriedInfo(), null); assert.equal(w.window.Shattercasks.heldBurdenInfo(), null);
    const dropped = [w.burdens.get(first.id), w.burdens.get(second.id)];
    same(dropped.map(r => [r.where, r.dropped, r.at.area, r.at.z]), [['ground', true, 'zoneA', 14.5], ['ground', true, 'zoneA', 14.5]]);
    assert.notEqual(dropped[0].at.x, dropped[1].at.x);
    assert.equal(w.burdens.get(wagon.id).where, 'wagon');
    assert.equal(w.deliveries.mapMarkers('zoneA').filter(marker => marker.id.startsWith('lost:')).length, 2);
    assert.ok(w.deliveries.mapMarkers('zoneA').some(marker => marker.label === 'Your crate (left behind)'));
    const again = world({ store: w.state.store, save: { wagons: w.state.wagons } });
    await again.run(1);
    assert.equal(again.window.Shattercasks.backCarriedInfo(), null);
    assert.equal(again.burdens.live(again.burdens.get(first.id)), null);
    again.state.area = 'zoneA'; await again.run(1);
    assert(again.hold(again.burdens.live(again.burdens.get(first.id)))); again.pagehide();
    assert.equal(again.deliveries.mapMarkers('zoneA').filter(marker => marker.id.startsWith('lost:')).length, 1);
    assert.equal(again.burdens.get(first.id).data.contents[0].count, 9);
  }
  { // Nested interiors use the exterior doorway even when the record was carried deeper inside.
    const w = world(); w.state.area = 'zoneA';
    const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(3), area: 'zoneA', x: 6, z: 6 });
    await w.run(1); assert(w.hold(w.burdens.live(rec))); w.pagehide();
    w.state.area = 'map_i_nested_cave'; w.move(70, 70);
    w.state.travelOrigin = { area: 'zoneA', x: 22.2, z: 31.1 };
    w.burdens.live(rec).mapId = w.state.area;
    w.pagehide();
    assert(w.burdens.dropTradeCargoForTravel());
    same(w.burdens.get(rec.id).at, { area: 'zoneA', x: 22.5, z: 31.5 });
    assert.equal(w.deliveries.mapMarkers('zoneA').find(m => m.id === 'lost:' + rec.id).col, 22.5);
  }
  { // A carried model still awaiting restoration cannot resurrect in the carry slot after a travel drop.
    const w = world(); const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(3), area: 'farm', x: 7, z: 7 });
    const record = w.state.store.__persistentBurdens.records[0];
    Object.assign(record, { where: 'carried', carrySlot: 'back', carrierId: 'char-1' });
    const again = world({ store: w.state.store });
    again.burdens.tick({ deltaMs: 400 }); // Spawn starts and is awaiting its art.
    assert(again.burdens.dropTradeCargoForTravel());
    await again.run(2);
    assert.equal(again.window.Shattercasks.backCarriedInfo(), null);
    assert.equal(again.burdens.get(rec.id).where, 'ground');
    assert(again.burdens.live(again.burdens.get(rec.id)));
  }
  { // Stowed cargo provokes the same mounted ambush, with a reduced crew at high danger.
    const w = world(); w.state.area = 'zoneB'; w.move(30, 30);
    const record = w.burdens.create({ kind: 'tradeBarrel', data: { ...barrelData(4), container: 'crate' }, area: 'zoneB', x: 30.5, z: 30.5 });
    await w.run(1); assert(w.hold(w.burdens.live(record))); assert(w.window.Shattercasks.stowOnBack());
    w.window.Mounts = { rideState: 'mounted' };
    const raid = await w.raiders.start({ tier: 7 });
    assert.equal(raid.members.length, 3);
    assert.ok(raid.members.every(c => c.mountSpecies));
  }
  { // A real trade model without a matching persistent record cannot be lost on travel.
    const w = world(); await w.run(1);
    assert(w.hold({ kind: 'tradeBarrel', payloadId: 'missing-ledger' }));
    assert.equal(w.burdens.dropTradeCargoForTravel(), false);
    assert.equal(w.window.Shattercasks.heldBurdenInfo().payloadId, 'missing-ledger');
  }
  { // Saved last exterior stays valid even if the immediate portal return point is lost.
    const w = world(); w.state.area = 'zoneA';
    const rec = w.burdens.create({ kind: 'tradeBarrel', data: barrelData(4), area: 'zoneA', x: 6, z: 6 });
    await w.run(1); assert(w.hold(w.burdens.live(rec))); w.pagehide();
    w.burdens.live(rec).mapId = w.state.area = 'map_i_nested_cave';
    w.state.travelOrigin = { area: 'zoneA', x: 21.4, z: 33.6 };
    w.pagehide();
    delete w.state.travelOrigin;
    assert(w.burdens.dropTradeCargoForTravel());
    same(w.burdens.get(rec.id).at, { area: 'zoneA', x: 21.5, z: 33.5 });
  }
  console.log('delivery, trade barrel and raider tests passed');
})().catch(error => { console.error(error); process.exit(1); });
