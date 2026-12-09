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
const context = vm.createContext({ window, performance: { now: () => now }, console: { debug() {}, warn: (...args) => { throw new Error(String(args[0])); } } });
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
  const plannerSource = source('terrain-render-chunks.js').replace('  window.TerrainRenderChunks = chunkApi;', '  chunkApi.testSpatialPlan = spatialPlan; window.TerrainRenderChunks = chunkApi;');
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
}

let three;
try { three = require('three'); } catch (error) {
  if (error.code !== 'MODULE_NOT_FOUND') throw error;
  const vendorContext={window:{},console}; // Fast CI has no npm Three; use the real shipped renderer's geometry classes.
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

assert(post.includes('Terrain zone-entry producer: attempts='), 'mobile report prints producer and fallback counts');
assert(post.includes('Terrain owner registry: rootScans='), 'mobile Pixel Probe exposes terrain owner work counters');
assert(post.includes('Terrain partition: centroidsAvoided='), 'mobile Pixel Probe exposes spatial partition work and scratch counters');
assert(post.includes("mapper.mapGeometry(combined, { label: \`\${label}:touching-mesh-batch\` });"), 'cross-mesh plateau UVs use the central mapper');
console.log('Terrain preparation hook, repair ordering and geometry publication passed' + (' with real Three.js r'+three.REVISION));
