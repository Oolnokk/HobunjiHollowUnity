#!/usr/bin/env node
'use strict';
// The shipped CoopWagons + WagonPrototype + EnemyWagons + CoopCreatures + CoopSession in windows joined by an in-memory
// BroadcastChannel: one farm wagon whoever drives it, riders carried with it, one cargo, and enemy wagons everybody sees.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');
const chassis = JSON.parse(read('docs/config/vehicles/wagon-chassis.json'));

let nowMs = 1000, serial = 0;
const channels = new Set();
let deliver = (to, act) => act(); // `to`: the window's name.
class FakeChannel {
  constructor(name) { this.name = name; channels.add(this); }
  postMessage(data) { for (const c of Array.from(channels)) if (c !== this && c.name === this.name) { const copy = structuredClone(data); queueMicrotask(() => deliver(c.window, () => c.onmessage?.({ data: copy }))); } } // Later, as a real one.
  close() { channels.delete(this); }
}
const clone = value => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const near = (a, b, by, why) => assert.ok(Math.abs(a - b) <= by, `${why}: ${a} vs ${b}`);

function makeWindow(name, guest, saved) {
  const clockSkew = guest ? -700 : 0; // Two windows never opened at the same moment.
  const timers = [], frames = new Map(), toasts = [], errors = [];
  const w = vm.createContext({ console: { ...console, warn: (...a) => errors.push(a.join(' ')), error: (...a) => errors.push(a.join(' ')) }, performance: { now: () => nowMs + clockSkew }, structuredClone, BroadcastChannel: class extends FakeChannel { constructor(id) { super(id); this.window = name; } }, URLSearchParams,
    setInterval: fn => { timers.push(fn); return timers.length; }, clearInterval() {}, setTimeout, clearTimeout, fetch: () => new Promise(() => {}) });
  w.window = w;
  w.document = { hidden: false, getElementById: () => null, addEventListener() {} };
  Object.assign(w, { addEventListener() {}, removeEventListener() {}, location: { search: '' }, __hobunjiGameStarted: true,
    __hobunjiPlayerProfile: { nickname: name, worldId: 'w1', characterId: name, appearance: { speciesId: name } },
    RuntimeFrameScheduler: { register: (id, fn) => frames.set(id, fn), unregister: id => frames.delete(id) },
    RemotePlayerAvatar: { rebuild() {}, sync() {} }, WorldActionInputClaims: { setClaims() {}, clearClaims() {} }, WagonAudio: { create: () => ({ stop() {}, update() {}, debugSnapshot: () => null }) } });
  if (guest) { w.HobunjiCoopGuest = {}; }
  w.CoopWorld = { isGuest: () => !!guest, begin() {}, end() {}, frame() {}, leaving() {}, peerLeft() {}, receive() {} };
  for (const f of ['vendor/three/three.global.min', 'js/area-footprint-blockers', 'js/world-events', 'js/combat/resource-system', 'js/actor-registry', 'js/damage-authority', 'js/remote-player-state', 'js/coop-transport', 'js/coop-creatures']) vm.runInContext(read(`docs/${f}.js`), w);
  const THREE = w.THREE;
  w.ProceduralFurniture = { buildPartMesh({ transform: t }) { const mesh = new THREE.Mesh(new THREE.BoxGeometry(t.sx, t.sy, t.sz), new THREE.MeshBasicMaterial()); mesh.position.set(t.x || 0, t.y || 0, t.z || 0); return mesh; } };
  for (const f of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body', 'wagon-combat', 'wagon-upgrades', 'coop-wagons', 'wagon-prototype', 'wagon-garage', 'enemy-wagons']) vm.runInContext(read(`docs/js/vehicles/${f}.js`), w);
  vm.runInContext(read('docs/js/coop-session.js'), w);

  const db = clone(saved);
  let held = null;
  w.WorldMetaStore = { readField: () => null, loadWagons: () => clone(db.wagons), saveWagons: (_, list) => { db.wagons = clone(list); return true; },
    saveWagonCargo: (_, id, cargo) => { const wagon = db.wagons.find(entry => entry.id === id); if (!wagon) return false; wagon.cargo = clone(cargo); return true; } };
  const burden = (snapshot, anchor) => { const group = new THREE.Group(); anchor?.add(group); return { id: snapshot.id, kind: snapshot.kind, displayName: snapshot.kind, group, plinthAttached: !!anchor }; };
  w.Shattercasks = {
    heldBurdenInfo: () => held && { id: held.id, kind: held.kind }, detachHeldBurden: () => { const b = held; held = null; return b; },
    placeHeldBurdenOnSurface: anchor => { const b = held; if (!b) return null; held = null; anchor.add(b.group); return b; },
    prepareWagonBurden: b => ({ snapshot: { id: b.id, kind: b.kind }, source: null }), commitWagonBurden() {}, snapshotWagonBurden: b => ({ id: b.id, kind: b.kind }),
    retrievePlacedBurden: (b, anchor, before) => { if (held || b.group.parent !== anchor || (before && !before())) return false; anchor.remove(b.group); held = b; return true; },
    restoreWagonBurden: async (snapshot, anchor, current) => (current() ? burden(snapshot, anchor) : null), suspendWagonBurden: b => b?.group.parent?.remove(b.group), refreshBurdenBounds() {}, rehomeWagonBurden() {},
  };
  const grid = Array.from({ length: 90 }, () => Array.from({ length: 90 }, () => ({ type: 'grass' })));
  const me = { x: 30, y: 30, angle: 0, vx: 0, vy: 0, health: 90, maxHealth: 100, stamina: 40, maxStamina: 100, physicalFeetY: 0 };
  const t = { w, me, name, db, toasts, errors, area: 'map_a', scene: new THREE.Scene(), hostiles: new Set(), companions: new Set(), despawned: [], keys: null, went: [], hold: kind => { held = burden({ id: kind + ++serial, kind }); return held.id; }, get held() { return held?.id || null; } };
  const make = (creatureKey, x, y, opts = {}) => ({ id: creatureKey + ++serial, creatureKey, def: { sprites: { run: ['r1'] }, moveSpeed: 2 }, x, y, facing: 0, groupRot: 0, health: 50, maxHealth: 50, stamina: 10, maxStamina: 10, footing: 100, maxFooting: 100,
    state: 'idle', afflictions: {}, areaId: t.area, avatarRef: { group: new THREE.Group() }, halfHeight: 0.5, groundLift: 0.5, ...opts });
  w.ActorRegistry.registerPlayer(me, { local: true });
  w.ActorRegistry.setLocalAreaResolver(() => t.area);
  w.DamageAuthority.init({ damageLocalPlayer: () => true, damageCreature: (c, amount) => { c.health -= amount; return true; }, getLocalPlayer: () => me });
  const shared = { TILE: 1, getCurrentArea: () => t.area, makeCreatureEntity: make, despawnCreature: c => t.despawned.push(c), updateCreatureMesh: c => { c.avatarRef.group.position.set(c.x, (c.surfaceYOverride?.() ?? 0) + 0.5, c.y); }, updateCreatureAnimFrame() {} };
  w.CoopCreatures.init({ ...shared, hostileObjects: t.hostiles, companionObjects: t.companions, getPlayer: () => me, isSharedArea: a => a.startsWith('map_'), damageCreature: () => true, estimateLoss: () => 0, floorYAt: () => 0, updateVisualLod: () => false, showLeapFrame() {}, transitionCreatureToDeath: c => t.hostiles.delete(c) });
  const animal = { id: 'ox', kind: 'uumkaoii', large: true };
  w.WagonGarage.init({ loadWagons: () => clone(db.wagons), saveWagons: list => w.WorldMetaStore.saveWagons('w1', list), canManage: () => !guest, canSummon: () => true, loadLivestock: () => [animal], isMountable: () => true, showToast: text => toasts.push(text), inventory: {} });
  w.WagonPrototype.init({ ...shared, player: me, surfaceY: () => 0, getActiveScene: () => t.scene, getActiveGrid: () => grid, worldId: () => 'w1', isOutdoorArea: () => true, isRoadTile: () => false, isDeepTile: () => false, tileSpeedAt: () => 1, creatureLabel: k => k,
    canOccupyAt: (x, z, r) => !w.AreaFootprintBlockers.blocksBox(t.area, x, z, r), makeGenotype: () => ({}), loadParked: () => clone(db.parked) || null, saveParked: p => { db.parked = clone(p); }, canSummon: () => true, showToast: text => toasts.push(text), closeMenu() {},
    hipHeight: () => 0.5, input: { x: 0, y: 0 }, getKeyboardVector: () => t.keys || { active: false, x: 0, y: 0 }, isShoulderSurfMode: () => false, cameraFacingAngleRad: () => 0, faceCameraAlong() {}, snapCamera() {}, walkIntent: () => null, inventory: { pineLog: 3 },
    roadExits: () => [{ target: 'zone', targetMapId: 'map_b' }], travelTo() {}, travelByRoad: exit => { t.went.push(exit.targetMapId); return true; }, beginMovingSeat: () => ({ ok: true }), endMovingSeat() {}, findWalker: () => null });
  w.WagonPrototype.setChassis(chassis);
  w.EnemyWagons.init({ ...shared, player: me, hostileObjects: t.hostiles, closeMenu() {}, showToast() {} });
  Object.assign(t, {
    add: (key, x, y, opts) => { const c = make(key, x, y, opts); t.hostiles.add(c); return c; },
    beat: () => timers.forEach(fn => fn()), remote: n => w.ActorRegistry.getPlayers().find(p => p.name === n), copies: () => [...t.hostiles].filter(c => c.coopCopy),
    wagon: () => w.WagonPrototype.coop.own(), sim: () => w.WagonPrototype.coop.own().sim, status: () => w.CoopWagons.debug(), id: () => w.CoopSession.getStatus().selfId,
    go: area => { t.area = area; t.scene = new THREE.Scene(); },
    step: () => { for (const fn of Array.from(frames.values())) fn({}); if (!t.away) w.WagonPrototype.update(0.016); for (const c of t.hostiles) if (c.coopCopy && c.areaId === t.area) w.CoopCreatures.tickCopy(c, 0.016); w.WagonPrototype.tickDriven(0.016); w.WagonPrototype.pinBoarders(0.016); },
  });
  return t;
}
const run = async (windows, n = 60) => { for (let i = 0; i < n; i++) { nowMs += 16; for (const t of windows) t.step(); await null; await null; await null; } };
const beat = windows => { nowMs += 1000; windows.forEach(t => t.beat()); };

(async () => {
  const saved = { wagons: [{ id: 'cart', name: 'Cart', livestockId: 'ox', finish: {}, paint: {}, overpass: {}, cargo: [{ id: 'wagon_cargo_1', kind: 'cask' }] }], parked: { wagonId: 'cart', livestockId: 'ox', areaId: 'map_a', x: 30, z: 40, heading: 0 } };
  const host = makeWindow('Ana', false, saved), guest = makeWindow('Bo', true, { wagons: clone(saved.wagons), parked: null }), all = [host, guest];
  const REINS = host.w.VehicleDefs.wagon.seats.findIndex(s => s.drives), BENCH = host.w.VehicleDefs.wagon.seats.findIndex(s => !s.drives);
  await run([host], 5); assert.ok(host.wagon());
  host.w.CoopSession.host({}); guest.w.CoopSession.start('join', {});
  beat(all); beat(all); await run(all);

  // One wagon: the guest learns where it stands, and the host runs it.
  assert.equal(guest.wagon()?.record.id, 'cart'); assert.equal(guest.status().owner, host.id()); assert.equal(host.status().mine, true);
  assert.equal(guest.sim().x, 30);
  assert.equal(guest.wagon().cargo[0]?.id, 'wagon_cargo_1');

  // The guest takes the reins and drives: the host's wagon goes where the guest's goes, with the guest on it.
  assert.equal(guest.w.WagonPrototype.takeSeat(REINS).ok, true); assert.equal(guest.status().mine, true);
  guest.keys = { active: true, x: 1, y: 0 }; await run(all, 150);
  assert.equal(host.status().owner, guest.id()); assert.ok(guest.sim().x > 33, 'driven');
  near(host.sim().x, guest.sim().x, guest.sim().speed * 0.25, 'the host sees it there, a moment behind');
  const bo = host.remote('Bo'), body = host.wagon().parts.wagon.position, seat = host.w.VehicleDefs.wagon.seats[REINS];
  near(bo.x, body.x + seat.fwd, 0.02, 'the driver sits on the wagon drawn here'); near(bo.y, body.z + seat.right, 0.02, 'and not beside it');
  assert.equal(host.w.WagonPrototype.takeSeat(REINS).ok, false, 'one driver');

  // A hidden window holds its own player, but the wagon it follows rolls on.
  host.away = true; const was = host.sim().x; await run(all, 60); assert.ok(host.sim().x > was + 0.5, 'rolls on'); host.away = false;

  // The host hops on behind and stays aboard; the guest sees them on its own, further ahead, wagon.
  assert.equal(host.w.WagonPrototype.takeSeat(BENCH).ok, true); await run(all, 40);
  const ana = guest.remote('Ana'), bench = host.w.VehicleDefs.wagon.seats[BENCH];
  near(ana.x, guest.wagon().parts.wagon.position.x + bench.fwd, 0.02, 'no trailing behind'); assert.equal(ana.coopSeat.seat, BENCH);
  assert.equal(guest.w.WagonPrototype.coop.localSpot().seat, REINS);
  assert.equal(host.w.WagonPrototype.remove(), false, 'not from under somebody');

  // An enemy the host runs goes for the guest at the reins, and jumps in after them, while the host is on foot.
  host.w.WagonPrototype.forceLeave(); host.me.x = 10; host.me.y = 10; guest.keys = null; await run(all, 240);
  const axle = host.wagon().parts.wagon.position, thief = host.add('wolf', axle.x, axle.z + 2.2, { state: 'chase', targetPlayer: bo, def: { sprites: { run: ['r1'] }, chaseSpeed: 6, attackRangePx: 1 } });
  await run(all, 20);
  thief.x = axle.x; assert.equal(host.w.WagonPrototype.considerBoarder(thief, bo), true, 'boards');
  for (let i = 0; i < 120; i++) { if (host.w.WagonPrototype.ownsEnemy(thief)) host.w.WagonPrototype.advanceOwnedEnemy(thief, 0.016); await run(all, 1); }
  assert.equal(thief._wagonAboard, true);
  guest.keys = { active: true, x: 1, y: 0 }; await run(all, 90); guest.keys = null;
  const copy = guest.copies()[0], under = guest.wagon().parts.wagon.position, rode = host.w.WagonPrototype.coop.spotOf(thief);
  assert.equal(copy._wagonAboard, true); near(copy.x - under.x, rode.u, 0.1, 'it rides the wagon of the one it is after'); near(copy.y - under.z, rode.w, 0.1, 'across too');
  host.hostiles.delete(thief); host.w.WagonPrototype.pinBoarders(0.016); await run(all, 60); assert.equal(guest.copies().length, 0);

  for (const t of all) { t.me.x = axle.x; t.me.y = axle.z; } assert.equal(host.w.WagonPrototype.takeSeat(BENCH).ok, true); await run(all, 20);

  // Cargo is one load. Both reach for the same cask: one gets it.
  guest.keys = null; await run(all, 240);
  near(host.db.parked.x, guest.sim().x, 9, 'the host saves where it has got to'); assert.ok(host.db.parked.x > 32);
  assert.equal(host.w.WagonPrototype.unloadCargo(), true); assert.equal(guest.w.WagonPrototype.unloadCargo(), true);
  await run(all, 90);
  assert.equal(host.held, 'wagon_cargo_1'); assert.equal(guest.held, null, 'the later one lets go');
  assert.ok(!guest.wagon().cargoData.some(Boolean) && !host.wagon().cargoData.some(Boolean)); assert.ok(!host.db.wagons[0].cargo.some(Boolean));
  const jar = guest.hold('jar'); assert.equal(guest.w.WagonPrototype.loadBurden(), true); await run(all, 120);
  assert.ok(host.db.wagons[0].cargo.some(load => load?.id === jar)); assert.ok(host.wagon().cargo.some(b => b?.id === jar), 'and it is there to see');
  assert.equal(guest.status().ops, 0);

  // The garage is the host's; a blast is felt once, whoever set it off.
  assert.equal(host.w.WagonGarage.rename('cart', 'Rattler').ok, true); await run(all, 90); assert.equal(guest.wagon().record.name, 'Rattler');
  host.w.WorldEvents.emit('blast', { scope: 'map_a', x: host.sim().x, z: host.sim().z, radius: 2, damage: 30 }); await run(all, 90);
  const health = host.db.wagons[0].health;
  assert.ok(health < 100 && health > 40, `damaged once (${health})`); assert.equal(guest.wagon().record.health, health); assert.equal(host.wagon().record.health, health);

  // The road: the driver goes, and whoever is aboard goes too and keeps their seat.
  guest.w.CoopWagons.noteCrossing('map_b'); await run(all, 5);
  assert.deepEqual(host.went, ['map_b']);
  host.go('map_b'); await run(all, 90); // The host's map loads first.
  assert.equal(host.wagon()?.area === 'map_b', false, 'the wagon has not come yet');
  guest.w.WagonPrototype.coop.lostReins(); guest.w.WagonPrototype.handleToggleMount(); guest.go('map_b'); // Stands in for the prototype's own crossing.
  guest.wagon().area = 'map_b'; guest.wagon().scene = guest.scene; guest.w.WagonPrototype.coop.takeOver(guest.wagon());
  const park = { ...guest.db.parked, areaId: 'map_b' };
  guest.w.WagonPrototype.coop.applyPark(park); guest.w.CoopWagons.notePark(park);
  await run(all, 120);
  assert.equal(host.wagon()?.area, 'map_b'); assert.equal(host.db.parked.areaId, 'map_b');
  assert.equal(host.w.WagonPrototype.coop.localSpot()?.seat, BENCH, 'back in the same seat');

  // The one who ran it walks off: the other carries on with it.
  host.w.WagonPrototype.coop.localSpot() && host.w.WagonPrototype.forceLeave();
  guest.go('map_c'); await run(all, 150);
  assert.equal(host.status().mine, true); 
  for (const t of all) t.go('map_d'); await run(all, 150);

  // An enemy wagon belongs to whoever runs the creatures; the guest sees it, its crew on it, and can climb in.
  const W = host.w.WagonPrototype, van = W.spawnDriven({ at: { x: 20, z: 20, heading: 0 }, kind: 'uumkaoii', record: { upgrades: [] }, drive: () => ({ course: 0, drive: true }) });
  const crew = [host.add('driver', 20, 20), host.add('fighter', 20, 20)];
  assert.ok(van.board(crew[0], { reins: true }) && van.board(crew[1])); await run(all, 150);
  const mirror = guest.w.WagonPrototype.drivenWagons[0];
  assert.ok(mirror, 'seen'); assert.equal(mirror.broken, false); near(mirror.sim.x, van.sim.x, van.sim.speed * 0.25, 'where it is'); assert.ok(mirror.sim.x > 21);
  const copies = guest.copies(); assert.equal(copies.length, 2);
  const internal = [...guest.w.WagonPrototype.coop.driven][0], at = internal.parts.wagon.position, spot = [...W.coop.driven][0].cart.boarders[0].spot;
  near(copies[0].x, at.x + spot.u, 0.03, 'the driver rides the wagon drawn here'); near(copies[0].avatarRef.group.position.x, copies[0].x, 0.001, 'drawn and placed alike');
  guest.me.x = at.x; guest.me.y = at.z; assert.equal(guest.w.WagonPrototype.landAboard(), true); await run(all, 30);
  assert.equal(van.playerAboard, true, 'the crew knows somebody climbed in'); assert.equal(guest.w.WagonPrototype.standing, true);

  // The host leaves: the same wagon and crew go on here, with the guest still standing in it.
  host.go('map_e'); await run(all, 60);
  assert.equal(guest.w.CoopCreatures.isFollowing(), false); assert.equal(mirror.alive, true); assert.equal(internal.mirror, false);
  assert.equal(mirror.crew.length, 2); assert.ok(mirror.isDriver(copies[0])); assert.ok(!copies[0].coopCopy); assert.equal(guest.w.WagonPrototype.standing, true);
  assert.equal(guest.w.EnemyWagons.list.length, 1); assert.equal(host.w.WagonPrototype.drivenWagons.length, 0);

  // ...and when the host comes back it takes the wagon over as well.
  host.go('map_d'); await run(all, 260);
  assert.equal(host.w.CoopCreatures.isFollowing(), false); assert.equal(host.w.WagonPrototype.drivenWagons.length, 1); assert.equal(host.w.WagonPrototype.drivenWagons[0].crew.length, 2);
  assert.equal(guest.w.WagonPrototype.drivenWagons.length, 1); assert.equal(internal.mirror, true); assert.equal(mirror.alive, true); assert.equal(guest.w.WagonPrototype.standing, true, 'the one in its bed stays there');

  // The host's game ends: the guest's world goes on, and the wagons in it are its own to run.
  host.w.CoopSession.stop(); await run([guest], 60);
  const left = [...guest.w.WagonPrototype.coop.driven]; assert.equal(left.length, 1); assert.equal(left[0].mirror, false);
  assert.equal(guest.w.CoopWagons.follows(left[0]), false); assert.equal(guest.status().owner, null);
  for (const t of all) assert.deepEqual(t.errors, [], t.name);
  // Building a big map holds the host's window still for longer than silence is forgiven, while the guest drives on. What
  // the others said meanwhile is read only once the window moves again.
  const held = new Map(); // window -> messages not read yet
  const stall = t => held.set(t, []);
  deliver = (to, act) => { const queue = held.get([...held.keys()].find(t => t.name === to)); if (queue) queue.push(act); else act(); };
  const wake = t => { const queue = held.get(t); held.delete(t); t.beat(); for (const act of queue) act(); }; // The late timer goes first.
  for (const told of [true, false]) { // With and without the guest knowing that the host is behind a loading screen.
    channels.clear();
    const empty = { wagons: [{ ...saved.wagons[0], cargo: [] }], parked: saved.parked };
    const a = makeWindow('Cyd', false, empty), b = makeWindow('Dov', true, { wagons: clone(empty.wagons), parked: null }), both = [a, b];
    a.go('farm'); await run([a], 5); a.w.CoopSession.host({}); b.w.CoopSession.start('join', {}); beat(both); beat(both); await run(both);
    assert.equal(b.w.WagonPrototype.takeSeat(REINS).ok, true); b.keys = { active: true, x: 1, y: 0 }; await run(both, 20);
    assert.equal(a.w.WagonPrototype.travel(), true);
    if (told) a.w.LoadingScreenRuntime = { coversWorld: () => true };
    await run(both, 20);
    stall(a);
    for (let i = 0; i < 14; i++) { await run([b], 62); b.beat(); }
    assert.equal(b.w.CoopSession.getStatus().phase, told ? 'connected' : 'searching');
    a.go('map_a'); a.w.LoadingScreenRuntime = null; wake(a);
    for (let i = 0; i < 5; i++) { await run(both, 60); both.forEach(t => t.beat()); }
    assert.equal(b.status().mine, true, 'the one at the reins still runs it'); assert.equal(a.status().owner, b.id(), 'and both know');
    assert.equal(b.w.WagonPrototype.coop.localSpot()?.seat, REINS);
    near(a.sim().x, b.sim().x, Math.abs(b.sim().speed) * 0.25 + 0.05, 'one wagon, in one place');
    const dov = a.remote('Dov'), bed = a.wagon().parts.wagon.position;
    assert.equal(dov.areaId, 'map_a'); near(dov.x, bed.x + host.w.VehicleDefs.wagon.seats[REINS].fwd, 0.02, 'with its driver on it');
    assert.ok(Math.hypot(a.me.x - a.sim().x, a.me.y - a.sim().z) < 60 && a.me.x > 45, `put down beside the wagon as it is now, not where it was parked (${a.me.x})`);
    b.keys = null;
  }
  console.log('coop wagons: ok');
  process.exit(0);
})().catch(error => { console.error(error); process.exit(1); });
