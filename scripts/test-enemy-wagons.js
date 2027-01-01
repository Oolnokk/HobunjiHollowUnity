'use strict';
// Enemy wagons: the player can climb into a wagon somebody else drives and fight in its bed, and its crew drives,
// stays aboard, hops off or leaps across as the fight calls for.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

function setup() {
  const context = vm.createContext({ console, performance: { now: () => clock }, structuredClone, setTimeout, clearTimeout });
  let clock = 1000;
  context.window = context;
  vm.runInContext(read('docs/vendor/three/three.global.min.js'), context);
  const THREE = context.THREE;
  context.ProceduralFurniture = { buildPartMesh(part) {
    const t = part.transform, mesh = new THREE.Mesh(new THREE.BoxGeometry(t.sx, t.sy, t.sz), new THREE.MeshBasicMaterial());
    mesh.position.set(t.x || 0, t.y || 0, t.z || 0);
    return mesh;
  } };
  context.WagonAudio = { create: () => ({ stop() {}, update() {}, debugSnapshot: () => null }) };
  context.document = { getElementById: () => null };
  context.fetch = () => new Promise(() => {});
  vm.runInContext(read('docs/js/area-footprint-blockers.js'), context);
  vm.runInContext(read('docs/js/world-events.js'), context);
  for (const f of ['vehicle-defs', 'wagon-sim', 'wagon-deck', 'wagon-body', 'wagon-combat', 'wagon-upgrades', 'wagon-prototype', 'enemy-wagons']) vm.runInContext(read(`docs/js/vehicles/${f}.js`), context);
  const W = context.WagonPrototype, E = context.EnemyWagons;
  let area = 'farm', scene = new THREE.Scene(), walk = null, serial = 0, aim = null;
  const player = { x: 5, y: 5, vx: 0, vy: 0, health: 10 }, hostiles = new Set(), gone = [];
  const grid = Array.from({ length: 80 }, () => Array.from({ length: 80 }, () => ({ type: 'grass' })));
  context.WorldActionInputClaims = { setClaims() {}, clearClaims() {} };
  context.BanditCombat = {
    loadGangConfig: async () => ({}), discardEntity() {},
    makeEntity: async (cfg, rank, tier, x, y, { zoneId, extra }) => ({ id: ++serial, rank, isBandit: true, health: 10, x, y, vx: 0, vy: 0, facing: 0, areaId: zoneId, def: { chaseSpeed: 4 }, ...extra }),
  };
  W.init({
    TILE: 1, player, aimPoint: () => aim, surfaceY: () => 0, getCurrentArea: () => area, getActiveScene: () => scene, getActiveGrid: () => grid, worldId: () => 'w',
    isOutdoorArea: () => true, isRoadTile: () => false, isDeepTile: () => false, tileSpeedAt: () => 1, creatureLabel: k => k,
    canOccupyAt: (x, z, r) => !context.AreaFootprintBlockers.blocksBox(area, x, z, r),
    makeGenotype: () => ({}), makeCreatureEntity: (kind, x, y) => ({ creatureKey: kind, x, y, halfHeight: 0.5, groundLift: 0.5 }),
    despawnCreature() {}, updateCreatureAnimFrame() {}, updateCreatureMesh() {}, loadParked: () => null, saveParked() {}, canSummon: () => true,
    showToast() {}, closeMenu() {}, hipHeight: () => 0.5, input: { x: 0, y: 0 }, getKeyboardVector: () => ({ active: false, x: 0, y: 0 }),
    isShoulderSurfMode: () => false, cameraFacingAngleRad: () => 0, faceCameraAlong() {}, snapCamera() {}, walkIntent: () => walk, roadExits: () => [],
  });
  W.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
  E.init({ player, TILE: 1, hostileObjects: hostiles, getCurrentArea: () => area, despawnCreature: c => gone.push(c), closeMenu() {}, showToast() {} });
  const axle = sim => { const L = sim.def.hitchToAxle; return { x: sim.x - Math.cos(sim.wagonHeading) * L, z: sim.z - Math.sin(sim.wagonHeading) * L }; };
  const api = {
    context, W, E, player, hostiles, gone, axle, last: false,
    run(seconds, each) { for (let i = 0; i < seconds * 60; i++) { clock += 1000 / 60; api.last = W.update(1 / 60); each?.(); W.tickDriven(1 / 60); W.pinBoarders(1 / 60); } },
    jumpInto(sim) { const a = axle(sim); player.x = a.x; player.y = a.z; return W.landAboard(); },
    walk(v) { walk = v; }, aimAt(x, z) { aim = { x, z }; }, go(a) { area = a; scene = new THREE.Scene(); },
    crew: () => [...hostiles], rouse() { for (const c of hostiles) c.state = 'chase'; },
    async bandits(at = { x: 40, z: 40, heading: 0 }) { const w = await E.spawn({ tier: 1, at }); assert.ok(w, 'spawned'); return w; },
  };
  return api;
}
const cruise = () => ({ course: 0, drive: true });

test('the player rides, walks and gets down from a wagon somebody else drives', () => {
  const g = setup();
  g.W.spawn({ x: 20, z: 60, heading: 0 }); // Their own stands elsewhere.
  const w = g.W.spawnDriven({ at: { x: 20, z: 20, heading: 0 }, drive: cruise });
  assert.equal(g.jumpInto(w.sim), true);
  assert.equal(w.playerAboard, true); assert.equal(g.W.standing, true); assert.equal(g.W.driving, false);
  g.run(1.5);
  assert.equal(g.last, true, 'the wagon has the player\'s movement');
  const a = g.axle(w.sim);
  assert.ok(w.sim.x > 22 && Math.hypot(g.player.x - a.x, g.player.y - a.z) < 1, 'carried along');
  assert.equal(g.W.debugSnapshot().sim.x, 20, 'their own wagon stayed put');
  const before = g.W.debugSnapshot().deck.u;
  g.walk({ x: -1, y: 0, strength: 1 }); g.run(0.3); g.walk(null);
  assert.ok(g.W.debugSnapshot().deck.u < before - 0.2, 'walks the bed');
  assert.ok(g.W.cameraTarget && Math.abs(g.W.cameraTarget.x - g.player.x) < 0.5, 'the camera follows there');
  const list = []; g.W.addCameraObstacles('farm', list); assert.ok(list.length > 0, 'its boards hold the camera');
  assert.equal(g.W.spawn({ x: 50, z: 50, heading: 0 }), false, 'no calling wagons from up there');
  assert.equal(g.W.handleToggleMount(), true);
  assert.equal(g.W.aboard, false); g.run(0.1); assert.equal(g.last, false);
});

test('from a mount, the player can leap into a wagon that is not theirs', () => {
  const g = setup(), w = g.W.spawnDriven({ at: { x: 20, z: 20, heading: 0 }, drive: cruise });
  g.run(0.5);
  const a = g.axle(w.sim); g.player.x = a.x; g.player.y = a.z + 2;
  let state = 'mounted';
  g.context.Mounts = { get rideState() { return state; }, forceDismount() { state = 'none'; return true; } };
  g.context.PlayerJump = { config: { gravity: 12 }, release() { g.player._freeJump = null; }, beginFlight(f) { g.player._freeJump = { phase: 'air', feetY: f.y, vy: f.vy, vx: f.vx, vz: f.vz }; return true; } };
  assert.equal(g.W.canLeapFromMount(), true);
  const offer = g.W.seatInteraction(); // Looking at it from the saddle (the harness aims nowhere, so aim at the bed).
  assert.equal(offer, null, 'no prompt without looking at the wagon');
  g.aimAt(a.x, a.z);
  const prompt = g.W.seatInteraction();
  assert.equal(prompt.getButtons()[0].label, 'Climb onto wagon');
  assert.equal(prompt.onAction('obj_interact').ok, true);
  g.run(1, () => { const f = g.player._freeJump; if (!f) return; f.vy -= 12 / 60; f.feetY += f.vy / 60; g.player.x += f.vx / 60; g.player.y += f.vz / 60; });
  assert.equal(w.playerAboard, true); assert.equal(g.W.canLeapFromMount(), false);
});

test('a wagon that vanishes under the player leaves them on their feet', () => {
  for (const how of ['release', 'left']) {
    const g = setup(), w = g.W.spawnDriven({ at: { x: 20, z: 20, heading: 0 }, drive: cruise });
    g.jumpInto(w.sim); g.run(0.2);
    if (how === 'release') w.release(); else g.go('town');
    g.run(0.1);
    assert.equal(g.W.aboard, false, how); assert.equal(g.last, false, how);
  }
});

test('the crew waits, then hunts, then gets down to fight on foot', async () => {
  const g = setup(), w = await g.bandits();
  assert.equal(w.crew.length, 3); assert.equal(g.hostiles.size, 3);
  const driver = w.crew.find(c => w.isDriver(c)); assert.equal(driver.rank, 'lieutenant');
  g.player.x = 60; g.player.y = 42;
  g.run(1); assert.ok(Math.abs(w.sim.x - 40) < 0.1, 'nobody has noticed the player');
  g.rouse(); g.run(2);
  assert.ok(w.sim.x > 42, 'on the hunt'); assert.equal(w.crew.length, 3, 'nobody jumps from a moving wagon');
  const a = g.axle(w.sim); for (const c of w.crew) assert.ok(Math.hypot(c.x - a.x, c.y - a.z) < 1.3, 'the crew rides in the bed');
  g.run(10);
  assert.ok(Math.hypot(w.sim.x - 60, w.sim.z - 42) < 3.2, 'pulled up');
  assert.deepEqual([...w.crew], [driver], 'the fighters got down, the driver kept the reins');
});

test('climbing in turns the crew on the player; the last one lets go of the reins', async () => {
  const g = setup(), w = await g.bandits();
  g.rouse(); g.jumpInto(w.sim); g.run(1.5);
  assert.equal(w.playerAboard, true); assert.equal(w.crew.length, 3, 'nobody abandons a fight in the bed');
  assert.ok(w.sim.x > 41, 'and it keeps rolling');
  for (const c of w.crew) if (!w.isDriver(c)) c.health = 0;
  g.run(3);
  assert.equal(w.crew.filter(c => c.health > 0).some(c => w.isDriver(c)), false);
  assert.ok(Math.abs(w.sim.speed) < 0.1, 'no hand on the reins');
});

test('throwing the driver off or shattering the wheels stops it', async () => {
  const g = setup(), w = await g.bandits();
  g.player.x = 70; g.player.y = 40; g.rouse(); g.run(1.5); assert.ok(w.sim.speed > 1);
  const driver = w.crew.find(c => w.isDriver(c)); driver.prone = true;
  g.run(3);
  assert.equal(w.crew.includes(driver), false); assert.ok(driver._knockbackLedgeFall, 'over the side');
  assert.ok(Math.abs(w.sim.speed) < 0.1); assert.equal(w.crew.length, 0, 'the rest got down');

  const h = setup(), v = await h.bandits();
  h.player.x = 70; h.player.y = 40; h.rouse(); h.run(1.5);
  for (let i = 0; i < 12; i++) h.context.WorldEvents.emit('blast', { scope: 'farm', x: v.sim.x, z: v.sim.z, radius: 2, damage: 40 });
  assert.equal(v.broken, true); h.run(3);
  assert.ok(Math.abs(v.sim.speed) < 0.1); assert.equal(v.crew.length, 0);
});

test('alongside the player\'s wagon the fighters leap across', async () => {
  const g = setup();
  g.W.spawn({ x: 44, z: 43.5, heading: 0 });
  assert.equal(g.W.takeSeat(g.context.VehicleDefs.wagon.seats.findIndex(s => s.drives)).ok, true);
  const w = await g.bandits({ x: 36, z: 40, heading: 0 });
  g.rouse();
  g.run(8, () => { for (const c of g.hostiles) if (g.W.ownsEnemy(c)) g.W.advanceOwnedEnemy(c, 1 / 60); });
  assert.ok(g.W.boarders.length >= 1, 'boarded the player\'s wagon');
  assert.equal(w.crew.length + g.W.boarders.length, 3, 'each is in exactly one wagon');
  assert.equal(g.W.driving, true);
});

test('leaving the map takes the whole crew with it', async () => {
  const g = setup(); await g.bandits();
  g.go('town'); g.run(0.1);
  assert.equal(g.hostiles.size, 0); assert.equal(g.gone.length, 3); assert.equal(g.E.list.length, 0);
});

test('wagon encounters need a prosperous town, come one at a time and arrive hunting', async () => {
  const g = setup(), share = g.E.encounterShare;
  for (const v of [undefined, NaN, 0, 7, 7.9]) assert.equal(share(v), 0);
  assert.equal(share(8), 0.25); assert.ok(share(10) > share(8) && share(12) > share(10)); assert.equal(share(12), 0.5); assert.equal(share(40), 0.5);
  g.player.x = 40; g.player.y = 40;
  const tiers = [], make = g.context.BanditCombat.makeEntity;
  g.context.BanditCombat.makeEntity = (cfg, rank, tier, ...rest) => { tiers.push(tier); return make(cfg, rank, tier, ...rest); };
  const first = await g.E.startEncounter(0);
  assert.equal(first.members.length, 3); assert.deepEqual(tiers, [3, 3, 3], 'never an easy one');
  assert.ok(first.members.every(c => c.ruinWaveAwareness), 'they know where you are');
  const away = Math.hypot(first.wagon.sim.x - 40, first.wagon.sim.z - 40); assert.ok(away > 6 && away < 14, `at a distance (${away})`);
  assert.equal(await g.E.startEncounter(5), null, 'one at a time');
  tiers.length = 0; for (const c of first.members) c.health = 0;
  assert.equal(await g.E.startEncounter(6), null, 'the beaten one is still in sight');
  first.wagon.sim.x += 60; g.context.BarrelRaiders = { raid: {} };
  assert.equal(await g.E.startEncounter(6), null, 'not on top of a barrel raid');
  g.context.BarrelRaiders = null;
  await g.E.startEncounter(6); assert.deepEqual(tiers, [6, 6, 6]); assert.equal(g.E.list.length, 1, 'the beaten one is gone');
});

test('no crew is built when there is no room for the wagon', async () => {
  const g = setup(); let built = 0;
  g.context.BanditCombat.makeEntity = async () => { built++; return null; };
  g.context.WagonPrototype.roomNear([9]); g.context.AreaFootprintBlockers.register('full', { area: 'farm', blocksBox: () => true });
  assert.equal(await g.E.startEncounter(4), null); assert.equal(built, 0);
});

test('blows cross the side of a wagon only from the top of the peek', async () => {
  const g = setup(), w = await g.bandits(), W = g.W;
  const [rider] = w.crew, mid = (x, z, y = 0.4) => ({ x, y, z });
  const local = (u, v) => { const h = w.sim.wagonHeading, at = w.sim; const o = g.axle(at); return { x: o.x + u * Math.cos(h) - v * Math.sin(h), z: o.z + u * Math.sin(h) + v * Math.cos(h) }; };
  const beside = local(0, 1.1), other = local(0, -1.1), behind = local(-2, 0), foe = { x: beside.x, y: beside.z, health: 10 }, far = { x: other.x, y: other.z, health: 10 };
  const inBed = () => mid(g.player.x, g.player.y, 1), at = (p, y) => mid(p.x, p.z, y);
  // From the road, neither side reaches the other; from an animal or a jump they do.
  assert.equal(W.stopsSwing(g.player, rider, at(beside), at(beside, 1)), true);
  assert.equal(W.stopsSwing(rider, g.player, at(beside, 1), at(beside)), true);
  assert.equal(W.stopsSwing(g.player, rider, at(beside, 1.6), at(beside, 1)), false);
  assert.equal(W.stopsSwing(foe, g.player, at(beside), at(other)), false, 'nobody in the wagon');
  g.jumpInto(w.sim); g.run(0.1);
  assert.equal(W.stopsSwing(g.player, rider, inBed(), inBed()), false, 'inside it they fight freely');
  assert.equal(W.stopsSwing(g.player, foe, inBed(), at(beside)), true, 'mid-bed');
  assert.equal(W.stopsSwing(foe, g.player, at(beside), inBed()), true);
  g.walk({ x: 0, y: 1, strength: 1 }); g.run(1.2);
  const deck = W.debugSnapshot().deck; assert.ok(Math.abs(deck.w) > 0.41, `up against a side (${deck.w})`);
  const [near, across, nearFoe, acrossFoe] = deck.w > 0 ? [local(0, 1.1), local(0, -1.1), foe, far] : [local(0, -1.1), local(0, 1.1), far, foe];
  assert.equal(W.stopsSwing(g.player, nearFoe, inBed(), at(near)), false, 'over the side they lean on');
  assert.equal(W.stopsSwing(nearFoe, g.player, at(near), inBed()), false, 'and it is mutual');
  assert.equal(W.stopsSwing(g.player, acrossFoe, inBed(), at(across)), true, 'not over the other');
  assert.equal(W.stopsSwing(g.player, foe, inBed(), at(behind)), true, 'nor off the end');
});

test('fighters climb the side facing their quarry to reach over it; the driver does not', async () => {
  const g = setup(), w = await g.bandits(), W = g.W, [driver, ...fighters] = w.crew;
  const c = fighters[0], h = w.sim.wagonHeading, axle = g.axle(w.sim), T = g.context.THREE;
  const local = v => ({ x: axle.x - v * Math.sin(h), z: axle.z + v * Math.cos(h) });
  const settle = (s = 1) => { for (let i = 0; i < s * 60; i++) { for (const m of w.crew) { m.state = 'chase'; } W.pinBoarders(1 / 60); } };
  const put = v => { const p = local(v); g.player.x = p.x; g.player.y = p.z; return { x: p.x, y: 0.4, z: p.z }; };
  const at = (m, y = 1) => ({ x: m.x, y, z: m.y });
  for (const side of [1, -1]) {
    const road = put(1.6 * side), floor = driver.shaftSupportY;
    settle();
    assert.equal(W.peeking(c), true, `up on side ${side}`);
    assert.ok(c.shaftSupportY > driver.shaftSupportY + 0.15, 'raised');
    assert.equal(W.stopsSwing(c, g.player, at(c), road), false, 'strikes down over it');
    assert.equal(W.stopsSwing(g.player, c, road, at(c)), false, 'and can be struck there');
    assert.equal(W.peeking(driver), false); assert.equal(W.stopsSwing(g.player, driver, road, at(driver)), true, 'the driver stays behind the boards');
  }
  put(7); settle(); assert.equal(W.peeking(c), false, 'too far off for a blade');
  c.def.rangedWeaponKey = 'crossbow'; settle(); assert.equal(W.peeking(c), true, 'not for a shot');
  const ahead = { x: axle.x + 7 * Math.cos(h), z: axle.z + 7 * Math.sin(h) }; g.player.x = ahead.x; g.player.y = ahead.z;
  settle(); assert.equal(W.peeking(c), true, 'nor off the end');
  g.jumpInto(w.sim); settle(); assert.equal(W.peeking(c), false, 'down again once the quarry is in the bed');
  assert.ok(Math.abs(c.shaftSupportY - driver.shaftSupportY) < 0.01);
});
