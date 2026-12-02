'use strict';
// The Headtaker's whole-body facing (group yaw + 15-degree lean) is a scoped ActorRigCompositor claim.
// Runs the real Headtaker, Combat.attach and compositor code through the cases an unconditional
// "restore the old snapshot" teardown got wrong: another owner taking the body, a replaced avatar, a
// body that is already claimed, and the ordinary grapple.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copy(p) { return this.set(p.x, p.y, p.z); }
  clone() { return new Vector3(this.x, this.y, this.z); }
}
class Quat {
  constructor(x = 0, y = 0, z = 0, w = 1) { Object.assign(this, { x, y, z, w }); }
  clone() { return new Quat(this.x, this.y, this.z, this.w); }
  copy(q) { Object.assign(this, { x: q.x, y: q.y, z: q.z, w: q.w }); return this; }
  multiply(q) {
    const a = this.clone();
    return this.copy(new Quat(a.w * q.x + a.x * q.w + a.y * q.z - a.z * q.y, a.w * q.y - a.x * q.z + a.y * q.w + a.z * q.x,
      a.w * q.z + a.x * q.y - a.y * q.x + a.z * q.w, a.w * q.w - a.x * q.x - a.y * q.y - a.z * q.z));
  }
}
// Euler-linked rotation + quaternion, as on a real Three.js Object3D (writing either updates the other).
function linkedRotation(x, y, z) {
  const q = new Quat(), angles = { x, y, z }, rotation = { order: 'XYZ' };
  const toQuat = () => {
    const c1 = Math.cos(angles.x / 2), c2 = Math.cos(angles.y / 2), c3 = Math.cos(angles.z / 2);
    const s1 = Math.sin(angles.x / 2), s2 = Math.sin(angles.y / 2), s3 = Math.sin(angles.z / 2);
    q.copy(new Quat(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3));
  };
  for (const k of ['x', 'y', 'z']) Object.defineProperty(rotation, k, { get: () => angles[k], set: v => { angles[k] = v; toQuat(); }, enumerable: true });
  rotation.set = (a, b, c) => { Object.assign(angles, { x: a, y: b, z: c }); toQuat(); return rotation; };
  rotation.clone = () => ({ ...angles, order: rotation.order });
  rotation.copy = e => rotation.set(e.x, e.y, e.z);
  toQuat();
  return { rotation, quaternion: q };
}
class Object3D {
  constructor() { this.position = new Vector3(); Object.assign(this, linkedRotation(0, 0, 0)); this.userData = {}; this.children = []; this.parent = null; this.visible = true; }
  add(child) { child.parent = this; this.children.push(child); }
  remove(child) { child.parent = null; this.children = this.children.filter(c => c !== child); }
  getWorldPosition(out) { return out.copy(this.position); }
  updateWorldMatrix() {}
  localToWorld(point) { return point; }
  traverse() {}
}
class Geometry { dispose() {} setAttribute(name, value) { (this.attributes ||= {})[name] = value; } }
class Material { constructor(options) { Object.assign(this, options); } dispose() {} }
class Mesh extends Object3D { constructor(geometry, material) { super(); this.geometry = geometry; this.material = material; } }
class CanvasTexture { dispose() {} }
const THREE = {
  Vector3, Quaternion: class {}, Group: Object3D, Mesh, Points: Mesh,
  RingGeometry: Geometry, PlaneGeometry: Geometry, BufferGeometry: Geometry,
  BufferAttribute: class { constructor(array, size) { this.array = array; this.itemSize = size; } },
  MeshBasicMaterial: Material, PointsMaterial: Material, CanvasTexture, DoubleSide: 2, SRGBColorSpace: 'sRGB',
};

function makeAvatar(group) {
  const sockets = { left: { position: new Vector3(), quaternion: new Quat() }, right: { position: new Vector3(), quaternion: new Quat() } };
  return {
    group, armLength: 0.8, halfHeight: 0.45, modelHeight: 0.9,
    legs: { setExternalFootTargets() {} },
    frontPlane: { rotation: { y: Math.PI / 2 }, getWorldPosition(out) { return out.set(group.position.x, group.position.y + 0.13, group.position.z); } },
    backPlane: { rotation: { y: -Math.PI / 2 } },
    legsPivot: { rotation: { y: 0 } },
    handRigAvatarRoot: { userData: { proceduralHandRig: {
      group: { getObjectByName(name) { return sockets[name.replace('_hand_socket', '')]; } },
      setPoseProvider() {}, placeHandWorld() {}, setSideIdle() {},
    } } },
  };
}

function build() {
  const scene = new Object3D();
  const enemyGroup = new Object3D(), hostGroup = new Object3D();
  hostGroup.userData.neckRig = {
    available: true, headCentroidPx: { x: 100, y: 30 }, headBoundsPx: { left: 35, right: 150, top: 14, bottom: 65 },
    spineBase: { x: 0.1, y: 0.1 }, spinePosteriorY: -0.48,
  };
  scene.add(enemyGroup); scene.add(hostGroup);
  hostGroup.position.y = 0.5;
  const canvas = { width: 200, height: 200, getContext() { return { drawImage() {}, clearRect() {} }; } };
  const neck = (x, y, z) => ({ ...linkedRotation(x, y, z), userData: {} });
  const target = {
    isBandit: true, x: 0, y: 0, health: 500, facing: 0,
    avatarRef: {
      group: hostGroup, frontCanvas: canvas, backCanvas: canvas, profile: { name: 'fixture' }, modelWidth: 1, modelHeight: 1.5,
      frontPlane: { rotation: { y: Math.PI / 2 }, isSkinnedMesh: true, updateWorldMatrix() {}, onBeforeRender() {},
        getWorldPosition(out) { return out.set(hostGroup.position.x, hostGroup.position.y + 0.22, hostGroup.position.z); },
        getWorldDirection(out) { return out.set(Math.SQRT1_2, 0, Math.SQRT1_2); } },
      handRigAvatarRoot: { userData: {
        proceduralHandRig: { shoulderPositionLocal(_side, out) { return out.set(-0.3, 0.2, 0); } },
        proceduralHandParent: { updateWorldMatrix() {}, localToWorld(point) { return point; } },
      } },
      headScaleJoint: { front: { scale: new Vector3(1, 1, 1), position: new Vector3() } },
      neckJoint: { front: neck(0.03, 0.4, 0), back: neck(-0.05, -0.2, 0) },
      backPlane: { isSkinnedMesh: true, updateWorldMatrix() {}, localToWorld(point) { return point; }, worldToLocal(point) { return point; } },
    },
  };
  const enemy = {
    isMaskboundGuardian: true, maskboundTroop: 'headtaker', x: -50, y: 0, health: 500, attackCooldownT: 0, facing: 0,
    groupRot: 0.4, pngRot: 0.4, def: { chaseSpeed: 180 }, scene, avatarRef: makeAvatar(enemyGroup),
  };
  const combat = {
    deps: { TILE: 55, player: { x: 10000, y: 10000, health: 100 }, worldSurfaceY: () => 0, activeSurfaceYAtWorld: () => 0, getActorWorldY: () => 0.5,
      damageCreature(host, amount) { host.health -= amount; } },
    animalAttacks: { register() {} },
  };
  const ctx = {
    window: null, document: { createElement() { return { width: 0, height: 0, getContext() { return { drawImage() {}, clearRect() {} }; } }; } },
    console, Math, THREE, Combat: combat,
    BanditCombat: { updateCombatAI() {}, updateToolMesh() {} },
    PNGPlaneAvatar: { resolveSkinnedPixelWorldPosition(_root, pixel, out) { const l = pixel.x / 200 - 0.5; return out.set(l * Math.SQRT1_2, (0.5 - pixel.y / 200) * 1.5, -l * Math.SQRT1_2); } },
    NpcAvatarPreview: { async renderProfileToCanvas() {} },
    HobunjiCharacterSpine: { layoutFor(_x, _y, _h, posterior) { return { nodes: [{ x: 0, y: posterior }] }; } },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const path of ['docs/js/rig-transform-layers.js', 'docs/js/combat/combat-attach.js', 'docs/js/combat/combat-maskbound-headtaker.js']) {
    vm.runInContext(fs.readFileSync(path, 'utf8'), ctx, { filename: path });
  }
  return { ctx, api: ctx.MaskboundHeadtaker, rig: ctx.ActorRigCompositor, enemy, target, enemyGroup, hostGroup };
}

const near = (a, b, label) => assert(Math.abs(a - b) < 1e-6, `${label}: expected ${b}, got ${a}`);
const claims = f => f.rig.getDebug().activeAbsoluteClaims;

// Drives the descent until the shared grapple is attached.
function attach(f, limit = 60) {
  for (let i = 0; i < limit && f.enemy._attachment?.stage !== 'attached'; i++) f.api.update(f.enemy, 0.05, f.target);
  assert.equal(f.enemy._attachment?.stage, 'attached', 'fixture reaches the real shared attachment');
}

// 1. Ordinary grapple: pose is claimed while held and the exact pre-grapple rotation returns on cancel.
{
  const f = build();
  f.enemyGroup.rotation.set(0, 0.4, 0);
  const before = claims(f);
  attach(f);
  near(f.enemyGroup.rotation.z, -Math.PI / 12, 'lean while gripping');
  assert.equal(claims(f), before + 5, 'attacker body, both victim necks and the head stretch are claimed (hand overlays claim lazily when the hand driver runs)');
  assert.notEqual(f.enemy.groupRot, 0.4, 'native facing follows the victim portrait during the grip');
  f.api.cancel(f.enemy, 'test');
  near(f.enemyGroup.rotation.y, 0.4, 'original yaw is handed back');
  near(f.enemyGroup.rotation.z, 0, 'original lean is handed back');
  near(f.enemy.groupRot, 0.4, 'native logical facing is restored');
  assert.equal(claims(f), before, 'no claim survives teardown');
}

// 2. The attacker dies mid-grapple and a death roll takes the body: teardown must not stand the corpse back up.
{
  const f = build();
  attach(f);
  f.enemyGroup.rotation.set(0, 0.7, Math.PI / 2); // creature-death's pose, written by another owner
  f.enemy.health = 0;
  f.api.update(f.enemy, 0.05, f.target); // 'attacker-died' teardown
  near(f.enemyGroup.rotation.z, Math.PI / 2, 'death roll survives Headtaker teardown');
  near(f.enemyGroup.rotation.y, 0.7, 'death yaw survives Headtaker teardown');
  assert.equal(claims(f), 0, 'no claim survives the attacker dying');
}

// 3. The avatar is rebuilt mid-grapple: the stale snapshot never reaches the replacement rig.
{
  const f = build();
  f.enemyGroup.rotation.set(0, 0.4, 0);
  attach(f);
  const replacementGroup = new Object3D();
  replacementGroup.rotation.set(0, 1.1, 0.2);
  f.enemy.avatarRef = makeAvatar(replacementGroup);
  f.enemy.avatarRef.frontPlane.rotation.y = 2.5;
  f.enemy.avatarRef.legsPivot.rotation.y = 0.9;
  f.api.cancel(f.enemy, 'rebuilt');
  near(replacementGroup.rotation.y, 1.1, 'replacement yaw untouched');
  near(replacementGroup.rotation.z, 0.2, 'replacement lean untouched');
  near(f.enemy.avatarRef.frontPlane.rotation.y, 2.5, 'replacement card untouched');
  near(f.enemy.avatarRef.legsPivot.rotation.y, 0.9, 'replacement legs untouched');
  near(f.enemyGroup.rotation.y, 0.4, 'the original rig still gets its own pose back');
  assert.equal(claims(f), 0, 'no claim survives a rig replacement');
}

// 4. Another owner already holds the attacker's body: the leap is abandoned, nothing is tilted or stolen.
{
  const f = build();
  f.enemyGroup.rotation.set(0, 0.4, 0);
  const other = f.rig.createAbsoluteSession('other-action');
  assert(other.capture(f.enemyGroup, ['quaternion']), 'competing action claims the body first');
  other.stamp();
  const base = claims(f);
  let rejected = false;
  for (let i = 0; i < 40 && !rejected; i++) {
    f.api.update(f.enemy, 0.05, f.target);
    rejected = !f.api.isActive(f.enemy);
  }
  assert(rejected, 'the Headtaker leap is cancelled instead of posing a claimed body');
  assert.equal(f.enemy._attachment, undefined, 'no grapple was begun');
  assert(f.enemy.attackCooldownT >= 5, 'rejection enters cooldown so the AI does not retry every tick');
  near(f.enemyGroup.rotation.z, 0, 'claimed body never receives the forward lean');
  near(f.enemyGroup.rotation.y, 0.4, 'claimed body keeps its yaw');
  assert(other.owns(), 'the competing claim is still valid');
  assert.equal(claims(f), base, 'the failed attempt left no partial claims behind');
  assert(f.api.getDebug().poseConflicts >= 1, 'conflict is visible in mobile diagnostics');
  other.release();
  assert.equal(claims(f), 0);
}

// 5. The attacker's body is reparented/rebuilt during the grip: Headtaker stops posing it and cleans up
// without overwriting whatever now owns it. (A rejection raised while posing is acted on at the start of the
// next tick, like every other grip-stage rejection, so a pending kill still resolves.)
{
  const f = build();
  attach(f);
  f.enemyGroup.parent.remove(f.enemyGroup); // reparented by a rebuild/relocation
  f.enemyGroup.rotation.set(0, 2, 0.3);
  for (let i = 0; i < 3 && f.api.isActive(f.enemy); i++) f.api.update(f.enemy, 0.05, f.target);
  assert.equal(f.api.isActive(f.enemy), false, 'a displaced attacker body ends the grip');
  near(f.enemyGroup.rotation.y, 2, 'displaced body keeps its new yaw');
  near(f.enemyGroup.rotation.z, 0.3, 'displaced body keeps its new lean');
  assert.equal(claims(f), 0, 'no claim survives displacement');
}

console.log('PASS Headtaker attacker facing: scoped claim, exact handback, corpse/replacement/competing-owner safety');
