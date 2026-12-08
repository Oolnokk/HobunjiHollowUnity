'use strict';
// Far Cloud Forest slush chunks are hidden for one world render and restored after; other zones, snow and owner-hidden chunks are untouched.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/slush-distance-limit.js', 'utf8');
const clock = { now: 0 };
const window = {};
vm.runInNewContext(source, { window, performance: { now: () => clock.now } });
const api = window.SlushDistanceLimit;

const chunk = (x0, z0) => ({ isMesh: true, visible: true, geometry: {
  boundingBox: { min: { x: x0, y: 0, z: z0 }, max: { x: x0 + 16, y: 1, z: z0 + 16 } },
  attributes: { position: { count: 300 } } } });
const near = chunk(0, 0), mid = chunk(64, 0), far = chunk(96, 96), ownerHidden = chunk(200, 0);
ownerHidden.visible = false;
const scene = { isScene: true, children: [] };
const root = { name: 'hobunji_environment_surface_micro_plateau_slush', visible: true, parent: scene,
  userData: { environmentSurfaceMode: 'slush' }, children: [near, mid, far, ownerHidden] };
scene.children.push(root);
const camera = { matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 8,20,8,1] } };
const player = { x: 8, z: 8 };
const CF = 'map_southern_cloud_forest';

let release = api.suspendForRender(scene, camera, player, CF);
assert.equal(typeof release, 'function', 'a far chunk produces a restore');
assert.equal(near.visible, true, 'the player chunk stays drawn');
assert.equal(mid.visible, true, 'a chunk 56 tiles away stays inside the 64-tile default');
assert.equal(far.visible, false, 'a chunk beyond the limit is hidden for the render');
assert.equal(api.snapshot().hidden, 1);
assert.equal(api.snapshot().hiddenTriangles, 100);
release();
assert.equal(far.visible, true, 'restore brings the chunk back');
assert.equal(ownerHidden.visible, false, 'an owner-hidden chunk is never unhidden');

// Hysteresis: a hidden chunk returns only once it is inside limit minus 4 tiles.
api.setDistanceTiles(60);
release = api.suspendForRender(scene, camera, player, CF); // mid is 56 tiles away: drawn.
assert.equal(mid.visible, true); release?.();
api.setDistanceTiles(54);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, false, '56 > 54: hidden'); release?.();
api.setDistanceTiles(58);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, false, 'hysteresis keeps it hidden at 56 > 58 - 4'); release?.();
api.setDistanceTiles(61);
release = api.suspendForRender(scene, camera, player, CF);
assert.equal(mid.visible, true, '56 <= 61 - 4: shown again'); release?.();
assert.equal(api.setDistanceTiles(28), api.MIN_DISTANCE_TILES, 'clamped to the slider minimum');
api.setDistanceTiles(api.DEFAULT_DISTANCE_TILES);

// The camera near a chunk keeps it drawn (cutscene / free camera views).
const farCamera = { matrixWorld: { elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, 104,20,104,1] } };
release = api.suspendForRender(scene, farCamera, player, CF);
assert.equal(far.visible, true, 'a chunk near the camera is drawn'); release?.();

assert.equal(api.suspendForRender(scene, camera, player, 'map_northern_marsh'), null, 'other zones are untouched');
assert.equal(far.visible, true);
assert.equal(api.suspendForRender(scene, camera, player, CF, false), null, 'clear view does not cull slush');
assert.equal(far.visible, true);
root.userData.environmentSurfaceMode = 'snow';
clock.now += 1000;
assert.equal(api.suspendForRender(scene, camera, player, CF), null, 'snow is never limited');
root.userData.environmentSurfaceMode = 'slush';
api.setEnabled(false);
assert.equal(api.suspendForRender(scene, camera, player, CF), null, 'disabled: nothing hidden');
api.setEnabled(true);

// Wiring: the loader includes the module, the pipeline registers the scope, and Settings has the toggle + slider.
const loader = fs.readFileSync('docs/js/bootstrap/classic-groups/render.js', 'utf8');
assert(loader.includes('js/slush-distance-limit.js?v='), 'render group loads the module');
const pipeline = fs.readFileSync('docs/js/world-render-pipeline.js', 'utf8');
assert(/id: 'slush-distance-limit'[\s\S]{0,200}SlushDistanceLimit\?\.suspendForRender/.test(pipeline), 'render scope registered');
const settings = fs.readFileSync('docs/js/render-optimization-settings.js', 'utf8');
assert(/id: 'slushDistanceLimit'[\s\S]{0,900}slider:/.test(settings), 'settings toggle with slider');
console.log('slush distance limit: ok');
