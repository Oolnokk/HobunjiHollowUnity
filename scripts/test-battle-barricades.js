'use strict';
// Barricade battle tactic: charges, the six-at-once cap, hit-counted melee,
// fire, blasts, collision, and enemies hacking their way through.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({ console, URL, performance });
context.window = context;
for (const file of ['vendor/three/three.global.min.js', 'js/world-collision.js', 'js/world-events.js', 'js/jury-rigged-walls.js', 'js/swept-move.js', 'js/combat/knockback-collision-impact.js', 'js/combat/hook-flight-collision.js', 'js/combat/battle-barricades.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8'), context);
}
const { THREE: T, BattleBarricades: B, WorldCollision, WorldEvents } = context;
const TILE = 64, area = 'farm';
let hips = 0.6, clock = 0, bursts = 0, blocked = () => false, gear = {}, hostiles = [];
context.SimClock = { now: () => clock * 1000 };
context.HobunjiPorchSurfaceMaterial = { materialForTag: () => new T.MeshBasicMaterial() };
context.CratePiles = { woodBurst: () => { bursts++; } };
const boxes = []; // Boxes offered to the shared melee test.
context.Combat = { meleeHit: (actor, _t, o) => { boxes.push(o.targetBox); return Math.hypot(o.targetBox.min.x + 0.5 - actor.x / TILE, o.targetBox.min.z + 0.5 - actor.y / TILE) <= o.rangePx / TILE; } };
const scene = new T.Scene(), player = { x: 10.5 * TILE, y: 10.5 * TILE, angle: 0, health: 100 };
B.init({ TILE, getPlayer: () => player, getCurrentArea: () => area, getActiveScene: () => scene, getGearInventory: () => gear, getGroundY: () => 0,
  getHostiles: () => hostiles, getPlayerHipHeight: () => hips, canPlaceBarricade: (c, r) => !blocked(c, r) && !WorldCollision.blocksBox(area, c + 0.5, r + 0.5, 0.44),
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
assert.equal(B.TUNING.rechargeS, 10);
assert.equal(B.chargeStatus().rechargeSeconds, 10);
tick(9);
assert.equal(B.chargeStatus().charges, 0, 'spam leaves no charge for nearly 10 seconds');
assert.ok(Math.abs(B.chargeStatus().rechargeSeconds - 1) < 1e-7);
assert.ok(Math.abs(B.chargeStatus().rechargeProgress - 0.9) < 1e-7);
tick(1);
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

// The actual game classifier and resolver, driven by the production swept
// movement and both registered barricade panels, not mocked wall contacts.
const game = fs.readFileSync(path.join(__dirname, '../docs/game.js'), 'utf8');
const section = (start, end) => game.slice(game.indexOf('      function ' + start + '('), game.indexOf(end, game.indexOf('      function ' + start + '(')));
const resolveCollision = new Function('window', 'TILE', 'currentArea', 'player', 'knockbackFurnitureDescriptorAt', 'knockbackImpactHooks',
  section('knockbackCollisionDescriptorAt', '      const KNOCKBACK_LEDGE_HEIGHT_EPSILON')
  + section('resolveKnockbackCollision', '      // Which placed decorative-furniture keys')
  + '\nreturn resolveKnockbackCollision;')(context, TILE, area, player, () => ({ kind: 'fallback' }), () => ({}));
const describeCollision = new Function('window', 'TILE', 'currentArea', 'player', 'knockbackFurnitureDescriptorAt',
  section('knockbackCollisionDescriptorAt', '      const KNOCKBACK_LEDGE_HEIGHT_EPSILON') + '\nreturn knockbackCollisionDescriptorAt;')(
  context, TILE, area, player, () => ({ kind: 'fallback' }));
const impact = context.KnockbackCollisionImpact;
const losses = { footing: 0, bleedingHealth: 0, woundedStamina: 0 };
context.ResourceSystem = {
  spendFooting: (_actor, amount) => { losses.footing += amount; return amount; },
  addAffliction: (_actor, key, amount) => { losses[key] += amount; return amount; }
};
context.ActorRegistry = { isPlayer: a => a === player || a.remotePlayer === true };
context.SweptMove.init({ stepPx: TILE / 4 });
function shove(actor, from, to, front = true) {
  actor.x = from * TILE; actor.y = 10.5 * TILE;
  const vx = (to - from) * TILE, r = .18 * TILE;
  impact.begin(actor, Math.abs(vx), 1, true);
  const swept = context.SweptMove.sweptMove(actor.x, actor.y, to * TILE, actor.y,
    (x, y) => !WorldCollision.blocksBox(area, x / TILE, y / TILE, r / TILE), true);
  assert.ok(swept.blockedX, 'swept body meets the ' + (front ? 'face' : 'ramp'));
  actor.x = swept.x; actor.y = swept.y;
  const result = resolveCollision(actor, swept, r, vx, 0);
  assert.equal(result.kind, 'wood');
  assert.equal(result.label, 'Barricade');
  assert.ok(result.effects.footing > 0 && result.effects.bleedingHealth > 0 && result.effects.woundedStamina > 0);
  assert.equal(resolveCollision(actor, swept, r, vx, 0), null, 'duplicate resolution cannot damage the wall again');
  return result;
}
gear = {}; tick(.1); player.x = 10.5 * TILE; player.angle = 0;
assert.equal(B.place(player), true);
assert.equal(B.TUNING.hits, 5);
const npc = { health: 100, areaId: area };
const beforeImpact = bursts;
assert.equal(WorldCollision.impactDescriptorAt(area, 11.95, 10.5, .18, 3), null, 'a body above the wall does not hit it');
assert.equal(WorldCollision.impactDescriptorAt('town', 11.95, 10.5, .18), null, 'another area cannot hit the wall');
assert.equal(WorldCollision.impactDescriptorAt(area, 11.95, 10.5, .18).kind, 'wood');
assert.equal(B.debugSnapshot().barricades[0].hits, 0, 'collision queries are read-only');
const descriptor = WorldCollision.impactDescriptorAt(area, 11.95, 10.5, .18);
impact.begin(npc, 0, 1);
impact.resolve(npc, descriptor, TILE);
assert.equal(B.debugSnapshot().barricades[0].hits, 0, 'no lost movement is not a knockback impact');
impact.resolveStrength(npc, descriptor, 2, TILE, {}, { mode: 'explicit' });
assert.equal(B.debugSnapshot().barricades[0].hits, 0, 'other effect callers cannot spend the shove receipt');
shove(npc, 13, 10, true);
assert.equal(B.debugSnapshot().barricades[0].hits, 1);
assert.equal(B.debugSnapshot().lastEvent.source, 'knockback');
assert.equal(bursts, beforeImpact + 1, 'wood splinters on a body impact');
shove({ health: 100, areaId: area, remotePlayer: true }, 13, 10);
assert.equal(B.debugSnapshot().barricades[0].hits, 1, 'a co-op player does not consume NPC impact durability');
shove(npc, 10, 13, false);
assert.equal(B.debugSnapshot().barricades[0].hits, 2);
for (let i = 3; i < B.TUNING.hits; i++) {
  shove(npc, 13, 10);
  assert.equal(B.debugSnapshot().barricades[0].hits, i);
}
shove({ health: 100, areaId: area }, 13, 10);
assert.equal(tiles().length, 0, 'five distinct impacts break the wall');
assert.equal(B.debugSnapshot().lastEvent.reason, 'knockback');
assert.equal(B.debugSnapshot().lastEvent.hits, 5);
assert.equal(WorldCollision.blocksBox(area, 11.5, 10.5, 0.2), false);
assert.ok(losses.footing > 0 && losses.bleedingHealth > 0 && losses.woundedStamina > 0);
// Count ordinary attacks and collisions against one shared hit budget.
assert.equal(B.place(player), true);
assert.equal(swing(), true);
shove(npc, 13, 10);
assert.equal(B.debugSnapshot().barricades[0].hits, 2);
for (let i = 3; i < B.TUNING.hits; i++) {
  assert.equal(swing(), true);
  assert.equal(B.debugSnapshot().barricades[0].hits, i);
}
assert.equal(swing(), true);
assert.equal(tiles().length, 0);
// Hook uses the first exact volume hit, even on the boundary of the boards.
assert.equal(B.place(player), true);
const hook = context.HookFlightCollision.create({ THREE: T, TILE, player,
  volumeHit: (start, end, radius) => WorldCollision.segmentHit(area, start, end, radius),
  getGrid: () => [], getMinCol: () => 0, getCols: () => 20,
  canOccupy: (x, z, radius, y) => !WorldCollision.blocksBox(area, x / TILE, z / TILE, radius / TILE, y, 'projectile'),
  describeBlock: () => ({ kind: 'fallback' }) });
const flight = { target: npc, area, stats: { radius: .18 }, dirX: -1, dirY: 0 };
const throwAt = y => hook.sweep(flight, { x: 13, y, z: 10.5 }, { x: 10, y, z: 10.5 }, [], []);
assert.equal(throwAt(B.TUNING.height + .5), null, 'a throw clearing the wall does not damage it');
const hookHit = throwAt(.8);
assert.equal(hookHit.descriptor.label, 'Barricade');
assert.equal(B.debugSnapshot().barricades[0].hits, 0, 'sweeping does not consume durability');
impact.resolveStrength(npc, hookHit.descriptor, 1, TILE, {}, { mode: 'hook-throw' });
assert.equal(B.debugSnapshot().barricades[0].hits, 1);
const windHit = describeCollision(11.95 * TILE, 10.5 * TILE, .18 * TILE, -1, 0, npc);
assert.equal(windHit.label, 'Barricade');
impact.resolveStrength(npc, windHit, 1, TILE, {}, { mode: 'windblown-prone', clearState: false });
assert.equal(B.debugSnapshot().barricades[0].hits, 2);
player._freeJump = { phase: 'supported', feetY: B.TUNING.height + .5 };
assert.equal(describeCollision(11.95 * TILE, 10.5 * TILE, .18 * TILE, -1, 0, player).kind, 'fallback', 'cover underneath a raised player is not the impact');
delete player._freeJump;
for (let i = 0; i < 3; i++) assert.equal(swing(), true);
assert.equal(tiles().length, 0, 'Hook, Windblown and weapon hits share the five-hit budget');
// The same hit budget applies to bandit cave walls, without consuming charges.
let caveDestroyed = 0;
const beforeFixed = B.chargeStatus().charges;
assert.ok(B.raiseFixed({ area, col: 11, row: 10, dx: 1, dz: 0, onDestroyed: reason => { assert.equal(reason, 'knockback'); caveDestroyed++; } }));
for (let i = 0; i < B.TUNING.hits; i++) shove(npc, 13, 10);
assert.equal(caveDestroyed, 1);
assert.equal(B.chargeStatus().charges, beforeFixed);
gear = {}; tick(.1); // Restore a full pool for the remaining fixtures.
player.x = 10.5 * TILE;

// Fire takes a while; a crate's puff does nothing; a blast is instant.
tick(10);
B.place(player);
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 0.5, 14), new T.Vector3(14, 0.5, 14)), false);
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 0.5, 10.5), new T.Vector3(14, 0.5, 10.5), 0.2), false, 'stopped short');
assert.equal(B.igniteTorchSegment(area, new T.Vector3(9, 2, 10.5), new T.Vector3(14, 2, 10.5)), false, 'thrown over the top');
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

// The back is a ramp for the player alone: each body climbs until its hips clear the top.
hostiles = []; gear = {}; tick(0.1); player.x = 10.5 * TILE; player.y = 10.5 * TILE; player.angle = 0;
assert.equal(B.place(player), true); assert.equal(B.place(player), true);
const climb = () => { let x = 10.8; while (!B.blocksClimb(area, x + 0.01, 10.5) && x < 12) { x += 0.01; player.x = x * TILE; } return x; };
for (hips of [0.35, 0.6, 0.8]) {
  player.x = 10.8 * TILE;
  const x = climb(), feet = B.footingAt(area, x, 10.5);
  assert.ok(Math.abs(feet + hips - B.TUNING.height - B.TUNING.hipsAboveTop) < 0.03, 'hips ' + hips);
  assert.ok(x < 11.93, 'behind the planks');
  assert.equal(WorldCollision.playerBlocksBox(area, x, 10.5, 0.16, feet), false, 'the face does not stop a climber');
  assert.equal(WorldCollision.declaredBodyBlocks(area, x, 10.5, 0.16, feet, 1.25, 'player'), false);
  assert.equal(WorldCollision.declaredBodyBlocks(area, x, 10.5, 0.16, 0, 1.25, 'player'), true, 'not jumped into from below');
  assert.equal(WorldCollision.blocksBox(area, x, 10.5, 0.16), true, 'nobody else climbs');
  assert.equal(B.blocksClimb(area, x - 0.05, 10.5), false);
  assert.equal(swing(), false, 'swings go over the top');
  // Up there, a knockback or lunge can carry the player across (js/wall-tumble.js); from the ground it cannot.
  assert.equal(B.perchAt(area, x, 10.5).dirX, 1, 'over the face, away from the climber');
  assert.equal(B.perchAt(area, 11.05, 10.5), null);
  // Shots from up there fly past the wall stood on: its face, its top and its planks.
  const pass = B.shotPass(player);
  assert.equal(pass.size, 2);
  const down = [new T.Vector3(x, B.TUNING.height + 0.05, 10.5), new T.Vector3(14, 0.4, 10.5)];
  assert.ok(WorldCollision.segmentHit(area, ...down, 0.05), 'the face is in the way of a falling shot');
  assert.equal(WorldCollision.ignoring(pass, () => WorldCollision.segmentHit(area, ...down, 0.05)), null);
  assert.equal(WorldCollision.ignoring(pass, () => WorldCollision.blocksBox(area, 11.93, 10.5, 0.05, 0.8, 'projectile')), false);
  assert.equal(WorldCollision.ignoring(pass, () => WorldCollision.sampleSupport(11.93, 10.5, { area })), null);
  assert.equal(B.aimIgnoreRoots(player).length, 2);
  assert.ok(WorldCollision.segmentHit(area, ...down, 0.05), 'only for that pass');
  assert.equal(B.igniteTorchSegment(area, ...down, 1, 0.05, pass), false, 'a thrown torch goes over too');
  assert.equal(B.shotPass({ ...player }), null, 'nobody else');
}
player.x = 10.5 * TILE;
assert.equal(B.shotPass(player), null, 'not from the ground');
assert.equal(WorldCollision.playerBlocksBox(area, 11.9, 10.5, 0.16, 0), true, 'the face is solid from the ground');
assert.equal(WorldCollision.playerBlocksBox(area, 12.1, 10.5, 0.16, 0), true, 'and from the front');
assert.ok(Math.abs(B.footingAt(area, 11.93, 10.5) - (B.TUNING.height - B.TUNING.ridge)) < 1e-6, 'the back panel meets the face just under its top');
const body = (x, y) => ({ body: { x, y, z: 10.5 } });
context.RangedWeapons = { actorHitbox: a => ({ center: a.body }) };
assert.equal(B.stopsSwing(body(12.4, 0.8), body(11.2, 0.8)), true, 'ducked behind the face');
assert.equal(B.stopsSwing(body(12.4, 0.8), body(11.5, 2)), false, 'up on it, in reach both ways');
assert.equal(B.stopsSwing(body(11.6, 2.2), body(12.4, 0.8)), false);
assert.equal(B.stopsSwing(body(10.4, 0.8), body(11.2, 0.8)), false, 'no cover from behind');
player.angle = 0.2; assert.equal(B.place(player), true, 'the row is widened from up on it');
assert.deepEqual([...tiles()].sort(), ['11,10', '11,11', '11,9']);
player.x = 11.5 * TILE; player.y = 8.8 * TILE;
assert.equal(B.blocksClimb(area, 11.5, 9.05), true, 'not onto its side');
player.x = 10.5 * TILE; player.y = 10.5 * TILE;

B.place(player); B.tick(0.1, 'town');
assert.equal(tiles().length, 0, 'left behind with the area');
assert.equal(scene.children.length, 0);
console.log('battle barricades OK');
