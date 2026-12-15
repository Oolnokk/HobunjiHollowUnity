'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/wall-ornament-placement.js', 'utf8');

async function main() {
  let reads = 0, area = 'map_southern_cloud_forest', world = 'A', applies = 0;
  const storage = new Map(); // Simulates same-tab sidecar changes and world switches.
  const localStorage = {getItem(key) { reads++; return storage.get(key) || null; }};
  const window = {FarmEditor:{init(){},farmLayoutKey(){return world;}},setInterval(){return 1;}};
  const mesh = () => ({userData:{},position:{set(){applies++;}},rotation:{}});
  const object = {id:'a',key:'wallTorch',mesh:mesh(),area:'farm'};
  const objects = [object];
  vm.runInNewContext(source,{window,localStorage});
  window.FarmEditor.init({getCurrentArea:()=>area,interiorFurnitureObjects:objects,DECORATIVE_FURNITURE_DEFS:{}});
  const api = window.WallOrnamentPlacement, sync = api.syncStoredPlayerPlacements;
  const put = placements => storage.set('hobunji_wall_ornaments_v1:'+world,JSON.stringify({placements}));
  const placement = {wallPoint:[1,2,3],wallNormal:[0,0,1],normalOffset:0};
  put({a:placement});
  sync();
  assert.equal(reads,0,'wilderness skips storage and furniture traversal');
  area='farm';
  sync();sync();
  await Promise.resolve();await Promise.resolve();
  assert.equal(applies,1,'duplicate pending restore does not apply twice');
  sync();
  assert.equal(applies,1,'unchanged mounted mesh skips transform');
  assert.equal(api.debugSnapshot().restore.parses,1,'unchanged store is not reparsed');
  object.mesh=mesh();
  sync();await Promise.resolve();
  assert.equal(applies,2,'replacement mesh restores');
  object.mesh=mesh();
  sync();world='B';await Promise.resolve();
  assert.equal(applies,2,'old world restore is discarded');
  put({a:placement});sync();await Promise.resolve();
  assert.equal(applies,3,'new world restore works');
  object.mesh=mesh();sync();put({});await Promise.resolve();
  assert.equal(applies,3,'deleted record cannot be restored asynchronously');
  put({a:placement});sync();objects.length=0;await Promise.resolve();
  assert.equal(applies,3,'removed object cannot be restored asynchronously');
  objects.push(object);sync();area='town';await Promise.resolve();
  assert.equal(applies,3,'leaving home invalidates pending restoration');
  area='interior';sync();await Promise.resolve();
  assert.equal(applies,4,'returning home retries restoration');
  console.log('wall restore scope and stale async guards: ok');
}
main().catch(error=>{console.error(error);process.exitCode=1;});
