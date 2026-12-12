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
  /const playerFaceWorld = _playerFaceWorldPosition\(\);[\s\S]{0,300}const npcFaceWorld = _npcFaceWorldPosition\(walker\);/,
  'dialogue must resolve both participants actual face positions each frame',
);
assert.match(
  game,
  /_aimNeckAtWorldPoint\([\s\S]{0,500}walker\.neckJoint[\s\S]{0,900}playerFaceWorld[\s\S]{0,1200}_aimNeckAtWorldPoint\([\s\S]{0,500}playerNeckJoint[\s\S]{0,900}npcFaceWorld/,
  'NPC and player necks must both aim at the other participant face height',
);
assert.match(
  game,
  /updatePlayerHeadAim\(\);[^\n]*\n\s*if \(dialogueOpen && !paused\) faceNpcDialogueParticipants\(\);/,
  'eye contact must publish after ordinary aiming every active dialogue frame',
);

assert.match(
  game,
  /function _aimNeckAtWorldPoint\([\s\S]{0,2400}compositor\.setSolvedEuler\(neckJoint, pitchDeg \* Math\.PI \/ 180, localYaw, 0\)/,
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
  const start = game.indexOf('function _playerFaceWorldPosition()');
  const end = game.indexOf('// Shared core behind _aimNeckAtEyeContact', start);
  const finiteStart = game.indexOf('function _finiteNpcFacePoint(point)');
  const finiteEnd = game.indexOf('\n      }', finiteStart) + '\n      }'.length;
  assert.ok(start >= 0 && end > start && finiteStart >= 0 && finiteEnd > finiteStart);
  const centroid = { x: 37, y: 19 }; // Off-center authored base-head pixel.
  const pose = { x: 8.2, y: 4.7, z: -1.6 }; // Actual skinned head after scaling, seating, etc.
  let sampled = 0, fallback = 0, result = pose;
  const group = { userData: { neckRig: { available: true, headCentroidPx: centroid } } };
  const sandbox = {
    playerAvatarGroup: group, player: { x: 80, y: -10 },
    playerMesh: { position: { x: 8, y: 3, z: -1 } }, playerAvatarModelHeight: 1,
    THREE: { Vector3: class { constructor(x,y,z) { Object.assign(this,{x,y,z}); } } },
    window: {
      PNGPlaneAvatar: { resolveSkinnedPixelWorldPosition(root, pixel) {
        assert.equal(root, group); assert.equal(pixel, centroid); sampled++; return result;
      } },
      CreatureHeadCache: { getHeadWorld() { fallback++; return {worldY: 3.76}; } },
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
  group.userData.neckRig.available = false;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'unrigged loading portrait remains supported');
  sandbox.window.CreatureHeadCache = null;
  assert.deepEqual({...resolve()},{x:8,y:3.76,z:-1},'missing cache uses ordinary height fallback');
  console.log('Dialogue player face: skinned XYZ, moving pose, invalid sample and loading fallback passed.');
}
