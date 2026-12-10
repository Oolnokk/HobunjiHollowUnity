'use strict';

const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

class Node {
  constructor() {
    this.children = [];
    this.parent = null;
    this.userData = {};
    this.name = '';
  }
  add(child) {
    if (child.parent) child.parent.remove(child);
    this.children.push(child);
    child.parent = this;
  }
  remove(child) {
    const index = this.children.indexOf(child);
    if (index >= 0) this.children.splice(index, 1);
    if (child.parent === this) child.parent = null;
  }
  clear() {
    for (const child of this.children) child.parent = null;
    this.children.length = 0;
  }
  traverse(visitor) {
    visitor(this);
    for (const child of this.children) child.traverse ? child.traverse(visitor) : visitor(child);
  }
}
class Group extends Node {}
class DisposableGeometry {
  constructor() { this.disposed = false; }
  dispose() { this.disposed = true; }
}
class DisposableMaterial {
  constructor() { this.disposed = false; }
  dispose() { this.disposed = true; }
}

let now = 0;
const elements = new Map();
const document = {
  getElementById(id) { return elements.get(id) || null; },
  createElement() {
    return {
      id: '',
      style: {},
      dataset: {},
      textContent: '',
      addEventListener() {},
    };
  },
  body: { appendChild(element) { if (element.id) elements.set(element.id, element); } },
};
const context = {
  console,
  document,
  navigator: { deviceMemory: 4 },
  matchMedia: query => ({ matches: query === '(pointer: coarse)' }),
  performance: { now: () => ++now },
  THREE: {
    Group,
    BoxGeometry: class extends DisposableGeometry {},
    EdgesGeometry: class extends DisposableGeometry {},
    LineBasicMaterial: class extends DisposableMaterial {
      constructor(options) {
        super();
        this.opacity = options.opacity;
        this.color = { setHex() {} };
      }
    },
    LineSegments: class extends Node {
      constructor(geometry, material) {
        super();
        this.geometry = geometry;
        this.material = material;
        this.position = { set() {} };
      }
    },
  },
};
context.window = context;
vm.createContext(context);
vm.runInContext(fs.readFileSync('docs/js/player-air-motion-config.js', 'utf8'), context);
vm.runInContext(fs.readFileSync('docs/js/wilderness-chunks.js', 'utf8'), context);

let currentArea = 'map_northern_cliffs';
const TILE = 22;
const player = { x: 56.5 * TILE, y: 56.5 * TILE };
const builtBounds = [];
let disposedChunks = 0;
context.WildernessChunks.init({
  getCurrentArea: () => currentArea,
  isZoneArea: area => String(area).startsWith('map_') && !String(area).startsWith('map_i_'),
  player,
  TILE,
});

const scene = new Group();
const controller = context.WildernessChunks.createZone({
  mapId: currentArea,
  scene,
  cols: 200,
  rows: 200,
  focusCol: 56,
  focusRow: 56,
  buildChunk({ group, bounds }) {
    builtBounds.push({ ...bounds });
    const mesh = new Node();
    mesh.geometry = new DisposableGeometry();
    mesh.material = new DisposableMaterial();
    mesh.userData.wildernessChunkOwnsGeometry = true;
    mesh.userData.wildernessChunkOwnsMaterial = true;
    group.add(mesh);
    return { floorMeshes: [mesh] };
  },
  disposeChunk(record) {
    disposedChunks++;
    record.group.traverse(object => {
      if (object.userData.wildernessChunkOwnsGeometry) object.geometry.dispose();
      if (object.userData.wildernessChunkOwnsMaterial) object.material.dispose();
    });
  },
});

let snap = controller.snapshot();
assert.strictEqual(snap.center.x, 3);
assert.strictEqual(snap.center.z, 3);
assert.strictEqual(snap.lowMemoryStreaming, true, 'coarse-pointer/4 GB test context should use low-memory streaming');
assert.strictEqual(snap.loadRadius, 1, 'low-memory streaming should request only a 3x3 neighborhood');
assert.strictEqual(snap.unloadRadius, 2, 'low-memory streaming should release the trailing ring sooner');
assert.strictEqual(snap.streamBuildIntervalMs, 200, 'low-memory builds should be paced so GC gets time between allocations');
assert.strictEqual(snap.immediateRadius, 0, 'arrival priming should only build the player chunk synchronously');
assert.strictEqual(snap.loaded, 1, 'arrival should synchronously build only the player chunk');
assert.strictEqual(snap.queued, 8, 'the rest of the mobile 3x3 neighborhood should stay queued for paced loading');
assert.ok(builtBounds.every(bounds =>
  bounds.colEnd - bounds.colStart <= 16 &&
  bounds.rowEnd - bounds.rowStart <= 16
), 'every runtime build must stay inside a 16x16 tile chunk');

context.WildernessChunks.update(1 / 60);
snap = controller.snapshot();
assert.strictEqual(snap.loaded, 1, 'the first post-arrival frame should not immediately allocate another chunk');
assert.strictEqual(snap.queued, 8);

context.WildernessChunks.update(0.2);
snap = controller.snapshot();
assert.strictEqual(snap.loaded, 2, 'one queued chunk should build after the low-memory cooldown elapses');
assert.strictEqual(snap.queued, 7);

player.x = (8 * 16 + 1) * TILE;
player.y = (8 * 16 + 1) * TILE;
context.WildernessChunks.update(0.2);
snap = controller.snapshot();
assert.strictEqual(snap.center.x, 8);
assert.strictEqual(snap.center.z, 8);
assert.ok(snap.unloads >= 2, 'distant chunks should unload before the moved-to neighborhood allocates replacements');
assert.strictEqual(snap.loaded, 1, 'the new player chunk should stream without rebuilding a whole neighborhood at once');
assert.strictEqual(snap.queued, 8, 'the moved-to mobile neighborhood should keep its eight surrounding chunks queued');

context.WildernessChunks.primeZone(currentArea, 8 * 16 + 1, 8 * 16 + 1);
snap = controller.snapshot();
assert.strictEqual(snap.loaded, 1, 'explicit transitions/teleports should synchronously keep only the player chunk resident');
assert.strictEqual(snap.queued, 8, 'explicit low-memory priming should leave surrounding chunks paced');

for (let i = 0; i < 8; i++) context.WildernessChunks.update(0.2);
snap = controller.snapshot();
assert.strictEqual(snap.loaded, 9, 'the complete low-memory neighborhood should eventually finish streaming');
assert.strictEqual(snap.queued, 0);

// Interior edits touch no chunk boundary: the previously unconditional 3x3
// rebuild should update exactly the target chunk and keep the other eight live.
const savedAvoided = snap.neighborRebuildsAvoided; // Measures real resident halo builds avoided by interior edits.
const interiorEdit = context.WildernessChunks.rebuildZone(currentArea, 8 * 16 + 8, 8 * 16 + 8);
assert.strictEqual(interiorEdit, 1, 'an interior edit rebuilds only its owning chunk');
snap = controller.snapshot();
assert.strictEqual(snap.loaded, 9, 'the other eight resident chunks remain intact');
assert.strictEqual(snap.neighborRebuildsAvoided - savedAvoided, 8,
  'interior edits skip all eight neighboring chunk teardown/rebuild operations');

// A tile on the east edge needs just that neighboring chunk, not north/south or diagonals.
const edgeEdit = context.WildernessChunks.rebuildZone(currentArea, 8 * 16 + 15, 8 * 16 + 8);
assert.strictEqual(edgeEdit, 2, 'east seam edit rebuilds the source and east-adjacent chunk');
context.WildernessChunks.update(0.2); // Returns the one deferred edge chunk to the full nine-chunk resident set.
assert.strictEqual(controller.snapshot().loaded, 9);

// Corner edits affect the diagonal and both orthogonal seams, no other chunks.
const cornerEdit = context.WildernessChunks.rebuildZone(currentArea, 8 * 16 + 15, 8 * 16 + 15);
assert.strictEqual(cornerEdit, 4, 'corner seam edit rebuilds exactly its 2x2 participating chunks');
for (let i = 0; i < 3; i++) context.WildernessChunks.update(0.2);
assert.strictEqual(controller.snapshot().loaded, 9);
assert.strictEqual(controller.snapshot().editSeamMarginTiles, 4, 'mobile diagnostics report the conservative edge margin');

player.x = (9 * 16 + 1) * TILE;
context.WildernessChunks.update(0.2);
snap = controller.snapshot();
assert.strictEqual(snap.center.x, 9);
assert.ok(snap.loaded <= 12, 'travel should keep the resident set bounded while the hysteresis ring trails behind');
assert.ok(snap.queued <= 3, 'crossing one chunk boundary should queue only the new leading edge, not another full zone neighborhood');

const attached = new Node();
assert.strictEqual(context.WildernessChunks.attachObject(currentArea, 9 * 16 + 1, 8 * 16 + 1, attached), true);
assert.ok(attached.parent?.userData?.wildernessChunk, 'tile-owned runtime patches should attach to their chunk');

const loadedBeforeRebuild = controller.snapshot().loaded;
const rebuilt = context.WildernessChunks.rebuildZone(currentArea, 9 * 16 + 1, 8 * 16 + 1);
assert.ok(rebuilt >= 1, 'an edit should rebuild at least the resident player chunk');
snap = controller.snapshot();
// Chunks outside the edit's 3x3 halo stay resident; of the affected ones only the nearest reloads synchronously.
assert.strictEqual(snap.loaded, loadedBeforeRebuild - rebuilt + 1, 'low-memory edit rebuilds should restore only one affected chunk synchronously');
assert.ok(snap.queued <= 8, 'affected neighbor rebuilds should return through the paced in-radius queue');

currentArea = 'farm';
context.WildernessChunks.update(5);
assert.strictEqual(controller.snapshot().loaded, 0, 'inactive wilderness chunks should be released after the delay');
assert.ok(disposedChunks > 0, 'unloading must execute owned-resource cleanup');

context.WildernessChunks.destroyZone('map_northern_cliffs');
assert.strictEqual(context.WildernessChunks.snapshot().zones.length, 0);

// Reproduce repeated lunge-scale center changes without a cooldown tick:
// stale requests must not retain their old distance-zero priority.
{
  const rapid = context.WildernessChunks.createZone({
    mapId: 'rapid', scene: new Group(), cols: 200, rows: 200,
    buildChunk: () => ({}),
    buildChunkStages: function* () { yield; yield; return {}; },
  });
  rapid.setCenter(3*16+8, 3*16+8);
  rapid.setCenter(4*16+8, 4*16+8);
  assert.strictEqual(rapid.queue.get('3,3').distance, 1);
  assert.strictEqual(rapid.queue.get('4,4').distance, 0);
  rapid.updateActive(4*16+8, 4*16+8, .2);
  assert.strictEqual(rapid.staged?.key || [...rapid.loaded.keys()][0], '4,4', 'current destination outranks stale requests');
  if (rapid.staged) rapid.stepStaged(Infinity);
  const before = rapid.snapshot();
  rapid.beginStaged(4, 5);
  rapid.stepStaged(0);
  const staged = rapid.staged;
  assert.strictEqual(rapid.rebuild(8*16+8, 8*16+8), 0);
  assert.strictEqual(rapid.staged, staged, 'unrelated edits must not discard a valid partial build');
  rapid.rebuild(4*16+8, 5*16+8);
  assert.strictEqual(rapid.staged, null, 'overlapping edits invalidate partial terrain');
  assert.strictEqual(rapid.queue.has('4,5'), true);
  rapid.setCenter(10*16+8, 10*16+8);
  assert.ok([...rapid.queue.values()].every(q => Math.max(Math.abs(q.cx-10),Math.abs(q.cz-10))<=1));
  assert.ok(rapid.snapshot().queueDrops > before.queueDrops);
  assert.strictEqual(rapid.snapshot().rebuilds, 0, 'travel and edits to unloaded chunks do not increment resident rebuilds');
  context.WildernessChunks.destroyZone('rapid');
}

// Old/new den footprints can overlap the same seam; rebuild each resident
// owner once and expose why the rebuild took place.
{
  const batched = context.WildernessChunks.createZone({
    mapId: 'batch', scene: new Group(), cols: 200, rows: 200, buildChunk: () => ({}),
  });
  batched.prime(8*16+8,8*16+8);
  for(let i=0;i<8;i++)batched.updateActive(8*16+8,8*16+8,.2);
  const edits=[{col:8*16+15,row:8*16+8},{col:9*16,row:8*16+8},{col:8*16+15,row:8*16+8}];
  assert.strictEqual(context.WildernessChunks.rebuildZoneTiles('batch', edits, 'den-relocation'),2);
  assert.strictEqual(batched.snapshot().rebuildBatches,1);
  assert.strictEqual(batched.snapshot().lastRebuild.reason,'den-relocation');
  assert.strictEqual(batched.snapshot().lastRebuild.chunks,2);
  assert.strictEqual(context.WildernessChunks.rebuildZoneTiles('batch',null),0,'malformed batch cannot cause full invalidation');
  context.WildernessChunks.destroyZone('batch');
}

// Desktop explicit edits must never leave holes while replacements stream.
{
  const desktopContext = { ...context, navigator: { deviceMemory: 16 }, matchMedia: () => ({ matches: false }) };
  desktopContext.window = desktopContext;
  vm.createContext(desktopContext);
  vm.runInContext(fs.readFileSync('docs/js/wilderness-chunks.js', 'utf8'), desktopContext);
  const desktop = desktopContext.WildernessChunks.createZone({
    mapId:'desktop', scene:new Group(), cols:200, rows:200,
    buildChunk:()=>({}), buildChunkStages:function*(){yield;return {};},
  });
  desktop.prime(8*16+8,8*16+8);
  for(let i=0;i<100;i++)desktop.updateActive(8*16+8,8*16+8,.2);
  const count=desktop.loaded.size;
  assert.strictEqual(count,25);
  assert.strictEqual(desktop.rebuild(),25);
  assert.strictEqual(desktop.loaded.size,count,'desktop full refresh replaces every resident chunk before returning');
  assert.strictEqual(desktop.queue.size,0,'desktop explicit rebuild must not create missing visible chunks');
  assert.strictEqual(desktop.staged,null);
  desktopContext.WildernessChunks.destroyZone('desktop');
}

console.log('Wilderness low-memory chunk lifecycle tests passed.');

// Streaming retirement detaches immediately, but owns resources until paced disposal finishes.
{
  const sceneA=new Group(),sceneB=new Group(),cleaned=[],detached=[];
  const make=(mapId,scene)=>context.WildernessChunks.createZone({
    mapId,scene,cols:200,rows:200,
    buildChunk({group}){const child=new Node();group.add(child);return {child};},
    buildChunkStages:function*(){yield 'first';yield 'second';return {};},
    onChunkUnloaded(record){detached.push(record.key);},
    disposeChunk(record){cleaned.push(record.key);},
    disposeChunkStages:function*(record){
      for(let i=0;i<5;i++){now+=2;yield 'retire resources';}
      cleaned.push(record.key);
    },
  });
  const a=make('retire-a',sceneA),b=make('retire-b',sceneB);
  a.prime(3*16+8,3*16+8);b.prime(3*16+8,3*16+8);
  const old=a.loaded.get('3,3'),otherRevision=context.WildernessChunks.sceneResidencyVersion(sceneB);
  a.unloadOutside(9,9,true);
  assert.equal(old.group.parent,null,'retirement removes group from scene immediately');
  assert.equal(a.loaded.size,0,'retired chunks cannot be found by gameplay');
  assert.equal(detached.includes('3,3'),true,'registry detachment occurs before resource disposal');
  assert.equal(cleaned.length,0,'disposal waits for the budget');
  assert.equal(a.snapshot().pendingRetirements,1);
  assert.equal(context.WildernessChunks.sceneResidencyVersion(sceneB),otherRevision,'unrelated zone revision unchanged');
  a.stepRetiring(3);
  assert.equal(a.snapshot().pendingRetirements,1,'one atomic step can overrun but remaining disposal waits');
  assert.ok(a.snapshot().lastRetire.ms>0);
  context.WildernessChunks.destroyZone('retire-a');
  assert.equal(a.snapshot().pendingRetirements,0,'explicit destroy flushes retirement backlog');
  assert.equal(old.group.children.length,0);
  assert.equal(cleaned.filter(key=>key==='3,3').length,1,'owned resources retired exactly once');
  context.WildernessChunks.destroyZone('retire-b');
}

// Missing current chunk must not be held behind a paced disposal backlog or low-memory cooldown.
{
  const scene=new Group(),api=context.WildernessChunks;
  const ctl=api.createZone({mapId:'retire-priority',scene,cols:200,rows:200,
    buildChunk:()=>({}),buildChunkStages:function*(){yield 'floor';return {};},
    disposeChunk:()=>{},disposeChunkStages:function*(){for(let i=0;i<20;i++){now+=2;yield;}}
  });
  ctl.prime(3*16+8,3*16+8);
  const destination=9*16+8;
  for(let i=0;i<30&&!ctl.loaded.has('9,9');i++)ctl.updateActive(destination,destination,.001);
  assert.ok(ctl.loaded.has('9,9'),'current chunk finishes ahead of old retirement');
  assert.ok(ctl.retiring.length>0,'retirement still pending when current terrain becomes available');
  api.destroyZone('retire-priority');
}

{
  const motion=context.PlayerAirMotionConfig, path={};
  const actor={x:55*TILE,y:56*TILE,lunging:true,lungeStartX:55*TILE,lungeStartY:56*TILE,
    lungeDirX:1,lungeDirY:0,lungeDistancePx:4*TILE,lungeT:.3};
  assert.strictEqual(motion.remainingLungePath(actor,TILE,path),true);
  assert.strictEqual(path.endX,59);
  assert.strictEqual(motion.segmentBoxEntry(path,64,48,80,64),Infinity);
  actor.lungeDistancePx=30*TILE;actor.x=60*TILE;
  assert.strictEqual(motion.remainingLungePath(actor,TILE,path),true);
  assert.strictEqual(path.endX,85);assert.strictEqual(path.x,60);
  assert.strictEqual(motion.segmentBoxEntry(path,64,48,80,64),4/25);
  assert.strictEqual(motion.segmentBoxEntry(path,48,64,64,80),Infinity);
  actor.lungeDirX=-1;actor.x=55*TILE;actor.lungeDistancePx=20*TILE;
  assert.strictEqual(motion.remainingLungePath(actor,TILE,path),true);
  assert.strictEqual(path.endX,35);
  actor.lungeDistancePx=0;
  assert.strictEqual(motion.remainingLungePath(actor,TILE,path),false);
  actor.lungeDistancePx=20*TILE;actor.lunging=false;
  assert.strictEqual(motion.remainingLungePath(actor,TILE,path),false);
  const other={...actor,lunging:true,lungeDirX:1,lungeDistancePx:2*TILE};
  assert.strictEqual(motion.remainingLungePath(other,TILE,path),true);
  assert.strictEqual(path.endX,57,'independent actor uses its own shorter distance');
  other._windLungeIntegrated=true;
  assert.strictEqual(motion.remainingLungePath(other,TILE,path),false,'curved or drifted travel cannot claim a straight-line chunk route');
  delete other._windLungeIntegrated;
  context.FeyIllusions={hasRuntime:a=>a===other};
  assert.strictEqual(motion.remainingLungePath(other,TILE,path),false,'pending steering changes invalidate straight-line prediction before first movement');
  delete context.FeyIllusions;
  context.ResourceSystem={hasWindblown:a=>a===other};
  assert.strictEqual(motion.remainingLungePath(other,TILE,path),false,'wind invalidates straight-line prediction before first movement');
  delete context.ResourceSystem;
  other.lungeT=NaN;
  assert.strictEqual(motion.remainingLungePath(other,TILE,path),false,'unknown active timer fails back to normal ordering');

  const route=context.WildernessChunks.createZone({mapId:'lunge-route',scene:new Group(),cols:200,rows:200,
    focusCol:55,focusRow:56,buildChunk:()=>({})});
  actor.x=55*TILE;actor.y=56*TILE;actor.lunging=true;actor.lungeDirX=1;actor.lungeDistancePx=30*TILE;
  const before=route.snapshot();
  route.updateActive(55,56,.2,actor,TILE);
  assert.strictEqual(route.loaded.has('4,3'),true,'next forward chunk before unrelated queued scenery');
  assert.strictEqual(route.snapshot().queued,before.queued-1,'no extra requests');
  assert.strictEqual(route.snapshot().lungePrioritizedBuilds,1);
  context.WildernessChunks.setLungePriorityEnabled(false);
  route.updateActive(55,56,.2,actor,TILE);
  assert.strictEqual(route.loaded.has('2,2'),true,'disabled returns to legacy ordering');
  context.WildernessChunks.setLungePriorityEnabled(true);
  context.WildernessChunks.destroyZone('lunge-route');
}

{
  const api=context.WildernessChunks;
  const area='residency-test';
  const ctl=api.createZone({mapId:area,scene:new Group(),cols:48,rows:48,focusCol:4,focusRow:4,buildChunk:()=>({})});
  api.setResidencyMode('prebuilt');
  for(let i=0;i<20&&!api.prepareArrival(area,99,4,4,null);i++){}
  assert.equal(ctl.loaded.size,9,'all finite chunks prepared');
  assert.equal(api.arrivalStatus(area,99).status,'ready');
  const builds=ctl.builds;
  ctl.updateActive(40,40,1);
  assert.equal(ctl.loaded.size,9,'movement retains far chunks');
  assert.equal(ctl.builds,builds,'movement needs no new terrain');
  api.rebuildZone(area,40,40);
  assert.equal(ctl.loaded.size,9,'resident edit restores all affected chunks even on low memory mode');
  api.setResidencyMode('streamed');
  api.prepareArrival(area,100,4,4,null);
  assert.equal(ctl.residencyMode,'streamed','next entry restores legacy streaming');
  api.destroyZone(area);
  const big=api.createZone({mapId:area,scene:new Group(),cols:80,rows:80,focusCol:4,focusRow:4,buildChunk:()=>({})});
  api.setResidencyMode('prebuilt');api.prepareArrival(area,101,4,4,null);
  api.cancelArrival(area,101,'test timeout');
  assert.equal(big.residencyMode,'streamed');
  assert.equal(api.arrivalStatus(area,101).status,'fallback');
  assert.equal(api.prepareArrival(area,101,4,4,null),true,'failed generation does not restart');
  api.destroyZone(area);api.setResidencyMode('streamed');
}
console.log('PASS whole-zone residency, edit, next-entry rollback and cancellation');

{
  const api=context.WildernessChunks,area='adaptive-arrival';
  api.setResidencyMode('adaptive');
  const ctl=api.createZone({mapId:area,scene:new Group(),cols:200,rows:200,focusCol:80,focusRow:80,buildChunk:()=>({}),buildChunkStages:function*(){yield 'terrain';return {};}});
  for(let i=0;i<100&&!api.prepareArrival(area,119,80,80,null);i++){}
  assert.equal(api.arrivalStatus(area,119).status,'ready');
  assert.equal(api.arrivalStatus(area,119).total,9,'low-memory local arrival requires only the 3x3 neighborhood');
  assert.equal(ctl.loaded.size,9);
  assert.equal(ctl.residencyMode,'streamed','ordinary distance-based retention continues after arrival');
  assert.equal(api.isFullMode(),false);
  api.cancelGeneration(119,'loader closed');
  assert.equal(api.arrivalStatus(area,119).status,'ready');
  const before=ctl.builds;
  ctl.updateActive(96,80,1,null,0,0);
  assert.equal(ctl.builds,before,'optional terrain does not run past shared deadline');
  assert(ctl.queue.size>0,'forward neighborhood is queued');
  api.destroyZone(area);api.setResidencyMode('streamed');
  const desktopContext={...context,navigator:{deviceMemory:8},matchMedia:()=>({matches:false})};
  desktopContext.window=desktopContext;vm.createContext(desktopContext);
  vm.runInContext(fs.readFileSync('docs/js/wilderness-chunks.js','utf8'),desktopContext);
  const desktopApi=desktopContext.WildernessChunks;
  assert.equal(desktopApi.getResidencyMode(),'adaptive');
  const desktop=desktopApi.createZone({mapId:area,scene:new Group(),cols:200,rows:200,focusCol:80,focusRow:80,buildChunk:()=>({}),buildChunkStages:function*(){yield 'terrain';return {};}});
  for(let i=0;i<100&&!desktopApi.prepareArrival(area,120,80,80,null);i++){}
  assert.equal(desktopApi.arrivalStatus(area,120).status,'ready');
  assert.equal(desktop.loaded.size,25,'desktop arrival prepares only 5x5 local chunks');
  desktop.updateActive(96,80,1,null,0,now+1000);
  for(let i=0;i<10;i++)desktop.updateActive(96,80,1,null,0,now+1000);
  assert(desktop.loaded.has('7,5'),'budgeted movement continues building ahead');
  desktopApi.destroyZone(area);
  console.log('PASS adaptive local covered arrival, desktop neighborhood and expired optional terrain allowance');
}

{
  const api=context.WildernessChunks;
  api.setResidencyMode('full');
  const ids=['boot-map-a','boot-map-b'];
  const controllers=ids.map(mapId=>api.createZone({mapId,scene:new Group(),cols:48,rows:48,focusCol:4,focusRow:4,buildChunk:()=>({})}));
  for(const id of ids){for(let i=0;i<20&&!api.prepareArrival(id,120,4,4,null);i++){}assert.ok(api.isFullyResident(id));}
  assert.equal(controllers[0].loaded.size,9,'second boot map must not evict first');
  controllers[0].updateInactive(1000);
  assert.equal(controllers[0].loaded.size,9,'fully resident inactive map must not unload');
  api.cancelGeneration(120,'boot complete');
  const builds=controllers[0].builds;
  assert.equal(api.prepareArrival(ids[0],121,30,30,null),true,'later gate arrival needs no preparation');
  assert.equal(api.arrivalStatus(ids[0],121).status,'ready');
  assert.equal(controllers[0].builds,builds);
  for(const id of ids)api.destroyZone(id);
  api.setResidencyMode('streamed');
  console.log('PASS full startup retains multiple maps across inactivity and later arrivals');
}

{
  const api=context.WildernessChunks, area='residency-gpu-test';
  const ctl=api.createZone({mapId:area,scene:new Group(),cols:32,rows:32,focusCol:4,focusRow:4,buildChunk:()=>({})});
  api.setResidencyMode('gpu');
  for(let i=0;i<20&&!api.prepareArrival(area,102,4,4,null);i++){}
  assert.equal(ctl.loaded.size,4,'unsupported GPU warmup preserves complete CPU geometry');
  assert.equal(ctl.residencyMode,'prebuilt');
  assert.equal(api.arrivalStatus(area,102).status,'partial');
  api.destroyZone(area);api.setResidencyMode('streamed');
}

{
  // Actual initialization: adaptive defaults, legacy migration and explicit mode persistence.
  const source=fs.readFileSync('docs/js/wilderness-chunks.js','utf8');
  const legacyKey='hobunjiWildernessResidency', explicitKey='hobunjiWildernessResidencyV2'; // Keys for old and new policy.
  const cases=[
    [8,false,'',null,null,'adaptive'],
    [undefined,false,'',null,null,'adaptive'],
    [4,false,'',null,null,'streamed'],
    [8,true,'',null,null,'streamed'],
    [8,false,'','streamed',null,'adaptive'],
    [4,false,'','streamed',null,'streamed'],
    [8,false,'','gpu',null,'gpu'],
    [8,false,'','prebuilt',null,'prebuilt'],
    [4,true,'','full',null,'full'],
    [8,false,'','gpu','streamed','streamed'],
    [8,false,'','streamed','prebuilt','prebuilt'],
    [8,false,'','streamed','invalid','adaptive'],
    [8,false,'?residency=streamed','streamed',null,'streamed'],
    [4,true,'?renderer=webgpu&residency=full','streamed',null,'full'],
    [8,false,'?residency=invalid','streamed',null,'adaptive'],
    [8,false,'?residency=prebuilt','gpu','streamed','prebuilt'],
  ]; // RAM, pointer, URL, legacy choice, explicit choice, expected.
  const boot=(memory,coarse,search,storage)=>{
    const launch={...context,navigator:{deviceMemory:memory},matchMedia:()=>({matches:coarse}),URLSearchParams,location:{search},localStorage:storage};
    launch.window=launch;vm.createContext(launch);vm.runInContext(source,launch);
    return launch.WildernessChunks;
  };
  for(const [memory,coarse,search,legacy,explicit,expected] of cases){
    const saved=new Map([[legacyKey,legacy],[explicitKey,explicit]]); // Mock persisted browser settings.
    let writes=0;
    const storage={getItem:key=>saved.get(key),setItem:(key,value)=>{writes++;saved.set(key,value);}};
    const api=boot(memory,coarse,search,storage);
    assert.equal(api.snapshot().requestedResidency,expected,JSON.stringify([memory,coarse,search,legacy,explicit]));
    assert.equal(api.isFullMode(),expected==='full','boot gate must agree with diagnostics');
    assert.equal(writes,0,'initialization and launch links must not overwrite preferences');
    api.setResidencyMode('streamed');
    assert.equal(saved.get(explicitKey),'streamed','new explicit streamed selection is persisted');
    assert.equal(boot(memory,coarse,'',storage).snapshot().requestedResidency,'streamed','explicit choice survives reload');
  }
  const blocked={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}}; // Private mode or quota failures.
  assert.equal(boot(8,false,'',blocked).getResidencyMode(),'adaptive');
  assert.equal(boot(4,false,'',blocked).isFullMode(),false);
  assert.equal(boot(8,false,'?residency=streamed',blocked).isFullMode(),false);
  console.log('PASS adaptive residency defaults, legacy migration, explicit persistence and URL precedence');
}

{
  const api=context.WildernessChunks, area='residency-cancel-generation-test';
  const ctl=api.createZone({mapId:area,scene:new Group(),cols:80,rows:80,focusCol:4,focusRow:4,buildChunk:()=>({})});
  api.setResidencyMode('prebuilt');api.prepareArrival(area,103,4,4,null);
  api.cancelGeneration(102,'stale close');
  assert.equal(api.arrivalStatus(area,103).status,'preparing','stale loader cannot cancel newer residency');
  api.cancelGeneration(103,'superseded');
  assert.equal(api.arrivalStatus(area,103).status,'fallback');
  assert.equal(api.prepareArrival(area,103,4,4,null),true,'terminal generation never restarts');
  api.destroyZone(area);api.setResidencyMode('streamed');
}

(async ()=>{
  // The warmup adapter must use Three's native cache, skip shared buffers,
  // wait for error scopes, and never delete a replacement entry after reset.
  const source=fs.readFileSync('docs/js/renderer-backend.js','utf8');
  const sb={console,THREE:{REVISION:'187'},Float32Array,Uint16Array,Uint32Array,performance:{now:()=>0}};
  sb.window=sb;vm.createContext(sb);vm.runInContext(source,sb);
  const attr=()=>({isBufferAttribute:true,array:new Float32Array(12)});
  const geometry=a=>({isBufferGeometry:true,attributes:{position:a},index:null});
  const registered=new Set(),data=new Map(),deleted=[],submitted=[],scopes=[];
  let error=null;
  const device={pushErrorScope:()=>{},popErrorScope:()=>new Promise(resolve=>scopes.push(resolve))};
  const backend={device,isWebGPUBackend:true,getBufferAttribute:a=>a,has:()=>false,get:()=>null,delete:()=>{}};
  const attrs={data,has:a=>data.has(a),get:a=>data.get(a),update:a=>{submitted.push(a);data.set(a,{version:0});},
    delete:a=>{deleted.push(a);data.delete(a);}};
  const renderer={isWebGPURenderer:true,_initialized:true,backend,_attributes:attrs,
    _geometries:{has:g=>registered.has(g),initGeometry:g=>registered.add(g)}};
  const flush=async()=>{for(const resolve of scopes.splice(0))resolve(error);for(let i=0;i<10;i++)await Promise.resolve();};
  const shared=attr(),a=geometry(shared),b=geometry(shared),owned=attr(),g=geometry(owned);
  const iterator=sb.HobunjiRenderer.warmStaticGeometry(renderer,new Set([a,g]),new Set([a,b,g]));
  const first=iterator.next();
  assert.ok(first.value.includes('skipped'),'shared geometry must not be registered for native warmup');
  assert.equal(registered.has(a),false);
  assert.equal(submitted.length,1);
  assert.equal(submitted[0],owned);
  assert.equal(iterator.next().done,false,'unresolved GPU error scopes hold completion');
  assert.equal(submitted.length,1,'pending submission must not repeat');
  await flush();
  const completed=iterator.next();
  assert.ok(completed.value.includes('uploaded'));
  assert.equal(iterator.next().done,true);
  assert.equal(data.has(owned),true,'native cache retains warmed buffer');
  const failing=attr(),bad=geometry(failing),job=sb.HobunjiRenderer.warmStaticGeometry(renderer,new Set([bad]));
  job.next();
  error={message:'test GPU failure'};
  const replacement={version:1};
  data.set(failing,replacement); // Another owner replaced this native entry before the error settled.
  await flush();
  assert.equal(data.get(failing),replacement,'stale error cannot delete replacement entry');
  assert.equal(deleted.includes(failing),false);
  let caught=false;try{job.next();}catch(e){caught=/test GPU failure/.test(e.message);}
  assert.ok(caught,'GPU scope failure is observable by residency fallback');
  console.log('PASS native GPU cache ownership, shared attribute exclusion, scope wait and stale-error protection');
})().catch(error=>{console.error(error);process.exitCode=1;});

// Explicit frame boundaries for future GPU uploads: no busy waiting, and
// immediate current-chunk promotion must bypass asynchronous stages.
{
  const api=context.WildernessChunks, scene=new Group(), events=[];
  let ready=false, finalized=0;
  const ctl=api.createZone({
    mapId:'gpu-frame-boundary',scene,cols:200,rows:200,
    buildChunk:()=>({}),
    buildChunkStages:function*(ctx){
      try {
        events.push('cpu');
        assert.strictEqual(api.canWaitForGpu(ctx.group),!ctx.forceSynchronous,'only active paced context can wait');
        while(!ready&&!ctx.forceSynchronous){
          assert.strictEqual(api.canWaitForGpu(ctx.group),true);
          events.push('wait');
          yield {checkpoint:'gpu wait',nextFrame:true};
        }
        assert.strictEqual(api.canWaitForGpu(ctx.group),!ctx.forceSynchronous);
        events.push(ctx.forceSynchronous?'sync fallback':'gpu ready');
        yield 'finish CPU';
        return {completed:true};
      } finally {finalized++;}
    }
  });
  ctl.beginStaged(2,2);
  assert.strictEqual(ctl.stepStaged(10000),null);
  assert.strictEqual(events.join(','),'cpu,wait','one async checkpoint despite generous budget');
  assert.strictEqual(ctl.lastStage.checkpoint,'gpu wait');
  assert.strictEqual(ctl.loaded.size,0);
  assert.strictEqual(api.canWaitForGpu(new Group()),false,'unrelated group cannot wait');
  assert.strictEqual(ctl.stepStaged(10000),null);
  assert.strictEqual(events.join(','),'cpu,wait,wait','one poll per scheduler invocation');
  ready=true;
  assert.strictEqual(ctl.stepStaged(10000).payload.completed,true);
  assert.strictEqual(events.join(','),'cpu,wait,wait,gpu ready');
  assert.strictEqual(finalized,1);
  assert.strictEqual(api.canWaitForGpu(ctl.loaded.get('2,2').group),false,'published chunk no longer owns a staged context');
  ready=false;
  ctl.beginStaged(2,3);
  ctl.stepStaged(10000);
  assert.strictEqual(ctl.load(2,3).payload.completed,true,'promotion finishes the same generator without waiting');
  assert.strictEqual(events[events.length-1],'sync fallback');
  assert.strictEqual(finalized,2);
  ctl.beginStaged(3,3);
  ctl.stepStaged(10000);
  assert.strictEqual(ctl.cancelStaged('test'),true);
  assert.strictEqual(finalized,3,'cancel closes suspended generator exactly once');
  assert.strictEqual(ctl.loaded.has('3,3'),false);
  api.destroyZone('gpu-frame-boundary');
}
// Entering a staged chunk uses ordinary GPU upload even without explicit load().
{
  const api=context.WildernessChunks,scene=new Group(),events=[];
  const ctl=api.createZone({mapId:'gpu-center-priority',scene,cols:200,rows:200,
    buildChunk:()=>({}),buildChunkStages:function*(ctx){
      try{
        while(api.canWaitForGpu(ctx.group)){
          events.push('waiting:'+ctx.key);yield {checkpoint:'gpu wait',nextFrame:true};
        }
        events.push('finished:'+ctx.key);return {};
      }finally{events.push('closed:'+ctx.key);}
    }
  });
  ctl.setCenter(2*16+8,2*16+8);
  ctl.beginStaged(3,2);ctl.stepStaged(10000);
  assert.strictEqual(api.canWaitForGpu(ctl.staged.group),true);
  assert.strictEqual(api.auditResidency().zones.find(z=>z.mapId==='gpu-center-priority').orphanGroups.length,0,'live staged group is not a leak');
  ctl.updateActive(3*16+8,2*16+8,.2);
  assert(ctl.loaded.has('3,2'),'center change bypasses GPU wait without explicit load');
  ctl.beginStaged(4,2);ctl.stepStaged(10000);
  ctl.updateActive(3*16+8,3*16+8,.2);
  assert(ctl.loaded.has('3,3'),'current chunk preempts unrelated background wait');
  assert(ctl.queue.has('4,2'),'cancelled nearby work remains queued');
  assert.strictEqual(ctl.lastStageCancelReason,'current-chunk-priority');
  api.destroyZone('gpu-center-priority');
}
