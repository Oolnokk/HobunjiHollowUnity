const fs = require('fs');
const path = require('path');
const vm = require('node:vm');

const root = path.join(__dirname, '..'); // Used to read the exact production loader/runtime files from this checkout.
const loader = fs.readFileSync(path.join(root, 'docs/js/house-pieces.js'), 'utf8'); // Used to assert parser-time script ordering.
const runtime = fs.readFileSync(path.join(root, 'docs/js/natural-surface-stretch-runtime.js'), 'utf8'); // Used to assert nested terrain attachments are observed.
const post = fs.readFileSync(path.join(root, 'docs/js/natural-surface-stretch-post-jigsaw.js'), 'utf8'); // Used to assert render-time mutation ordering.

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const terrainChunkAt = loader.indexOf("['TerrainRenderChunks', 'terrain-render-chunks.js"); // Used as the source module that can clone a loading texture and replace UVs.
const postGuardToken = "['NaturalSurfaceStretchPostJigsaw', naturalSurfaceScript('natural-surface-stretch-post-jigsaw.js')]"; // Used as the coherently-versioned final guard token after TerrainRenderChunks.
const postGuardAt = loader.indexOf(postGuardToken); // Used as the final guard that must load after TerrainRenderChunks.
assert(terrainChunkAt >= 0 && postGuardAt > terrainChunkAt, 'post-Jigsaw natural-surface guard must load after TerrainRenderChunks');

assert(/THREE\.Object3D\?\.prototype/.test(runtime), 'runtime repair must observe nested Object3D.add attachments, not only Scene.add');
assert(/naturalApi\.naturalizeMesh\s*=\s*wrappedNaturalizeMesh/.test(runtime), 'runtime repair must hook the authoritative NaturalSurfaceMaterials.naturalizeMesh path');
assert(/natural_#\?\[0-9a-f\]\{6\}/.test(runtime) || /natural_#\?\[0-9a-f\]\{6\}/i.test(runtime), 'runtime repair must recognize metadata-less natural texture names');

const source = file => fs.readFileSync(path.join(root, 'docs/js', file), 'utf8'); // Loads the actual render hook and terrain implementations.
const events = []; // Captures terrain staging in native draw order.
let now = 0; // Both scanners must honor the first timestamp even when it is zero.
class Renderer {
  constructor() { this.__hobunjiR128NativeRender = () => events.push('draw'); }
}
const window = {
  THREE: { WebGLRenderer: Renderer, BufferGeometry: class {}, Mesh: class {} },
  NaturalSurfaceStretchRuntime: { inspectObject: mesh => events.push(['repair', mesh]) },
};
const typedArrayRealm={Float32Array,Float64Array,Int8Array,Int16Array,Int32Array,Uint8Array,Uint8ClampedArray,Uint16Array,Uint32Array}; // Three checks normalized attribute constructors by identity; share the browser-like realm.
const context = vm.createContext({ ...typedArrayRealm, window, performance: { now: () => now }, console: { debug() {}, warn: (...args) => { throw new Error(String(args[0])); } } });
for (const file of ['render-hooks.js', 'terrain-render-chunks.js', 'natural-surface-stretch-post-jigsaw.js']) vm.runInContext(source(file), context);
// The standalone scenery author loads Three r128 without the gameplay renderer bridge.
const editor = { THREE: { BufferGeometry: class {}, Mesh: class {} } }; // Only geometry constructors are required for the manual API.
vm.runInNewContext(source('terrain-render-chunks.js'), { window: editor });
assert(typeof editor.TerrainJigsawUV.bakeMesh === 'function', 'the scenery author can load the baker without a renderer shim');
const renderer = new Renderer(); // Uses the ordinary RenderHooks prototype entry.
const hooks = window.RenderHooks;
const mesh = { geometry: { index: {} }, userData: { onTerrainGeometryReady: geometry => events.push(['notify', geometry]) } };
const scene = { isScene: true, children: [mesh] };
const camera = {};
const draw = (world, passes) => {
  hooks.beginWorldFrame({ renderer, scene: world, camera });
  try { for (const pass of passes) renderer.render(pass, camera); }
  finally { hooks.endWorldFrame(); }
};

draw(scene, [{ isScene: true, children: [] }, scene, scene]);
assert(events.length === 4 && events[0] === 'draw' && events[1][0] === 'notify' && events[2] === 'draw' && events[3] === 'draw', 'a world scene notifies exactly once before its first draw');
assert(window.TerrainRenderChunks.preparationSnapshot().renderPasses === 1, 'auxiliary passes and scenes never prepare terrain again');
events.length = 0;
now = 17;
draw(scene, [scene]);
assert(events.length === 1 && events[0] === 'draw', 'an unchanged revision is not published twice');
mesh.userData.terrainGeometryRevision = 1;
now = 40;
draw(scene, [scene]);
assert(events[1][0] === 'notify' && events[1][1] === mesh.geometry, 'a new owner revision publishes on the next preparation');

const previousNotices = window.TerrainRenderChunks.preparationSnapshot().geometryNoticeScans; // Standalone draws also coalesce repeated submissions of the same scene.
now = 41;
renderer.render(scene, camera);
now = 45;
renderer.render(scene, camera);
assert(window.TerrainRenderChunks.preparationSnapshot().geometryNoticeScans === previousNotices);
now = 57;
renderer.render(scene, camera);
assert(window.TerrainRenderChunks.preparationSnapshot().geometryNoticeScans === previousNotices + 1);

// Production observer path: a crowded scene must not enumerate unrelated roots on each notice.
window.OutlineRenderPerformance = { terrainOwnerTopologyNotifications: () => true };
const crowded = { isScene: true, children: [] };
function addOwnerRoot(mesh) {
  mesh.parent = crowded;
  crowded.children.push(mesh);
  window.TerrainRenderChunks.noteSceneTopology(crowded, crowded, 'add', [mesh]);
}
function removeOwnerRoot(mesh) {
  crowded.children.splice(crowded.children.indexOf(mesh), 1);
  mesh.parent = null;
  window.TerrainRenderChunks.noteSceneTopology(crowded, crowded, 'remove', [mesh]);
}
const makeOwner = () => ({geometry:{index:{}},userData:{onTerrainGeometryReady: geometry => events.push(['notify',geometry])}});
for (let i=0;i<2048;i++) crowded.children.push({parent:crowded,userData:{}});
const firstOwner = makeOwner();
addOwnerRoot(firstOwner);
now=100;
events.length=0;
draw(crowded,[crowded]);
assert(events[0][0] === 'notify' && events[0][1] === firstOwner.geometry && events[1] === 'draw','first owner still publishes before draw');
const ownerBaseline = window.TerrainRenderChunks.preparationSnapshot();
now=117;
events.length=0;
draw(crowded,[crowded]);
let ownerAfter = window.TerrainRenderChunks.preparationSnapshot();
assert(ownerAfter.geometryOwnerRootsVisited === ownerBaseline.geometryOwnerRootsVisited,'steady-state notices do not enumerate 2049 scene roots');
assert(ownerAfter.geometryOwnerChecks === ownerBaseline.geometryOwnerChecks+1,'steady-state notices examine only the registered owner');
assert(events.length===1 && events[0]==='draw','cache does not duplicate notifications');
firstOwner.userData.terrainGeometryRevision=1;
now=134;
events.length=0;
draw(crowded,[crowded]);
assert(events[0][0]==='notify' && events[1]==='draw','registered revisions still publish immediately on the next scheduled notice');
const replacement=makeOwner();
removeOwnerRoot(firstOwner);
addOwnerRoot(replacement);
now=135;
events.length=0;
draw(crowded,[crowded]);
assert(events[0][1]===replacement.geometry && events[1]==='draw','same-count root replacement publishes even inside notice coalescing window');
const lateRoot={geometry:{index:{}},userData:{}};
addOwnerRoot(lateRoot);
lateRoot.userData.onTerrainGeometryReady=geometry=>events.push(['notify',geometry]);
window.TerrainRenderChunks.noteGeometryOwner(lateRoot);
now=136;
events.length=0;
draw(crowded,[crowded]);
assert(events[0][1]===lateRoot.geometry && events[1]==='draw','producer late assignment publishes before draw');
removeOwnerRoot(replacement);
removeOwnerRoot(lateRoot);
now=154;
const beforeRemovalNotice=window.TerrainRenderChunks.preparationSnapshot();
draw(crowded,[crowded]);
assert(window.TerrainRenderChunks.preparationSnapshot().geometryOwnerChecks===beforeRemovalNotice.geometryOwnerChecks,'removed owners are not revisited');
const extensionRoot=crowded.children[0];
extensionRoot.geometry={index:{}};
extensionRoot.userData.onTerrainGeometryReady=geometry=>events.push(['notify',geometry]);
now=601;
events.length=0;
draw(crowded,[crowded]);
assert(events[0][1]===extensionRoot.geometry && events[1]==='draw','periodic reconciliation finds unannounced extension callbacks');
window.OutlineRenderPerformance.terrainOwnerTopologyNotifications=()=>false;
now=618;
const fallbackRoot=crowded.children[1];
fallbackRoot.geometry={index:{}};
fallbackRoot.userData.onTerrainGeometryReady=geometry=>events.push(['notify',geometry]);
events.length=0;
draw(crowded,[crowded]);
assert(events[0][1]===fallbackRoot.geometry && events[1]==='draw','legacy hosts retain the original scan path when observer support is absent');
delete window.OutlineRenderPerformance;

// Partition parity and work-count regression, independent of an installed Three.js dependency.
{
  const plannerSource = source('terrain-render-chunks.js').replace('  window.TerrainRenderChunks = chunkApi;', '  chunkApi.testSpatialPlan = spatialPlan; chunkApi.testSpatialPlanForMesh = spatialPlanForMesh; window.TerrainRenderChunks = chunkApi;');
  const plannerWindow = { THREE: {BufferGeometry:class {},Mesh:class {}} };
  vm.runInNewContext(plannerSource, {window:plannerWindow});
  const planner=plannerWindow.TerrainRenderChunks;
  const normalize = plan => plan && JSON.stringify({buckets:plan.buckets.map(({id,...b})=>b),reordered:Array.from(plan.reordered),type:plan.reordered.constructor.name});
  // Independent reference: stable groups by centroid, each keeping input triangle order.
  function reference(geometry) {
    const p=geometry.attributes.position.array, stride=geometry.attributes.position.itemSize;
    const index=geometry.index?.array, count=Math.floor((geometry.index?.count??geometry.attributes.position.count)/3)*3;
    const cells=new Map();
    for(let i=0;i<count;i+=3){
      const tri=[0,1,2].map(k=>index?index[i+k]:i+k);
      const xyz=tri.map(v=>[p[v*stride],p[v*stride+1],p[v*stride+2]]);
      const gx=Math.floor((xyz[0][0]+xyz[1][0]+xyz[2][0])/3/24),gz=Math.floor((xyz[0][2]+xyz[1][2]+xyz[2][2])/3/24);
      const key=gx+','+gz;
      if(!cells.has(key))cells.set(key,{key,gx,gz,count:0,start:0,write:0,minX:Infinity,minY:Infinity,minZ:Infinity,maxX:-Infinity,maxY:-Infinity,maxZ:-Infinity,triangles:[]});
      const b=cells.get(key);b.triangles.push(...tri);b.count+=3;
      for(const [x,y,z] of xyz){b.minX=Math.min(b.minX,x);b.minY=Math.min(b.minY,y);b.minZ=Math.min(b.minZ,z);b.maxX=Math.max(b.maxX,x);b.maxY=Math.max(b.maxY,y);b.maxZ=Math.max(b.maxZ,z);}
    }
    if(cells.size<2||cells.size>400)return null;
    const buckets=[...cells.values()].sort((a,b)=>a.gz-b.gz||a.gx-b.gx),reordered=[];
    for(const b of buckets){b.start=reordered.length;reordered.push(...b.triangles);b.write=reordered.length;delete b.triangles;}
    const C=index?.constructor||(geometry.attributes.position.count>65535?Uint32Array:Uint16Array);
    return {buckets,reordered:new C(reordered)};
  }
  function geometryFor(cells,indexType,stride=3){
    const data=[];for(const [x,z,y=0] of cells){for(const [dx,dz,dy] of [[-.25,0,-1],[.25,-.25,2],[0,.25,0]]){data.push(x+dx,y+dy,z+dz);if(stride===4)data.push(999);}}
    const count=data.length/stride;
    const position={array:new Float32Array(data),itemSize:stride,count};
    const indices=Array.from({length:count},(_,i)=>i);
    if(indexType){for(let i=0;i<count;i+=3){const j=indices[i];indices[i]=indices[i+2];indices[i+2]=j;}}
    return {attributes:{position},index:indexType?{array:new indexType(indices),count}:null};
  }
  // Shared vertices, degenerate faces, incomplete final triangle, and a late second bucket.
  const sharedPosition={array:new Float32Array([-24,0,-24,-24,3,0,0,1,-24,24,0,24,48,2,48,24,-4,48]),itemSize:3,count:6};
  const sharedIndex=new Uint16Array([0,1,2,2,2,2,0,2,1,3,4,5,5,4,3,2,3,4,1,2]);
  const shared={attributes:{position:sharedPosition},index:{array:sharedIndex,count:sharedIndex.length}};
  const lateSecond=geometryFor(Array.from({length:16000},()=>[1,1]).concat([[48,48]]),null);
  const rejectedWide=geometryFor(Array.from({length:401},(_,i)=>[i*24,0]).concat(Array.from({length:12000},()=>[0,0])),null);
  const cells=Array.from({length:12000},(_,i)=>[((i*17)%11-5)*24,((i*23)%7-3)*24,(i%9)-4]);
  for(const [label,g] of [['indexed',geometryFor(cells,Uint16Array)],['wide indices',geometryFor(cells,Uint32Array)],['non-indexed',geometryFor(cells,null,4)],['large non-indexed',geometryFor(cells.concat(cells),null)],['400 cells',geometryFor(Array.from({length:400},(_,i)=>[i*24,0]),Uint16Array)],['401 cells',geometryFor(Array.from({length:401},(_,i)=>[i*24,0]),Uint16Array)],['single cell',geometryFor(Array.from({length:12000},()=>[1,1]),null)],['empty',geometryFor([],null)],['shared vertices and degenerate faces',shared],['late second cell',lateSecond],['wide rejection with unread tail',rejectedWide]]){
    const expected=normalize(reference(g));
    const original=g.index&&Array.from(g.index.array);
    const stats=planner.preparationSnapshot();
    let reads=0;const p=g.attributes.position;
    p.array=new Proxy(p.array,{get(target,key){if(typeof key==='string'&&/^\d+$/.test(key))reads++;return target[key];}});
    const result=planner.testSpatialPlan(g);
    assert(normalize(result)===expected,label+': exact ordered indices, bounds and draw ranges');
    assert(!original||JSON.stringify(original)===JSON.stringify(Array.from(g.index.array)),label+': no premature mutation');
    const after=planner.preparationSnapshot();
    if(label==='single cell'||label==='empty')assert(after.spatialBucketScratchAllocations===stats.spatialBucketScratchAllocations,label+': no scratch allocation for unsplittable mesh');
    if(label==='wide rejection with unread tail')assert(reads===401*9,'reject at the 401st cell without visiting the remaining 12000 triangles');
    if(result){const triangles=Math.floor((g.index?.count??p.count)/3);
      assert(after.spatialBucketScratchAllocations===stats.spatialBucketScratchAllocations+1,label+': exactly one scratch allocation');
      assert(after.spatialBucketScratchBytesPeak>=2*triangles,label+': accurate scratch high-water mark');
      assert(reads===triangles*9,label+': no second coordinate scan');
      assert(planner.preparationSnapshot().spatialCentroidRecomputationsAvoided-stats.spatialCentroidRecomputationsAvoided===triangles,label+': work counter');
      assert(result.sourceIndex===g.index,label+': retains the shared source index identity');
    }
  }
  // Versioned rejected plans skip every position read, not just allocations.
  const asVersioned = g => { g.attributes.position.version=0; if(g.index)g.index.version=0; return g; };
  const failed = asVersioned(geometryFor(Array.from({length:12000},()=>[1,1]),Uint16Array)); // Single cell, large enough for production.
  const rootMesh = { geometry:failed, userData:{} };
  let coordinateReads=0; const attr=failed.attributes.position;
  attr.array=new Proxy(attr.array,{get(target,key){if(typeof key==='string'&&/^\d+$/.test(key))coordinateReads++;return target[key];}});
  const base=planner.preparationSnapshot();
  assert(planner.testSpatialPlanForMesh(rootMesh)===null,'initial single-cell rejection');
  assert(coordinateReads===12000*9,'initial rejection evaluates all triangles');
  for(let i=0;i<20;i++)assert(planner.testSpatialPlanForMesh(rootMesh)===null,'unchanged rejected plan stays rejected');
  assert(coordinateReads===12000*9,'20 rejected retries read zero positions');
  let after=planner.preparationSnapshot();
  assert(after.spatialPlanAttempts===base.spatialPlanAttempts+1&&after.spatialPlanRejectedCacheHits===base.spatialPlanRejectedCacheHits+20,'cache counters distinguish work and skips');
  rootMesh.userData.terrainGeometryRevision=1;
  planner.testSpatialPlanForMesh(rootMesh);
  assert(coordinateReads===2*12000*9,'producer revision invalidates rejection');
  failed.index.version++;
  planner.testSpatialPlanForMesh(rootMesh);
  assert(coordinateReads===3*12000*9,'index revision invalidates rejection');
  failed.index.array=new Uint16Array(failed.index.array);
  planner.testSpatialPlanForMesh(rootMesh);
  assert(coordinateReads===4*12000*9,'index array replacement invalidates rejection');
  planner.invalidateSpatialPlan(rootMesh);
  planner.testSpatialPlanForMesh(rootMesh);
  assert(coordinateReads===5*12000*9,'explicit invalidation retries raw producer edits');
  // Mutate the first triangle into another spatial bucket, then mark the buffer dirty.
  for(let i=0;i<3;i++)attr.array[i*3]+=48;
  attr.version++;
  assert(planner.testSpatialPlanForMesh(rootMesh)?.buckets.length===2,'position version allows previously rejected geometry to split');
  rootMesh.geometry=asVersioned(geometryFor(Array.from({length:12000},()=>[1,1]),null));
  assert(planner.testSpatialPlanForMesh(rootMesh)===null,'replacement geometry gets independent certificate');
  const firstPosition=rootMesh.geometry.attributes.position;
  rootMesh.geometry.attributes.position={...firstPosition,array:new Float32Array(firstPosition.array)};
  const beforeReplace=planner.preparationSnapshot().spatialPlanAttempts;
  planner.testSpatialPlanForMesh(rootMesh);
  assert(planner.preparationSnapshot().spatialPlanAttempts===beforeReplace+1,'position attribute replacement invalidates');
  rootMesh.geometry.attributes.position.array=new Float32Array(firstPosition.array);
  planner.testSpatialPlanForMesh(rootMesh);
  assert(planner.preparationSnapshot().spatialPlanAttempts===beforeReplace+2,'position array replacement invalidates');
  const wide= {geometry:asVersioned(geometryFor(Array.from({length:401},(_,i)=>[i*24,0]),null)),userData:{}};
  assert(planner.testSpatialPlanForMesh(wide)===null,'too-wide rejection');
  const wideAttempts=planner.preparationSnapshot().spatialPlanAttempts;
  assert(planner.testSpatialPlanForMesh(wide)===null&&planner.preparationSnapshot().spatialPlanAttempts===wideAttempts,'too-wide rejection is also cached');
  const legacy={geometry:geometryFor([[1,1]],null),userData:{}};
  const legacyBefore=planner.preparationSnapshot().spatialPlanAttempts;
  planner.testSpatialPlanForMesh(legacy);planner.testSpatialPlanForMesh(legacy);
  assert(planner.preparationSnapshot().spatialPlanAttempts===legacyBefore+2,'unversioned editor/extension buffers retain retry behavior');
}

let three;
try { three = require('three'); } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  const vendorContext={...typedArrayRealm,window:{},console}; // Fast CI has no npm Three; use the real shipped renderer's geometry classes.
  vm.runInNewContext(fs.readFileSync(path.join(root,'docs/vendor/three/three.global.min.js'),'utf8'),vendorContext);
  three=vendorContext.window.THREE;
}
assert(three?.BufferGeometry&&three?.Mesh,'real Three geometry dependency must be available');
{
  // Real Three topology: the large floor must bake, repair, split, then publish the final shared index.
  Object.assign(window.THREE, three, { WebGLRenderer: Renderer });
  const floorScene = new three.Scene();
  const floorGeometry = new three.PlaneGeometry(70, 60, 100, 65).rotateX(-Math.PI / 2);
  const material = new three.MeshBasicMaterial({ map: new three.Texture({ width: 256, height: 256 }) });
  const floor = new three.Mesh(floorGeometry, material);
  floor.name = 'terrain-floor';
  floor.userData.terrainRenderChunkEligible = true;
  floor.userData.onTerrainGeometryReady = geometry => events.push(['notify', geometry]);
  floorScene.add(floor);
  events.length = 0;
  let bakedIndex,bakedPosition,expectedIndices; // Capture the finalized source buffers and independently grouped indices before the split.
  // Confirm repair receives baked UVs before chunking swaps the mesh's geometry.
  window.NaturalSurfaceStretchRuntime.inspectObject = object => {
    assert(object === floor && object.geometry !== floorGeometry && !object.children.length, 'repair sees baked, unchunked terrain');
    bakedIndex=object.geometry.index;bakedPosition=object.geometry.attributes.position;
    const buckets=new Map();
    for(let i=0;i<bakedIndex.count;i+=3){
      const tri=Array.from(bakedIndex.array.slice(i,i+3));
      const gx=Math.floor(tri.reduce((sum,v)=>sum+bakedPosition.getX(v),0)/3/24),gz=Math.floor(tri.reduce((sum,v)=>sum+bakedPosition.getZ(v),0)/3/24);
      const key=gx+','+gz;if(!buckets.has(key))buckets.set(key,{gx,gz,indices:[]});buckets.get(key).indices.push(...tri);
    }
    expectedIndices=[...buckets.values()].sort((a,b)=>a.gz-b.gz||a.gx-b.gx);
    events.push('repair');
  };
  draw(floorScene, [floorScene, floorScene]);
  assert(floor.children.length > 1, 'terrain spatial chunks were created');
  assert(events.length === 4 && events[0] === 'repair' && events[1][0] === 'notify'
    && events[1][1] === floor.children[0].geometry && events[2] === 'draw' && events[3] === 'draw',
  'repair, chunk publication and draw preserve the established order');
  let cursor=0; // Verifies all child draw ranges partition the shared index exactly once.
  assert(floor.children.length===expectedIndices.length,'real geometry has the expected spatial cell count');
  for(let i=0;i<floor.children.length;i++){
    const child=floor.children[i],g=child.geometry,expected=expectedIndices[i];
    assert(g.index===bakedIndex&&g.attributes.position===bakedPosition,'all chunks preserve shared source buffers');
    assert(g.drawRange.start===cursor&&g.drawRange.count===expected.indices.length,'draw ranges are contiguous and exact');
    assert(JSON.stringify(Array.from(g.index.array.slice(cursor,cursor+g.drawRange.count)))===JSON.stringify(expected.indices),'real chunk index order matches independent grouping');
    assert(child.userData.terrainRenderChunkCellX===expected.gx&&child.userData.terrainRenderChunkCellZ===expected.gz,'real chunk has correct cell identity');
    for(const v of expected.indices){const point=new three.Vector3().fromBufferAttribute(bakedPosition,v);assert(g.boundingBox.containsPoint(point),'chunk bounds contain every indexed vertex');}
    cursor+=g.drawRange.count;
  }
  assert(cursor===bakedIndex.count,'all indexed elements belong to exactly one chunk');
  const standalone = new three.Mesh(new three.PlaneGeometry(2, 2), material);
  let repairs = 0; // Manual/Jigsaw path is also used by authoring previews and streamed chunks.
  window.NaturalSurfaceStretchRuntime.inspectObject = object => {
    assert(object === standalone && object.userData.terrainJigsawBaked, 'manual repair receives final baked UVs');
    repairs++;
  };
  assert(window.TerrainJigsawUV.bakeMesh(standalone), 'manual bake remains callable without a renderer draw');
  assert(repairs === 1 && window.TerrainRenderChunks.preparationSnapshot().manualJigsawCalls === 1);
}

// Producer prepares the real finalized route mesh before the first native draw.
{
  const T=three; // Same real geometry library used above.
  function route(scene,status='ready') {
    const geo=new T.PlaneGeometry(70,60,100,65).rotateX(-Math.PI/2);
    const mat=new T.MeshBasicMaterial({map:new T.Texture({width:256,height:256})});
    Object.assign(mat.userData,{terrainKey:'grass',hobunjiBaseGrassTerrainMaterial:true,hobunjiTerrainTextureStatus:status});
    const mesh=new T.Mesh(geo,mat);mesh.name='zone_path_ground';
    Object.assign(mesh.userData,{wildernessGlobalPathGround:true,terrainRenderChunkEligible:true,onTerrainGeometryReady:g=>events.push(['notify',g])});
    scene.add(mesh);return mesh;
  }
  const producerScene=new T.Scene(), legacyScene=new T.Scene();
  const early=route(producerScene), legacy=route(legacyScene);
  window.NaturalSurfaceStretchRuntime.inspectObject=mesh=>events.push(['repair',mesh]);
  const api=window.TerrainRenderChunks;
  events.length=0;
  const before=api.preparationSnapshot();
  const count=api.prepareZoneGround(producerScene,early);
  assert(count>1&&early.children.length===count,'local producer performs the actual spatial split');
  assert(events.length===2&&events[0][0]==='repair'&&events[1][0]==='notify'&&events[1][1]===early.children[0].geometry,'producer preserves bake/repair/split/owner ordering without a draw');
  const prepared=api.preparationSnapshot();
  assert(prepared.renderPasses===before.renderPasses&&prepared.producerGroundChunks-before.producerGroundChunks===count&&prepared.producerGroundNotifications-before.producerGroundNotifications===1,'producer work is attributed outside rendering');
  assert(api.prepareZoneGround(producerScene,early)===0,'already chunked producer is idempotent');
  events.length=0;now+=600;
  draw(producerScene,[producerScene,producerScene]);
  assert(!events.some(e=>Array.isArray(e)&&e[0]==='notify'),'render fallback does not notify the same revision twice');
  assert(api.preparationSnapshot().chunkMutations===prepared.chunkMutations,'first draw does not repeat the split');
  events.length=0;now+=600;
  draw(legacyScene,[legacyScene]);
  const serialize=mesh=>JSON.stringify(mesh.children.map(c=>({cell:[c.userData.terrainRenderChunkCellX,c.userData.terrainRenderChunkCellZ],range:c.geometry.drawRange,index:Array.from(c.geometry.index.array.slice(c.geometry.drawRange.start,c.geometry.drawRange.start+c.geometry.drawRange.count)),bounds:[c.geometry.boundingBox.min.toArray(),c.geometry.boundingBox.max.toArray()]})));
  assert(serialize(early)===serialize(legacy),'producer and legacy render create identical chunk cells, indices, ranges and bounds');
  assert(JSON.stringify(Array.from(early.children[0].geometry.attributes.uv.array))===JSON.stringify(Array.from(legacy.children[0].geometry.attributes.uv.array)),'producer and legacy UV output is identical');
  const loadingScene=new T.Scene(), loading=route(loadingScene,'loading');
  const original=loading.geometry;
  assert(api.prepareZoneGround(loadingScene,loading)===0&&loading.geometry===original&&!loading.children.length,'unready material remains untouched');
  loading.material.userData.hobunjiTerrainTextureStatus='ready';now+=600;events.length=0;
  draw(loadingScene,[loadingScene]);
  assert(loading.children.length>1&&events.some(e=>Array.isArray(e)&&e[0]==='notify'),'late texture follows the normal render fallback');
  const naturalScene=new T.Scene(), natural=route(naturalScene);
  natural.material.userData.naturalSurface='cliffs';
  assert(api.prepareZoneGround(naturalScene,natural)===0&&!natural.children.length,'deferred natural material is excluded from the producer');
  assert(api.prepareZoneGround(new T.Scene(),natural)===0,'foreign scenes cannot prepare another owner');
}

// B.2: use the real exterior builder, including its anonymous grass root.
// Local entry prepares it only after construction and leaves every other root alone.
{
  const T=three;
  const builderWindow={}; // Isolate builder globals while using actual Three geometry.
  vm.runInNewContext(source('border-terrain.js'),{window:builderWindow,THREE:T,console});
  const builder=builderWindow.BorderTerrain;
  function zone(status='ready'){
    const s=new T.Scene(),mat=new T.MeshBasicMaterial({map:new T.Texture({width:256,height:256})});
    Object.assign(mat.userData,{terrainKey:'grass',hobunjiBaseGrassTerrainMaterial:true,hobunjiTerrainTextureStatus:status});
    builder.init({NORMAL_TOP:0,PLATEAU_UNIT:1,TileType:{GRASS:'grass'},resolveTileMat:()=>mat,resolveCliffMat:()=>new T.MeshBasicMaterial()});
    builder.buildZoneBorderTerrain(s,28,25,'map_test_border',0,null);
    const roots=s.children.filter(o=>o.userData.hobunjiZoneBorderGrass===true);
    assert(roots.length===1,'real producer tags precisely the exterior grass root');
    return {s,m:roots[0]};
  }
  const a=zone(),b=zone(),api=window.TerrainRenderChunks;
  const unrelated=new T.Mesh(a.m.geometry.clone(),a.m.material); // Same geometry and material, no producer identity.
  Object.assign(unrelated.userData,{terrainRenderChunkEligible:true,hobunjiGroundSurface:true});
  a.s.add(unrelated);
  // A remote construction alone must not bake, split or publish the border.
  assert(!a.m.children.length&&!b.m.children.length&&!a.m.userData.terrainJigsawBaked,'building a zone does not prepare its border');
  window.NaturalSurfaceStretchRuntime.inspectObject=()=>{};
  const before=api.preparationSnapshot();
  const count=api.prepareZoneGround(a.s,undefined);
  const prepared=api.preparationSnapshot();
  assert(count>1&&a.m.children.length===count,'border-only local zone is prepared without route ground');
  assert(prepared.renderPasses===before.renderPasses&&prepared.producerBorderAttempts===before.producerBorderAttempts+1&&prepared.producerBorderChunks===before.producerBorderChunks+count,'border counters attribute work outside rendering');
  assert(!unrelated.children.length&&!unrelated.userData.terrainJigsawBaked,'untagged grass is left to normal rendering');
  assert(api.prepareZoneGround(a.s,undefined)===0,'repeated entry is idempotent');
  a.s.remove(unrelated);
  now+=600;draw(a.s,[a.s,a.s]);
  assert(api.preparationSnapshot().producerBorderChunks===prepared.producerBorderChunks,'first draw does not repeat producer splitting');
  now+=600;draw(b.s,[b.s]);
  function serialize(mesh){return JSON.stringify(mesh.children.map(c=>({cell:[c.userData.terrainRenderChunkCellX,c.userData.terrainRenderChunkCellZ],range:c.geometry.drawRange,index:Array.from(c.geometry.index.array.slice(c.geometry.drawRange.start,c.geometry.drawRange.start+c.geometry.drawRange.count)),bounds:[c.geometry.boundingBox.min.toArray(),c.geometry.boundingBox.max.toArray()],uv:Array.from(c.geometry.attributes.uv.array)})));}
  assert(serialize(a.m)===serialize(b.m),'actual border builder producer and legacy render yield identical UV, indices, ranges and bounds');
  const loading=zone('loading'),original=loading.m.geometry;
  assert(api.prepareZoneGround(loading.s,undefined)===0&&loading.m.geometry===original,'loading border texture defers to render');
  loading.m.material.userData.hobunjiTerrainTextureStatus='ready';
  now+=600;draw(loading.s,[loading.s]);
  assert(loading.m.children.length>1,'late border texture retains render fallback');
  const natural=zone();natural.m.material.userData.naturalSurface='cliffs';
  assert(api.prepareZoneGround(natural.s,undefined)===0&&!natural.m.children.length,'natural cliff material is never prepared early');
  const removed=zone();removed.s.remove(removed.m);
  assert(api.prepareZoneGround(removed.s,undefined)===0&&!removed.m.children.length,'removed border is never retained or prepared');
}
assert(post.includes('Terrain border producer: attempts='),'mobile report distinguishes border producer work');

// Exercise the actual periodic render scanner and real Three versions, not just the planner.
{
  const s=new three.Scene(), g=new three.PlaneGeometry(8,8,100,65).rotateX(-Math.PI/2).translate(12,0,12);
  const m=new three.Mesh(g,new three.MeshBasicMaterial());
  Object.assign(m.userData,{terrainRenderChunkEligible:true,terrainJigsawIgnore:true});
  s.add(m);
  const api=window.TerrainRenderChunks;
  now+=600;draw(s,[s]);
  const baseline=api.preparationSnapshot();
  for(let i=0;i<3;i++){now+=600;draw(s,[s]);}
  assert(api.preparationSnapshot().spatialPlanAttempts===baseline.spatialPlanAttempts,'periodic render scanner skips unchanged rejected geometry');
  assert(api.preparationSnapshot().spatialPlanRejectedCacheHits===baseline.spatialPlanRejectedCacheHits+3,'three render scans hit the certificate');
  const p=g.attributes.position;
  for(let i=0;i<p.count;i++)if(p.getX(i)>12)p.setX(i,p.getX(i)+48);
  p.needsUpdate=true;now+=600;draw(s,[s]);
  assert(!m.children.length,'runtime plan does not publish a partial split');
  for(let i=0;i<100&&!m.children.length;i++){now+=16;draw(s,[s]);}
  assert(m.children.length>1,'real Three position update permits a completed sliced split');
}
// B.3: runtime roots added after the initial draw keep their original
// buffers until publication, and match the synchronous result exactly.
{
  const api=window.TerrainRenderChunks,T=three;
  const make=()=>{const m=new T.Mesh(new T.PlaneGeometry(70,60,100,65).rotateX(-Math.PI/2),new T.MeshBasicMaterial());Object.assign(m.userData,{terrainRenderChunkEligible:true,terrainJigsawIgnore:true});return m;};
  const s=new T.Scene(),legacy=new T.Scene();now+=600;draw(s,[s]);
  const m=make(),ref=make();s.add(m);legacy.add(ref);
  const g=m.geometry,index=g.index,original=JSON.stringify(Array.from(index.array));
  const before=api.preparationSnapshot();window.RenderHooks.setFrameScopeEnabled(false);now+=600;draw(s,[s,s,s]);window.RenderHooks.setFrameScopeEnabled(true);
  const pending=api.preparationSnapshot();
  assert(pending.runtimePending===1&&pending.runtimeSteps===before.runtimeSteps+1,'only one slice per world frame, not per replay');
  assert(m.geometry===g&&!m.children.length&&JSON.stringify(Array.from(index.array))===original,'live source untouched while planning');
  const captureScene=new T.Scene();now+=600;renderer.render(captureScene,camera);renderer.render(s,camera);
  assert(api.preparationSnapshot().runtimePending===1&&!m.children.length,'standalone captures cannot cancel or synchronously finish the active world job');
  for(let i=0;i<100&&!m.children.length;i++){now+=16;draw(s,[s]);}
  assert(m.children.length>1&&api.preparationSnapshot().runtimePending===0,'runtime plan publishes to the original root');
  assert(api.preparationSnapshot().runtimeTrianglesPeak<=api.preparationSnapshot().runtimeTriangleBudget,'deterministic per-frame triangle budget');
  now+=600;draw(legacy,[legacy]);
  const serial=mesh=>JSON.stringify(mesh.children.map(c=>[c.userData.terrainRenderChunkCellX,c.userData.terrainRenderChunkCellZ,c.geometry.drawRange,Array.from(c.geometry.index.array.slice(c.geometry.drawRange.start,c.geometry.drawRange.start+c.geometry.drawRange.count)),c.geometry.boundingBox.min.toArray(),c.geometry.boundingBox.max.toArray()]));
  assert(serial(m)===serial(ref),'sliced and synchronous plans have identical cell bounds, ranges, and triangle order');
  assert(m.children.every(c=>c.geometry.index===index&&c.geometry.attributes.position===g.attributes.position),'publication preserves shared index and position identities');
  const edited=make();s.add(edited);now+=600;draw(s,[s]);const cancellations=api.preparationSnapshot().runtimeCancelled;
  edited.geometry.attributes.position.needsUpdate=true;now+=16;draw(s,[s]);
  assert(api.preparationSnapshot().runtimeCancelled===cancellations+1&&!edited.children.length,'version edit invalidates an in-flight plan');
  api.invalidateSpatialPlan(edited);assert(api.preparationSnapshot().runtimePending===0,'explicit invalidation releases unfinished work');
  now+=600;draw(s,[s]);assert(api.preparationSnapshot().runtimePending===1);
  s.remove(edited);assert(api.preparationSnapshot().runtimePending===0,'removed source releases job without another render');now+=16;draw(s,[s]);assert(!edited.children.length,'removed source cannot publish');
  const disposed=make();s.add(disposed);now+=600;draw(s,[s]);assert(api.preparationSnapshot().runtimePending===1);disposed.geometry.dispose();assert(api.preparationSnapshot().runtimePending===0,'geometry disposal immediately drops pending work');s.remove(disposed);
  const owner=make();s.add(owner);now+=600;draw(s,[s]);let notice;
  owner.userData.onTerrainGeometryReady=x=>{notice=x;};now+=16;draw(s,[s]);
  assert(owner.children.length>1&&notice===owner.children[0].geometry,'late owner callback returns to immediate shared-index path');
  const interrupted=make();s.add(interrupted);now+=600;draw(s,[s]);assert(api.preparationSnapshot().runtimePending===1);
  now+=16;draw(legacy,[legacy]);assert(api.preparationSnapshot().runtimePending===0&&!interrupted.children.length,'scene change cancels unfinished work');
  now+=600;draw(s,[s]);assert(api.preparationSnapshot().runtimePending===1);
  api.setRuntimeSlicingEnabled(false);assert(api.preparationSnapshot().runtimePending===0);
  now+=16;draw(s,[s]);assert(interrupted.children.length>1,'A/B rollback resumes immediate planning');
  api.setRuntimeSlicingEnabled(true);
  const broken=make();s.add(broken);const source=broken.geometry,raw=JSON.stringify(Array.from(source.index.array)),add=broken.add;
  broken.add=function(child){add.call(this,child);throw Error('injected runtime attach failure');};
  const errors=api.preparationSnapshot().runtimeErrors;
  const warn=context.console.warn;context.console.warn=(label,error)=>{if(label!=='[terrain runtime] spatial preparation failed'||error?.message!=='injected runtime attach failure')warn(label,error);};
  try {now+=600;draw(s,[s]);for(let i=0;i<100&&api.preparationSnapshot().runtimeErrors===errors;i++){now+=16;draw(s,[s]);}}finally{context.console.warn=warn;}
  assert(api.preparationSnapshot().runtimeErrors===errors+1&&broken.geometry===source&&!broken.children.length&&JSON.stringify(Array.from(source.index.array))===raw,'failed attachment retains the original drawable and its index');
  broken.add=add;
  now+=600;draw(s,[s]);assert(api.preparationSnapshot().runtimePending===0,'unchanged failed plan does not spin');
  api.invalidateSpatialPlan(broken);now+=600;draw(s,[s]);for(let i=0;i<100&&!broken.children.length;i++){now+=16;draw(s,[s]);}
  assert(broken.children.length>1,'explicit invalidation permits recovery');
  const wide=make();wide.geometry.scale(3,1,3);s.add(wide);const originalGeo=wide.geometry,baselineWrappers=api.preparationSnapshot().runtimeWrappers;now+=600;draw(s,[s]);
  for(let i=0;i<100&&api.preparationSnapshot().runtimeWrappers===baselineWrappers;i++){now+=16;draw(s,[s]);}
  assert(api.preparationSnapshot().runtimeWrappers>baselineWrappers&&!wide.children.length&&wide.geometry===originalGeo,'detached wrappers are staged without exposing children');
  const newerNormal=originalGeo.attributes.normal.clone();originalGeo.setAttribute('normal',newerNormal);const cancelledWrappers=api.preparationSnapshot().runtimeCancelled;now+=16;draw(s,[s]);assert(api.preparationSnapshot().runtimeCancelled===cancelledWrappers+1&&!wide.children.length,'attribute replacement invalidates detached wrappers');
  const retryWrappers=api.preparationSnapshot().runtimeWrappers;for(let i=0;i<100&&api.preparationSnapshot().runtimeWrappers===retryWrappers;i++){now+=16;draw(s,[s]);}
  const newMat=new T.MeshBasicMaterial({color:0xabcdef});wide.material=newMat;wide.renderOrder=7;
  for(let i=0;i<100&&!wide.children.length;i++){now+=16;draw(s,[s]);}
  assert(wide.children.length>16&&wide.children.every(c=>c.material===newMat&&c.renderOrder===7&&c.geometry.attributes.normal===newerNormal),'commit uses current presentation and attribute identities');
  assert(api.preparationSnapshot().runtimeWrappersPeak<=api.preparationSnapshot().runtimeWrapperBudget,'detached wrapper allocations respect per-frame cap');
  // Attachment callbacks execute inside the synchronous commit, and may invalidate the source.
  const during=make();s.add(during);const geo=during.geometry,oldIndex=JSON.stringify(Array.from(geo.index.array)),baseAdd=during.add;
  const newer=geo.attributes.normal.clone();let once=true;
  during.add=function(child){baseAdd.call(this,child);if(once){once=false;geo.setAttribute('normal',newer);}};
  const staleBefore=api.preparationSnapshot();now+=600;draw(s,[s]);
  for(let i=0;i<100&&api.preparationSnapshot().runtimeCancelled===staleBefore.runtimeCancelled;i++){now+=16;draw(s,[s]);}
  assert(api.preparationSnapshot().runtimeCancelled===staleBefore.runtimeCancelled+1&&api.preparationSnapshot().runtimeErrors===staleBefore.runtimeErrors&&during.geometry===geo&&!during.children.length&&JSON.stringify(Array.from(geo.index.array))===oldIndex,'source mutation during commit rolls back without caching a failed plan');
  for(let i=0;i<100&&!during.children.length;i++){now+=16;draw(s,[s]);}assert(during.children.length>1&&during.children.every(c=>c.geometry.attributes.normal===newer),'new source automatically retries');
  const dead=make();s.add(dead);const deadGeo=dead.geometry,deadAdd=dead.add;let disposedDuring=false;
  dead.add=function(child){deadAdd.call(this,child);if(!disposedDuring){disposedDuring=true;deadGeo.dispose();}};
  const deadBefore=api.preparationSnapshot();now+=600;draw(s,[s]);for(let i=0;i<100&&!disposedDuring;i++){now+=16;draw(s,[s]);}
  assert(disposedDuring&&!dead.children.length&&dead.geometry===deadGeo&&api.preparationSnapshot().runtimeCancelled===deadBefore.runtimeCancelled+1,'disposal listener stays armed during commit');s.remove(dead);
  // Exercise the real cooperative time guard rather than only its deterministic operation cap.
  const timed=make();s.add(timed);const timedBefore=api.preparationSnapshot();let clock=now+600;const fixedClock=context.performance.now;
  context.performance.now=()=>clock+=3;
  try{draw(s,[s,s,s]);}finally{context.performance.now=fixedClock;now=clock;}
  assert(api.preparationSnapshot().runtimeSteps===timedBefore.runtimeSteps+1&&api.preparationSnapshot().runtimeTriangles-timedBefore.runtimeTriangles<=256&&!timed.children.length,'time deadline yields after one block despite multiple passes');s.remove(timed);
}
// Streamed ordinary grass uses exactly the same UV and geometry output.
{
  const T=three,api=window.TerrainJigsawUV,scene=new T.Scene(),group=new T.Group();group.userData.wildernessChunk=true;scene.add(group);
  const mat=new T.MeshBasicMaterial({map:new T.Texture({width:256,height:256})});Object.assign(mat.userData,{hobunjiBaseGrassTerrainMaterial:true,hobunjiTerrainTextureStatus:'ready'});
  const make=()=>{const m=new T.Mesh(new T.PlaneGeometry(16,16,40,40).rotateX(-Math.PI/2),mat);m.userData.wildernessChunkOwnsGeometry=true;group.add(m);return m;};
  const a=make(),b=make(),old=a.geometry;const baseline=api.snapshot();
  window.NaturalSurfaceStretchRuntime.inspectObject=()=>{};
  const iterator=api.bakeMeshStaged(a,{shareChunkTexture:true});let step=iterator.next(),steps=0;const labels=new Set();
  while(!step.done){assert(a.geometry===old&&a.material===mat&&!a.userData.terrainJigsawBaked,'every UV checkpoint keeps source and material intact');steps++;labels.add(step.value);step=iterator.next();}
  const immediate=api.bakeMesh(b,{shareChunkTexture:true});
  assert(steps>10&&JSON.stringify(step.value)===JSON.stringify(immediate),'staged and immediate stats match');
  assert(labels.has('jigsaw: fill typed buffer')&&labels.has('jigsaw: accumulate bounding box')&&labels.has('jigsaw: accumulate bounding sphere'),'large output buffers and both bounds passes are sliced');
  assert(api.snapshot().stagedUv.boundsVisits-baseline.stagedUv.boundsVisits===2*a.geometry.attributes.position.count,'bounds uses two rather than three full position scans');
  const serialize=m=>JSON.stringify({attrs:Object.entries(m.geometry.attributes).map(([k,v])=>[k,Array.from(v.array)]),index:Array.from(m.geometry.index.array),bounds:[m.geometry.boundingBox.min.toArray(),m.geometry.boundingBox.max.toArray()],sphere:[m.geometry.boundingSphere.center.toArray(),m.geometry.boundingSphere.radius],range:m.geometry.drawRange});
  assert(serialize(a)===serialize(b)&&a.material.map===b.material.map,'exact geometry and sampler sharing parity');
  const cancelled=make(),g=cancelled.geometry,job=api.bakeMeshStaged(cancelled,{shareChunkTexture:true});let cancelStep=job.next();while(!cancelStep.done&&cancelStep.value!=='jigsaw: accumulate bounding sphere')cancelStep=job.next();assert(!cancelStep.done,'cancel reaches unpublished final geometry');job.return();
  assert(cancelled.geometry===g&&cancelled.material===mat&&api.snapshot().sharedChunkTextureRefs===baseline.sharedChunkTextureRefs+2,'cancellation never acquires a texture lease');
  const changed=make(),change=api.bakeMeshStaged(changed,{shareChunkTexture:true});change.next();changed.geometry.attributes.uv.needsUpdate=true;
  let restarted=change.next();assert(!restarted.done&&!changed.userData.terrainJigsawBaked,'source edit restarts incrementally, not one synchronous bake');while(!restarted.done)restarted=change.next();assert(changed.userData.terrainJigsawBaked&&api.snapshot().stagedUv.restarted===baseline.stagedUv.restarted+1,'source edit restarts using current buffers');
  const disposed=make(),disposeJob=api.bakeMeshStaged(disposed,{shareChunkTexture:true});disposeJob.next();disposed.geometry.dispose();assert(disposeJob.next().done&&!disposed.userData.terrainJigsawBaked,'disposed source cannot publish');
  const removed=make(),removedJob=api.bakeMeshStaged(removed,{shareChunkTexture:true});removedJob.next();scene.remove(group);assert(removedJob.next().done&&!removed.userData.terrainJigsawBaked,'detached chunk cannot publish');scene.add(group);
  const ownership=make(),ownershipJob=api.bakeMeshStaged(ownership,{shareChunkTexture:true});ownershipJob.next();ownership.userData.terrainJigsawIgnore=true;assert(ownershipJob.next().done&&!ownership.userData.terrainJigsawBaked&&ownership.material===mat,'new UV owner is not overwritten');
  const moved=make(),movedJob=api.bakeMeshStaged(moved,{shareChunkTexture:true});movedJob.next();group.remove(moved);group.add(moved);assert(movedJob.next().done&&!moved.userData.terrainJigsawBaked,'detach and reattach cannot transfer an unfinished job');
  const textureChanged=make(),textureJob=api.bakeMeshStaged(textureChanged,{shareChunkTexture:true});textureJob.next();const sourceMap=mat.map;mat.map=new T.Texture({width:512,height:128});let textureStep=textureJob.next();assert(!textureStep.done&&!textureChanged.userData.terrainJigsawBaked,'texture replacement restarts incrementally');while(!textureStep.done)textureStep=textureJob.next();const expected=make();api.bakeMesh(expected,{shareChunkTexture:true});assert(serialize(textureChanged)===serialize(expected),'new texture dimensions determine final UVs');textureChanged.material.dispose();expected.material.dispose();mat.map=sourceMap;
  const unstable=make(),unstableJob=api.bakeMeshStaged(unstable,{shareChunkTexture:true});unstableJob.next();const fallbacks=api.snapshot().stagedUv.immediateFallbacks;for(let i=0;i<2;i++){unstable.geometry.attributes.uv.needsUpdate=true;assert(!unstableJob.next().done,'first two invalidations retry incrementally');}unstable.geometry.attributes.uv.needsUpdate=true;assert(unstableJob.next().done&&unstable.userData.terrainJigsawBaked&&api.snapshot().stagedUv.immediateFallbacks===fallbacks+1,'repeated invalidation falls back once');unstable.material.dispose();
  const lateOwner=make(),lateOwnerJob=api.bakeMeshStaged(lateOwner,{shareChunkTexture:true});lateOwnerJob.next();lateOwner.userData.onTerrainGeometryReady=()=>{};assert(lateOwnerJob.next().done&&lateOwner.userData.terrainJigsawBaked,'late geometry owner uses immediate preparation');lateOwner.material.dispose();
  window.TerrainRenderChunks.setFinalizationSlicingEnabled(false);const legacyOutput=make(),legacyJob=api.bakeMeshStaged(legacyOutput,{shareChunkTexture:true});let legacyStep=legacyJob.next();while(!legacyStep.done){assert(!/fill typed buffer|accumulate bounding/.test(legacyStep.value),'finalization A/B keeps native conversion and bounds');legacyStep=legacyJob.next();}assert(serialize(legacyOutput)===serialize(b),'finalization rollback preserves geometry');legacyOutput.material.dispose();window.TerrainRenderChunks.setFinalizationSlicingEnabled(true);
  api.setStagedEnabled(false);const disabled=make();assert(api.bakeMeshStaged(disabled,{shareChunkTexture:true}).next().done&&disabled.userData.terrainJigsawBaked,'A/B off keeps immediate manual behavior');api.setStagedEnabled(true);
  assert(api.snapshot().stagedUv.cancelled===baseline.stagedUv.cancelled+4,'cancel, dispose and detach recorded');
  for(const m of [a,b,changed,disabled])m.material.dispose();
  assert(api.snapshot().sharedChunkTextureRefs===baseline.sharedChunkTextureRefs,'cleanup balances shared leases');
}
// Ordinary non-grass mapped chunks also qualify for CPU slicing, even when a texture loads during the job.
{
  const T=three,api=window.TerrainJigsawUV,scene=new T.Scene(),group=new T.Group();group.userData.wildernessChunk=true;scene.add(group);
  const mat=new T.MeshBasicMaterial({map:new T.Texture({width:128,height:256})});mat.userData.hobunjiTerrainTextureStatus='pending';
  const make=()=>{const m=new T.Mesh(new T.PlaneGeometry(16,16,40,40).rotateX(-Math.PI/2),mat);m.userData.wildernessChunkOwnsGeometry=true;group.add(m);return m;};
  const a=make(),b=make(),old=a.geometry;
  const job=api.bakeMeshStaged(a,{shareChunkTexture:true});
  assert(!job.next().done&&a.geometry===old,'non-grass pending mapped chunk yields before publishing');
  mat.userData.hobunjiTerrainTextureStatus='ready';mat.map.image={width:256,height:256};mat.map.needsUpdate=true;
  let step=job.next(),steps=0;while(!step.done){assert(a.geometry===old,'source stays drawable');steps++;step=job.next();}
  api.bakeMesh(b,{shareChunkTexture:true});
  assert(steps>10&&a.userData.terrainJigsawBaked&&b.userData.terrainJigsawBaked,'new ready input is fully sliced');
  for(const name of Object.keys(b.geometry.attributes))assert(JSON.stringify(Array.from(a.geometry.attributes[name].array))===JSON.stringify(Array.from(b.geometry.attributes[name].array)),name+' parity after load');
  a.material.dispose();b.material.dispose();
}
// Detached GPU staging: adapter ownership and source publication are independently checked.
{
  const T=three,api=window.TerrainJigsawUV,scene=new T.Scene(),group=new T.Group();
  group.userData.wildernessChunk=true;scene.add(group);
  const mat=new T.MeshBasicMaterial({map:new T.Texture({width:256,height:256})});
  Object.assign(mat.userData,{hobunjiBaseGrassTerrainMaterial:true,hobunjiTerrainTextureStatus:'ready'});
  const make=()=>{const m=new T.Mesh(new T.PlaneGeometry(16,16,40,40).rotateX(-Math.PI/2),mat);m.userData.wildernessChunkOwnsGeometry=true;group.add(m);return m;};
  let canWait=true,current=true,mode='normal',registrations=0,disposals=0,submitted=0,prepared=null,source=null;
  let knownFailure=null; // Simulates a driver error resolving before the caller can poll it.
  window.__hobunjiGameRenderer={};
  window.WildernessChunks={canWaitForGpu:g=>g===group&&canWait};
  window.HobunjiRenderer={createPropUpload(renderer,geometry){
    assert(renderer===window.__hobunjiGameRenderer,'exact renderer passed to shared native adapter');
    assert(geometry!==source&&Object.values(geometry.attributes).every(a=>!Object.values(source.attributes).includes(a))&&geometry.index!==source.index,'never stage shared live attributes');
    registrations++;prepared=geometry;geometry.addEventListener('dispose',()=>disposals++);
    let cursor=0;
    return {current:()=>current,failure:()=>knownFailure,step(){
      if(mode==='defer'&&cursor>0)return {deferred:true,bytes:0};
      if(mode==='fail')throw Error('injected native allocation failure');
      if(mode==='wait'&&cursor>0)return {waiting:true};
      if(cursor===2)return {done:true};
      cursor++;submitted++;return {bytes:1024};
    }};
  }};
  function start(){
    const mesh=make();source=mesh.geometry;
    const job=api.bakeMeshStaged(mesh,{shareChunkTexture:true});
    let step=job.next();
    while(!step.done&&!step.value?.nextFrame)step=job.next();
    assert(!step.done&&mesh.geometry===source&&mesh.material===mat,'source remains intact through first upload');
    return {mesh,job,old:source};
  }
  const initial=api.snapshot().stagedUv;
  const a=start(),first=prepared;
  assert(submitted===1,'one submission before first explicit frame boundary');
  const middle=a.job.next();assert(!middle.done&&middle.value.nextFrame&&submitted===2&&a.mesh.geometry===a.old,'second upload does not publish');
  assert(a.job.next().done&&a.mesh.geometry===first&&a.mesh.userData.terrainJigsawBaked&&disposals===0,'only acknowledged completion transfers GPU ownership');
  a.mesh.geometry.dispose();a.mesh.material.dispose();assert(disposals===1,'published output is released by normal geometry ownership');
  const cancelled=start();cancelled.job.return();assert(disposals===2&&cancelled.mesh.geometry===cancelled.old,'generator cancellation disposes only detached output');
  const promoted=start();canWait=false;assert(promoted.job.next().done&&promoted.mesh.userData.terrainJigsawBaked&&disposals===3,'urgent promotion removes native registration and publishes CPU geometry without waiting');canWait=true;promoted.mesh.material.dispose();
  const replaced=start();current=false;assert(replaced.job.next().done&&replaced.mesh.userData.terrainJigsawBaked&&disposals===4,'device generation change falls back safely');current=true;replaced.mesh.material.dispose();
  const toggled=start();api.setStagedGpuUploadEnabled(false);assert(toggled.job.next().done&&toggled.mesh.userData.terrainJigsawBaked&&disposals===5,'A/B rollback cancels pending native ownership');toggled.mesh.material.dispose();
  const disabled=make();source=disabled.geometry;const count=registrations,skip=api.bakeMeshStaged(disabled,{shareChunkTexture:true});let step=skip.next();while(!step.done){assert(!step.value?.nextFrame,'disabled mode has no asynchronous boundary');step=skip.next();}assert(registrations===count&&disabled.userData.terrainJigsawBaked,'A/B off performs no registration');disabled.material.dispose();api.setStagedGpuUploadEnabled(true);
  mode='wait';const stalled=start();assert(!stalled.job.next().done&&stalled.mesh.geometry===stalled.old,'pending scope keeps source');now+=5100;assert(stalled.job.next().done&&disposals===6&&stalled.mesh.geometry===stalled.old&&!stalled.mesh.userData.terrainJigsawBaked,'timeout keeps drawable source and cleans native ownership');
  mode='normal';const failed=start();mode='fail';const warn=context.console.warn;context.console.warn=()=>{};try{assert(failed.job.next().done&&disposals===7&&failed.mesh.geometry===failed.old&&!failed.mesh.userData.terrainJigsawBaked,'failed allocation never publishes or retries on first draw');}finally{context.console.warn=warn;}
  mode='normal';const edited=start();edited.mesh.geometry.attributes.uv.needsUpdate=true;assert(!edited.job.next().done&&disposals===8,'source mutation cancels native preparation before retry');edited.job.return();
  const detached=start();group.remove(detached.mesh);assert(detached.job.next().done&&disposals===9&&detached.mesh.geometry===detached.old,'detached source releases its pending GPU output');
  const last=api.snapshot().stagedUv;
  assert(last.gpuUploadCompleted===initial.gpuUploadCompleted+1&&last.gpuUploadFallbacks===initial.gpuUploadFallbacks+3&&last.gpuUploadTimeouts===initial.gpuUploadTimeouts+1&&last.gpuUploadErrors===initial.gpuUploadErrors+1&&last.gpuUploadCancelled===initial.gpuUploadCancelled+3,'upload counters distinguish completion, rollback, failure and cancellation');
  // A long admission delay is not a failed GPU allocation or a scope timeout.
  mode='normal';const deferred=start();mode='defer';now+=5100;
  const admission=deferred.job.next();assert(!admission.done&&admission.value.checkpoint==='jigsaw: shared GPU budget'&&api.snapshot().stagedUv.gpuUploadTimeouts===last.gpuUploadTimeouts,'shared budget denial never becomes a timeout');
  deferred.job.return();mode='normal';
  const cleanupWarn=context.console.warn;context.console.warn=()=>{};
  try{
    const known=start();knownFailure=Error('already resolved native error');canWait=false;
    assert(known.job.next().done&&known.mesh.geometry===known.old&&!known.mesh.userData.terrainJigsawBaked,'urgent promotion cannot retry a known GPU allocation failure');knownFailure=null;canWait=true;
    const cleanup=start();prepared.addEventListener('dispose',()=>{throw Error('injected native disposal failure');});canWait=false;
    assert(cleanup.job.next().done&&cleanup.mesh.geometry===cleanup.old&&!cleanup.mesh.userData.terrainJigsawBaked,'cleanup failure retains drawable original without failing the chunk');canWait=true;
    assert(api.snapshot().stagedUv.gpuUploadCleanupErrors===last.gpuUploadCleanupErrors+1,'cleanup failure is observable');
  }finally{context.console.warn=cleanupWarn;}
  delete window.HobunjiRenderer;delete window.WildernessChunks;delete window.__hobunjiGameRenderer;
}
// Compare the actual sliced finalization helpers with native typed-array conversion
// and Three bounds independently of the rest of the UV algorithm.
{
  const code=source('terrain-render-chunks.js'),start=code.indexOf('  const OUTPUT_BLOCK='),end=code.indexOf('  function* bakeMeshSteps',start);
  assert(start>=0&&end>start,'find output finalization helpers');
  const stats={outputValues:0,boundsVisits:0};
  const helpers=new Function('THREE','uvStageStats',code.slice(start,end)+'\nreturn {fillOutputArray,computeOutputBounds};')(three,stats);
  const drain=iterator=>{let r,steps=0;do{r=iterator.next();if(!r.done)steps++;}while(!r.done);return {value:r.value,steps};};
  for(const Ctor of [Float32Array,Float64Array,Uint16Array,Uint32Array,Int16Array,Uint8ClampedArray]){
    const values=Array.from({length:16391},(_,i)=>i%97===0?NaN:i%47===0?-0:i%31===0?Infinity:(i-8192)*13.14159);
    const result=drain(helpers.fillOutputArray(Ctor,values,true)),expected=new Ctor(values);
    const actualBytes=new Uint8Array(result.value.buffer),expectedBytes=new Uint8Array(expected.buffer);
    assert(result.steps===5&&actualBytes.every((v,i)=>v===expectedBytes[i]),Ctor.name+' sliced conversion is byte-exact including edge values');
  }
  for(const Ctor of [Float32Array,Float64Array,Int16Array,Uint16Array]){
    const count=4099,values=new Ctor(count*3);
    for(let i=0;i<values.length;i++)values[i]=Math.sin(i*1.123)*1023.7;
    const attr=new three.BufferAttribute(values,3,Ctor===Int16Array||Ctor===Uint16Array);
    const g=new three.BufferGeometry().setAttribute('position',attr),h=new three.BufferGeometry().setAttribute('position',attr);
    const result=drain(helpers.computeOutputBounds(g,true));
    h.computeBoundingBox();h.computeBoundingSphere();
    assert(result.steps===18&&g.boundingBox.equals(h.boundingBox)&&g.boundingSphere.equals(h.boundingSphere),Ctor.name+' exact native bounds');
  }
}
assert(post.includes('Terrain finalization: enabled='),'mobile report exposes buffer and publication diagnostics');
assert(post.includes('Terrain runtime slicing: jobs='),'mobile report exposes runtime work and cancellation');
assert(post.includes('Terrain rejected plans: attempts='),'mobile Pixel Probe reports rejected-plan cache behavior');
assert(post.includes('Terrain zone-entry producer: attempts='), 'mobile report prints producer and fallback counts');
assert(post.includes('Terrain owner registry: rootScans='), 'mobile Pixel Probe exposes terrain owner work counters');
assert(post.includes('Terrain partition: centroidsAvoided='), 'mobile Pixel Probe exposes spatial partition work and scratch counters');
assert(post.includes("mapper.mapGeometry(combined, { label: \`\${label}:touching-mesh-batch\` });"), 'cross-mesh plateau UVs use the central mapper');
console.log('Terrain preparation hook, repair ordering and geometry publication passed' + (' with real Three.js r'+three.REVISION));
