'use strict';
// NPCs carrying a cup, bowl or bottle must hold it in front of them within their own arm's reach, and a sip must
// lift from and return to that hold. The drink clip's Neutral is mouth-relative at a fixed distance, so idling in
// it put festival drinks far to the side and at the floor on short characters.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const window = { performance };
window.window = window; window.self = window;
const context = vm.createContext({ window, self: window, console, performance, setTimeout, clearTimeout });
vm.runInContext(fs.readFileSync('docs/vendor/three/three.global.min.js', 'utf8'), context);
const THREE = window.THREE || context.THREE;
vm.runInContext(fs.readFileSync('docs/js/npc-drink-interaction.js', 'utf8'), context);
const drink = window.NpcDrinkInteraction;

const clip = { durationS: 1, windupFrac: 0.38, strikeFrac: 0.62, holdFrac: 0.78 };
drink.init({
  THREE, getDrinkAnimation: () => clip, getCurrentArea: () => 'town', getItemDef: () => ({}),
  poseAt: (_, t) => ({ x: -0.45, y: -0.42 + (t > 0.3 && t < 0.8 ? 0.6 : 0), z: 0.06, pitch: 10, yaw: 0, roll: 0, bodyYaw: 0 }), // Far to the side and low, like the real Neutral.
  actionLocks: { isLocked: () => false, acquire: () => ({ release() {} }) },
  clamp: (v, a, b) => Math.max(a, Math.min(b, v)),
  makeBottlePlane: () => new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.3), new THREE.MeshBasicMaterial()),
  disposeBottlePlane: (plane, parent) => parent?.remove(plane),
});

function character(reach, shoulderY, withRig = true) {
  const root = new THREE.Group(), body = new THREE.Group(), avatarGroup = new THREE.Group();
  root.position.set(4, 1, -3); root.rotation.y = 0.8; body.scale.setScalar(1.3);
  new THREE.Group().add(root); root.add(body); body.add(avatarGroup);
  const shoulder = new THREE.Vector3(-0.18, shoulderY, 0);
  const rig = { parent: body, armLengthForSide: () => reach, shoulderPositionLocal: (_, out) => out.copy(shoulder) };
  Object.assign(avatarGroup.userData, { portraitModelWidth: 0.7, portraitModelHeight: 0.7, handAttachY: 0.1, proceduralHandParent: body });
  if (withRig) avatarGroup.userData.proceduralHandRig = rig;
  return { root, avatarGroup, rig, shoulder, area: 'town', rec: { id: 'npc' } };
}
function grip(c) { // Where the hand goes, in the hand rig's space.
  const target = drink.heldItemTarget(c.root);
  target.holder.updateWorldMatrix(true, false);
  return c.rig.parent.worldToLocal(target.holder.localToWorld(new THREE.Vector3(0, 0, target.height * target.neckFraction)));
}
const carry = c => drink.setAmbientCarry({ ownerId: 'cup', root: c.root, avatarGroup: c.avatarGroup, itemKey: 'festival_cup' });
function checkRest(c, reach, label) {
  const g = grip(c);
  assert.ok(g.distanceTo(c.shoulder) <= reach, `${label}: hand ${g.distanceTo(c.shoulder)} is within reach ${reach}`);
  assert.ok(g.z > c.shoulder.z + reach * 0.3, `${label}: held in front of the body`);
  assert.ok(g.y > c.shoulder.y - reach && g.y > 0, `${label}: clear of the floor`);
  return g;
}

for (const [reach, shoulderY] of [[0.19, 0.21], [0.3, 0.6], [0.5, 0.7]]) {
  const c = character(reach, shoulderY), label = `arm ${reach}`;
  assert.equal(carry(c), true);
  const rest = checkRest(c, reach, label);
  assert.ok(drink.playAutonomous(c, 'festival_cup', () => {}) > 0);
  assert.ok(grip(c).distanceTo(rest) < 1e-6, label + ': a sip starts from the cup already in hand');
  drink.update(0.5);
  assert.ok(grip(c).distanceTo(rest) > 0.05, label + ': the sip still moves');
  drink.update(0.499);
  assert.ok(grip(c).distanceTo(rest) < 0.01, label + ': the sip returns to the resting hold');
  drink.update(0.1);
  drink.clearAmbientCarry('cup');
}
// An item attached before the hand rig exists is re-posed once the rig arrives.
const late = character(0.19, 0.21, false);
carry(late); late.avatarGroup.userData.proceduralHandRig = late.rig; carry(late);
checkRest(late, 0.19, 'late rig');
console.log('npc carried vessel reach: ok');
