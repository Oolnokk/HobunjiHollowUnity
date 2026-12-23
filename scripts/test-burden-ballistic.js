#!/usr/bin/env node
'use strict';
// Runs the real shattercasks.js against the real Targetables / WorldEvents modules in a lean sandbox:
// burdens appear as targetables with live capabilities, and every blast emits a 'blast' event.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, 'docs', f), 'utf8');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(v) { return this.set(v.x, v.y, v.z); }
  lerpVectors(a,b,t) { return this.set(a.x+(b.x-a.x)*t,a.y+(b.y-a.y)*t,a.z+(b.z-a.z)*t); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  add(v) { this.x += v.x; this.y += v.y; this.z += v.z; return this; }
  addScaledVector(v, k) { this.x += v.x * k; this.y += v.y * k; this.z += v.z * k; return this; }
  setScalar(k) { return this.set(k, k, k); }
  multiply(v) { return this.set(this.x * v.x, this.y * v.y, this.z * v.z); }
  multiplyScalar(k) { this.x *= k; this.y *= k; this.z *= k; return this; }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  length() { return Math.sqrt(this.lengthSq()); }
  normalize() { return this.multiplyScalar(1 / (this.length() || 1)); }
  crossVectors(a, b) { return this.set(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x); }
  distanceTo(v) { return Math.hypot(this.x - v.x, this.y - v.y, this.z - v.z); }
}
class Quaternion { setFromUnitVectors() { return this; } setFromEuler() { return this; } multiply() { return this; } copy() { return this; } identity() { return this; } clone() { return new Quaternion(); } }
class Node {
  constructor() { this.quaternion = new Quaternion(); this.children = []; this.position = new Vector3(); this.scale = new Vector3(1, 1, 1); this.rotation = new Vector3(); this.userData = {}; this.parent = null; this.isObject3D = true; }
  add(o) { this.children.push(o); o.parent = this; }
  remove(o) { this.children = this.children.filter(c => c !== o); o.parent = null; }
  traverse(cb) { cb(this); for (const c of this.children) c.traverse(cb); }
  updateWorldMatrix() {}
  updateMatrix() {this.matrix={};} // Witch-bomb particle instances use the real Three.js updateMatrix contract.
  setMatrixAt() {}
  getWorldPosition(target) { return target.copy(this.position); }
  getWorldQuaternion(target) { return target; }
  getWorldScale(target) { return target.set(1, 1, 1); }
}
class Mesh extends Node { constructor(g, m) { super(); this.geometry = g; this.material = m; this.isMesh = true; } }
class InstancedMesh extends Mesh {constructor(geometry,material,count){super(geometry,material);this.count=count;this.instanceMatrix={needsUpdate:false};}} // Explosion now uses the real instanced particle path.
class Geometry { dispose() {} }
class Material { constructor(o) { Object.assign(this, o); } clone() { return new Material({ ...this }); } dispose() {} }
class Raycaster { constructor() { this.near = 0; this.far = Infinity; this.ray = { origin: new Vector3(), direction: new Vector3() }; } intersectObjects() { return []; } }
const THREE = { MathUtils: { lerp: (a, b, t) => a + (b - a) * t },
  Euler: class {}, Color: class { lerp() { return this; } }, Quaternion, Group: Node, Mesh, SkinnedMesh: Mesh, InstancedMesh, Object3D: Node, Vector3, Raycaster, RingGeometry: Geometry,
  TetrahedronGeometry: Geometry, SphereGeometry: Geometry, ConeGeometry: Geometry, CylinderGeometry: Geometry, DodecahedronGeometry: Geometry,
  MeshBasicMaterial: Material, MeshLambertMaterial: Material, DoubleSide: 2, AdditiveBlending: 3, TextureLoader: class { load() { return { dispose() {} }; } } };


const area = 'map_i_ballistic_test';
const scene = new Node();
const tiles = Array.from({ length: 24 }, () => Array.from({ length: 24 }, () => ({ type: 'grass' })));
const player = { x: 3.5 * 64, y: 4.5 * 64, angle: 0, health: 100, id: 'player' };
const toasts = [];
// Ground is flat at 0, except a raised step (top at 1.0) for x >= 14: a launched burden must land on it.
const deps = { TILE: 64, player, inventory: {}, TileType: { GRASS: 'grass' }, getCurrentArea: () => area, getActiveScene: () => scene, worldSurfaceY: () => 0,
  getGroundYAtWorld: (x, z) => (x >= 14 ? 1.0 : 0), hostileObjects: new Set(), getPlayerMeleeAimPitch: () => 0, clearVegetationInAttackCone: () => 0, damagePlayer() {}, showToast: m => toasts.push(m) };
let collider = null;
const game = {
  console, THREE, performance, localStorage: { getItem: () => null, setItem() {} }, __hobunjiPlayerProfile: { worldId: 'regression' },
  Combat: { deps, init() {}, update() {}, beginStagedAction: o => o, spawnMeleeTrail() {}, meleeColliderVolume: () => collider },
  GridTileAccessors: { getActiveScene: () => scene, getActiveGrid: () => tiles, getCurrentArea: () => area },
  AuthoredFurniture: { load: async () => null, buildGroup: () => null }, DevSpawner: { init() {} }, ResourceSystem: { spendFooting() {} },
  AudioSystem: { playWeaponHitSfx() {}, playObjectSfxKey() {} }, __farmLog() {},
};
game.window = game;
vm.createContext(game);
for (const f of ['js/world-action-input-claims.js', 'js/world-events.js', 'js/targetables.js', 'js/shattercasks.js']) vm.runInContext(read(f), game, { filename: f });
const { Shattercasks: Sh, WorldEvents } = game;

function burden(id, at, extra = {}) {
  const group = new Node(); group.position.set(at.x, at.y, at.z);
  return Sh.registerHangingBurden({ id, mapId: area, scene, group, kind: 'ballisticTest', hanging: false, data: {}, ...extra });
}
const tick = (seconds, dt = 0.05) => { for (let i = 0; i < Math.round(seconds / dt); i++) Sh.tick(dt); };

// ---- regression: the original straight-down release is unchanged
const dropper = burden('drop1', { x: 6.5, y: 3, z: 6.5 });
assert.equal(Sh.releaseBurdenDownward(dropper, 'test'), true);
assert.equal(dropper.flying, true);
tick(2);
assert.equal(dropper.group.position.x, 6.5, 'a downward release does not drift sideways'); assert.equal(dropper.group.position.z, 6.5);
assert(Math.abs(dropper.group.position.y - .30) < 1e-6, 'and lands at ground + the shattercask landing height');
assert.equal(dropper.flying, false, 'flight ends on landing');

// ---- launched with horizontal velocity: travels along an arc and lands
const shot = burden('shot1', { x: 8, y: 2, z: 8 });
assert.equal(Sh.releaseBurdenWithVelocity(shot, { x: 4, y: 3, z: -1 }, 'rope-launch'), true);
tick(0.3); assert(shot.group.position.x > 9 && shot.group.position.z < 8, 'moves in the launch direction');
assert(shot.group.position.y > 2, 'and rises first (positive vertical velocity)');
tick(3);
assert.equal(shot.flying, false, 'it lands');
const flatLanding = shot.group.position;
// analytic landing for gravity 13: y(t) = 2 + 3t - 6.5 t^2 reaches the landing height .30 at t = (3 + sqrt(9 + 4*6.5*1.7)) / 13
const tLand = (3 + Math.sqrt(9 + 4 * 6.5 * 1.7)) / 13;
assert(Math.abs(flatLanding.x - (8 + 4 * tLand)) < 0.1, 'it lands where the arc says: x=' + flatLanding.x + ' expected ' + (8 + 4 * tLand));
assert(Math.abs(flatLanding.z - (8 - 1 * tLand)) < 0.1, 'sideways velocity is honoured too: z=' + flatLanding.z);
assert(Math.abs(flatLanding.y - .30) < 1e-6, 'and rests on flat ground');

// ---- the ground is re-resolved under the moving burden: a step ahead catches it
const hop = burden('hop1', { x: 11, y: 3, z: 8 }); // high enough to clear the step's edge
Sh.releaseBurdenWithVelocity(hop, { x: 5, y: 3, z: 0 }, 'rope-launch');
tick(4);
assert(hop.group.position.x >= 14, 'it flew onto the raised step');
assert(Math.abs(hop.group.position.y - 1.30) < 1e-6, 'and landed on the step top, not at the flat floor height: y=' + hop.group.position.y);

// ---- bad velocities are rejected into a plain downward release, never NaN positions
const odd = burden('odd1', { x: 7, y: 2, z: 12 });
Sh.releaseBurdenWithVelocity(odd, { x: NaN, y: 1, z: 0 }, 'x'); tick(2);
assert([odd.group.position.x, odd.group.position.y, odd.group.position.z].every(Number.isFinite)); assert.equal(odd.group.position.x, 7, 'a non-finite velocity falls straight down instead');

// ---- the burden keeps a fuse and its own impact handler through a launch
let impacts = 0;
const rigged = burden('rig1', { x: 8, y: 2, z: 14 }, { onImpact: (b, cause) => { impacts++; return false; } });
Sh.releaseBurdenWithVelocity(rigged, { x: 3, y: 1, z: 0 }, 'rope-launch'); tick(3);
assert.equal(impacts >= 1, true, 'the landing runs the burden\'s own impact handler (a bomb stays intact and keeps its fuse)');
assert.equal(rigged.exploded, false);

// ---- sweepMelee: a burden with a strikeHandler handles the hit itself
collider = { origin: new Vector3(3.5, .35, 20.5), yaw: 0, horizontalRangeWorld: 3, verticalRiseWorld: 0, halfConeRad: 0.6, halfHeightWorld: 0.6, direction: new Vector3(1, 0, 0) };
const struck = []; WorldEvents.on('struck', p => struck.push(p));
const target = burden('swing1', { x: 5.5, y: .35, z: 20.5 });
const calls = [];
target.strikeHandler = (b, info) => { calls.push([b.id, info.attacker === player, info.source]); return true; };
Sh.sweepMelee({ actor: player, rangePx: 3 * 64, halfConeRad: 0.6, yaw: 0, pitch: 0 });
assert.deepEqual(calls.map(c => c.join(':')), ['swing1:true:melee'], 'the handler receives the burden, attacker and source');
assert.equal(target.exploded, false, 'a handled strike does not detonate the burden');
assert.equal(struck.length, 1, "the 'struck' event still fires"); assert.equal(struck[0].targetId, 'swing1');
target.strikeHandler = () => { throw new Error('boom'); };
const warn = console.warn; console.warn = () => {};
assert.doesNotThrow(() => Sh.sweepMelee({ actor: player, rangePx: 3 * 64, halfConeRad: 0.6, yaw: 0, pitch: 0 })); console.warn = warn;

// An exact lunge stop on a suspended burden must resolve the strike even if the
// older broad-phase approximation misses; the normal strike must not swing it twice.
const lungeTarget = burden('lunge-only', { x: 5.5, y: .35, z: 20.5 });
lungeTarget.strikeHandler = (b, info) => { calls.push([b.id, info.attacker === player, info.source]); return true; };
const originalCollider = collider;
collider = { origin: new Vector3(-100, .35, -100), yaw: 0, horizontalRangeWorld: .5,
  verticalRiseWorld: 0, halfConeRad: .3, halfHeightWorld: .1, direction: new Vector3(1, 0, 0) };
player.lungeOriginMs = performance.now();
const beforeDirect = calls.length;
Sh.sweepMelee({ actor: player, rangePx: 3 * 64, halfConeRad: .6, yaw: 0, pitch: 0,
  lungeContact: true, targetBurden: lungeTarget });
assert.equal(calls.length, beforeDirect + 1, 'confirmed hanging burden contact executes its strike handler');
assert.equal(lungeTarget.exploded, false, 'rope-strike handler keeps the burden intact');
collider = originalCollider;
Sh.sweepMelee({ actor: player, rangePx: 3 * 64, halfConeRad: .6, yaw: 0, pitch: 0 });
assert.equal(calls.length, beforeDirect + 1, 'the scheduled melee pass does not repeat that lunge contact');


// Multi-target contact uses the same exact Targetables Box3 probes as hostile melee.
const secondLungeBurden=burden('lunge-second',{x:5.6,y:.35,z:20.5}); // A second simultaneous suspended target.
secondLungeBurden.strikeHandler=(b,info)=>{calls.push([b.id,info.attacker===player,info.source]);return true;};
game.Combat.meleeHit=(_actor,candidate,options)=>candidate?.owner===secondLungeBurden && options.debug===false;
const multiBefore=calls.length;
player.lungeOriginMs=performance.now();
Sh.sweepMelee({actor:player,rangePx:3*64,halfConeRad:.6,yaw:0,pitch:0,
  lungeContact:true,targetBurden:lungeTarget});
assert.equal(calls.length,multiBefore+2,'one contact strikes both suspended burdens');
assert.equal(lungeTarget.exploded,false);
assert.equal(secondLungeBurden.exploded,false);
Sh.sweepMelee({actor:player,rangePx:3*64,halfConeRad:.6,yaw:0,pitch:0});
assert.equal(calls.length,multiBefore+2,'scheduled swing does not strike either suspended burden a second time');
delete game.Combat.meleeHit;
// Fixed hanging non-fruit burdens may also be hit: the Soursap fall-only rule remains.
const ceiling=burden('ceiling', {x:5.5,y:.35,z:20.5},{hanging:true});
const fruit=burden('canopy-fruit',{x:5.5,y:.35,z:20.5},{hanging:true,kind:'soursap'});
let ceilingHits=0,fruitHits=0;
ceiling.strikeHandler=()=>{ceilingHits++;return true;};
fruit.strikeHandler=()=>{fruitHits++;return true;};
player.lungeOriginMs=performance.now();
Sh.sweepMelee({actor:player,rangePx:3*64,halfConeRad:.6,yaw:0,pitch:0,
  lungeContact:true,targetBurden:ceiling});
assert.equal(ceilingHits,1,'ceiling-hung burden is strikeable');
assert.equal(fruitHits,0,'hanging Soursap is still protected until it falls');

// ---- interact hangs a carried burden on a rope when one is in reach, otherwise drops it
let hangCalls = 0, hangResult = true;
game.HangingRopes = { tryHang: held => { hangCalls++; return hangResult && !!held; }, tick() { game.__ropeTicks = (game.__ropeTicks || 0) + 1; } };
const carried = burden('carry1', { x: 3.5, y: .5, z: 4.5 });
const pickupOrder = []; // Record the equipment handoff before the burden claims the hands.
game.MusicMinigame = {
  state: { active: true },
  close() {
    assert.equal(Sh.heldBurdenInfo(), null);
    pickupOrder.push('close music');
    this.state = null;
  },
};
game.ActionArcUI = { stowForCarry: () => pickupOrder.push('holster gear') };
assert.equal(Sh.pickUp(carried), true, 'can pick it up'); assert.equal(Sh.heldBurdenInfo()?.id, 'carry1');
assert.deepEqual(pickupOrder, ['close music', 'holster gear'], 'pickup releases the live instrument before taking over the hands');
delete game.MusicMinigame;
delete game.ActionArcUI;
assert.equal(Sh.interact(), true); assert.equal(hangCalls, 1, 'the carry-release action asks the rope first');
assert.equal(Sh.heldBurdenInfo()?.id, 'carry1', 'and when the rope took it (the stub does not release it), drop() did not run');
hangResult = false;
assert.equal(Sh.interact(), true); assert.equal(Sh.heldBurdenInfo(), null, 'with no rope in reach it is dropped as before');

// ---- detachHeldBurden hands the burden over without placing it
const hand = burden('hand1', { x: 3.5, y: .5, z: 4.5 });
assert.equal(Sh.pickUp(hand), true);
const taken = Sh.detachHeldBurden();
assert.equal(taken, hand); assert.equal(hand.carried, false); assert.equal(Sh.heldBurdenInfo(), null, 'no longer held');
assert.equal(Sh.detachHeldBurden(), null, 'nothing left to take');

// ---- the per-frame tick drives ropes
game.__ropeTicks = 0; Sh.tick(0.05); Sh.tick(0.05);
assert.equal(game.__ropeTicks, 2, 'Shattercasks.tick calls HangingRopes.tick every frame');
assert.equal(typeof Sh.refreshBurdenBounds, 'function');
// Launch a real fused Witch-bomb from a real rope. The fixture mechanism stands
// in for the missing authored pillar, so this verifies every link up to its input.
for (const f of ['js/rope-core.js', 'js/hanging-ropes.js', 'js/hronal-witch-bombs.js',
  'js/furniture-puzzle-properties.js', 'js/furniture-puzzle-runtime.js']) {
  vm.runInContext(read(f), game, { filename: f });
}
game.requestAnimationFrame = () => {}; // This fixture tests immediate activation, without animation frames.
const bomb = burden('bridge-bomb', {x:8,y:.45,z:10}, {kind:game.HronalWitchBombs.KIND});
bomb.fuseSeconds = 10;
bomb.spawnedAtMs = performance.now();
const rope = game.HangingRopes.registerRope({id:'bridge-rope',mapId:area,scene,x:8,y:3.9,z:10,length:2.4});
player.x = 7 * 64; player.y = 10 * 64;
player.lungeOriginX = player.x - 1.6 * 64;
player.lungeOriginY = player.y;
player.lungeOriginMs = performance.now();
assert(Sh.pickUp(bomb));
assert(Sh.interact());
assert.equal(bomb.rope, rope);
collider = {origin:new Vector3(7,.5,10),yaw:0,horizontalRangeWorld:3,verticalRiseWorld:0,
  halfConeRad:.6,halfHeightWorld:.6,direction:new Vector3(1,0,0)};
Sh.sweepMelee({actor:player,rangePx:3*64,halfConeRad:.6,yaw:0,pitch:0});
tick(3, 1/60);
assert(!bomb.rope, "the strike releases the bomb");
assert.equal(bomb.flying, false);
assert(bomb.group.position.x > 13, 'the real rope launch carries the bomb away from the attacker');
assert.equal(bomb.exploded, false, 'melee and landing preserve the fuse');
const bridge = new Node();
bridge.position.copy(bomb.group.position);
const puzzle = {role:'mechanism',behavior:'toggle',inputs:[{event:'blast',tag:'fire',withinTiles:1,once:true}]};
assert(game.FurniturePuzzleRuntime.registerNode(area,{id:'bridge-test-fixture',puzzle},bridge));
assert.equal(Boolean(bridge.userData.puzzleActive),false);
bomb.spawnedAtMs = performance.now() - 11_000;
// Headless fixture has no burst renderer. The gameplay blast and event still run.
game.GridTileAccessors.getActiveScene = () => null;
deps.getActiveScene = () => null;
game.HronalWitchBombs.tick(0);
assert.equal(Boolean(bridge.userData.puzzleActive),true);
assert.equal(bomb.exploded,true);
// A dropped witch-bomb uses the same real physics when struck by a weapon.
game.GridTileAccessors.getActiveScene=()=>scene;deps.getActiveScene=()=>scene;
const looseBomb=burden('loose-weapon-bomb',{x:5.5,y:.45,z:2.5},{kind:game.HronalWitchBombs.KIND,fallGroundY:()=>.45});
looseBomb.fuseSeconds=10;looseBomb.spawnedAtMs=performance.now();
const originalFuse=looseBomb.spawnedAtMs;
collider={origin:new Vector3(3.5,.45,2.5),yaw:0,horizontalRangeWorld:3,verticalRiseWorld:0,halfConeRad:.6,halfHeightWorld:.6,direction:new Vector3(1,0,0)};
Sh.sweepMelee({actor:player,rangePx:3*64,knockbackPxS:640,halfConeRad:.6,yaw:0,pitch:0});
assert(looseBomb.flying,'weapon launches loose bomb');
tick(1,1/60);
assert(looseBomb.group.position.x>10.5,'strong weapon impulse moves bomb more than five tiles');
assert.equal(looseBomb.group.position.z,2.5);
assert.equal(looseBomb.flying,false);
assert.equal(looseBomb.spawnedAtMs,originalFuse);
assert.equal(looseBomb.exploded,false);
assert.equal(Sh.triggerBurdenBlastAt(area,looseBomb.group.position.x,2.5,.25),0,'neighbor blasts cannot detonate loose bomb');
assert.equal(Sh.hitProjectile({vase:looseBomb},true,player,{knockbackPxS:128,direction:{x:0,z:1}}),true);
assert.equal(looseBomb.exploded,true,'an actual projectile now detonates any Witch-bomb immediately, rather than knocking it sideways');
assert.equal(Sh.hitProjectile({vase:looseBomb},true,player),false,'a spent Witch-bomb cannot detonate twice');
// A *melee* impulse still launches a separate live Witch-bomb, obeying walls without resetting its fuse.
const wallBomb=burden('wall-weapon-bomb',{x:looseBomb.group.position.x,y:.45,z:2.5},
  {kind:game.HronalWitchBombs.KIND,fallGroundY:()=>.45});
wallBomb.fuseSeconds=10;wallBomb.spawnedAtMs=performance.now();
const wallFuse=wallBomb.spawnedAtMs,wallStart=wallBomb.group.position.x;
game.NearbyVolumeCollision={segmentHit:(from,end)=>end.x>wallStart+.4?{t:.5}:null};
assert(game.HronalWitchBombs.knockFromWeapon(wallBomb,640,{x:1,z:0}));
tick(1,1/60);
assert(wallBomb.group.position.x<wallStart+.7,'melee-launched Witch-bomb stops at cover');
assert.equal(wallBomb.group.position.y,.45,'cover contact settles to the floor rather than hovering');
assert.equal(wallBomb.flying,false);
assert.equal(wallBomb.spawnedAtMs,wallFuse);
delete game.NearbyVolumeCollision;
Sh.discardBurden(wallBomb);
// A weak combo step still sends a loose Witch-bomb flying at the weapon's full swing knockback.
assert(read('js/shattercasks.js').includes('const strength=Math.max(Number(opts.knockbackPxS)||0,Number(base)||0);'),
  'melee strikes floor Witch-bomb knockback at the base swing');
// The actual flyer factory and shared falling-burden integrator must agree on first contact.
async function checkFlyingBoulder(){
  game.GridTileAccessors.getActiveScene=()=>scene;deps.getActiveScene=()=>scene;
  const cues=[],hits=[];
  game.AudioSystem.playObjectSfxKeyAt=(...args)=>cues.push(args);
  deps.damageCreature=(...args)=>hits.push(args);
  const enemy={x:15*64,y:15*64,health:100,areaId:area},bomber={id:'large-flyer'};
  deps.hostileObjects.add(enemy);
  vm.runInContext(read('js/flying-animal-flight.js'),game);
  vm.runInContext(read('js/pingdort-flocks.js'),game);
  game.PingdortFlocks.init({TILE:64,player,zoneScenes:new Map([[area,{scene}]]),getCurrentArea:()=>area});
  const rock=await Sh.createHangingBurden({kind:game.PingdortFlocks.BOULDER_KIND,id:'flight-rock',mapId:area,scene,x:15,y:4,z:15,fallGroundY:()=>1.36});
  assert(rock);
  rock.pingdortBomber=bomber;
  assert.equal(rock.impactHandler(rock,'premature'),false,'attached rock cannot break before being dropped');
  assert(Sh.releaseBurdenDownward(rock,'pingdort-bomber'));
  tick(.1);
  assert(!rock.exploded&&cues.length===0,'no timed or premature detonation');
  for(let i=0;i<100&&!rock.exploded;i++)tick(.05);
  assert(rock.exploded,'the real fall integration immediately removes the rock on first ground contact');
  assert.equal(rock.group.parent,null);
  assert.equal(rock.group.position.y,1.36);
  assert.equal(cues.length,1);assert.equal(cues[0][0],'breakRock');
  assert.equal(hits.length,1);assert.equal(hits[0][5].attacker,bomber);
  tick(1);
  assert.equal(cues.length,1);assert.equal(hits.length,1);
  console.log('burden-ballistic: ok');
}
checkFlyingBoulder().catch(error=>{console.error(error);process.exitCode=1;});
