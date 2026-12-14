const fs = require('fs');
const vm = require('vm');
const assert = require('assert');

const source = fs.readFileSync('docs/js/npc-held-equipment-v4.js', 'utf8'); // Player-parity civilian held-equipment runtime.
const loader = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8'); // Confirms v4 is the parser-loaded implementation.
const intervals = [];
const rig = { speciesId: 'engh-sho', gender: 'male' };
const avatarNode = { userData: { proceduralHandRig: rig } };
const walker = {
  rec: { id: 'spearhead_unumanuk', name: 'Spearhead Unumanuk' },
  area: 'town', state: 'on-route', avatarGroup: { userData: {} }, avatarHeight: 0.9,
  root: {
    visible: true, parent: null,
    traverse(fn) { fn(this); fn(avatarNode); },
  },
  update() { return 'walker-update'; },
};
let banditInitDeps = null;
const window = {
  setInterval(fn, ms) { intervals.push({ fn, ms }); return intervals.length; },
  __farmDebugTools: {},
  __hobunjiFurnitureDebug: { getNpcWalkers: () => [walker] },
  BanditCombat: {
    init(deps) { banditInitDeps = deps; return 'bandit-init-result'; },
  },
};
window.window = window;
const context = vm.createContext({ window, console, Math, Object, Set, WeakSet, WeakMap, Number, String, Promise, performance: { now: () => 100 } });
vm.runInContext(source, context, { filename: 'npc-held-equipment-v4.js' });

assert.strictEqual(window.NpcHeldEquipment.version, 4);
assert.deepStrictEqual(Array.from(window.NpcHeldEquipment.liveWalkers()), [walker]);
assert.match(source, /oddclaw_unumanuk:[\s\S]*toolKey: 'hatchet'[\s\S]*mastery: 3[\s\S]*verdigris: \.5/);
assert.match(source, /spearhead_unumanuk:[\s\S]*toolKey: 'fishingspear'[\s\S]*mastery: 5[\s\S]*verdigris: 1/);
assert.match(source, /__hobunjiFurnitureDebug\?\.getNpcWalkers/, 'v4 must discover the actual live game walkers without relying on NpcScheduling init capture');
assert.match(source, /root\?\.traverse[\s\S]*proceduralHandRig/, 'rig lookup must search the walker hierarchy instead of assuming avatarGroup owns the hand rig');
assert.doesNotMatch(source, /Object\.defineProperty\(window, ['"]NpcScheduling['"]/, 'v4 must not compete with other NpcScheduling namespace watchers');

// The player's idle fishing spear reports secondary=no. Civilian idle watchmen must not turn the raw authored span into an always-on left-hand grip.
assert.doesNotMatch(source, /secondaryGripSpanForTool/, 'persistent civilian idle must not consume the raw secondary-grip span directly');
assert.match(source, /claims\.right = owner;[\s\S]*claims\.left = null/, 'watchman idle owns only the primary/right hand');

// Player WeaponToolStances applies pitch/yaw/roll to the holder while WeaponIdleBodyYawRuntime rotates the body separately.
assert.match(source, /function ensureBodyYawWrapper[\s\S]*held_stance_body_yaw/, 'civilian rigs need a dedicated body-yaw presentation wrapper');
assert.match(source, /applyBodyYaw\(state, pose\?\.bodyYaw\)/, 'authored bodyYaw must be applied to the NPC body presentation');
assert.match(source, /function poseQuaternion\(pose, foldBodyYaw = false\)/, 'held-item quaternion must support bodyYaw-separated parity');

// Watchmen should use the exact player/bandit plane factory, preserving material/texture conventions; recolor swaps pixels on a clone of that texture.
assert.match(source, /banditDeps\?\.makeToolPlaneMesh/, 'v4 must capture the shared player\/bandit tool-plane factory');
assert.match(source, /factory\(loadout\.toolKey, \{ holder:/, 'watchman construction must request the shared shape from that factory');
assert.match(source, /const texture = source\?\.clone\?\.\(\)[\s\S]*texture\.image = canvas/, 'verdigris should replace only the cloned shared texture image');
assert.match(source, /alphaTest: \.08, side: three\.DoubleSide/, 'fallback construction must match the player/editor alpha-cutout convention');
assert.doesNotMatch(source, /applyPrimaryCorrection\(/, 'watchman build must not call the retired inverse-weapon grip correction');
assert.match(source, /applyGripScale\(visual, loadout\.toolKey, state\.walker\)/, 'watchman build must use the current character-height-aware primary-grip presentation path');

assert.match(loader, /js\/npc-held-equipment-v4\.js\?v=[A-Za-z0-9_-]+/);
assert.match(loader, /NpcHeldEquipment\?\.version\) >= 4/);
assert.doesNotMatch(loader, /npc-held-equipment-v3\.js/, 'v3 must no longer be loaded');

const sharedDeps = { makeToolPlaneMesh() {} };
assert.strictEqual(window.BanditCombat.init(sharedDeps), 'bandit-init-result', 'capturing BanditCombat deps must preserve the original init contract');
assert.strictEqual(banditInitDeps, sharedDeps);

const snap = window.NpcHeldEquipment.debugSnapshot('spearhead_unumanuk');
assert.ok(snap, 'initial direct scan must wrap an already-live walker immediately');
assert.strictEqual(snap.version, 4);
assert.strictEqual(snap.toolKey, 'fishingspear');
assert.strictEqual(snap.mastery, 5);
assert.strictEqual(snap.verdigris, 1);
assert.strictEqual(snap.rigReady, true, 'hierarchy traversal must resolve the existing procedural hand rig');
assert.strictEqual(snap.secondaryGripActive, false, 'idle watchman secondary grip must stay off like the player');
assert.strictEqual(snap.sharedPlaneFactoryReady, true, 'BanditCombat init capture must expose the shared tool-plane factory');
assert.strictEqual(typeof window.__farmDebugTools.npcHeldEquipmentSnapshot, 'function');
assert.strictEqual(typeof window.__farmDebugTools.rescanNpcHeldEquipment, 'function');
assert.strictEqual(intervals.length, 1);
assert.strictEqual(intervals[0].ms, 1000);
const late = {rec:{id:'late'}, area:'town', update(){return 1;}};
const initialLateUpdate = late.update;
const roster = [walker];
window.__hobunjiFurnitureDebug.getNpcWalkers = () => roster;
vm.runInContext(fs.readFileSync('docs/js/npc-pathfinding.js','utf8'),context);
window.NpcPathfinding.trackWalkerArray(roster);
roster.push(late);
assert.notStrictEqual(late.update, initialLateUpdate, 'push immediately wraps a new walker');
assert.ok(window.NpcHeldEquipment.debugSnapshot('late'));
roster.splice(1, 1);
assert.strictEqual(late.update, initialLateUpdate, 'splice restores the retired walker update');
assert.strictEqual(window.NpcHeldEquipment.debugSnapshot('late'), null);
roster.push(late);
assert.ok(window.NpcHeldEquipment.debugSnapshot('late'), 're-adoption is supported');
const selfRetiring = {rec:{id:'self-retiring'}, area:'town',
  update(){roster.splice(roster.indexOf(this),1);return 'retired';},
  get currentScheduleTarget(){throw new Error('disposed walker must not run held-equipment update');}};
roster.push(selfRetiring);
assert.equal(selfRetiring.update(),'retired','original update can remove itself without a stale held pose');
assert.equal(window.NpcHeldEquipment.debugSnapshot('self-retiring'),null);
roster.length = 0;
intervals[0].fn();
assert.strictEqual(window.NpcHeldEquipment.debugSnapshot('late'), null, 'fallback releases even an empty roster');
assert.strictEqual(window.NpcHeldEquipment.debugSnapshot('spearhead_unumanuk'), null);

class TestVector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  copy(other) { return this.set(other.x, other.y, other.z); }
  clone() { return new TestVector3(this.x, this.y, this.z); }
  add(other) { this.x += other.x; this.y += other.y; this.z += other.z; return this; }
  applyQuaternion() { return this; }
}
class TestQuaternion {
  constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
  set(x, y, z, w) { this.x = x; this.y = y; this.z = z; this.w = w; return this; }
  normalize() { return this; }
  setFromEuler() { return this; }
  copy(other) { this.x = other.x; this.y = other.y; this.z = other.z; this.w = other.w; return this; }
  clone() { return new TestQuaternion(this.x, this.y, this.z, this.w); }
  multiply() { return this; }
  invert() { return this; }
}
class TestEuler { constructor(x = 0, y = 0, z = 0, order = 'XYZ') { this.set(x, y, z, order); } set(x, y, z, order = this.order) { this.x = x; this.y = y; this.z = z; this.order = order; return this; } }
class TestGroup {
  constructor() {
    this.children = [];
    this.parent = null;
    this.position = new TestVector3();
    this.quaternion = new TestQuaternion();
    this.rotation = { x: 0, y: 0, z: 0 };
    this.scale = { value: 1, setScalar: value => { this.scale.value = value; } };
    this.userData = {};
    this.visible = true;
    this.name = '';
    this.isObject3D = true;
  }
  add(child) {
    if (!child) return;
    child.parent?.remove?.(child);
    if (!this.children.includes(child)) this.children.push(child);
    child.parent = this;
  }
  remove(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child?.parent === this) child.parent = null;
  }
  traverse(fn) { fn(this); for (const child of this.children) child.traverse ? child.traverse(fn) : fn(child); }
  updateWorldMatrix() {}
  localToWorld(vector) {
    let node = this;
    while (node) { vector.x += Number(node.position?.x) || 0; vector.y += Number(node.position?.y) || 0; vector.z += Number(node.position?.z) || 0; node = node.parent; }
    return vector;
  }
  worldToLocal(vector) {
    const chain = [];
    let node = this;
    while (node) { chain.push(node); node = node.parent; }
    for (const current of chain) { vector.x -= Number(current.position?.x) || 0; vector.y -= Number(current.position?.y) || 0; vector.z -= Number(current.position?.z) || 0; }
    return vector;
  }
  getWorldQuaternion(target) { return target; }
  getWorldPosition(target) { return this.localToWorld(target.set(0, 0, 0)); }
}

function makeRuntimeWalker(id, name) {
  const runtimeRig = { speciesId: 'engh-sho', gender: 'male' }; // Consumed by npc-held-equipment rig discovery for both watch guards.
  const avatarGroup = new TestGroup(); // Holds the procedural-hand rig exactly where the live walker exposes it.
  avatarGroup.userData.proceduralHandRig = runtimeRig;
  avatarGroup.userData.portraitModelHeight = 0.9;
  avatarGroup.userData.portraitModelWidth = 0.9;
  avatarGroup.userData.handAttachX = -0.45;
  avatarGroup.userData.handAttachY = 0.45;
  const root = new TestGroup(); // Parent scene transform used by the real watchman holder builder.
  root.add(avatarGroup);
  return {
    rec: { id, name, appearance: { speciesId: 'engh-sho', gender: 'male' } },
    area: 'town',
    state: 'on-route',
    avatarGroup,
    avatarHeight: 0.9,
    root,
    update() { return 'runtime-walker-update'; },
  };
}

(async () => {
  const runtimeIntervals = [];
  const runtimeScene = new TestGroup(); // Owns live walker roots and the sibling held-weapon holders built by the runtime.
  const spearhead = makeRuntimeWalker('spearhead_unumanuk', 'Spearhead Unumanuk');
  const oddclaw = makeRuntimeWalker('oddclaw_unumanuk', 'Oddclaw Unumanuk');
  runtimeScene.add(spearhead.root);
  runtimeScene.add(oddclaw.root);
  const mountedTorso = new TestGroup(); // Hybrid torso owns a separate floor frame for hands, but both must share stance yaw.
  const mountedHands = new TestGroup();
  const lowerBody = new TestGroup(); // Must stay outside the upper-body stance wrapper.
  spearhead.avatarGroup.add(mountedTorso);spearhead.avatarGroup.add(lowerBody);mountedTorso.add(mountedHands);
  spearhead.avatarGroup.userData.proceduralBodyRoot=mountedTorso;
  spearhead.avatarGroup.userData.proceduralHandRig.parent=mountedHands;
  const runtimeWalkers = [spearhead, oddclaw];

  function makeToolPlaneMesh(toolKey) {
    const plane = new TestGroup(); // Shared player/bandit factory result used to prove the actual watchman build path completes.
    plane.isMesh = true;
    plane.material = { map: { clone() { return { needsUpdate: false, dispose() {} }; } }, dispose() {} };
    const root = new TestGroup();
    root.userData.toolPlane = plane;
    root.userData.itemKey = toolKey;
    root.add(plane);
    return root;
  }

  // Records how the shared pose scaler is driven: the per-avatar frame cache must reach transformPosePoint,
  // and the needsPoseMap inputs (axes, height) must not be recomputed every frame.
  const scalerCalls = { axes: 0, height: 0, caches: [] };
  const poseScaler = {
    axesForPose() { scalerCalls.axes++; return { x: 1, y: 1, z: 1 }; },
    heightMetrics() { scalerCalls.height++; return { heightRatio: 1.2, rigScaleY: 1 }; }, // != 1, so the pose map path runs.
    transformPosePoint(point, options, cache) { scalerCalls.caches.push(cache); return point; },
  };

  const runtimeWindow = {
    HobunjiSpeciesPoseScale: poseScaler,
    THREE: { Group: TestGroup, Vector3: TestVector3, Quaternion: TestQuaternion, Euler: TestEuler },
    Combat: { deps: { makeToolPlaneMesh } },
    WeaponToolStances: {
      poses: {
        heavyWeapon: { x: -0.03, y: 0.27, z: 0.02, pitch: -23, yaw: 104, bodyYaw: -15, roll: 89 },
        lightWeapon: { x: -0.09, y: 0, z: -0.04, pitch: 37, yaw: -68, bodyYaw: -40, roll: -114 },
      },
    },
    HobunjiHandToolGrips: {
      toolKeyFor: value => String(value || '').toLowerCase(),
      toolScaleForTool: () => 1,
      authoredPrimaryGripForTool: () => ({ position: { x: 0, y: 0, z: 0 }, rotationDeg: { pitch: 0, yaw: 0, roll: 0 } }),
    },
    setInterval(fn, ms) { runtimeIntervals.push({ fn, ms }); return runtimeIntervals.length; },
    __farmDebugTools: {},
    __hobunjiFurnitureDebug: { getNpcWalkers: () => runtimeWalkers },
    BanditCombat: { init(deps) { this.deps = deps; return true; } },
  };
  runtimeWindow.window = runtimeWindow;
  const runtimeContext = vm.createContext({
    window: runtimeWindow,
    console,
    Math,
    Object,
    Set,
    WeakSet,
    WeakMap,
    Number,
    String,
    Promise,
    performance: { now: () => 250 },
  });
  vm.runInContext(source, runtimeContext, { filename: 'npc-held-equipment-v4-runtime.js' });
  await Promise.resolve();
  await Promise.resolve();
  spearhead.update(1 / 60);
  oddclaw.update(1 / 60);
  await Promise.resolve();

  for (const [npcId, toolKey] of [['spearhead_unumanuk', 'fishingspear'], ['oddclaw_unumanuk', 'hatchet']]) {
    const snapshot = runtimeWindow.NpcHeldEquipment.debugSnapshot(npcId);
    assert.equal(snapshot?.mode, 'watchman', `${npcId} must finish the real watchman update path`);
    assert.equal(snapshot?.holderReady, true, `${npcId} must construct a live held-weapon holder`);
    assert.equal(snapshot?.holderVisible, true, `${npcId} held weapon must be visible while the walker root is visible`);
    assert.equal(snapshot?.toolKey, toolKey, `${npcId} must keep the authored guard weapon`);
    assert.equal(snapshot?.visualSource, 'shared-makeToolPlaneMesh', `${npcId} must use the same held-tool mesh factory as player/bandits`);
  }
  const watchmanHolders = runtimeScene.children.filter(child => child.userData?.npcWatchmanWeapon);
  assert.equal(watchmanHolders.length, 2, 'both watch guards must add their weapon holders to the live scene');
  assert.deepEqual(watchmanHolders.map(holder => holder.userData.toolKey).sort(), ['fishingspear', 'hatchet']);

  for (let i = 0; i < 4; i++) { spearhead.update(1 / 60); oddclaw.update(1 / 60); }
  assert.ok(scalerCalls.caches.length >= 8, 'watchman placement runs through transformPosePoint');
  assert.ok(scalerCalls.caches.every(cache => cache && typeof cache === 'object'), 'every call passes a pose-frame cache');
  assert.equal(new Set(scalerCalls.caches).size, 2, 'one cache per character, reused across frames');
  assert.ok(scalerCalls.height <= 2 && scalerCalls.axes <= 2, `needsPoseMap inputs are memoised per character (height ${scalerCalls.height}, axes ${scalerCalls.axes})`);

  // The stance body-yaw wrapper refreshes its whole upper-body subtree only when the yaw changes.
  const yawWrapper = mountedTorso.parent;
  assert.equal(yawWrapper.userData.npcHeldStanceBodyYaw, true);
  let subtreeRefreshes = 0;
  const baseUpdate = yawWrapper.updateWorldMatrix;
  yawWrapper.updateWorldMatrix = function (parents, children) { if (children) subtreeRefreshes++; return baseUpdate.call(this, parents, children); };
  const heldYaw = yawWrapper.rotation.y;
  assert.notEqual(heldYaw, 0, 'the watchman stance turns the upper body');
  for (let i = 0; i < 3; i++) spearhead.update(1 / 60);
  assert.equal(subtreeRefreshes, 0, 'an unchanged stance yaw does not re-walk the body subtree');
  assert.equal(yawWrapper.rotation.y, heldYaw);
  spearhead._cinematicPose = 'sit'; // Seated: the yaw drops to 0, which must propagate once.
  spearhead.update(1 / 60);
  assert.equal(yawWrapper.rotation.y, 0);
  assert.equal(subtreeRefreshes, 1, 'a changed yaw refreshes the subtree once');
  spearhead.update(1 / 60);
  assert.equal(subtreeRefreshes, 1);
  delete spearhead._cinematicPose;
  spearhead.update(1 / 60);
  assert.equal(yawWrapper.rotation.y, heldYaw);
  assert.equal(subtreeRefreshes, 2);
  yawWrapper.updateWorldMatrix = baseUpdate;

  // The initial updates ran without the optional scaler or matrixWorld.
  // Now enable metadata recording and exercise a rotated, non-unit parent
  // alongside an adapter that still has no matrix. Reused state must not leak scale.
  const recordedAxes = new Map(); // Captures the holder-specific displacement metadata.
  runtimeWindow.HobunjiSpeciesPoseScale = {
    recordPoseDisplacementAxes(target, x, y, z) { recordedAxes.set(target, [x, y, z]); },
  };
  mountedHands.matrixWorld = { elements: [0, 0, -2, 0, 0, 3, 0, 0, 4, 0, 0, 0, 0, 0, 0, 1] };
  spearhead.update(1 / 60);
  oddclaw.update(1 / 60);
  const spearHolder = watchmanHolders.find(holder => holder.userData.toolKey === 'fishingspear');
  const axeHolder = watchmanHolders.find(holder => holder.userData.toolKey === 'hatchet');
  assert.deepEqual(recordedAxes.get(spearHolder.position), [2, 3, 4], 'rotated parent contributes its actual column lengths');
  assert.deepEqual(recordedAxes.get(axeHolder.position), [1, 1, 1], 'matrix-free adapter uses the identity mapping');
  delete mountedHands.matrixWorld;
  spearhead.update(1 / 60);
  assert.deepEqual(recordedAxes.get(spearHolder.position), [1, 1, 1], 'missing matrix resets previously measured metadata');
  spearhead.area = 'map_i_temple_basement_hunundi'; // Exercise the same real actor used in the office, including an already-created outdoor spear.
  spearhead.update(1/60);
  const indoor = runtimeWindow.NpcHeldEquipment.debugSnapshot('spearhead_unumanuk');
  assert.equal(indoor.holderVisible,false,'Spearhead holsters the existing spear indoors');
  assert.equal(indoor.rightHandOwner,null,'right hand returns to ordinary free-hand posing');
  assert.equal(indoor.handsAttached,false);assert.equal(indoor.bodyYawDeg,0);
  spearhead.area = 'farm'; // The farm tour and rescue still use the outdoor spear/stance.
  spearhead.update(1/60);
  assert.equal(runtimeWindow.NpcHeldEquipment.debugSnapshot('spearhead_unumanuk').holderVisible,true);

  assert.equal(mountedHands.parent,mountedTorso,'mounted hand frame stays under the torso');
  assert.equal(mountedTorso.parent.userData.npcHeldStanceBodyYaw,true,'authored stance yaw wraps the whole upper body');
  assert.equal(lowerBody.parent,spearhead.avatarGroup,'lower half keeps its own deadzone independently of the armed stance');

  // A watchman in another area skips the pose/hand work and hides its
  // scene-parented weapon holder, then picks both back up on return.
  let playerArea = 'farm';
  runtimeWindow.GridTileAccessors = { getCurrentArea: () => playerArea };
  oddclaw.area = 'town';
  oddclaw.update(1/60);
  let away = runtimeWindow.NpcHeldEquipment.debugSnapshot('oddclaw_unumanuk');
  assert.equal(away.offscreen, true, 'a walker outside the player area is skipped');
  assert.equal(away.holderVisible, false, 'its weapon holder does not float in the scene it left');
  playerArea = 'town';
  oddclaw.update(1/60);
  away = runtimeWindow.NpcHeldEquipment.debugSnapshot('oddclaw_unumanuk');
  assert.equal(away.offscreen, false);
  assert.equal(away.mode, 'watchman');
  assert.equal(away.holderVisible, true, 'the weapon reappears once the player shares the area');
  console.log('npc-held-equipment v4 player-parity + live watchman holder regression: ok');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
