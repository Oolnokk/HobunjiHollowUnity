'use strict';

const assert = require('node:assert/strict'); // Checks the live solver's positions and angles.
const fs = require('node:fs'); // Reads the actual game-owned camera implementation.
const vm = require('node:vm'); // Runs camera math without loading the full renderer.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Source for both terrain and mesh collision solves.
const start = game.indexOf('      const CAMERA_FLOOR_CLEARANCE ='); // Begins at the solver's shared constants and smoothing state.
const end = game.indexOf('      // How far under a tree canopy', start); // Ends after the complete game-owned boom implementation.
assert.ok(start >= 0 && end > start, 'live camera solver must be available');
const context = vm.createContext({
  activeCameraMode: 'shoulderSurf', SHOULDER_SURF_MODE: 'shoulderSurf',
  cutscenePreviewActive: false, dialogueZoomActive: () => false,
  camTargetY: 0, _playerGroundY: () => 0,
  activeSurfaceYAtWorld: () => 0,
  currentArea: 'farm', _isBuildingArea: () => false,
  currentAreaOcclusionMeshes: () => [],
  performance: { now: () => 1000 },
  THREE: { MathUtils: { degToRad: degrees => degrees * Math.PI / 180 } },
  clampCameraPitchOffsetDeg: (value, baseAngleDeg = 9) => Math.max(-90 - baseAngleDeg, Math.min(90 - baseAngleDeg, Number(value) || 0)), // Mirrors the production absolute-vertical clamp for the extracted camera update.
  window: { FormatUtils: { clamp: (n, lo, hi) => Math.max(lo, Math.min(hi, n)) } },
  _cameraOcclusionOriginVec: { set() { return this; } },
  _cameraOcclusionDirVec: { set() { return this; } },
  _cameraOcclusionRaycaster: { set() {}, intersectObjects: () => [] },
}); // Supplies only existing game dependencies, with controllable terrain and walls.
vm.runInContext(fs.readFileSync('docs/js/world-collision.js', 'utf8'), context); // Shared analytical geometry dependency.
vm.runInContext(fs.readFileSync('docs/js/camera-tile-collision.js', 'utf8'), context); // Grid boom collision lives in its own module (window.CameraTileCollision).
vm.runInContext(game.slice(start, end) + '\nthis.solve = occlusionSafeCameraPosition; this.debug = () => _cameraBoomDebug;', context);

function aim(height, pitch, distance = 1.3, x = 0, z = 0) {
  const angle = pitch * Math.PI / 180; // Converts requested upward pitch to the target-to-camera ray.
  return context.solve(x, height, z, x, height - Math.sin(angle) * distance, z + Math.cos(angle) * distance);
}
function pitchOf(position, height, x = 0, z = 0) {
  return Math.atan2(height - position.y, Math.hypot(position.x - x, position.z - z)) * 180 / Math.PI;
}

for (const height of [0.04, 0.1, 0.15, 0.2, 0.465, 0.62, 0.95]) {
  let previousDistance = Infinity; // Verifies the boom slides progressively closer as upward pitch increases.
  for (const pitch of [0, 5, 15, 30, 45, 60, 76, 85, 89, 90]) {
    const result = aim(height, pitch); // Executes the complete wall/ground solver for short and reference characters.
    const boom = context.debug(); // Reads the same values delivered to mobile Pixel Probe.
    if (!boom.bodyLimited) assert.ok(Math.abs(pitchOf(result, height) - pitch) < 1e-7, `height ${height}: preserves ${pitch} degree upward aim before reaching the player`);
    assert.ok(Math.hypot(result.x, result.z) >= boom.minimumSetbackTiles - 1e-9, 'terrain cannot retract the camera into the player');
    assert.ok(result.y >= boom.floorY + boom.floorClearance - 1e-9, 'camera stays above terrain');
    assert.ok(boom.solvedDistance > 0, 'short characters never collapse onto the look target');
    assert.ok(boom.solvedDistance <= previousDistance + 1e-6, 'greater upward pitch brings camera closer');
    previousDistance = boom.solvedDistance;
  }
}

for (const height of [0.15, 0.465, 0.95]) {
  for (const pitch of [85, 89, 90]) {
    const angle = pitch * Math.PI / 180; // Camera above the target looks down by the requested absolute angle.
    const result = context.solve(0, height, 0, 0, height + Math.sin(angle) * 1.3, Math.cos(angle) * 1.3);
    const solvedDownPitch = Math.atan2(result.y - height, Math.hypot(result.x, result.z)) * 180 / Math.PI;
    assert.ok(Math.abs(solvedDownPitch - pitch) < 1e-7, `height ${height}: preserves ${pitch} degree downward aim`);
  }
}

context.currentAreaOcclusionMeshes = () => [{}];
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: 0.48 }];
const wallResult = aim(0.465, 20); // Exercises outdoor walls inside the old three-tile minimum.
assert.ok(Math.abs(wallResult.z - .8) < 1e-9 && context.debug().bodyLimited, 'outdoor wall zoom stops at the earlier collision zoom cap');
assert.ok(Math.abs(pitchOf(wallResult, 0.465) - 20) < 1e-7, 'wall collision preserves upward aim instead of lifting the camera');
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: 0.15 }];
const nearWall = aim(0.15, 0, 0.3); // A zoomed boom shorter than half a tile must still raycast walls.
assert.ok(Math.abs(nearWall.z - .3) < 1e-9, 'near walls cannot push a short boom into the player');
context.currentAreaOcclusionMeshes = () => [];
context.performance.now = () => 1100;
const recovering = aim(0.15, 0, 1.3); // The new zoom cap is enforced even when a previously intentional 0.3-tile view zooms back out.
assert.ok(recovering.z >= .8 - 1e-9 && recovering.z < 1.3, 'recovery first respects the new 0.8-tile minimum without jumping to the full requested boom');
context.performance.now = () => 1200;
const recoveringFurther = aim(0.15, 0, 1.3); // Once above that minimum, the ordinary unobstructed outward recovery remains eased.
assert.ok(recoveringFurther.z > recovering.z && recoveringFurther.z < 1.3, 'unobstructed wall recovery continues smoothly past the collision cap');
vm.runInContext('_seatedOcclusionDistance = null; _seatedOcclusionUpdatedAt = 0;', context);

context.activeSurfaceYAtWorld = (x, z) => 2 + z * 0.3;
context.camTargetY = 2;
const rampResult = aim(2.15, 30); // Elevated rising ramp should stop the camera at local terrain, preserving its angle.
assert.ok(rampResult.y >= context.activeSurfaceYAtWorld(rampResult.x, rampResult.z) + context.debug().floorClearance - 1e-9);
assert.ok(context.debug().bodyLimited || Math.abs(pitchOf(rampResult, 2.15) - 30) < 1e-7);
context.activeSurfaceYAtWorld = (x, z) => z >= 0.3 && z < 0.65 ? 0.5 : 0;
context.camTargetY = 0;
const ridgeResult = aim(0.4, 0); // Checks the whole boom: its endpoint is clear but an intervening raised tile blocks it.
assert.ok(context.debug().groundLimited && context.debug().bodyLimited, 'an intervening ridge reaches the body setback before the camera can retract farther');
assert.ok(ridgeResult.y >= context.debug().floorY + context.debug().floorClearance - 1e-9, 'the capped camera stays above the ridge');
context.activeSurfaceYAtWorld = (x, z) => -z;
const downhillResult = aim(0.15, 30); // Descending terrain provides more clearance than the player's own ground plane.
assert.ok(Math.abs(Math.hypot(downhillResult.z, downhillResult.y - 0.15) - 1.3) < 1e-9, 'downhill terrain allows the full boom');

context.activeCameraMode = 'seated';
context.activeSurfaceYAtWorld = () => 0;
const seatedResult = aim(0.9, 30); // Existing seated floor behavior remains compatible with its wall-side search.
assert.ok(Math.abs(pitchOf(seatedResult, 0.9) - 30) < 1e-7);
assert.equal(context.debug(), null, 'scripted/seated cameras do not report a manual shoulder solve');
// The minimum body setback must yield to a close ruin wall after framing.
context.currentArea = 'map_i_dev_random_ruin';
context._isBuildingArea = area => area === 'map_i_dev_random_ruin';
context.activeCameraMode = 'shoulderSurf';
context.currentAreaOcclusionMeshes = () => [{}];
context.camTargetX = 0;
context.camTargetZ = 0;
context.s_shoulderSurfOffsetH_current = 0;
context._cameraOcclusionRaycaster.intersectObjects = function() {
  return this.far >= 0.28 ? [{ distance: 0.28 }] : [];
};
const ruinWall = aim(0.62, 0);
assert.ok(ruinWall.z > 0 && ruinWall.z < 0.28, 'final shoulder framing stays inside the ruin wall');
assert.equal(context.debug().directHitDistance, 0.28, 'the mobile camera readout includes the final ruin wall hit');
context.currentArea = 'farm';
context._isBuildingArea = () => false;
context.currentAreaOcclusionMeshes = () => [];

// Execute the normal camera update too, so the actual input-to-solver path,
// lowered offset guard, and near-plane behavior are covered together.
const updateStart = game.indexOf('      function updateCameraPosition() {'); // Locates the real gameplay camera integration.
const updateEnd = game.indexOf('      updateCameraPosition();', updateStart); // Excludes boot-time invocation after the function.
const mode = { distanceTiles: 1.3, angleFromGroundDeg: 9, targetYOffsetTiles: 0.15, fovDeg: 55, ignoreGlobalZoom: true }; // Representative short-character Shoulder Cam framing.
const camera = {
  position: { set(x, y, z) { this.x = x; this.y = y; this.z = z; } },
  lookAt(x, y, z) { this.target = { x, y, z }; },
  updateProjectionMatrix() {},
}; // Records the final camera pose and projection parameters without WebGL.
Object.assign(context, {
  activeCameraMode: 'shoulderSurf', camera,
  applyAuthoredCinematicCamera: () => false, cameraModeConfig: () => mode,
  cameraContainerAspect: () => 1, camTargetX: 0, camTargetY: 0, camTargetZ: 0,
  cameraAngleOffsetDeg: -85, cameraAzimuthOffsetDeg: 0, s_zoomScale: 1.5,
  portraitAim: null, dialoguePortraitCameraAim: () => null,
  s_shoulderSurfOffsetH_current: 0, s_shoulderSurfOffsetV_current: 0,
  _lastCameraLookPoint: { set() {}, copy() {} }, meleeAttackFacingCommit:null, meleeAttackCurrentlyActive:()=>false,
});
vm.runInContext(game.slice(updateStart, updateEnd) + '\nthis.updateCamera = updateCameraPosition;', context);
context.updateCamera();
const normalLook = {...camera.target};
context.meleeAttackFacingCommit = {rearAimPoint:{x:-2,y:.8,z:3}};
context.meleeAttackCurrentlyActive = ()=>true;
context.updateCamera();
assert.deepEqual(camera.target,{x:-2,y:.8,z:3},'active reversal owns the actual camera look target');
context.meleeAttackCurrentlyActive = ()=>false;
context.updateCamera();
assert.deepEqual(camera.target,normalLook,'inactive reversal restores the collision-adjusted camera look target');
context.meleeAttackFacingCommit = null;
assert.ok(!context.debug().bodyLimited && context.debug().groundLimited && camera.position.z < .1, 'maximum upward pitch retracts close to the head instead of enforcing the old 0.3-tile setback');
assert.ok(Math.abs(pitchOf(camera.position, camera.target.y, camera.target.x, camera.target.z) - 76) < 1e-5, 'the final rendered camera retains the requested 76-degree upward aim');
assert.ok(camera.near < 0.1 && camera.near < context.debug().solvedDistance, 'near plane shrinks when the camera approaches the character');
context.s_shoulderSurfOffsetV_current = -0.4;
context.updateCamera();
assert.equal(camera.target.y, 0.04, 'a lowered Settings offset cannot bury the aim target');
assert.ok(!context.debug().bodyLimited && context.debug().groundLimited && camera.position.z < .02, 'lowered offsets retain vertical aim by allowing the camera to tuck closer to the head');
assert.ok(Math.abs(pitchOf(camera.position, camera.target.y, camera.target.x, camera.target.z) - 76) < 1e-5, 'lowered target offsets still preserve the requested upward angle');
context.activeCameraMode = 'default';
context.updateCamera();
assert.equal(camera.near, 0.1, 'switching camera modes restores the normal near plane');

// A fixed WORLD-space radial clearance ring must give the same camera distance
// at 0, 3, 90 and 180 degrees, even with one nearby wall only to the EAST.
context.currentArea = 'map_i_test_corridor';
context._isBuildingArea = area => area === 'map_i_test_corridor';
context.activeCameraMode = 'shoulderSurf';
context.activeSurfaceYAtWorld = () => 0;
context.camTargetY = 0;
let corridorWallDistance = 0.7;
let corridorClock = 2000;
let ringRaycasts = 0;
context.performance.now = () => corridorClock;
context._cameraOcclusionDirVec.set = function(x, y, z) { Object.assign(this, {x, y, z}); return this; };
context._cameraOcclusionRaycaster.set = function(origin, dir) { this.lastDir = {x: dir.x, y: dir.y, z: dir.z}; };
context._cameraOcclusionRaycaster.intersectObjects = function() {
  ringRaycasts++;
  return corridorWallDistance != null && this.lastDir.x > 0.7 ? [{ distance: corridorWallDistance }] : [];
};
context.currentAreaOcclusionMeshes = () => [{}];
function corridorAim(deg, targetX = 0) {
  const az = deg * Math.PI / 180;
  const targetY = 0.62;
  const radius = 2.6 / 1.5;
  const y = targetY + Math.sin(9 * Math.PI / 180) * radius;
  context.camTargetX = targetX; context.camTargetZ = 0; // The true character center is the radial ring anchor, even when the shoulder offset turns.
  const side = Number(context.s_shoulderSurfOffsetH_current) || 0;
  const lookAtX = targetX + Math.cos(az) * side;
  const lookAtZ = -Math.sin(az) * side;
  return context.solve(lookAtX, targetY, lookAtZ,
    lookAtX + Math.sin(az) * Math.cos(9 * Math.PI / 180) * radius,
    y, lookAtZ + Math.cos(az) * Math.cos(9 * Math.PI / 180) * radius);
}
const requestedCorridorDist = 2.6 / 1.5;
const corridorBefore = corridorAim(0);
const measuredDistance = Math.hypot(corridorBefore.x, corridorBefore.y - .62, corridorBefore.z);
assert.ok(Math.abs(measuredDistance - .8 / Math.cos(9 * Math.PI / 180)) < 1e-6, 'the east wall respects the earlier body cap when the camera faces north');
assert.equal(ringRaycasts, 16, 'the radial ring is sampled once with 16 fixed world-space spokes');
assert.equal(context.debug().radialCamera.rays, 16, 'diagnostics report the sampled radial clearance');
assert.ok(context.debug().corridorReframe, 'the game reports that its shared indoor radius is active');
for (const yaw of [3, 90, 180, 270]) {
  corridorClock += 16;
  const turned = corridorAim(yaw);
  assert.ok(Math.abs(Math.hypot(turned.x, turned.y - .62, turned.z) - measuredDistance) < 1e-6,
    `turning to ${yaw} degrees cannot change the shared camera zoom`);
  assert.ok(Math.abs(Math.atan2(turned.y - .62, Math.hypot(turned.x, turned.z)) - 9 * Math.PI / 180) < 1e-7,
    'radial zoom preserves the authored 9-degree camera pitch');
  assert.equal(ringRaycasts, 16, 'turning in place uses the cached radial measurement instead of raycasting again');
}
// After the wall leaves, the ring is resampled on its time budget and eases
// OUTWARD. Turning alone must neither reset that recovery nor create a zoom.
corridorWallDistance = null;
corridorClock += 130;
const corridorRecovering = corridorAim(0);
const recoveryDistance = Math.hypot(corridorRecovering.x, corridorRecovering.y - .62, corridorRecovering.z);
assert.ok(recoveryDistance > measuredDistance && recoveryDistance < requestedCorridorDist,
  'the camera smoothly regains zoom distance after the obstruction clears');
assert.equal(ringRaycasts, 32, 'the ring updates once after the 120ms sampling interval');
corridorClock += 16;
const recoveryTurn = corridorAim(180);
assert.ok(Math.hypot(recoveryTurn.x, recoveryTurn.y - .62, recoveryTurn.z) >= recoveryDistance,
  'yaw changes do not trigger an inward collision jump during radial recovery');
assert.equal(ringRaycasts, 32, 'rotating during recovery requires no new wall probes');
corridorWallDistance = 0.7;
corridorClock += 130;
const blockedAgain = corridorAim(90);
assert.ok(Math.abs(Math.hypot(blockedAgain.x, blockedAgain.y - .62, blockedAgain.z) - measuredDistance) < 1e-6,
  'the reappearing obstacle clamps all yaw directions immediately');
assert.equal(ringRaycasts, 48, 'the ring samples again when the wall reappears');
// A changed target position invalidates the ring even before the timer elapses.
corridorClock += 16;
corridorAim(90, 0.2);
assert.equal(ringRaycasts, 64, 'player translation refreshes the radial measurement');
// Rotating a nonzero shoulder-camera offset moves the look-at point in
// world space; the radial clearance must STILL follow the character center.
context.s_shoulderSurfOffsetH_current = 0.14;
corridorClock += 130;
const shifted0 = corridorAim(0, 0);
const shiftedDist = Math.hypot(shifted0.x - shifted0.lookAtX, shifted0.y - .62, shifted0.z - shifted0.lookAtZ); // Compare boom reach relative to its recentered aim pivot.
const callsWithShift = ringRaycasts;
for (const yaw of [45, 90, 180]) {
  corridorClock += 16;
  const a = yaw * Math.PI / 180;
  const shifted = corridorAim(yaw);
  assert.ok(Math.abs(Math.hypot(shifted.x - shifted.lookAtX, shifted.y - .62, shifted.z - shifted.lookAtZ) - shiftedDist) < 1e-6,
    'rotating the shoulder offset cannot move the ring or change radial zoom');
  assert.equal(ringRaycasts, callsWithShift, 'rotating the shoulder offset reuses the player-centered clearance ring');
}
assert.ok(Math.abs(shifted0.lookAtX - .14) < 1e-8 && Math.abs(shifted0.lookAtZ) < 1e-8,
  'a manually chosen offset smaller than 0.35 stays untouched, even at the body cap');
context.s_shoulderSurfOffsetH_current = 0;
// Use production NPC walkability to reproduce a clear standing position in
// the same tile as a small prop. The camera must not expand that prop to a wall.
const furnitureGrid = Array.from({ length: 12 }, () => Array.from({ length: 12 }, () => ({ type: 'floor' }))); // Shared by production NPC and camera grid readers.
const npcContext = vm.createContext({ window: {} }); // Runs the real NPC footprint logic rather than a simplified walkability mock.
vm.runInContext(fs.readFileSync('docs/js/npc-pathfinding.js', 'utf8'), npcContext);
npcContext.window.NpcPathfinding.init({
  isBuildingArea: () => true, npcGridForArea: () => furnitureGrid, isSolid: type => type === 'rock',
  npcMovementConfig: () => ({ collisionRadiusTiles: 0.22 }),
  furnitureBlocksMovementAt: (_, x, z) => x >= 5.4 && x <= 5.6 && z >= 5.4 && z <= 5.6,
});
assert.equal(npcContext.window.NpcPathfinding.isNpcPositionWalkable('map_i_test_corridor', 5.1, 5.1), true,
  'the player can stand in the clear corner beside the prop');
assert.equal(npcContext.window.NpcPathfinding.isNpcTileWalkable('map_i_test_corridor', 5, 5), false,
  'the prop blocks the NPC tile center without occupying the player position');
Object.assign(context, {
  npcGridForArea: () => furnitureGrid,
  isNpcTileWalkable: npcContext.window.NpcPathfinding.isNpcTileWalkable,
  isSolid: type => type === 'rock', tileSurfaceYInArea: () => 0,
  camTargetX: 5.1, camTargetZ: 5.1, INTERIOR_WALL_HEIGHT: 1.75,
});
context._cameraOcclusionRaycaster.intersectObjects = () => []; // The small prop is below the horizontal camera boom.
vm.runInContext('_seatedOcclusionDistance = null; _shoulderRadialSample = null;', context);
corridorClock += 130;
const besideProp = context.solve(5.1, .62, 5.1, 5.1, .62, 6.8); // Previously collapsed a clear 1.7-tile boom to .04 tiles.
assert.ok(Math.abs(besideProp.z - 6.8) < 1e-8, 'nearby furniture cannot turn a clear starting tile into a radial wall');
furnitureGrid[5][6] = { type: 'rock', npcFurnitureCollider: true }; // A low bed has a movement footprint but no mesh at camera height.
corridorClock += 130;
assert.ok(Math.abs(context.solve(5.1, .62, 5.1, 5.1, .62, 6.8).z - 6.8) < 1e-8,
  'furniture-only solid cells use real mesh height instead of an invented 1.45-tile wall');
furnitureGrid[5][6].npcFurnitureCollider = false; // The same cell now represents a genuine structural wall.
corridorClock += 130;
const structuralWall = context.solve(5.1, .62, 5.1, 5.1, .62, 6.8); // Wall must still constrain the boom, but the earlier body cap prevents shortening under 0.8 tiles.
assert.ok(structuralWall.z <= 5.9 + 1e-8 && context.debug().bodyLimited,
  'nonrendered structural walls still limit the shared radius, stopping at the new body cap');
furnitureGrid[5][6].type = 'floor';

// The farmhouse uses the separate 'interior' area and its own wall/hearth
// groups. Execute the production collector so integration is covered too.
const farmhouseWall = {}; // Identifies the farmhouse wall group returned by the real collector.
const farmhouseHearth = {}; // Identifies the derived hearth, which is outside the decorative furniture array.
Object.assign(context, {
  currentArea: 'interior', _isZoneArea: () => false, interiorWallGroup: farmhouseWall,
  _derivedHearthMeshes: [{ mesh: farmhouseHearth }], interiorFurnitureObjects: [], sitInteraction: null,
  npcGridForArea: () => null,
});
const collectorStart = game.indexOf('      function currentAreaOcclusionMeshes() {'); // Starts the shipping obstacle collection function.
const collectorEnd = game.indexOf('      // Pulls the camera in', collectorStart); // Ends before unrelated camera declarations.
vm.runInContext(game.slice(collectorStart, collectorEnd), context);
assert.ok(context.currentAreaOcclusionMeshes().includes(farmhouseWall), 'standing farmhouse camera includes its actual walls');
assert.ok(context.currentAreaOcclusionMeshes().includes(farmhouseHearth), 'standing farmhouse camera includes derived hearth geometry');
context._cameraOcclusionRaycaster.intersectObjects = function() {
  return this.lastDir.x > 0.7 ? [{ distance: 0.7 }] : [];
};
corridorClock += 130;
const farmhouseNorth = corridorAim(0); // A wall to the east must shorten the north-facing farmhouse boom too.
const farmhouseDistance = Math.hypot(farmhouseNorth.x, farmhouseNorth.y - .62, farmhouseNorth.z); // Reference distance for the rotated farmhouse camera.
assert.ok(Math.abs(farmhouseDistance - .8 / Math.cos(9 * Math.PI / 180)) < 1e-6, 'farmhouse respects the same earlier body cap as authored interiors');
const farmhouseEast = corridorAim(90); // Rotates toward the wall without changing the common radius.
assert.ok(Math.abs(Math.hypot(farmhouseEast.x, farmhouseEast.y - .62, farmhouseEast.z) - farmhouseDistance) < 1e-6);
assert.equal(context.debug().radialCamera.rays, 16, 'farmhouse diagnostics confirm radial collision is active');
Object.assign(context, { npcGridForArea: () => furnitureGrid, camTargetX: 5.1, camTargetZ: 5.1 });
context._cameraOcclusionRaycaster.intersectObjects = () => [];
furnitureGrid[5][6].type = 'rock'; // Farmhouse boundary cells must block even a short character's boom below ROCK terrain height.
context.tileSurfaceYInArea = () => .75;
corridorClock += 130;
const farmhouseWallShort = context.solve(5.1, .15, 5.1, 5.1, .15, 6.8); // Short-character wall still triggers collision while the larger player setback remains authoritative.
assert.ok(farmhouseWallShort.z <= 5.9 + 1e-8 && context.debug().bodyLimited,
  'farmhouse wall grid starts at the rendered floor, capped behind short characters');
context.currentAreaOcclusionMeshes = () => [{}];
context.currentArea = 'farm';
context._isBuildingArea = () => false;
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: 0.7 }]; // Outdoor safety remains direct-ray-based.
corridorClock += 100;
const outsideShortBoom = corridorAim(3);
const originalCameraY = .62 + Math.sin(9 * Math.PI / 180) * requestedCorridorDist;
assert.ok(outsideShortBoom.y < originalCameraY,
  'outdoor shoulder collision retains its original direct-wall response');
assert.equal(context.debug().radialCamera, null, 'non-interior shoulder gameplay does not use the radial ring');
const outdoorDistance = 6;
const outdoorAngle = 9 * Math.PI / 180;
const outdoorHit = context.solve(0, .62, 0,
  Math.sin(3 * Math.PI / 180) * Math.cos(outdoorAngle) * outdoorDistance,
  .62 + Math.sin(outdoorAngle) * outdoorDistance,
  Math.cos(3 * Math.PI / 180) * Math.cos(outdoorAngle) * outdoorDistance);
assert.ok(outdoorHit.y < .62 + Math.sin(outdoorAngle) * outdoorDistance,
  'the outdoor shoulder camera still retracts directly along its wall ray');
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: .06 }]; // An extremely close wall attempts to retract every boom below the body limit.
for (const ratio of [.5, 1, 1.75]) {
  context.window.HobunjiShoulderCameraCharacterFraming = { minimumCollisionSetback: () => .8 * ratio };
  for (const yaw of [0, 3, 90, 180, 270]) {
    const a = yaw * Math.PI / 180; // Projects the final camera behind the player regardless of shoulder side offset or yaw.
    const lx = Math.cos(a) * .14, lz = -Math.sin(a) * .14; // Rotating shoulder offset remains perpendicular to the backward camera direction.
    corridorClock += 16;
    const limited = context.solve(lx, .62, lz, lx + Math.sin(a) * 2, .8, lz + Math.cos(a) * 2); // Runs the production solver at short, reference and tall body scales.
    assert.ok(Math.abs((limited.x - lx) * Math.sin(a) + (limited.z - lz) * Math.cos(a) - .8 * ratio) < 1e-8,
      'collision zoom stops slightly behind the player at every yaw and species scale');
    assert.ok(context.debug().bodyLimited);
    assert.equal(context.debug().minimumSetbackTiles, .8 * ratio, 'mobile diagnostics report the actual body setback');
  }
}
context.window.HobunjiShoulderCameraCharacterFraming.minimumCollisionSetback = () => NaN;
assert.ok(Math.abs(context.solve(0, .62, 0, 0, .62, 1.2).z - .8) < 1e-8, 'invalid rig metrics retain a finite body-safe fallback');
context.cutscenePreviewActive = true;
assert.ok(context.solve(0, .62, 0, 0, .62, 1.2).z < .1, 'authored cutscenes retain their own collision framing without the gameplay body limit');
context.cutscenePreviewActive = false;
// Exercise signed shoulder-offset tapering over the full collision-zoom range
// and confirm the render camera uses the offset-adjusted look-at pivot.
Object.assign(context, {
  activeCameraMode: 'shoulderSurf', currentArea: 'farm',
  camTargetX: 0, camTargetZ: 0, camTargetY: 0,
  activeSurfaceYAtWorld: () => 0,
  currentAreaOcclusionMeshes: () => [{}],
  s_shoulderSurfOffsetH_current: .8, s_shoulderSurfOffsetV_current: 0,
  cameraAzimuthOffsetDeg: 0, cameraAngleOffsetDeg: 0,
});
mode.distanceTiles = 2.6; mode.targetYOffsetTiles = .62; mode.angleFromGroundDeg = 9;
context.window.HobunjiShoulderCameraCharacterFraming.minimumCollisionSetback = () => .8;
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: 1.5 }];
vm.runInContext('_seatedOcclusionDistance = null; _seatedOcclusionUpdatedAt = 0;', context);
context.updateCamera();
assert.ok(Math.abs(camera.target.x - .8) < 1e-8 && context.debug().shoulderOffsetBlend > 0,
  'the first frame detects compression without snapping shoulder offset sideways');
corridorClock += 16;
context.updateCamera();
assert.ok(context.debug().shoulderOffsetFactor > 0 && context.debug().shoulderOffsetFactor < 1,
  'the next frame begins gradually easing the shoulder offset in response to the wall');
assert.ok(camera.target.x > .35 && camera.target.x < .8,
  'partial collision compression gradually moves the render camera toward +0.35');
const beforeNewWallOffset = camera.target.x;
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: .05 }];
corridorClock += 16;
context.updateCamera();
assert.ok(context.debug().bodyLimited && camera.target.x < beforeNewWallOffset && camera.target.x > .35,
  'a sudden closer wall changes boom zoom immediately but does not snap the offset to +0.35 in a single frame');
for (let step = 0; step < 40; step++) { corridorClock += 16; context.updateCamera(); }
assert.ok(context.debug().bodyLimited && Math.abs(context.debug().appliedShoulderOffsetTiles - .35) < .001,
  'under a persistent close wall the offset eventually approaches +0.35 without crossing it');
assert.ok(Math.abs(camera.target.x - .35) < .001 && Math.abs(camera.position.x - .35) < .001,
  'camera position and aim smoothly settle at the positive signed minimum, not zero');
assert.ok(Math.abs(camera.position.z - .8) < 1e-8, 'the earlier cap holds the camera away from the avatar');
assert.ok(Math.abs(context.debug().solvedDistance - Math.hypot(camera.position.x - camera.target.x,
  camera.position.y - camera.target.y, camera.position.z - camera.target.z)) < 1e-8,
  'mobile diagnostics measure the post-recentering camera-to-target distance');
context._cameraOcclusionRaycaster.intersectObjects = () => [];
for (let step = 0; step < 12; step++) { corridorClock += 100; context.updateCamera(); }
assert.ok(context.debug().shoulderOffsetFactor > .9999 && Math.abs(camera.target.x - .8) < 1e-4,
  'clearing the wall eases back to the full manual offset with a negligible asymptotic remainder');
context.cutscenePreviewActive = true;
context.cutscenePreviewZoomPercent = 100; // Scripted preview uses its own zoom percent; this fixture must supply that authored input.
context._cameraOcclusionRaycaster.intersectObjects = () => [{ distance: .05 }];
context.updateCamera();
assert.ok(Math.abs(camera.target.x - .8) < 1e-8 && context.debug() === null,
  'an authored preview retains its unmodified manual shoulder offset');
// The user's signed min/max must be respected at ALL camera rotations
// without re-enabling direction-dependent collision logic or reticle drift.
context.cutscenePreviewActive = false;
function independentOffsetSample(offset, wall, azimuthDeg = 0) {
  context.cameraAzimuthOffsetDeg = azimuthDeg;
  context.s_shoulderSurfOffsetH_current = offset; // Actual signed manual Settings offset.
  context._cameraOcclusionRaycaster.intersectObjects = () => wall == null ? [] : [{ distance: wall }];
  // Every distance fixture starts a fresh camera tracking session, so its result
  // is comparable at equal elapsed time instead of depending on test order.
  vm.runInContext('_seatedOcclusionDistance = null; _seatedOcclusionUpdatedAt = 0; _shoulderCollisionOffsetBlend = 0; _shoulderCollisionOffsetAt = 0; _shoulderCollisionOffsetArea = null;', context);
  context.updateCamera();
  for (let step = 0; step < 45; step++) { corridorClock += 16; context.updateCamera(); } // 720 ms allows the offset correction to settle near its spatial target.
  const az = azimuthDeg * Math.PI / 180;
  const rightX = Math.cos(az), rightZ = -Math.sin(az);
  return {
    applied: camera.target.x * rightX + camera.target.z * rightZ,
    posX: camera.position.x, posZ: camera.position.z,
    targetX: camera.target.x, targetZ: camera.target.z,
    boom: context.debug(),
  }; // Uses the actual rendered camera and target, including rotation.
}
for (const offset of [0, .14, .34, .35, -.14, -.34, -.35]) {
  const sample = independentOffsetSample(offset, .05);
  assert.ok(Math.abs(sample.applied - offset) < 1e-8, `manual offset ${offset} in the ±0.35 window stays unchanged at collision cap`);
  assert.equal(sample.boom.shoulderOffsetFactor, 1, 'small manual offsets are excluded from collision-driven interpolation');
}
for (const side of [1, -1]) {
  const input = side * .8; // Validate corresponding positive AND negative 0.35 end values.
  assert.ok(Math.abs(independentOffsetSample(input, null).applied - input) < 1e-8, 'unobstructed shoulder offset equals the manual setting');
  const samples = []; // Records the actual rendered horizontal offset at five different collision zoom depths.
  for (const wall of [1.7, 1.56, 1.41, 1.26, 1.11]) {
    const view = independentOffsetSample(input, wall);
    const value = side * view.applied; // Compare positive magnitudes without losing signed camera direction.
    samples.push(value);
    assert.ok(value > .35 && value < .8, 'each intermediate collision distance keeps an offset between the manual setting and signed floor');
    assert.ok(Math.abs(view.posX - view.targetX) < 1e-8 && view.posZ > view.targetZ + .8 - 1e-8, 'render camera and reticle aim move together');
    assert.ok(view.boom.shoulderOffsetBlend > 0 && view.boom.shoulderOffsetBlend < 1, 'debug reports fractional progress for partial zoom');
  }
  assert.ok(samples.every((value, i) => !i || value < samples[i - 1] - 1e-4),
    'horizontal offset tapers in distinct gradual steps throughout the full collision distance');
  const fullyRetracted = independentOffsetSample(input, .05);
  assert.ok(fullyRetracted.boom.bodyLimited && Math.abs(fullyRetracted.applied - side * .35) < .001,
    'fully compressed shoulder offset ends at signed ±0.35 instead of crossing zero');
  assert.ok(Math.abs(fullyRetracted.posX - side * .35) < .001 && Math.abs(fullyRetracted.posZ - .8) < 1e-8,
    'both side modes retain the accepted 0.8 camera zoom cap and shifted camera aim');
  for (const tiny of [.35001, .351]) {
    const boundary = independentOffsetSample(side * tiny, .05);
    assert.ok(Math.abs(boundary.applied - side * .35) < 1e-3, 'offset transitions continuously at the positive and negative setting thresholds');
  }
}
// Turning in place must NOT flip or cancel either signed shoulder offset.
// Compare the world-space view against its proper yaw-relative right vector.
for (const side of [-1, 1]) {
  for (const yaw of [0, 45, 90, 180, 270]) {
    const view = independentOffsetSample(side * .8, .05, yaw);
    assert.ok(Math.abs(view.applied - side * .35) < .001,
      `collision follows the signed shoulder limit at yaw ${yaw}° without recentering across the player's head`);
  }
}
console.log('Shoulder camera ground slide: terrain, radial zoom, species-scaled cap, signed ±0.35 spatial/temporal offset taper/recovery, and scripted-camera isolation passed.');
