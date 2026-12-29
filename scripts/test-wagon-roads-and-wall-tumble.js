// Wagons reaching a road's end, and knockback/lunges going over a wall being looked over.
const assert = require('node:assert/strict');
const path = require('node:path');

globalThis.window = globalThis;
require(path.join(__dirname, '../docs/js/vehicles/wagon-road-crossing.js'));
require(path.join(__dirname, '../docs/js/wall-tumble.js'));
const R = window.WagonRoadCrossing, W = window.WallTumble;

// A road running north to the map edge at column 10, with the travel spot at its end.
const onRoad = (x, z) => Math.floor(x) === 10 && z >= 0 && z < 30;
const exits = [{ col: 10, row: 1 }];
const north = -Math.PI / 2;
const at = z => ({ animal: { x: 10.5, z }, hinge: { x: 10.5, z: z + 1.3 }, heading: north, moving: true });
assert.equal(R.reached(at(12), exits, onRoad), null, 'still on the way');
assert.equal(R.reached(at(3.5), exits, onRoad), exits[0], 'arrives at the road end');
assert.equal(R.reached({ ...at(3.5), moving: false }, exits, onRoad), null, 'a standing wagon stays');
assert.equal(R.reached({ ...at(3.5), heading: -north }, exits, onRoad), null, 'driving away from it stays');
assert.equal(R.reached(at(3.5), exits, () => false), null, 'open ground is not a road');

// Arriving: head away from the spot that leads back, on the road, clear of it.
const inward = R.inward({ x: 10.5, z: 2.5 }, exits, 20, 30);
assert.ok(Math.abs(inward - Math.PI / 2) < 1e-6);
const pose = R.arrivalPose({ x: 10.5, z: 2.5 }, inward, { fits: (x, z) => z >= 3.5, onRoad, lead: 1.05 });
assert.ok(pose && pose.z >= 3.5 && onRoad(pose.x, pose.z) && Math.abs(pose.heading - Math.PI / 2) < 1e-6);

// Tumbling: only a knockback or lunge that heads into the wall launches a flight.
const TILE = 55, flights = [];
const player = { x: 5 * TILE, y: 5 * TILE, health: 10, physicalFeetY: 0.5 };
window.BattleBarricades = { perchAt: () => ({ dirX: 1, dirZ: 0, topY: 0.95, landY: 0, across: 0.8, clear: 0.6 }) };
window.PlayerJump = { config: { gravity: 11.8 }, beginFlight: flight => (flights.push(flight), flight) };
W.init({ player, TILE, getCurrentArea: () => 'farm' });
assert.equal(W.tick(), false, 'standing still never goes over');
Object.assign(player, { knockbackT: 0.2, knockbackVX: -100, knockbackVY: 0 });
assert.equal(W.tick(), false, 'shoved back down the ramp');
player.knockbackVX = 100;
assert.equal(W.tick(), true, 'shoved into the wall');
assert.ok(flights[0].y > 0.95 && flights[0].vx > 0);
assert.equal(player.knockbackT, 0);
Object.assign(player, { lunging: true, lungeDirX: 0, lungeDirY: 1, lungeDistancePx: 60, lungeT: 0.2, lungeDur: 0.2 });
assert.equal(W.tick(), false, 'lunging along the wall');
Object.assign(player, { lungeDirX: 1, lungeDirY: 0 });
assert.equal(W.tick(), true, 'lunging into the wall');
assert.equal(player.lunging, false);
Object.assign(player, { dodging: true });
assert.equal(W.tick(), false, 'a dodge roll does not go over');
console.log('wagon road crossing and wall tumble: ok');
