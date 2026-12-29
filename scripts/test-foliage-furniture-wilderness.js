#!/usr/bin/env node
'use strict';

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const repoRoot = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repoRoot, relative));
const json = relative => JSON.parse(read(relative).toString('utf8'));
const gitBlobSha = relative => {
  const body = read(relative);
  return crypto.createHash('sha1').update(`blob ${body.length}\0`).update(body).digest('hex');
};

function checkAuthoredDefault(relative, expected) {
  const data = json(relative);
  assert.equal(data.key, expected.key);
  assert.deepEqual(data.footprint, expected.footprint);
  assert.equal(data.seatAnchors.length, expected.seats);
  assert.equal(data.parts.length, 1);
  assert.equal(data.parts[0].foliageSeatProxy, true);
  assert.equal(data.parts[0].surfaceOpacity, 0);
  assert.equal(data.foliageFurniture.defaultSeatNormalOffset, 0.01);
  assert.equal(data.foliageFurniture.sourceSha, gitBlobSha(data.foliageFurniture.sourcePath));
  const proxy = data.parts[0].transform;
  const expectedAnchorY = proxy.y + proxy.sy / 2 + 0.012 + 0.01;
  for (const anchor of data.seatAnchors) {
    assert.equal(anchor.normalOffset, 0.01);
    assert(Math.abs(anchor.position.y - expectedAnchorY) < 1e-9, `${data.key} anchor must resolve from proxy top + clearance + normal offset`);
  }
}

checkAuthoredDefault('docs/config/furniture-authored/chairstump.json', {
  key: 'chairstump', footprint: { w: 1, d: 1 }, seats: 1,
});
checkAuthoredDefault('docs/config/furniture-authored/benchlog.json', {
  key: 'benchlog', footprint: { w: 2, d: 1 }, seats: 2,
});

const editor = read('docs/tools/furniture-avatar-author/index.html').toString('utf8');
assert(editor.includes('const DEFAULT_SEAT_NORMAL_OFFSET = 0.01'));
assert(editor.includes('<label>Normal offset</label>'));
assert(!editor.includes('SEAT_ANCHOR_LOCAL_Y'));
assert(!/id="seatAnchorY"[^>]*readonly/.test(editor));
assert.match(editor, /foliage-furniture-mode\.js\?v=[A-Za-z0-9_-]+/);
const renderer = read('docs/js/foliage-furniture-renderer.js').toString('utf8');
assert(renderer.includes('opacity<=.001){mesh.visible=false'));

const generator = require(path.join(repoRoot, 'docs/js/wilderness-map-generator.js'));
const workspace = generator.generateWorkspace('foliage-furniture-test', {
  width: 48,
  height: 48,
  logs: 30,
  copses: 0,
  bushes: 0,
  fruitBushes: 0,
  mushrooms: 0,
  beehives: 0,
  ponds: 0,
  rivers: 0,
  plateaus: 0,
  caves: 0,
  structures: 0,
  animalDens: 0,
});
const generated = workspace.wildernessFoliageFurniture || [];
assert(generated.some(record => record.sourceObjectType === 'stump'));
assert(generated.some(record => record.sourceObjectType === 'fallenLog'));
for (const record of generated) {
  if (record.sourceObjectType === 'stump') {
    assert.equal(record.furnitureKey, 'chairstump');
    assert.deepEqual([record.footprintW, record.footprintD, record.yawDeg], [1, 1, 0]);
  } else {
    assert.equal(record.furnitureKey, 'benchlog');
    assert([[2, 1, 0], [1, 2, 90]].some(shape => shape.every((value, index) => value === [record.footprintW, record.footprintD, record.yawDeg][index])));
  }
  assert.equal(record.centerX, record.col + record.footprintW / 2);
  assert.equal(record.centerZ, record.row + record.footprintD / 2);
}

const builtByKey = {
  chairstump: json('docs/config/furniture-authored/chairstump.json'),
  benchlog: json('docs/config/furniture-authored/benchlog.json'),
};
global.FoliageFurnitureRenderer = {
  async buildInstance(record) {
    return { instance: { id: record.id }, data: builtByKey[record.furnitureKey] };
  },
};
const runtime = require(path.join(repoRoot, 'docs/js/foliage-furniture-runtime.js'));
assert.equal(runtime.DEFAULT_SEAT_NORMAL_OFFSET, 0.01);
assert.equal(runtime.furnitureKeyForGeneratedKind('stump'), 'chairstump');
assert.equal(runtime.furnitureKeyForGeneratedKind('fallenLog'), 'benchlog');

const testRecords = [
  { id: 'stump_1', sourceObjectType: 'stump', furnitureKey: 'chairstump', col: 4, row: 5, footprintW: 1, footprintD: 1, centerX: 4.5, centerZ: 5.5, yawDeg: 0, elevTier: 0 },
  { id: 'log_1', sourceObjectType: 'fallenLog', furnitureKey: 'benchlog', col: 8, row: 9, footprintW: 1, footprintD: 2, centerX: 8.5, centerZ: 10, yawDeg: 90, elevTier: 1 },
];
const scenes = new Map([['map_test', { scene: { added: [], add(instance) { this.added.push(instance); } } }]]);
const layouts = new Map([['map_test', { wildernessFoliageFurniture: testRecords }]]);
const tracked = new Map();
const sitCalls = [];
runtime.init({
  zoneLayouts: layouts,
  zoneScenes: scenes,
  zoneDecorFurnitureGroups: tracked,
  sit: (...args) => { sitCalls.push(args); return { ok: true }; },
  debugLog() {},
});

(async () => {
  const built = await runtime.spawnForMap('map_test');
  assert.equal(built.length, 2);
  assert.equal(scenes.get('map_test').scene.added.length, 2);
  assert.equal(tracked.get('map_test').length, 2);
  assert(runtime.blocksPoint('map_test', 4.5, 5.5));
  assert(runtime.blocksPoint('map_test', 8.5, 10.5));
  assert(!runtime.blocksPoint('map_test', 7.5, 10.5));
  assert(!runtime.blocksPoint('map_test',9,10),'upper footprint boundary is exclusive');
  const fractional = [{id:'fractional',sourceObjectType:'stump',col:-1.25,row:-0.5,footprintW:1,footprintD:1}];
  layouts.set('fractional',{wildernessFoliageFurniture:fractional});
  for(let x=-2;x<=1;x+=0.125) for(let z=-1;z<=1;z+=0.125){
    const expected=x>=-1.25&&x<-.25&&z>=-.5&&z<.5;
    assert.equal(runtime.blocksPoint('fractional',x,z),expected,'fractional and negative tile index matches exact footprint');
  }
  runtime.disposeMap('fractional');
  layouts.set('fractional',{wildernessFoliageFurniture:[]});
  assert(!runtime.blocksPoint('fractional',-1,-.25),'eviction destroys stale footprint index');
  const logObject = runtime.objectAt('map_test', 8, 10);
  assert(logObject?.foliageFurniture);
  assert.equal(logObject.getButtons().length, 2);
  assert.deepEqual(logObject.onAction('obj_foliage_sit_1'), { ok: true });
  assert.equal(sitCalls.length, 1);
  const campLog = { id: 'porakaneki_camp_log_1', sourceObjectType: 'fallenLog', furnitureKey: 'benchlog', col: 12, row: 13, footprintW: 2, footprintD: 1, centerX: 13, centerZ: 13.5, yawDeg: 0, elevTier: 0 }; // Camp-owned log should behave exactly like naturally spawned benchlog furniture.
  const campObject = runtime.registerExternalInstance('map_test', campLog, builtByKey.benchlog, { id: 'camp_mesh' });
  assert.equal(runtime.objectAt('map_test', 12, 13), campObject, 'camp seating is reachable through the normal world interaction registry');
  assert.equal(campObject.getButtons().length, 2, 'camp logs retain both authored Sit actions');
  assert.deepEqual(campObject.onAction('obj_foliage_sit_1'), { ok: true }, 'camp seats use the same sit callback and authored seat anchors');
  assert.equal(sitCalls.length, 2, 'camp sitting reaches the shared furniture sit function');
  assert.equal(sitCalls[1][0], 'benchlog');
  assert(runtime.blocksPoint('map_test', 12.5, 13.5), 'camp-owned logs block movement like ordinary wilderness logs');
  assert(runtime.unregisterExternalInstance('map_test', campLog.id), 'camp teardown unregisters its externally-owned log');
  assert.equal(runtime.objectAt('map_test', 12, 13), null, 'no invisible camp seat interactions remain after teardown');
  assert(!runtime.blocksPoint('map_test', 12.5, 13.5), 'no invisible camp log collider remains after teardown');
  assert.deepEqual(runtime.debugState('map_test')[0], {
    mapId: 'map_test', recordCount: 2, interactionTileCount: 3, instanceCount: 2, physicalColliderCount: 0, status: 'ready', error: null,
  });
  runtime.disposeMap('map_test');
  assert.equal(runtime.objectAt('map_test', 8, 10), null);

  // Register actual static bounds through WorldCollision. They extend outside
  // the generated tile and replace it, including finite-Y boundary behavior.
  global.THREE = {Box3:class {
    setFromObject(mesh){this.min=mesh.min;this.max=mesh.max;return this;}
    isEmpty(){return false;}
  }};
  global.WorldCollision = require(path.join(repoRoot,'docs/js/world-collision.js'));
  const physicalRecord={...campLog,id:'physical',col:30,row:30};
  const physicalMesh={min:{x:29.5,y:1,z:29.5},max:{x:30.5,y:2,z:30.5}};
  const physicalData=builtByKey.benchlog;
  const physicalInstance={parent:{},children:[{userData:{meshById:new Map([[physicalData.parts[0].id,physicalMesh]])}}],updateWorldMatrix(){}};
  runtime.registerExternalInstance('physical-map',physicalRecord,physicalData,physicalInstance);
  for(const x of [29.5,29.75,30,30.5,31]) for(const z of [29.5,30,30.5]) for(const y of [null,1,1.5,2]) {
    const registered=global.WorldCollision.blocksBox('physical-map',x,z,0,y);
    assert.equal(runtime.blocksPoint('physical-map',x,z,y),registered,'legacy direct physical bounds match shared owner');
    assert.equal(registered||runtime.blocksPoint('physical-map',x,z,y,true),registered,'shared result needs no duplicate physical scan');
  }
  // The raw footprint still blocks when a nearby renderer has not registered a physical proxy.
  runtime.registerExternalInstance('physical-map',{...physicalRecord,id:'pending',col:33,row:33},physicalData,{});
  assert(runtime.blocksPoint('physical-map',33.5,33.5,null,true),'unregistered footprints remain blocking after shared check');
  runtime.disposeMap('physical-map');
  assert(!global.WorldCollision.blocksBox('physical-map',30,30,0,1.5),'disposal unregisters authored physical bounds');
  delete global.WorldCollision; delete global.THREE;

  const game = read('docs/game.js').toString('utf8');
  assert(game.includes('window.FoliageFurnitureRuntime?.init({'));
  assert(game.includes('window.FoliageFurnitureRuntime?.spawnForMap(mapId);'));
  assert(game.includes('window.FoliageFurnitureRuntime?.disposeMap(mapId);'));
  assert(game.includes('window.FoliageFurnitureRuntime?.objectAt(currentArea, col, row)'));
  assert(game.includes('window.FoliageFurnitureRuntime?.blocksPoint(area, x, z, worldY, sharedFoliageChecked)'));
  assert(game.includes('return furnitureOnlyBlocksMovementAt(area, x, z, worldY, true, false, true)'));
  assert(game.includes('furnitureOnlyBlocksMovementAt(currentArea, wx / TILE, wy / TILE, null, true, false, true)'));
  // Exercise the shipped point wrapper, not just its textual wiring.
  const vm=require('node:vm'), calls=[];
  const env={window:{WorldCollision:{blocksBox:()=>false},FoliageFurnitureRuntime:{blocksPoint(...args){calls.push(args);return false;}}},
    _isZoneArea:()=>true,interiorFurnitureObjects:[]};
  vm.createContext(env);
  vm.runInContext(game.slice(game.indexOf('      function furnitureBlocksMovementAt('),game.indexOf('      function knockbackFurnitureDescriptor(')),env);
  assert.equal(env.furnitureBlocksMovementAt('physical-map',30,30,1.5),false);
  assert.equal(calls.at(-1)[4],true,'shared-tested point skips only registered foliage geometry');
  delete env.window.WorldCollision;
  assert.equal(env.furnitureBlocksMovementAt('physical-map',30,30,1.5),false);
  assert.equal(calls.at(-1)[4],false,'legacy no-shared-owner point still checks real bounds');
  env.furnitureOnlyBlocksMovementAt('physical-map',30,30,1.5,true,true);
  assert.equal(calls.at(-1)[4],false,'player special-height checks keep original foliage collision');

  assert(game.includes('wildernessFoliageFurniture: workspace.wildernessFoliageFurniture || []'));
  assert.match(game, /const ruinGroundY = currentArea === 'map_i_dev_random_ruin' \? window\.DevRandomRuin\?\.getPlayerGroundSupportY\?\.\(\) : null;/);
  assert.match(game, /const seatSurfaceY = ruinSeatSupport\?\.y \?\? ruinGroundY \?\? activeSurfaceYAtWorld\(seat\.x, seat\.z\);[\s\S]{0,300}const seatAbsoluteWorldY = Number\.isFinite\(seat\.worldY\) \? seat\.worldY : seatSurfaceY \+ seat\.y;/);
  const cameraFollow = game.slice(game.indexOf('// ── Camera smooth follow'), game.indexOf('// Safety net: some camera-mode transitions'));
  assert.match(cameraFollow, /activeCameraMode === SHOULDER_SURF_MODE \? playerMesh\.position\.y : _playerGroundY\(\)/, 'seated shoulder camera follows the rendered avatar elevation');
  assert.match(game, /seatWorldY: seatAbsoluteWorldY - seatSurfaceY,[\s\S]{0,100}seatSurfaceY,[\s\S]{0,100}seatAbsoluteWorldY,/);
  const pixelProbe = read('docs/js/pixel-probe.js').toString('utf8');
  assert(pixelProbe.includes('localHeight=${localSeatY.toFixed(5)} surfaceY=${surfaceSeatY.toFixed(5)} absoluteY=${absoluteSeatY.toFixed(5)}'));

  console.log(`foliage furniture wilderness checks passed (${generated.length} generated records)`);
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
