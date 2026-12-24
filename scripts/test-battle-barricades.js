'use strict';
// Barricade battle tactic: charges, the six-at-once cap, hit-counted melee,
// fire, blasts, collision, and enemies hacking their way through.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({ console, URL, performance });
context.window = context;
for (const file of ['vendor/three/three.global.min.js', 'js/world-collision.js', 'js/world-events.js', 'js/jury-rigged-walls.js', 'js/combat/battle-barricades.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8'), context);
}
const { THREE: T, BattleBarricades: B, WorldCollision, WorldEvents } = context;
const TILE = 64, area = 'farm';
let clock = 0, bursts = 0, blocked = () => false, gear = {}, hostiles = [];
context.SimClock = { now: () => clock * 1000 };
context.HobunjiPorchSurfaceMaterial = { materialForTag: () => new T.MeshBasicMaterial() };
context.CratePiles = { woodBurst: () => { bursts++; } };
const boxes = []; // Boxes offered to the shared melee test.
context.Combat = { meleeHit: (actor, _t, o) => { boxes.push(o.targetBox); return Math.hypot(o.targetBox.min.x + 0.5 - actor.x / TILE, o.targetBox.min.z + 0.5 - actor.y / TILE) <= o.rangePx / TILE; } };
const scene = new T.Scene(), player = { x: 10.5 * TILE, y: 10.5 * TILE, angle: 0, health: 100 };
B.init({ TILE, getPlayer: () => player, getCurrentArea: () => area, getActiveScene: () => scene, getGearInventory: () => gear, getGroundY: () => 0,
  getHostiles: () => hostiles, canPlaceBarricade: (c, r) => !blocked(c, r) && !WorldCollision.blocksBox(area, c + 0.5, r + 0.5, 0.44),
  movePlayerTo: (x, y) => { player.x = x; player.y = y; return true; } });
const tick = (dt, step = 0.1) => { for (let t = 0; t < dt - 1e-9; t += step) { clock += step; B.tick(step, area); } };
const tiles = () => B.debugSnapshot().barricades.map(b => b.col + ',' + b.row);
const swing = (extra = {}) => { clock += 0.5; return B.sweepMelee({ actor: player, rangePx: 1.6 * TILE, halfConeRad: 1, ...extra }); };
B.tick(0, area);

// Repeated presses raise a line, ending with an empty pool and the oldest replaced.
for (let i = 0; i < 5; i++) assert.equal(B.place(player), true);
assert.deepEqual([...tiles()].sort(), ['11,10', '11,11', '11,12', '11,8', '11,9']);
assert.equal(B.place(player), false, 'nothing left in reach');
assert.equal(B.chargeStatus().charges, 1);
player.angle = Math.PI;
assert.equal(B.place(player), true);
assert.equal(B.chargeStatus().charges, 0);
player.angle = Math.PI / 2;
assert.equal(B.place(player), false, 'no charge, no barricade, and nothing evicted');
assert.equal(tiles().length, 6);
tick(B.TUNING.rechargeS);
assert.equal(B.chargeStatus().charges, 1);
const oldest = tiles()[0];
assert.equal(B.place(player), true);
assert.equal(tiles().length, 6);
assert.ok(!tiles().includes(oldest) && bursts > 0, 'the oldest falls apart');
assert.equal(scene.children.filter(o => o.name === 'BattleBarricade').length, 6);

// Solid to bodies, shots and sight at the height of the tallest characters.
gear = {}; tick(0.1);
assert.equal(tiles().length, 0, 'another character starts fresh');
assert.equal(WorldCollision.blocksBox(area, 11.5, 10.5, 0.2), false);
player.x = 10.95 * TILE; player.angle = 0;
assert.equal(B.place(player), true);
assert.ok(player.x / TILE <= 10.83, 'the builder is not left standing in the planks');
assert.equal(WorldCollision.blocksBox(area, 11.5, 10.5, 0.2), true);
const shot = y => WorldCollision.segmentHit(area, new T.Vector3(9, y, 10.5), new T.Vector3(14, y, 10.5), 0.05);
assert.ok(shot(0.5) && shot(B.TUNING.height - 0.1) && !shot(B.TUNING.height + 0.2));
assert.equal(B.debugSnapshot().barricades[0].hits, 0, 'shots do no harm');

// Melee: hits are counted, not weighed; each takes a visible piece.
let planks = JSON.stringify(scene.children.at(-1).children.find(o => o.isInstancedMesh).instanceMatrix.array);
for (let i = 1; i < B.TUNING.hits; i++) {
  assert.equal(swing({ damage: 9999 }), true);
  assert.equal(B.sweepMelee({ actor: player, rangePx: 1.6 * TILE }), false, 'one swing counts once');
  assert.equal(B.debugSnapshot().barricades[0].hits, i);
  const next = JSON.stringify(scene.children.at(-1).children.find(o => o.isInstancedMesh).instanceMatrix.array);
  assert.notEqual(next, planks); planks = next;
}
assert.equal(swing({ lungeContact: true }), false, 'only the committed swing counts');
assert.equal(swing(), true);
assert.equal(tiles().length, 0);
assert.equal(WorldCollision.blocksBox(area, 11.5, 10.5, 0.2), false, 'its collision goes with it');

// Fire takes a while; a crate's puff does nothing; a blast is instant.
tick(10);
B.place(player);
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 0.5, 14), new T.Vector3(14, 0.5, 14)), false);
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 0.5, 10.5), new T.Vector3(14, 0.5, 10.5), 0.2), false, 'stopped short');
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 1, 10.5), new T.Vector3(14, 1, 10.5)), false, 'thrown over the top');
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 0.5, 10.5), new T.Vector3(14, 0.5, 10.5)), true);
tick(B.TUNING.burnS - 0.5); assert.equal(tiles().length, 1);
tick(1); assert.equal(tiles().length, 0);
B.place(player);
WorldEvents.emit('blast', { scope: area, x: 11.5, z: 10.5, y: 1, radius: 1 }); assert.equal(tiles().length, 1);
WorldEvents.emit('blast', { scope: 'town', x: 11.5, z: 10.5, y: 1, radius: 3 }); assert.equal(tiles().length, 1);
WorldEvents.emit('blast', { scope: area, x: 13, z: 10.5, y: 1, radius: 2 }); assert.equal(tiles().length, 0);

// An enemy held up behind one breaks through; one with nothing in its way leaves it be.
tick(10);
B.place(player);
const boar = { x: 12.3 * TILE, y: 10.5 * TILE, health: 50, areaId: area, state: 'chase', attackCooldownT: 0, def: {} };
const idle = { ...boar, y: 14.5 * TILE };
context.Combat.telegraph = { start: (c, o) => { c.swings = (c.swings || 0) + 1; o.onStrike(); }, isBusy: () => false };
hostiles = [boar, idle];
for (let i = 0; i < 200 && tiles().length; i++) { tick(0.1); for (const c of hostiles) c.attackCooldownT = Math.max(0, c.attackCooldownT - 0.1); }
assert.equal(tiles().length, 0);
assert.equal(boar.swings, B.TUNING.hits);
assert.equal(idle.swings, undefined);

B.place(player); B.tick(0.1, 'town');
assert.equal(tiles().length, 0, 'left behind with the area');
assert.equal(scene.children.length, 0);
console.log('battle barricades OK');
