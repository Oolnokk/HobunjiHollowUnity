'use strict';
// A companion nearer the camera takes the player's depth writes away. The
// depth-only helper under the portrait must keep writing depth, or clear water
// paints over the whole character.
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const window = {};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/avatar-depth-priority.js'), 'utf8'), { window });

const mesh = (material, userData = {}) => ({ isMesh: true, name: '', material, userData });
const portrait = ['front', 'back'].map(side => ({ name: `npc_avatar_skinned_${side}_material`, depthWrite: true }));
const helper = portrait.map(m => ({ name: `${m.name}_depth`, depthWrite: true }));
const pants = { name: 'player-pants', depthWrite: true };
const meshes = [mesh(portrait), mesh(helper, { cloudForestAvatarDepthOccluder: true }), mesh(pants)];
const playerMesh = { position: { z: -5 }, children: [{ name: 'player_avatar', traverse: visit => meshes.forEach(visit) }] };
const dog = { id: 'dog', health: 1, areaId: 'farm', stableRole: 'companion',
  avatarRef: { frontPlane: mesh({ depthWrite: true }), group: { position: { z: -2 } } } };

class Vector3 {
  set(x = 0, y = 0, z = 0) { this.z = z; return this; }
  applyMatrix4() { return this; }
}
window.AvatarDepthPriority.init({ THREE: { Vector3 }, camera: {}, playerMesh,
  getCompanions: () => [dog], getPlayer: () => null, getCurrentArea: () => 'farm' });

window.AvatarDepthPriority.update(true);
assert.deepStrictEqual(portrait.map(m => m.depthWrite), [false, false], 'nearer companion takes portrait depth writes');
assert.deepStrictEqual(helper.map(m => m.depthWrite), [true, true], 'depth helper keeps writing depth');
assert.strictEqual(pants.depthWrite, true, 'garments are not portrait layers');

window.AvatarDepthPriority.update(false);
assert.deepStrictEqual(portrait.map(m => m.depthWrite), [true, true]);
console.log('avatar depth priority: ok');
