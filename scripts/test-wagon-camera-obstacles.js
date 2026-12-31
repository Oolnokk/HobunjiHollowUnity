'use strict';
// Wagon sides/bottom camera collision while standing unseated in the bed:
// the cached chassis meshes join the shoulder boom's obstacle list only in
// that state, and real THREE raycasts against the authored chassis geometry
// hit boards/bed the way the boom ray would.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const context = vm.createContext({ console, performance, structuredClone, setTimeout, clearTimeout });
context.window = context;
vm.runInContext(read('docs/vendor/three/three.global.min.js'), context);
const THREE = context.THREE;
assert.ok(THREE?.Raycaster, 'vendored THREE loads');

// Box stand-in for ProceduralFurniture.buildPartMesh at the authored transform:
// enough for the chassis raycast geometry (taper/pattern detail is irrelevant here).
context.ProceduralFurniture = {
  buildPartMesh(part) {
    const t = part.transform;
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(Math.max(0.001, t.sx || 1), Math.max(0.001, t.sy || 1), Math.max(0.001, t.sz || 1)),
      new THREE.MeshBasicMaterial(),
    );
    mesh.position.set(t.x || 0, t.y || 0, t.z || 0);
    mesh.rotation.set((t.rx || 0) * Math.PI / 180, (t.ry || 0) * Math.PI / 180, (t.rz || 0) * Math.PI / 180);
    mesh.name = part.name || part.id || '';
    return mesh;
  },
};
for (const file of ['vehicle-defs', 'wagon-deck', 'wagon-body']) {
  vm.runInContext(read('docs/js/vehicles/' + file + '.js'), context);
}
const source = read('docs/js/vehicles/wagon-prototype.js');
vm.runInContext(source.replace(/\}\)\(\);\s*$/,
  'window.__wagonTest = { buildModel, setRig: r => { rig = r; }, setDeck: d => { deck = d; },'
  + ' setSeats: (s, p) => { seat = s; passenger = p; } };\n})();'), context);
const api = context.WagonPrototype;
const hooks = context.__wagonTest;
assert.equal(typeof api.addCameraObstacles, 'function', 'WagonPrototype exposes addCameraObstacles');
api.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));

// Showroom/workshop wagon: chassis meshes are tagged, but with no live rig
// standing in it, nothing joins a camera obstacle list.
const showroom = api.buildShowroom(null, 1);
const tagged = [];
showroom.traverse(o => { if (o.userData?.wagonCameraGroup) tagged.push(o); });
const byGroup = group => tagged.filter(o => o.userData.wagonCameraGroup === group);
assert.equal(byGroup('sides').length, 6, 'authored sides are tagged');
assert.equal(byGroup('bed').length, 5, 'authored bed pieces are tagged');
assert.equal(byGroup('hull').length, 1, 'hull underside is tagged as the bottom');
assert.ok(tagged.every(o => !o.userData.cameraObstacle), 'wagon meshes never enter cached cameraObstacle lists');
const empty = [];
assert.equal(api.addCameraObstacles('farm', empty), empty, 'returns the caller list');
assert.equal(empty.length, 0, 'showroom wagon contributes no camera obstacles');
api.disposeShowroom(showroom);

// Live rig with a real built model, wagon group at the origin facing +X.
const model = hooks.buildModel(null);
assert.equal(model.cameraObstacles.length, 12, 'model caches sides + bed + hull meshes');
assert.ok(model.cameraObstacles.every(o => ['sides', 'bed', 'hull'].includes(o.userData.wagonCameraGroup)),
  'cached camera meshes are only sides/bed/hull, no wheels or hitch');
hooks.setRig({ area: 'farm', parts: model, group: model.group, sim: { roll: 0 } });

function collect(area = 'farm') {
  const list = [{ sentinel: true }];
  const out = api.addCameraObstacles(area, list);
  assert.equal(out, list, 'appends to and returns the caller list (no fresh array)');
  return list.slice(1);
}
assert.equal(collect().length, 0, 'not aboard: no wagon camera obstacles');
hooks.setSeats(0, null); // At the reins.
assert.equal(collect().length, 0, 'driving: reins camera framing is unchanged');
hooks.setSeats(null, 1); // Passenger seat.
assert.equal(collect().length, 0, 'seated passenger: no wagon camera obstacles');
hooks.setSeats(null, null);
hooks.setDeck({ u: -0.5, w: 0 }); // Standing unseated in the bed.
assert.equal(collect('town').length, 0, 'standing but wrong area: no wagon camera obstacles');
const obstacles = collect();
assert.equal(obstacles.length, 12, 'standing in the bed: sides + bottom join the boom list');
assert.ok(obstacles.every((mesh, i) => mesh === model.cameraObstacles[i]),
  'the cached model meshes are pushed by reference');

// Boom-ray geometry from a standing rider's look point (bed top + shoulder
// target offset), wagon at the origin. Aiming up/outward sends the boom
// down/back across the far board; aiming down sends it under the bed.
model.group.updateMatrixWorld(true);
const raycaster = new THREE.Raycaster();
function boomHit(origin, direction) {
  raycaster.set(new THREE.Vector3(...origin), new THREE.Vector3(...direction).normalize());
  raycaster.near = 0.02;
  raycaster.far = 2.6; // Shoulder boom length.
  return raycaster.intersectObjects(obstacles, true)[0] || null;
}
const look = [-0.5, 0.465 + 0.62, 0];
const sideHit = boomHit(look, [0, -0.35, -1]);
assert.ok(sideHit, 'boom descending across the far side board hits wagon geometry');
assert.ok(['sides', 'bed', 'hull'].includes(sideHit.object.userData.wagonCameraGroup),
  'far-board boom hit is a side/bottom mesh');
assert.ok(sideHit.distance < 1.6, `boom is stopped at the board, not beyond it (${sideHit.distance})`);
const boardHit = boomHit([-0.5, 0.7, 0], [0, 0, 1]);
assert.equal(boardHit?.object.userData.wagonCameraGroup, 'sides', 'horizontal ray at board height hits the side');
const bottomHit = boomHit(look, [0.2, -1, 0.1]);
assert.ok(['bed', 'hull'].includes(bottomHit?.object.userData.wagonCameraGroup),
  'boom swung under the rider hits the bed/bottom');
assert.equal(boomHit(look, [0, 1, 0]), null, 'boom straight up is unobstructed');
// The wagon group transform carries the meshes: move/turn the cart and the
// same ray in world space follows it.
model.wagon.position.set(10, 0, 10);
model.wagon.rotation.y = Math.PI / 2;
model.group.updateMatrixWorld(true);
const movedHit = boomHit([10, 0.7, 10.5], [1, 0, 0]);
assert.equal(movedHit?.object.userData.wagonCameraGroup, 'sides', 'raycast tracks the moved/turned wagon');

// game.js wiring: the collector adds the wagon only for the camera boom, in
// both zone and non-zone branches; sight/auto-target consumers (default
// call) never see it.
const game = read('docs/game.js');
const start = game.indexOf('      // An occupied authored seat appears');
const end = game.indexOf('      // Pulls the camera in along the target', start);
assert.ok(start >= 0 && end > start, 'production occlusion collector exists');
const wagonMesh = { wagon: true };
const collector = {
  window: {
    BattleBarricades: { addCameraObstacles: (area, meshes) => { meshes.push({ barricade: area }); return meshes; } },
    WagonPrototype: { addCameraObstacles: (area, meshes) => { meshes.push(wagonMesh); return meshes; } },
    RuinedForts: { cameraObstacles: () => null },
  },
  sitInteraction: null,
  DECORATIVE_FURNITURE_DEFS: {}, PROCESSING_FURNITURE_DEFS: {},
  currentArea: 'farm',
  _isZoneArea: area => area.startsWith('zone'),
  _isBuildingArea: () => false,
  _zoneScenes: new Map([['zone_a', { occlusionMeshes: [] }]]),
  _zoneBuildingGroups: new Map(),
  _buildingScenes: new Map(),
  housePieces: [], farmBuildings: [], _townBuildingGroups: [], interiorFurnitureObjects: [],
  interiorWallGroup: null, _derivedHearthMeshes: [],
  activeCameraMode: 'default', SHOULDER_SURF_MODE: 'shoulderSurf',
  gameFrameSerial: 1,
};
vm.runInNewContext(game.slice(start, end) + '\nthis.collect = currentAreaOcclusionMeshes;', collector);
assert.ok(!collector.collect().includes(wagonMesh), 'default (sight/auto-target) list excludes the wagon');
assert.ok(collector.collect(true).includes(wagonMesh), 'camera-boom list includes the wagon (non-zone)');
collector.currentArea = 'zone_a';
assert.ok(!collector.collect().includes(wagonMesh), 'zone sight list excludes the wagon');
assert.ok(collector.collect(true).includes(wagonMesh), 'camera-boom list includes the wagon (zone)');

console.log('Wagon camera obstacles: standing-only sides/bottom, raycast geometry, showroom isolation, boom-only wiring passed.');
