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


 // 3. Both real copies project their actual wrist onto the fixed shoulder's
// reach sphere. Verify preserved matrix linear terms and cached sync.
{
  let clock = 1000, influence = 1, idleBlend = 0;
  const win = { THREE, performance: { now: () => clock } };
  const scene = new THREE.Scene(), player = new THREE.Group(), holder = new THREE.Group();
  const plane = new THREE.Mesh(new THREE.PlaneGeometry(1, 2), new THREE.MeshBasicMaterial());
  plane.userData.toolPlane = plane;
  holder.add(plane); scene.add(player, holder);
  const avatar = new THREE.Group(); player.add(avatar);
  avatar.userData.armLengthBySide = { left: 0.6, right: 0.4 };
  const shoulders={left:new THREE.Vector3(-.2,.75,.1),right:new THREE.Vector3(.2,.75,-.04)};
  const rig={avatarRoot:avatar,parent:player,armLengthForSide:side=>avatar.userData.armLengthBySide[side],
    shoulderPositionLocal:(side,out)=>out.copy(shoulders[side])};
  const record = { avatarRoot: avatar, rig };
  win.HobunjiHandToolGrips = {
    currentDualWieldAnimationState: () => ({ influence, idleBlend, offhandIdle: influence ? 0 : 1 }),
  };
  win.PlayerBodyTransformComposer = { getPlayerMesh: () => player, getPosteriorY: () => 0 };
  win.ProceduralHandAttachments = { gameDeps: { toolHolder: holder, playerMesh: player, getActiveTool: () => 'weapon' } };
  win.WeaponToolStances = { getRuntimeState: () => ({ activeSlot: 'weapon' }), poses: {} };
  load('species-pose-scaling', win);
  load('dual-wield-weapon-visuals', win);
  const dual = win.HobunjiDualWieldWeaponVisuals;
  const scaler = win.HobunjiSpeciesPoseScale;
  const localGrip = new THREE.Vector3(0.12, -0.4, 0.03);
  const nearVector = (a, b, msg) => assert.ok(a.distanceTo(b) < 1e-7, msg + ': ' + a.toArray() + ' vs ' + b.toArray());

  function checkPose(yaw,pose,left,right,scaleY=1){
    avatar.userData.armLengthBySide={left,right};
    player.rotation.y=yaw;player.scale.set(.83,scaleY,1.12);
    holder.position.copy(player.position).add(pose.clone().applyAxisAngle(UP,yaw));
    holder.quaternion.setFromEuler(new THREE.Euler(.3,yaw+.1,-.2,'YXZ'));
    scene.updateMatrixWorld(true);clock+=90;
    dual.teardown();const state=dual.syncNow(record);
    const solve={dualWieldSynced:true,dualWieldRecord:record,dualWieldState:state,clearancePrepared:true};
    const raw={position:plane.localToWorld(localGrip.clone()),quaternion:plane.getWorldQuaternion(new THREE.Quaternion())};
    const syncs=dual.syncStats().syncs;
    const main=dual.transformSocketForHand(record,'right',raw,solve),off=dual.transformSocketForHand(record,'left',raw,solve);
    const grips={right:main,left:off},weapons={right:state.mainMesh,left:state.offMesh},points={};
    for(const side of ['right','left']){
      const socket=grips[side],weapon=weapons[side],base=weapon.matrixWorld.clone();
      socket.position.add(new THREE.Vector3(.015,-.012,.019)); // Include generic palm-mode position.
      points[side]=weapon.worldToLocal(socket.position.clone());
      const desired=player.worldToLocal(socket.position.clone()),expected=desired.clone();
      const distance=desired.distanceTo(shoulders[side]),limit=avatar.userData.armLengthBySide[side];
      if(Number.isFinite(limit)&&limit>0&&distance>limit)expected.sub(shoulders[side]).multiplyScalar(limit/distance).add(shoulders[side]);
      const q=socket.quaternion.clone();
      dual.constrainSocketReach(record,side,socket,solve);
      nearVector(player.worldToLocal(socket.position.clone()),expected,'nearest reachable '+side+' wrist');
      nearVector(weapon.localToWorld(points[side].clone()),socket.position,'weapon follows actual '+side+' wrist');
      assert.ok(Math.abs(socket.quaternion.dot(q))>1-1e-9,'reach leaves wrist orientation unchanged');
      for(let i=0;i<12;i++)assert.ok(Math.abs(weapon.matrixWorld.elements[i]-base.elements[i])<1e-8,'only the matrix translation column changes');
      const diag=dual.debugSnapshot().armReach[side];
      if(Number.isFinite(limit)&&limit>0)assert.ok(diag.after<=limit+1e-8,'fixed shoulder reach satisfied');
      if(!Number.isFinite(limit)||distance<=limit)nearVector(new THREE.Vector3(...diag.offsetWorld),new THREE.Vector3(),'reachable/unknown grip remains authored');
    }
    assert.equal(dual.syncStats().syncs,syncs,'one prepared dual solve');
    const repeated=dual.syncNow(record);
    for(const side of ['right','left'])nearVector((side==='right'?repeated.mainMesh:repeated.offMesh).localToWorld(points[side].clone()),grips[side].position,'cached sync stable '+side);
    assert.ok(shoulders.left.equals(new THREE.Vector3(-.2,.75,.1))&&shoulders.right.equals(new THREE.Vector3(.2,.75,-.04)),'neither shoulder anchor moves');
  }
  for(const yaw of [-2.1,0,1.4]){
    checkPose(yaw,new THREE.Vector3(.4,.4,.3),.6,.4);
    checkPose(yaw,new THREE.Vector3(.3,1.1,-.2),.4,.6,1.5);
    checkPose(yaw,new THREE.Vector3(.3,.55,.6),.5,.5,.7);
    checkPose(yaw,new THREE.Vector3(.5,.8,-.4),undefined,.5);
    checkPose(yaw,new THREE.Vector3(.3,.8,.1),3,3);
  }
  idleBlend=1;checkPose(.8,new THREE.Vector3(.3,.55,.6),.7,.3,1.2);
  player.scale.set(1,1,1);

  // Invisible independently authored offhand: remove the *scaled* source
  // displacement and add the scaled counterpart. Short and tall species,
  // unequal axis scales and nonzero facing must use the same mathematics.
  influence = 0;
  const mainPose = { x: .2, y: .3, z: -.4, pitch: 0, yaw: 0, roll: 0 };
  const otherPose = { x: -.3, y: -.1, z: .5, pitch: 0, yaw: 0, roll: 0 };
  win.WeaponToolStances.poses.lightWeapon = mainPose;
  win.SharedAttackPose = { IDLE_OFFHAND_POSE: otherPose };
  for (const axes of [{ x: .4, y: .5, z: .6 }, { x: 1.3, y: 1.7, z: .8 }]) {
    for (const yaw of [0, 1.7, -2.4]) {
      clock += 90;
      player.rotation.y = yaw;
      const base = new THREE.Vector3(.3, .8, .1);
      const source = base.clone().add(new THREE.Vector3(mainPose.x * axes.x, mainPose.y * axes.y, mainPose.z * axes.z));
      holder.position.copy(source.applyAxisAngle(UP, yaw)).add(player.position);
      holder.quaternion.setFromAxisAngle(UP, yaw);
      scaler.recordPoseDisplacementAxes(holder.position, axes.x, axes.y, axes.z);
      dual.setCarriedPose(mainPose);
      scene.updateMatrixWorld(true);
      const state = dual.syncNow(record);
      const expected = new THREE.Vector3(-base.x + otherPose.x * axes.x, base.y + otherPose.y * axes.y, base.z + otherPose.z * axes.z).applyAxisAngle(UP, yaw).add(player.position);
      nearVector(state.offMesh.getWorldPosition(new THREE.Vector3()), expected, 'independent offhand stance uses exact source orbit axes');
      assert.equal(state.offMesh.visible, false, 'socket-only copy stays invisible');
    }
  }
  // The live idle bake takes priority over a still-fresh attack sample.
  // A non-unit weapon scale and displaced child must survive the counterpart
  // transfer: the holder pivot is not the same as the rendered weapon center.
  const bakedIdle = { x: -.13, y: .21, z: .15, pitch: 0, yaw: 0, roll: 0 };
  win.WeaponToolStances.lastBakedIdlePose = () => bakedIdle;
  player.rotation.y = 0;
  holder.scale.setScalar(1.7);
  plane.position.set(.11, -.2, .07);
  const idleBase = new THREE.Vector3(.3, .8, .1);
  const idleAxes = { x: .5, y: .65, z: .8 };
  holder.position.copy(idleBase).add(new THREE.Vector3(bakedIdle.x * idleAxes.x, bakedIdle.y * idleAxes.y, bakedIdle.z * idleAxes.z));
  holder.quaternion.identity();
  scaler.recordPoseDisplacementAxes(holder.position, idleAxes.x, idleAxes.y, idleAxes.z);
  dual.setCarriedPose(mainPose); // Intentionally different stale sample.
  scene.updateMatrixWorld(true);
  let state = dual.syncNow(record);
  const desiredIdle = new THREE.Vector3(-idleBase.x + otherPose.x * idleAxes.x, idleBase.y + otherPose.y * idleAxes.y, idleBase.z + otherPose.z * idleAxes.z)
    .addScaledVector(plane.position, holder.scale.x);
  nearVector(state.offMesh.getWorldPosition(new THREE.Vector3()), desiredIdle, 'baked idle pose and non-unit child offset are preserved');
  nearVector(state.offMesh.getWorldScale(new THREE.Vector3()), new THREE.Vector3(1.7,1.7,1.7), 'derived holder preserves weapon scale');

  // Visible copies retain the original portrait-frame reflection, not an additional aim-frame yaw.
  const enemy = new THREE.Group(), enemyHolder = new THREE.Group();
  const enemyPlane = new THREE.Mesh(new THREE.PlaneGeometry(1,1), new THREE.MeshBasicMaterial());
  enemyPlane.userData.toolPlane = enemyPlane;
  enemyHolder.add(enemyPlane); scene.add(enemy, enemyHolder);
  enemy.userData.proceduralHandToolHolder = enemyHolder;
  enemy.userData.proceduralHandAnimationGrip = { dualWieldInfluence: 1, dualWieldIdleBlend: 1 };
  enemy.userData.poseFrameYawOffsetRad = .7;
  enemy.userData.armLengthBySide = { left: .4, right: .4 };
  enemy.position.set(3,0,2);
  const enemyRecord = { avatarRoot: enemy, rig: { avatarRoot: enemy, parent: enemy } };
  for (const yaw of [-1.7, .2, 2.3]) {
    enemy.rotation.y = yaw - enemy.userData.poseFrameYawOffsetRad;
    enemyHolder.position.copy(enemy.position).add(new THREE.Vector3(.4, .8, .2).applyAxisAngle(UP, yaw));
    enemyHolder.quaternion.setFromAxisAngle(UP, yaw);
    scene.updateMatrixWorld(true);
    state = dual.syncNow(enemyRecord);
    const mainPoint = state.mainMesh.getWorldPosition(new THREE.Vector3());
    const right = new THREE.Vector3(1,0,0).applyAxisAngle(UP, enemy.rotation.y);
    const expected = mainPoint.clone().addScaledVector(right, -2 * mainPoint.clone().sub(enemy.position).dot(right));
    nearVector(state.offMesh.getWorldPosition(new THREE.Vector3()), expected, 'visible hostile reflection retains portrait yaw');
  }
  console.log('fixed-shoulder reach: both translated clones, preserved angles, independent stance and cached sync passed');
}

console.log('absolute session Euler restore: body yaw and dual-wield offhand mirror follow turns after a kiss/dance PASS');
