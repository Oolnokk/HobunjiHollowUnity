'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');

// Run the shipped perception owner for a moving crowd at 60 Hz. Cheap
// eligibility checks remain live; expensive geometry decisions have leases.
let now = 1000; // Controlled wall time for the perception cadence fixture.
let queries = 0; // Counts actual geometry checks across 30 moving actors.
let visible = true; // Simulates a wall/door occluding all observers.
let cone = true; // Tests immediate facing eligibility independently of LOS leases.
const window = {
  Combat: { targetInsideAttackCone: () => cone },
  RangedWeapons: { hasLineOfSight: (_observer, _target, fresh) => { assert.equal(fresh, true); queries++; return visible; } },
};
vm.runInNewContext(read('docs/js/combat/enemy-search-ai.js'), {
  window, performance: { now: () => now }, THREE: { MathUtils: { degToRad: x => x * Math.PI / 180 } },
});
const target = { x: 50, y: 0, health: 100, areaId: 'arena' }; // Shared crowd target.
const crowd = Array.from({ length: 30 }, () => ({ x: 0, y: 0, areaId: 'arena', facing: 0 })); // Independent leases, not a global throttle.
for (let frame = 0; frame < 60; frame++) {
  now = 1000 + frame * 1000 / 60;
  for (const c of crowd) {
    c.x += 0.1;
    assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), true);
  }
}
assert(queries <= 330, `moving crowd performs at most 330 LOS queries instead of 1800: ${queries}`);
assert(window.EnemySearchAI.debugSnapshot().geometryReuses >= 1470);
const c = crowd[0]; // Used for immediate invalidation and stale-last-seen checks.
cone = false;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), false, 'turning out of cone is immediate');
cone = true;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, { ...target, x: 500 }, 100), false, 'range exit is immediate');
visible = false;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, { ...target }, 100), false, 'new target bypasses lease');
now += 101;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), false, 'door/wall occlusion is noticed within 100 ms');
visible = true;
c.areaId = 'other';
const beforeMapChange = queries; // Cross-map sight rejects before any geometry work.
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), false, 'different maps reject sight even at the same coordinates');
assert.equal(queries,beforeMapChange,'cross-map sight does no LOS query');
target.areaId = 'other';
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), true, 'a shared area change bypasses the old lease');
assert.equal(queries,beforeMapChange+1,'both actors in the new map obtain a fresh geometric sight sample');
const seenX = c._enemyLastSeenX; // Cached visibility must never fabricate a new confirmed sighting.
target.x += 1;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(c, target, 100), true);
assert.equal(c._enemyLastSeenX, seenX, 'last-seen coordinates only advance on a geometry sample');
console.log(`crowd sight queries: ${queries} vs 1800 unleased`);
target.areaId='arena'; // The independent wave-guard fixture is in the arena.
const waveGuard={x:0,y:0,areaId:'arena',facing:0,ruinWaveAwareness:true}; // Only defense-wave guards ignore facing, not geometry or range.
cone=false;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(waveGuard,target,100),true,'a wave guard sees a player behind it in open space');
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(waveGuard,{...target,x:500},100),false,'wave awareness respects range');
visible=false;now+=101;
assert.equal(window.EnemySearchAI.enemyCanSeeTarget(waveGuard,target,100),false,'wave awareness never sees through walls');
cone=true;visible=true;

// Execute actorHitbox itself. Wall-clock expiry in a slow frame must not
// rebuild every enemy volume for each reticle/AI consumer.
const ranged = read('docs/js/combat/ranged-weapons.js'); // Shipped combat geometry authority.
const hitboxCode = ranged.slice(ranged.indexOf('  function positiveNumber('), ranged.indexOf('  function segmentHitboxInterval(')); // Includes the exact hitbox implementation.
class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
}
let frame = 1; // Shared game-frame identity rather than a synthetic 16 ms window.
const geometryScope = {
  deps: { TILE: 64, getFrameSerial: () => frame, worldSurfaceY: () => 0 },
  performance: { now: () => now }, avatarNodeForActor: () => null,
  THREE: { Vector3, Box3: class { constructor(min, max) { Object.assign(this, { min, max }); } } },
  actorHitboxCache: new WeakMap(), ACTOR_HITBOX_CACHE_MS: 16, AIM_EPSILON: 1e-6, HITBOX_MIN_DEPTH_TILES: .18,
  actorHitboxBuilds: 0, actorHitboxReuses: 0,
};
vm.createContext(geometryScope);
vm.runInContext(hitboxCode, geometryScope);
const actor = { x: 64, y: 64, def: { modelWidth: 1, modelHeight: 2 } }; // Same portrait shape used for every consumer.
const first = geometryScope.actorHitbox(actor); // One build for this frame.
now += 50;
assert.equal(geometryScope.actorHitbox(actor), first, 'slow frame retains the same measured volume');
frame++;
assert.notEqual(geometryScope.actorHitbox(actor), first, 'new frame samples the live pose');
const beforeMove = geometryScope.actorHitbox(actor); // Movement inside a frame must invalidate the cache.
actor.x += 64;
assert.notEqual(geometryScope.actorHitbox(actor), beforeMove);
assert.equal(geometryScope.actorHitbox(actor).center.x, 2);
assert.equal(geometryScope.actorHitboxBuilds, 3);
geometryScope.deps.getFrameSerial = undefined;
now += 50;
const fallback = geometryScope.actorHitbox(actor); // Editors without a frame clock retain the old short time lease.
now += 17;
assert.notEqual(geometryScope.actorHitbox(actor), fallback);
geometryScope.deps.getFrameSerial = () => frame;
const poseNode = { position: { x: 2, y: 1, z: 1 }, scale: { x: 1, y: 1, z: 1 }, userData: {},
  getWorldPosition(out) { return out.set(this.position.x + (this.parent?.position?.x || 0), this.position.y + (this.parent?.position?.y || 0), this.position.z + (this.parent?.position?.z || 0)); },
  getWorldScale(out) { return out.set(this.scale.x * (this.parent?.scale?.x || 1), this.scale.y * (this.parent?.scale?.y || 1), this.scale.z * (this.parent?.scale?.z || 1)); } }; // Live height and scale may change after the AI queried the hitbox.
geometryScope.avatarNodeForActor = () => poseNode;
const grounded = geometryScope.actorHitbox(actor); // Used to prove pose invalidation without advancing the frame or X/Z.
poseNode.position.y = 3;
assert.notEqual(geometryScope.actorHitbox(actor), grounded);
assert.equal(geometryScope.actorHitbox(actor).center.y, 3, 'jump/climb pose is live inside the same game frame');
poseNode.scale.y = 2;
assert.equal(geometryScope.actorHitbox(actor).height, 4, 'same-frame rig scaling invalidates the volume');
const parentPose = { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 }, quaternion: { x: 0, y: 0, z: 0, w: 1 } }; // Detached/nested portrait rigs inherit movement from their owning parent.
poseNode.parent = parentPose;
const nestedBefore = geometryScope.actorHitbox(actor); // Reparenting itself must invalidate the old pose entry.
parentPose.position.y = 2;
assert.notEqual(geometryScope.actorHitbox(actor), nestedBefore, 'same-frame parent motion invalidates a nested portrait hitbox');
assert.equal(geometryScope.actorHitbox(actor).center.y, 5, 'nested hitbox center follows inherited height');
const parentMoved = geometryScope.actorHitbox(actor); // Rotation can move an offset child without changing its local position.
parentPose.quaternion.y = .5;
assert.notEqual(geometryScope.actorHitbox(actor), parentMoved, 'same-frame parent rotation invalidates the cached center/scale');
const rotated = geometryScope.actorHitbox(actor); // Parent scaling changes the inherited portrait dimensions.
parentPose.scale.x = 2;
assert.notEqual(geometryScope.actorHitbox(actor), rotated, 'same-frame parent scale invalidates the volume');
assert.equal(geometryScope.actorHitbox(actor).width, 2, 'nested hitbox width follows inherited scale');
const stableNested = geometryScope.actorHitbox(actor); // Comparing ancestor local transforms should still reuse a stable rig.
assert.equal(geometryScope.actorHitbox(actor), stableNested);
parentPose.matrixAutoUpdate = false;
const manuallyManaged = geometryScope.actorHitbox(actor); // A direct matrix writer cannot promise stable inherited transforms.
assert.notEqual(geometryScope.actorHitbox(actor), manuallyManaged, 'manual matrices conservatively bypass cache reuse');
parentPose.matrixAutoUpdate = true;
poseNode.parent = { ...parentPose, position: { x: 0, y: 6, z: 0 } };
assert.equal(geometryScope.actorHitbox(actor).center.y, 9, 'reparenting receives a fresh world-space center');
console.log('combat hotpath budgets passed');

// Alternating blocked targets must not thrash the LOS lease. Run the actual
// target chooser rather than artificially presenting only one target per actor.
{
  let t=0, count=0;
  const w={Combat:{targetInsideAttackCone:()=>true}, RangedWeapons:{hasLineOfSight:()=>{count++;return false;}},SimClock:{now:()=>t}};
  const ctx=vm.createContext({window:w,performance:{now:()=>999999},THREE:{MathUtils:{degToRad:x=>x*Math.PI/180}}});
  for(const name of ['enemy-search-ai','enemy-pet-targeting'])vm.runInContext(read('docs/js/combat/'+name+'.js'),ctx);
  const actors=Array.from({length:30},()=>({x:0,y:0,areaId:'arena'}));
  const targets=Array.from({length:4},(_,i)=>({x:10+i,y:0,areaId:'arena',health:100}));
  for(let frame=0;frame<60;frame++){
    t=frame*1000/60;
    for(const actor of actors)assert.equal(w.EnemyPetTargeting.chooseAggroTarget(actor,targets,[],'arena',100,w.EnemySearchAI.enemyCanSeeTarget),null);
  }
  assert(count<=1320,`multi-target query budget: ${count} instead of 7200`);
  const before=count;
  for(let i=0;i<60;i++)w.EnemySearchAI.enemyCanSeeTarget(actors[0],targets[0],100);
  assert.equal(count,before,'wall time alone cannot expire simulation perception leases');
  console.log('Four-target LOS queries:',count,'vs 7200');
}
