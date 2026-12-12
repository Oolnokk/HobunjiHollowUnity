#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');

const game = fs.readFileSync('docs/game.js', 'utf8'); // Verifies live dialogue staging, camera framing, and eye-contact ownership.
const config = fs.readFileSync('docs/config/scratchbones-config.js', 'utf8'); // Verifies the authored ordinary-dialogue camera side angle.
const weaponStances = fs.readFileSync('docs/js/weapon-tool-stances.js', 'utf8'); // Verifies holstered weapons stop contributing idle body yaw through the normal held-mode contract.

assert.match(
  game,
  /const cinematicActive = !!window\.CinematicCameraRuntime\?\.isActive\?\.\(\);[\s\S]{0,1600}currentPlayerStage\?\.\(\)[\s\S]{0,1600}kind: 'authored'/,
  'authored cinematic player staging must retain priority over ordinary dialogue presentation',
);
const dialogueContent = fs.readFileSync('docs/js/dialogue-content.js', 'utf8'); // Verifies camera-node swaps can refresh authored player blocking.
assert(
  game.includes("refreshDialogueStaging: () => { if (_dialogueWalker) beginNpcDialogueStaging(_dialogueWalker); }"),
  'mid-dialogue authored camera swaps must be able to refresh player blocking',
);
assert(
  dialogueContent.includes("if (node.cameraId && appliedDialogueCamera) deps?.refreshDialogueStaging?.();"),
  'dialogue node camera changes must immediately re-evaluate authored player staging',
);
assert.match(
  game,
  /npcDialogueStaging = null;[\s\S]{0,900}if \(!cinematicActive && walker\?\.rec\?\.id !== 'banubu'[^\n]*\)[\s\S]{0,400}DialogueCameraFraming\?\.begin\?\.\(THREE\.MathUtils\.degToRad\(interactionAzimuthDeg\)\)/,
  'ordinary dialogue must leave the player in place and start camera framing from the interaction-time camera angle, while Banubu bypasses the generic camera framing',
);
assert.match(config, /"cameraSideAngleDeg": 15/, 'ordinary dialogue camera offset must be authored as 15 degrees');
assert.match(
  game,
  /dialogueEntryCameraAzimuthDeg = THREE\.MathUtils\.radToDeg\(activeCameraAzimuthRad\(\)\);[\s\S]{0,500}activeCameraMode\s*=\s*npcDialogueCameraMode\(\);/,
  'dialogue must capture the real camera azimuth before switching into dialogue camera mode',
);
assert.match(
  fs.readFileSync('docs/js/dialogue-camera-framing.js', 'utf8'),
  /finite\(cfg\.cameraSideAngleDeg, 15\)/,
  'dialogue camera framing must swing at least the authored cameraSideAngleDeg around the NPC',
);
assert.doesNotMatch(
  game,
  /playerDiagonalOffsets\(\)[\s\S]{0,1200}npcDialogueStaging = \{ walker, targetX: target\.x, targetZ: target\.z \}/,
  'ordinary dialogue must not use the legacy top-down diagonal player staging path',
);

assert.match(
  game,
  /function _playerFaceWorldPosition\(\)[\s\S]{0,900}resolveSkinnedPixelWorldPosition\(playerAvatarGroup, centroid\)[\s\S]{0,500}CreatureHeadCache\?\.getHeadWorld/,
  'player dialogue eye contact must prioritize the same skinned head centroid as NPCs, with the legacy height estimate only as a fallback',
);
assert.match(
  game,
  /const playerFaceWorld = _playerFaceWorldPosition\(\);[\s\S]{0,300}let npcFaceWorld = _npcFaceWorldPosition\(walker\);/,
  'dialogue must resolve both participants actual face positions each frame',
);
assert.match(
  game,
  /const npcAimed = _aimNeckAtWorldPoint\([\s\S]{0,500}walker\.neckJoint[\s\S]{0,900}playerFaceWorld[\s\S]{0,1800}_aimNeckAtWorldPoint\([\s\S]{0,500}playerNeckJoint[\s\S]{0,900}npcFaceWorld/,
  'NPC and player necks must both aim at the other participant face height',
);
assert.match(
  game,
  /updatePlayerHeadAim\(\);[^\n]*\n\s*if \(dialogueOpen && !paused\) faceNpcDialogueParticipants\(\);/,
  'eye contact must publish after ordinary aiming every active dialogue frame',
);

assert.match(
  game,
  /function _aimNeckAtWorldPoint\([\s\S]{0,4200}compositor\.setSolvedEuler\(neckJoint, pitchDeg \* Math\.PI \/ 180, localYaw, 0, 'YXZ'\)/,
  'dialogue eye contact must author both neck pitch and yaw',
);
assert.match(
  game,
  /function updatePlayerHeadAim\(\)[\s\S]{0,1500}if \(dialogueOpen\) return;/,
  'normal player head/camera tracking must not overwrite dialogue neck yaw or pitch',
);

console.log('Dialogue presentation checks passed.');

assert.match(
  game,
  /function holsterToolForDialogue\(\)[\s\S]{0,600}heldMode === 'tool'[\s\S]{0,500}putAwayHeldEquipment\(\{ silent: true \}\)/,
  'dialogue must silently holster whichever tool or weapon is currently drawn',
);
assert.match(
  game,
  /function restoreToolAfterDialogue\(\)[\s\S]{0,900}setActiveTool\(snapshot\.tool, \{ silent: true \}\)[\s\S]{0,500}activeAction = snapshot\.action/,
  'dialogue close must restore the exact previously drawn tool/weapon and selected action',
);
assert.match(
  game,
  /dialogueEntryCameraAzimuthDeg = THREE\.MathUtils\.radToDeg\(activeCameraAzimuthRad\(\)\);[\s\S]{0,250}holsterToolForDialogue\(\);[\s\S]{0,250}dialogueOpen\s*=\s*true;/,
  'dialogue must holster before entering dialogue presentation state',
);
assert.match(
  game,
  /_npcDialogueEl\.setAttribute\('aria-hidden', 'true'\);[\s\S]{0,250}restoreToolAfterDialogue\(\);/,
  'dialogue close must redraw the prior tool/weapon automatically',
);
assert.match(
  game,
  /getActiveTool: \(\) => activeTool,[\s\S]{0,180}getHeldMode: \(\) => heldMode/,
  'WeaponToolStances must receive the shared held-mode state',
);
assert.match(
  weaponStances,
  /const heldMode = deps\?\.getHeldMode\?\.\(\);[\s\S]{0,500}heldMode !== 'tool'[\s\S]{0,500}reason = 'held-equipment-put-away'/,
  'holstering through heldMode must naturally remove weapon idle body yaw without a dialogue-specific yaw override',
);

console.log('Dialogue tool holster/restore checks passed.');

assert.match(
  game,
  /function applyNpcDialogueFacingExact\(walker, rawRot, lerp\)[\s\S]{0,1800}walker\.root\.rotation\.y = walker\.rot;/,
  'NPC dialogue body facing must bypass the camera-relative billboard deadzone',
);
assert.match(
  game,
  /if \(walker\.rec\?\.id !== 'banubu'\) applyNpcDialogueFacingExact\(walker, npcTargetRot/,
  'ordinary NPC dialogue must use exact face-to-player body yaw while Banubu keeps authored posing',
);

 // Exercise the actual dialogue face resolver rather than a copied formula.
{
  const vm = require('node:vm');
  const start = game.indexOf('function _finiteNpcFacePixel(pixel)');
  const end = game.indexOf('// Shared core behind _aimNeckAtEyeContact', start);
  const finiteStart = game.indexOf('function _finiteNpcFacePoint(point)');
  const finiteEnd = game.indexOf('\n      }', finiteStart) + '\n      }'.length;
  assert.ok(start >= 0 && end > start && finiteStart >= 0 && finiteEnd > finiteStart);
  const centroid = { x: 37, y: 19 }; // Off-center authored base-head pixel.
  const pose = { x: 8.2, y: 4.7, z: -1.6 }; // Actual skinned head after scaling, seating, etc.
  let sampled = 0, fallback = 0, result = pose, fallbackHeight = 3.76;
  const group = { userData: { neckRig: { available: true, headCentroidPx: centroid } } };
  const sandbox = {
    playerAvatarGroup: group, player: { x: 80, y: -10 },
    playerMesh: { position: { x: 8, y: 3, z: -1 } }, playerAvatarModelHeight: 1,
    THREE: { Vector3: class { constructor(x,y,z) { Object.assign(this,{x,y,z}); } } },
    window: {
      PNGPlaneAvatar: { resolveSkinnedPixelWorldPosition(root, pixel) {
        assert.equal(root, group); assert.equal(pixel, centroid); sampled++; return result;
      } },
      CreatureHeadCache: { getHeadWorld() { fallback++; return {worldY: fallbackHeight}; } },
    },
    _dialogueEyeWorldPosition(root, height) { return { x: root.x, y: root.y + height * .76, z: root.z }; },
  };
  const resolve = vm.runInNewContext(game.slice(finiteStart,finiteEnd)+'\n'+game.slice(start,end)+'\n_playerFaceWorldPosition',sandbox);
  assert.equal(resolve(), pose, 'NPC targets the actual 3D head position rather than a root-centered estimated height');
  assert.equal(sampled,1); assert.equal(fallback,0,'valid face never reads stale approximate cache');
  result = {x: 8.3, y: 5.1, z: -1.2};
  assert.equal(resolve(),result,'new pose updates all three target coordinates');
  result = {x: NaN, y: 4.7, z: -1.6};
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'invalid skin sample uses the safe cached estimate');
  result = {x: null, y: 4.7, z: -1.6};
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'null coordinates are not world-space zeroes');
  result = pose;
  group.userData.maskboundHeadHidden = true;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'hidden head does not target an invisible skinned face');
  group.userData.maskboundHeadHidden = false;
  group.userData.portraitDisposed = true;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'disposed avatar is never sampled');
  group.userData.portraitDisposed = false;
  centroid.y = null;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'invalid centroid never reaches the sampler');
  centroid.y = 19;
  group.userData.neckRig.available = false;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'unrigged loading portrait remains supported');
  fallbackHeight = null;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'null cached height falls back instead of looking at ground zero');
  sandbox.window.CreatureHeadCache = null;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'missing cache uses ordinary height fallback');
  console.log('Dialogue player face: skinned XYZ, moving pose, invalid sample and loading fallback passed.');
}

{
  // Execute the production NPC neck solver with a real off-axis direction.
  const vm = require('node:vm');
  class V {
    constructor(x,y,z){Object.assign(this,{x,y,z});}
    clone(){return new V(this.x,this.y,this.z);}
    sub(b){this.x-=b.x;this.y-=b.y;this.z-=b.z;return this;}
    lengthSq(){return this.x*this.x+this.y*this.y+this.z*this.z;}
  }
  function rot(x=0,y=0,z=0,order='XYZ'){
    return {x,y,z,order,set(a,b,c,d=this.order){Object.assign(this,{x:a,y:b,z:c,order:d});},clone(){return rot(this.x,this.y,this.z,this.order);},copy(r){this.set(r.x,r.y,r.z,r.order);}};
  }
  const neck={parent:{updateMatrixWorld(){},worldToLocal(v){return v;}},rotation:rot(),userData:{}};
  const actor={root:{position:new V(0,0,0)},avatarHeight:1,neckJoint:neck,rec:{id:'test'}};
  let locked=false, writesAllowed=true, captures=0;
  const window={PerpRotation:{},CharacterActionLocks:{isLocked(id,channel){return locked && id==='npc:test' && channel==='head';}},
    ActorRigCompositor:{canWriteSolvedTransform(){return writesAllowed;},setSolvedEuler(n,x,y,z,order){n.rotation.set(x,y,z,order);return true;},
      captureRenderTransforms(nodes,owner,undo){assert.equal(owner,'npc-dialogue-render-gaze');captures++;const before=neck.rotation.clone();undo.push(()=>neck.rotation.copy(before));return true;}}};
  const sandbox={window,THREE:{Vector3:V},camera:{position:new V(0,0,1)},
    _dialogueEyeWorldPosition(root,h){return new V(root.x,root.y+h*.76,root.z);}};
  const finiteStart=game.indexOf('function _finiteNpcFacePoint(point)');
  const finiteEnd=game.indexOf('\n      }',finiteStart)+'\n      }'.length;
  const aimStart=game.indexOf('function _aimNeckAtWorldPoint('),aimEnd=game.indexOf('function _aimNeckAtEyeContact(',aimStart);
  const lockStart=game.indexOf('function _dialogueNpcCanAim('),lockEnd=game.indexOf('// Keep the render-time inputs live',lockStart);
  const api=vm.runInNewContext(game.slice(finiteStart,finiteEnd)+'\n'+game.slice(aimStart,aimEnd)+'\n'+game.slice(lockStart,lockEnd)+'\n({aim:_aimNeckAtWorldPoint,canAim:_dialogueNpcCanAim})',sandbox);
  const target=new V(1,2,2),origin=new V(0,1,0);
  assert.equal(api.aim(neck,actor.root.position,1,target,65,45,null,origin,true),true);
  assert.equal(neck.rotation.order,'YXZ','combined yaw/pitch uses the same forward-axis order as the player');
  const {x:p,y:y}=neck.rotation;const forward=[Math.sin(y)*Math.cos(p),-Math.sin(p),Math.cos(y)*Math.cos(p)];
  const len=Math.sqrt(6);assert.ok(Math.hypot(forward[0]-1/len,forward[1]-1/len,forward[2]-2/len)<1e-10,'off-axis pitch/yaw reaches the actual target');
  assert.equal(api.aim(neck,actor.root.position,1,new V(0,20,-2),45,5,null,origin,true),true);
  assert.ok(Math.abs(neck.rotation.x)>Math.PI/4,'exact dialogue never clamps vertical gaze');
  assert.ok(Math.abs(neck.rotation.y)>Math.PI/2,'exact dialogue yaw is not clipped even if the body is locked');
  const before=neck.rotation.clone(),undo=[];
  assert.equal(api.aim(neck,actor.root.position,1,new V(0,0,3),65,45,null,origin,true,undo),true);
  assert.equal(captures,1);undo.reverse().forEach(fn=>fn());
  assert.deepEqual([neck.rotation.x,neck.rotation.y,neck.rotation.order],[before.x,before.y,before.order],'render-only NPC gaze restores original pose');
  writesAllowed=false;assert.equal(api.aim(neck,actor.root.position,1,target,65,45,null,origin,true,[]),false,'claimed neck is untouched');
  assert.equal(captures,1);writesAllowed=true;
  assert.equal(api.aim(neck,actor.root.position,1,new V(NaN,0,0),65,45,null,origin,true,[]),false);
  assert.equal(api.canAim(actor),true);locked=true;assert.equal(api.canAim(actor),false,'scoped head owner wins');
  locked=false;actor.rec.id='banubu';assert.equal(api.canAim(actor),false,'sleeping Banubu retains authored pose');
  console.log('Dialogue NPC gaze: exact local axes, render rollback, invalid targets and ownership passed.');
}
