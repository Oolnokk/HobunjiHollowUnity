#!/usr/bin/env node
'use strict';

// After a spouse kiss (or festival dance) the dual-wield offhand weapon orbited the OPPOSITE way when the
// character turned. Cause: ActorRigCompositor's absolute pose session restored the player root with
// `quaternion.copy(base)`, which re-derives `rotation` as (PI, PI - yaw, PI) for any facing past +/-90 degrees.
// Gameplay writes only `playerMesh.rotation.y`, so every later yaw became PI - yaw and the body-frame the
// offhand is reflected across rotated against the main weapon.
//
// Runs the production rig-transform-layers.js and dual-wield-weapon-visuals.js against real three.js r128.
// The fast suite skips when optional three is absent; the regression-suite workflow installs three@0.128.0.
const assert = require('node:assert/strict');
const fs = require('node:fs');
let THREE;
try { THREE = require('three'); }
catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  console.log('skip - absolute session Euler restore (three not installed)');
  process.exit(0);
}

const load = (file, win) => new Function('window', 'globalThis', fs.readFileSync(`docs/js/${file}.js`, 'utf8'))(win, win);
const UP = new THREE.Vector3(0, 1, 0);
const wrapped = a => Math.atan2(Math.sin(a), Math.cos(a));

function claimAndKiss(session, node, kissYaw) {
  assert.equal(session.capture(node, ['position', 'quaternion']), true);
  node.quaternion.setFromAxisAngle(UP, kissYaw); // The kiss turns the root toward the spouse.
  session.stamp();
}

function worldYaw(node) {
  node.updateMatrixWorld(true);
  const q = new THREE.Quaternion();
  node.matrixWorld.decompose(new THREE.Vector3(), q, new THREE.Vector3());
  return 2 * Math.atan2(q.y, q.w);
}

// 1. The shared absolute session hands back the Euler gameplay was writing.
{
  const win = { THREE, performance };
  load('rig-transform-layers', win);
  for (const facing of [2.4, -2.4, 3.0, 0.5, -0.5, 1.2]) {
    const root = new THREE.Object3D();
    root.rotation.y = facing; // How game.js writes the body yaw.
    const session = win.ActorRigCompositor.createAbsoluteSession('spouse-kiss');
    claimAndKiss(session, root, -1.0);
    assert.deepEqual(session.release({ restoreUnaffectedProperties: true }), { restored: 2, skipped: 0 });
    assert.ok(Math.abs(root.rotation.x) < 1e-9 && Math.abs(root.rotation.z) < 1e-9,
      `facing ${facing}: restore must not leave PI X/Z Euler terms (got ${root.rotation.x}, ${root.rotation.z})`);
    for (const next of [facing, facing + 0.2, facing + 0.4]) {
      root.rotation.y = next; // The next frames write only rotation.y.
      assert.ok(Math.abs(wrapped(worldYaw(root) - next)) < 1e-6, `facing ${facing}: body yaw must follow rotation.y (${next})`);
    }
  }

  // A rotation that carried additive effects at capture still restores its clean baseline.
  const root = new THREE.Object3D();
  root.rotation.y = 2.4;
  const session = win.ActorRigCompositor.createAbsoluteSession('festival-wheel-dance');
  claimAndKiss(session, root, 0.3);
  const cleanBase = new THREE.Quaternion().setFromAxisAngle(UP, 2.4);
  session.release({ restoreUnaffectedProperties: true });
  assert.ok(Math.abs(1 - Math.abs(root.quaternion.dot(cleanBase))) < 1e-9, 'released rotation equals the claimed rotation');
}

// 2. Production dual-wield mirror: the offhand stays the reflection of the main weapon across the body after a kiss.
{
  const win = { THREE, performance };
  load('rig-transform-layers', win);
  const scene = new THREE.Scene();
  const player = new THREE.Object3D();
  const holder = new THREE.Group(); // Scene-level, like the runtime toolHolder.
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
  holder.add(plane);
  scene.add(player, holder);
  win.HobunjiHandToolGrips = { currentDualWieldAnimationState: () => ({ influence: 1, idleBlend: 1, offhandIdle: 0 }) };
  win.PlayerBodyTransformComposer = { getPlayerMesh: () => player, getPosteriorY: () => 0 };
  win.ProceduralHandAttachments = { gameDeps: { toolHolder: holder, playerMesh: player, getActiveTool: () => 'slot', toolMeshMap: new Map([['slot', plane.parent && { userData: { toolPlane: plane } }]]) } };
  win.WeaponToolStances = { getRuntimeState: () => ({ activeSlot: 'slot' }) };
  load('dual-wield-weapon-visuals', win);
  const dual = win.HobunjiDualWieldWeaponVisuals;

  const MAIN_SIDE = 0.3, FORWARD = 0.4; // The main weapon rides to the character's right/front, like a held stance.
  function placeHolder(facing) {
    const offset = new THREE.Vector3(MAIN_SIDE, 0, FORWARD).applyAxisAngle(UP, facing);
    holder.position.copy(player.position).add(offset);
    holder.quaternion.setFromAxisAngle(UP, facing);
    holder.updateMatrixWorld(true);
  }
  function offhandError(facing) {
    placeHolder(facing);
    dual.syncNow();
    const worldPosition = name => new THREE.Vector3().setFromMatrixPosition(plane.children.find(c => c.name === name).children[0].matrixWorld);
    const main = worldPosition('dual_wield_main_root'), off = worldPosition('dual_wield_off_root');
    const bodyRight = new THREE.Vector3(1, 0, 0).applyAxisAngle(UP, facing); // The character's true lateral axis, from the facing gameplay wrote.
    const reflected = main.clone().addScaledVector(bodyRight, -2 * main.clone().sub(player.position).dot(bodyRight));
    assert.ok(Math.abs(main.clone().sub(player.position).dot(bodyRight)) > 0.2, 'the main weapon is held to one side of the body');
    return { error: Math.hypot(off.x - reflected.x, off.z - reflected.z), state: dual.debugSnapshot() };
  }

  const facing = 2.4; // Past 90 degrees: the half of all headings that reproduced it.
  player.rotation.y = facing;
  const session = win.ActorRigCompositor.createAbsoluteSession('spouse-kiss');
  claimAndKiss(session, player, -1.0);
  session.release({ restoreUnaffectedProperties: true });
  for (const next of [facing, facing + 0.3, facing + 0.6, facing - 0.4]) {
    player.rotation.y = next;
    const { error, state } = offhandError(next);
    assert.ok(error < 0.05, `offhand must stay mirrored across the body at facing ${next} (off by ${error.toFixed(3)})`);
    assert.equal(state.bodyRootEulerFlipped, false, 'Pixel Probe reports a healthy body root');
    assert.ok(Math.abs(wrapped(state.reflectionFrameYawDeg * Math.PI / 180 - next)) < 0.01, 'reflection frame yaw follows the turn');
  }

  // The diagnostic must flag the broken state if it ever recurs from another writer.
  player.rotation.set(Math.PI, 0.74, Math.PI);
  placeHolder(2.4);
  dual.syncNow();
  assert.equal(dual.debugSnapshot().bodyRootEulerFlipped, true, 'a +/-180 degree X/Z root Euler is reported');
}

console.log('absolute session Euler restore: body yaw and dual-wield offhand mirror follow turns after a kiss/dance PASS');
