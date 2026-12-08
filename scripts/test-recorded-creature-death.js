// Regression test: real recorded knockdown bank drives cause-specific NPC death.
// Run from repo root: node scripts/test-recorded-creature-death.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(value) { return this.set(value.x, value.y, value.z); }
}
class Quaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
  copy(other) { Object.assign(this, { x: other.x, y: other.y, z: other.z, w: other.w }); return this; }
  clone() { return new Quaternion(this.x, this.y, this.z, this.w); }
  setFromAxisAngle() { return this; } // Test only records progress; the numerical renderer is Three.js's responsibility.
  slerp(other, t) { return this.copy(other); }
  multiply() { return this; }
  invert() { return this; }
  identity() { return this.copy(new Quaternion()); }
}
class Group {
  constructor() {
    this.isObject3D = true;
    this.children = []; this.position = new Vector3();
    this.quaternion = new Quaternion(); this.scale = { y: 1 };
    this.rotation = { x: 0, y: 0, z: 0, set(x, y, z) { Object.assign(this, { x, y, z }); } };
  }
  add(node) { node.parent?.remove?.(node); node.parent = this; this.children.push(node); }
  remove(node) { this.children = this.children.filter(child => child !== node); node.parent = null; }
  traverse(fn) { fn(this); for (const child of this.children) child.traverse(fn); }
}
class Color {
  constructor(value = 1) { this.value = value; }
  clone() { return new Color(this.value); }
  copy(other) { this.value = other.value; return this; }
  multiplyScalar(value) { this.value *= value; return this; }
}
class Material {
  constructor() { this.color = new Color(); }
  onBeforeCompile() {}
  customProgramCacheKey() { return 'corpse-clothing-mask'; }
  clone() { const material = new Material(); material.color = this.color.clone(); return material; }
  dispose() {}
}
class Geometry {
  constructor() { this.attributes = {}; }
  setAttribute(name, attribute) { this.attributes[name] = attribute; }
  dispose() {}
}
class Points extends Group {
  constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; }
}
const THREE = {
  Vector3, Quaternion, Group, BufferGeometry: Geometry,
  BufferAttribute: class { constructor(array) { this.array = array; } },
  Points, PointsMaterial: class { constructor(props) { Object.assign(this, props); } dispose() {} },
};
const source = path => fs.readFileSync(path, 'utf8');
const bank = JSON.parse(source('docs/config/animations/spinthrow-blend-v1.json')).clips;
const windowStub = {
  THREE,
  HOBUNJI_CONFIG: { resourceRings: { afflictionColors: {
    bleedingHealth: '#d11832', poisonedHealth: '#17a44b',
  } } },
  ImpactBlendLibrary: { getClip: (id, direction) => id === 'breakThrow' ? bank[direction]?.clip : null },
};
const context = { window: windowStub, THREE, Math, Date, Float32Array };
vm.runInNewContext(source('docs/js/combat/impact-ragdoll-playback.js'), context);
vm.runInNewContext(source('docs/js/creature-death.js'), context);
const corpses = new Set(); // The shared creature-death update drives this collection.
let currentArea = 'farm'; // Switched in offscreen-death regression tests to simulate a real zone transition.
const grid = Array.from({ length: 10 }, () => Array(10).fill(1)); // Provides an unobstructed one-tile test area.
windowStub.CreatureDeath.init({
  TILE: 64, COLS: 10, ROWS: 10, corpseObjects: corpses, getGrid: () => grid,
  getCurrentArea: () => currentArea, tileSurfaceYInArea: () => 0,
  canOccupyAt: () => true, clamp: (v, lo, hi) => Math.min(hi, Math.max(lo, v)),
  characterGroundShadowSurfaceOffset: () => 0,
});
function makeActor(cause) {
  const legEvents = []; // Recorded-pose application must precede the garment refresh in each death sample.
  const scene = new Group(); const group = new Group(); scene.add(group);
  group.position.set(1.5, 0.5, 1.5);
  const frontPlane = new Group(), backPlane = new Group();
  const handsPivot = new Group(), legsPivot = new Group();
  for (const part of [frontPlane, backPlane, handsPivot, legsPivot]) group.add(part);
  const pieces = [frontPlane, handsPivot, legsPivot].map(parent => {
    const mesh = new Group(); mesh.isMesh = true; mesh.material = new Material();
    mesh.material.onBeforeCompile = () => {}; // Instance shader hooks are lost by material.clone() unless explicitly retained.
    mesh.material.customProgramCacheKey = () => 'pants-mask';
    parent.add(mesh);
    return mesh;
  });
  const actor = {
    id: cause, x: 96, y: 96, areaId: 'farm', halfHeight: 0.5,
    health: 0, groupRot: 0, _lethalDamageCause: cause,
    avatarRef: { group, frontPlane, backPlane, handsPivot, legsPivot,
      legs: { applyRecordedLegPose(side) { legEvents.push(side); }, pants: { update() { legEvents.push('pants'); } } } },
  };
  return { actor, scene, pieces, legEvents };
}

for (const [input, expected] of [
  ['blunt', 'blunt'], ['sharp', 'sharp'],
  ['bleedingHealth', 'sharp'], ['poisonedHealth', 'poison'],
  ['burningHealth', 'fire'], ['kindlingHealth', 'fire'], ['frost', 'frost'],
]) {
  const { actor, scene, pieces, legEvents } = makeActor(input);
  const originalMaterials = pieces.map(mesh => mesh.material); // Compares shared asset safety after a scorch.
  const phases = []; // Records playback phases to verify blunt recoil is absent from non-blunt deaths.
  const originalSample = windowStub.ImpactRagdollPlayback.sampleCreatureDeath;
  windowStub.ImpactRagdollPlayback.sampleCreatureDeath = (entity, phase) => {
    phases.push(phase);
    return originalSample(entity, phase);
  };
  assert.equal(windowStub.CreatureDeath.begin(actor, 64, 96), true);
  assert.equal(actor.deathCause, expected);
  assert.equal(actor.deathRecorded, true);
  assert.equal(actor.avatarRef.handsPivot.parent, actor.avatarRef.impactPivot);
  assert.equal(actor.avatarRef.legsPivot.parent, actor.avatarRef.impactPivot);
  assert.ok(actor.deathDurationS < 1.0, 'no two-second sky-launch remains');
  const emission = scene.children.find(child => child instanceof Points);
  if (expected === 'sharp' || expected === 'poison' || expected === 'frost') {
    assert.ok(emission, 'blood/elemental spray begins with the fall');
    assert.equal(emission.material.color, expected === 'poison' ? '#17a44b'
      : expected === 'sharp' ? '#d11832' : '#89ecfa');
  } else assert.equal(emission, undefined, 'blunt/fire kills emit no blood');
  for (let i = 0; i < 40; i++) windowStub.CreatureDeath.updateCorpses(0.04);
  assert.equal(actor.state, 'corpse');
  assert(legEvents.length > 0 && legEvents.length % 3 === 0, 'every recorded leg-pose pair refreshes pants');
  for (let i = 0; i < legEvents.length; i += 3) assert.deepEqual(legEvents.slice(i, i + 3), ['left', 'right', 'pants']);
  assert.ok(Math.hypot(actor.x - 96, actor.y - 96) <= 64 * 1.5, 'ground slide remains short');
  assert.equal(scene.children.filter(child => child instanceof Points).length, 0, 'spray disposes after lifetime');
  const decreases = phases.some((p, index) => index && p < phases[index - 1] - 1e-6);
  assert.equal(decreases, expected === 'blunt', 'only blunt deaths have an authored-tail recoil');
  if (expected === 'fire') {
    for (let i = 0; i < pieces.length; i++) {
      assert.notEqual(pieces[i].material, originalMaterials[i], 'scorch isolates materials per actor');
      assert.ok(pieces[i].material.color.value <= 0.061, 'portrait, hands, and feet turn near-black');
      assert.equal(originalMaterials[i].color.value, 1, 'shared original material is not scorched');
      assert.equal(pieces[i].material.onBeforeCompile, originalMaterials[i].onBeforeCompile, 'scorched clothes preserve the garment mask shader');
      assert.equal(pieces[i].material.customProgramCacheKey, originalMaterials[i].customProgramCacheKey);
    }
  }
  windowStub.ImpactRagdollPlayback.sampleCreatureDeath = originalSample;
}

// Fatal DoTs and other unforced deaths have no horizontal impulse, even if
// callers give the victim's current position as the default damage source.
const stationary = makeActor('poisonedHealth').actor;
stationary.x = 106; stationary.y = 99; // Non-centered coordinates catch accidental center snapping and sideways slides.
assert.equal(windowStub.CreatureDeath.begin(stationary, stationary.x, stationary.y), true);
assert.equal(stationary.deathHadImpulse, false);
assert.equal(stationary.deathTargetX, 106);
assert.equal(stationary.deathTargetY, 99);
for (let i = 0; i < 30; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(stationary.x, 106);
assert.equal(stationary.y, 99);
assert.equal(stationary.state, 'corpse');

// Scorch must clone sprite/hand/foot material state without keeping those
// clones alive forever after the owning corpse is butchered.
const burning = makeActor('burningHealth');
let baseDisposeCalled = false; // Confirms the owning avatar's original texture/rig disposal still runs.
const unscorchedMaterials = burning.pieces.map(mesh => mesh.material);
burning.actor.avatarRef.dispose = () => { baseDisposeCalled = true; };
assert.equal(windowStub.CreatureDeath.begin(burning.actor), true);
const charredMaterials = burning.pieces.map(mesh => mesh.material);
for (const mat of charredMaterials) mat.dispose = () => { mat.disposed = true; };
burning.actor.avatarRef.dispose();
assert.equal(baseDisposeCalled, true);
for (const mat of charredMaterials) assert.equal(mat.disposed, true);
for (let i = 0; i < unscorchedMaterials.length; i++) assert.notEqual(charredMaterials[i], unscorchedMaterials[i]);

// Asset-loading failure must still settle a lootable corpse, without flying.
windowStub.ImpactBlendLibrary.getClip = () => null;
const fallback = makeActor('untyped').actor;
assert.equal(windowStub.CreatureDeath.begin(fallback), true);
assert.equal(fallback.deathRecorded, false);
for (let i = 0; i < 16; i++) windowStub.CreatureDeath.updateCorpses(0.04);
const beforeFinalFrame = fallback.avatarRef.group.position.y; // The unrecorded tip-over must approach its ground height before the last frame.
for (let i = 0; i < 8; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.ok(Math.abs(fallback.avatarRef.group.position.y - beforeFinalFrame) < 0.02, 'missing-clip fallback has no final-frame vertical snap');
assert.equal(fallback.state, 'corpse');
assert.equal(fallback.avatarRef.group.rotation.z, Math.PI / 2);
assert.ok(corpses.has(fallback));
assert.equal(windowStub.CreatureDeath.getDebug().activeSprays, 0);
// Visual sprays can survive a shorter-than-usual fall without being stranded.
const shortFall = makeActor('other');
assert.equal(windowStub.CreatureDeath.begin(shortFall.actor), true);
shortFall.actor.deathDurationS = 0.08;
for (let i = 0; i < 3; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(shortFall.actor.state, 'corpse');
assert.equal(windowStub.CreatureDeath.getDebug().activeDying, 0);
assert.ok(windowStub.CreatureDeath.getDebug().activeSprays > 0, 'spray survives the short fall');
for (let i = 0; i < 30; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(windowStub.CreatureDeath.getDebug().activeSprays, 0);
assert.equal(shortFall.scene.children.filter(child => child instanceof Points).length, 0);

// Leaving the area cannot strand an unfinished death animation in the update set.
const offscreen = makeActor('sharp');
assert.equal(windowStub.CreatureDeath.begin(offscreen.actor), true);
currentArea = 'town';
windowStub.CreatureDeath.updateCorpses(0.016);
assert.equal(offscreen.actor.state, 'corpse');
assert.equal(windowStub.CreatureDeath.getDebug().activeDying, 0);
for (let i = 0; i < 30; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(windowStub.CreatureDeath.getDebug().activeSprays, 0);
assert.equal(offscreen.scene.children.filter(child => child instanceof Points).length, 0);
currentArea = 'farm';

// Externally despawned corpses must also release their animation registry entry.
const removed = makeActor('sharp');
assert.equal(windowStub.CreatureDeath.begin(removed.actor), true);
corpses.delete(removed.actor);
windowStub.CreatureDeath.updateCorpses(0.016);
assert.equal(windowStub.CreatureDeath.getDebug().activeDying, 0);
for (let i = 0; i < 30; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(windowStub.CreatureDeath.getDebug().activeSprays, 0);

// A recorded pose can fail after begin succeeds. It must settle without blocking other deaths.
windowStub.ImpactBlendLibrary.getClip = (id, direction) => id === 'breakThrow' ? bank[direction]?.clip : null; // Undo the missing-asset fixture above.
const broken = makeActor('blunt'), healthy = makeActor('sharp');
windowStub.CreatureDeath.begin(broken.actor);
windowStub.CreatureDeath.begin(healthy.actor);
assert.equal(broken.actor.deathRecorded, true);
assert.equal(healthy.actor.deathRecorded, true);
const sampleBeforeFailure = windowStub.ImpactRagdollPlayback.sampleCreatureDeath;
windowStub.ImpactRagdollPlayback.sampleCreatureDeath = (actor, phase) => {
  if (actor === broken.actor) throw new Error('injected playback failure');
  return sampleBeforeFailure(actor, phase);
};
windowStub.BurningEntityHazards = { beginCorpse(actor) { if (actor === broken.actor) throw new Error('injected recovery hazard failure'); } };
windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(broken.actor.state, 'corpse');
assert.ok(corpses.has(broken.actor));
assert.ok(windowStub.CreatureDeath.getDebug().lastRecovery.reason.includes('injected playback failure'));
assert.ok(windowStub.CreatureDeath.getDebug().lastRecovery.reason.includes('injected recovery hazard failure'));
for (let i = 0; i < 40; i++) windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(healthy.actor.state, 'corpse');
assert.equal(windowStub.CreatureDeath.getDebug().activeDying, 0);
windowStub.ImpactRagdollPlayback.sampleCreatureDeath = sampleBeforeFailure;
delete windowStub.BurningEntityHazards;
const invalidClock = makeActor('sharp');
windowStub.CreatureDeath.begin(invalidClock.actor);
invalidClock.actor.deathDurationS = NaN;
windowStub.CreatureDeath.updateCorpses(0.04);
assert.equal(invalidClock.actor.state, 'corpse');
assert.ok(corpses.has(invalidClock.actor));
assert.equal(windowStub.CreatureDeath.getDebug().activeDying, 0);


// The death owner releases a tribal obstacle hop before it captures the
// corpse start or rest point. The hop planner tests the actual safe recovery.
const killedHopper=makeActor('sharp').actor;
killedHopper._cliffClimb={obstacleHop:true};
windowStub.CreatureCliffClimb={settleObstacleHop(actor){
  if(!actor._cliffClimb?.obstacleHop)return false;
  actor.x=64;actor.y=96;actor._cliffClimb=null;return true;
}};
assert.equal(windowStub.CreatureDeath.begin(killedHopper),true);
assert.equal(killedHopper.deathStartX,64,'death captures the recovered ground position');
assert.equal(killedHopper._cliffClimb,null,'dead actor retains no movement owner');
for(let i=0;i<100;i++)windowStub.CreatureDeath.updateCorpses(.016);
assert.equal(killedHopper.state,'corpse');
assert(corpses.has(killedHopper));
delete windowStub.CreatureCliffClimb;

// High flying deaths preserve the actual airborne starting point and settle
// with the same recorded tail and loot registry, not a ground teleport.
const airborne = makeActor('sharp').actor;
airborne.def = { isFlyingSpecies: true };
airborne.avatarRef.group.position.y = 8.5;
assert.equal(windowStub.CreatureDeath.begin(airborne, airborne.x, airborne.y), true);
assert.equal(airborne.deathAirLift, 8);
windowStub.CreatureDeath.updateCorpses(.016);
assert(airborne.avatarRef.group.position.y > 8.4, 'first death sample begins at the actual flying height');
let previousY = airborne.avatarRef.group.position.y;
for (let i = 0; i < 100 && airborne.state === 'dying'; i++) {
  windowStub.CreatureDeath.updateCorpses(.016);
  assert(airborne.avatarRef.group.position.y <= previousY + 1e-6, 'death root descends continuously');
  previousY = airborne.avatarRef.group.position.y;
}
assert.equal(airborne.state, 'corpse');
assert(Math.abs(airborne.avatarRef.group.position.y - .41) < 1e-8, 'recorded corpse rests at the ordinary ground height');
assert(corpses.has(airborne));
const groundedFlyer = makeActor('sharp').actor;
groundedFlyer.def = { isFlyingSpecies: true };
windowStub.CreatureDeath.begin(groundedFlyer);
assert.equal(groundedFlyer.deathAirLift, 0, 'grounded bird has no artificial fall');
for (let i = 0; i < 100; i++) windowStub.CreatureDeath.updateCorpses(.016);

// The folded and gripping meshes share a uniquely owned rig material.
// Char that material once in place and leave its disposal to the rig.
const wingedFire = makeActor('burningHealth');
const wingMaterial = new Material();
for (const mesh of wingedFire.pieces.slice(0, 2)) mesh.material = wingMaterial;
windowStub.TzatzulLiveVisuals = { ownsRigMesh: (actor, mesh) => actor === wingedFire.actor && wingedFire.pieces.slice(0, 2).includes(mesh) };
let wingDisposals = 0;
wingMaterial.dispose = () => { wingDisposals++; };
wingedFire.actor.avatarRef.dispose = () => {};
windowStub.CreatureDeath.begin(wingedFire.actor);
assert.equal(wingedFire.pieces[0].material, wingMaterial, 'retain owned wing material and shared grip binding');
assert.equal(wingedFire.pieces[1].material, wingMaterial);
assert.equal(wingedFire.actor._deathScorch.filter(entry => entry.material === wingMaterial).length, 1);
for (let i = 0; i < 100; i++) windowStub.CreatureDeath.updateCorpses(.016);
assert(wingMaterial.color.value <= .061);
wingedFire.actor.avatarRef.dispose();
assert.equal(wingDisposals, 0, 'native corpse disposal does not free a material owned by the flying rig');
delete windowStub.TzatzulLiveVisuals;

console.log('Recorded creature death: causes, recoil, spray, scorch, loot, fallback, offscreen and cleanup passed');
