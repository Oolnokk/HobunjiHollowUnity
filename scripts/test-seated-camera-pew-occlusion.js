'use strict';
const assert = require('node:assert/strict'); // Checks camera obstacles against the occupied authored seat.
const fs = require('node:fs'); // Reads the actual game collector and authored Temple placements.
const vm = require('node:vm'); // Executes production camera selection without a renderer.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Exercises the same seat filter shipped to the browser.
const temple = JSON.parse(fs.readFileSync('docs/config/maps/map_i_temple.json', 'utf8')); // Real pew grid coordinates.
const pews = temple.furniture.filter(piece => piece.itemKey === 'benchLongFurniture'); // Neighboring pews must remain camera obstacles.
assert(pews.length >= 2, 'Temple must contain at least two pews');
const activePew = pews[0], neighborPew = pews[1]; // Distinct coordinates for the active and adjacent seats.
const makeRoot = piece => ({ userData: { mapEditorRef: {
  mapId: 'map_i_temple', kind: 'furniture', itemKey: piece.itemKey,
  col: piece.col, row: piece.row,
} }, parent: null }); // Reproduces loadBuildingScene's authored furniture metadata.
const occupiedRoot = makeRoot(activePew); // The seated player's own pew.
const occupiedChild = { userData: { cameraObstacle: true }, parent: occupiedRoot }; // Tagged nested furniture geometry.
const occupiedChunk = { userData: { cameraObstacleSource: occupiedChild }, parent: null }; // Large camera-obstacle proxy.
const neighbor = makeRoot(neighborPew); // A distinct pew must still block the camera.
const wall = { userData: { cameraObstacle: true }, parent: null }; // Architecture must also keep blocking.
const obstacles = [occupiedRoot, occupiedChild, occupiedChunk, neighbor, wall]; // Cached scene obstacles from the actual collector.
const context = {
  window: {},
  sitInteraction: { furnitureKey: 'benchLong', col: activePew.col, row: activePew.row, phase: 'active' },
  DECORATIVE_FURNITURE_DEFS: { benchLong: { itemKey: 'benchLongFurniture' } },
  PROCESSING_FURNITURE_DEFS: {},
  currentArea: 'map_i_temple',
  _isZoneArea: () => false, _isBuildingArea: area => area.startsWith('map_i_'),
  _buildingScenes: new Map([['map_i_temple', { occlusionMeshes: obstacles }]]),
  interiorFurnitureObjects: [],
}; // Minimal live closure dependencies required to evaluate the real building-area path.
const start = game.indexOf('      // An occupied authored seat appears'); // Includes the production filter and its collector.
const end = game.indexOf('      // Pulls the camera in along the target', start); // Stops immediately before unrelated camera math.
assert(start >= 0 && end > start, 'production occupied-seat filter and camera collector must exist');
vm.runInNewContext(game.slice(start, end)
  + '\nthis.collect = currentAreaOcclusionMeshes; this.isOccupied = cameraObstacleIsCurrentSeat;', context);
const selected = context.collect(); // Executes currentAreaOcclusionMeshes on the populated Temple scene.
assert.equal(selected.length, 2, 'active pew root, child and chunk proxy must all be excluded');
assert(selected.includes(neighbor) && selected.includes(wall), 'other pews and building walls must stay solid');
assert(context.isOccupied(occupiedRoot) && context.isOccupied(occupiedChild) && context.isOccupied(occupiedChunk));
assert(!context.isOccupied(neighbor) && !context.isOccupied(wall));
context.sitInteraction.phase = 'out';
assert.equal(context.collect().length, 2, 'standing up must not collide with the seat until the transition finishes');
context.sitInteraction = null;
assert.equal(context.collect().length, obstacles.length, 'the normal camera collision list returns after standing');
context.sitInteraction = { furnitureKey: 'benchLongFurniture', col: activePew.col, row: activePew.row, phase: 'active' };
assert.equal(context.collect().length, 2, 'direct item-key seats are supported in addition to the runtime furniture key');
context.currentArea = 'map_i_other';
assert(!context.isOccupied(occupiedRoot), 'the seat filter cannot mistakenly suppress furniture in another building');
console.log('Seated camera pew occlusion: occupied root, child, proxy, neighbors, and lifecycle passed.');

// Enter/exit the production seat state with a non-default shoulder yaw and pitch.
const shoulder = {
  window: {
    FarmAnimals: { isHarvesting: () => false },
    FurnitureTableSystem: {
      isSeatTaken: () => false,
      seatTransform: () => ({ x: 2.5, z: 3.5, y: 0.4, facingRad: Math.PI / 2, furnitureId: 'chair' }),
    },
    FamilyMeals: { onPlayerSeated: () => { shoulder.arrivals++; } },
    InteractionTargeting: { sampleCameraRay: (camera, ndc) => ({ camera, ndc }) },
  },
  sitInteraction: null, SIT_TRANSITION_S: .35, SEATED_LOOK_ROTATE_DEG_PER_SEC: 110,
  SHOULDER_SURF_MODE: 'shoulderSurf', activeCameraMode: 'shoulderSurf', activeCameraTarget: null,
  cameraAzimuthOffsetDeg: 42, cameraAngleOffsetDeg: -17,
  enterDefaultCameraMode: mode => { shoulder.activeCameraMode = mode || 'shoulderSurf'; shoulder.cameraResets++; },
  cameraResets: 0, arrivals: 0,
  currentArea: 'interior', dialogueOpen: false, menuOpen: false, farmEditMode: false,
  activeSurfaceYAtWorld: () => 0, TILE: 32, player: { x: 64, y: 96, vx: 0, vy: 0 },
  facingAngle: 0, angleDiff: (to, from) => to - from,
  getKeyboardVector: () => ({active: false}), input: {x: 0, y: 0},
  wrapAzimuthDeg: value => value, clampCameraPitchOffsetDeg: value => value,
  camera: {}, isDesktop: true, _mouseNDC: {x: .3, y: .2}, currentCombatReticleNDC: () => ({x:0,y:0}),
  _shoulderSurfReticleRaycaster: {},
};
const seatStart = game.indexOf('      function beginSitInteraction(');
const seatEnd = game.indexOf('      // Keep the head', seatStart);
const rayStart = game.indexOf('      function currentPlayerInteractionRay(');
const rayEnd = game.indexOf('      // World-space head origin', rayStart);
vm.runInNewContext(game.slice(seatStart,seatEnd) + game.slice(rayStart,rayEnd)
  + '\nthis.begin = beginSitInteraction; this.update = updateSitInteraction; this.stand = endSitInteraction; this.ray = sampleGameplayInteractionRay; this.worldRay = currentPlayerInteractionRay;', shoulder);
assert.equal(shoulder.begin('stool', 2, 3, 1, 1, 0, 0, 'chair').ok, true);
assert.equal(shoulder.activeCameraMode, 'shoulderSurf');
assert.equal(shoulder.cameraAzimuthOffsetDeg, 42);
assert.equal(shoulder.cameraAngleOffsetDeg, -17);
shoulder.update(.35);
assert.equal(shoulder.sitInteraction.phase, 'active');
assert.equal(shoulder.arrivals, 1, 'meal admission is notified immediately when physically seated');
assert.equal(shoulder.player.x, 80);
assert.equal(shoulder.player.y, 112);
assert.equal(shoulder.worldRay(), null, 'general world actions remain blocked while seated');
assert.equal(shoulder.ray().ndc.x, 0, 'seated bowl uses the real shoulder center ray');
shoulder.input.x = 1; shoulder.update(.1);
assert.equal(shoulder.player.x, 80, 'seated movement cannot move the player');
assert.equal(shoulder.cameraAzimuthOffsetDeg, 31, 'existing seated look controls still move the gameplay camera');
shoulder.stand(); shoulder.update(.35);
assert.equal(shoulder.sitInteraction, null);
assert.equal(shoulder.cameraResets, 0, 'standing up does not reset the ordinary gameplay camera');
assert.equal(shoulder.cameraAzimuthOffsetDeg, 31);
assert.deepEqual(shoulder.worldRay().ndc, shoulder.ray().ndc, 'walking and seated camera rays share the same sampler');
console.log('Seated gameplay camera: entry, aim, movement lock, and exit passed.');
