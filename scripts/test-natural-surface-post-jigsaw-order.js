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

let three;
try { three = require('three'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; }
if (three) {
  // Real r128 topology: the large floor must bake, repair, split, then publish the final shared index.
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
  // Confirm repair receives baked UVs before chunking swaps the mesh's geometry.
  window.NaturalSurfaceStretchRuntime.inspectObject = object => {
    assert(object === floor && object.geometry !== floorGeometry && !object.children.length, 'repair sees baked, unchunked terrain');
    events.push('repair');
  };
  draw(floorScene, [floorScene, floorScene]);
  assert(floor.children.length > 1, 'terrain spatial chunks were created');
  assert(events.length === 4 && events[0] === 'repair' && events[1][0] === 'notify'
    && events[1][1] === floor.children[0].geometry && events[2] === 'draw' && events[3] === 'draw',
  'repair, chunk publication and draw preserve the established order');
  const standalone = new three.Mesh(new three.PlaneGeometry(2, 2), material);
  let repairs = 0; // Manual/Jigsaw path is also used by authoring previews and streamed chunks.
  window.NaturalSurfaceStretchRuntime.inspectObject = object => {
    assert(object === standalone && object.userData.terrainJigsawBaked, 'manual repair receives final baked UVs');
    repairs++;
  };
  assert(window.TerrainJigsawUV.bakeMesh(standalone), 'manual bake remains callable without a renderer draw');
  assert(repairs === 1 && window.TerrainRenderChunks.preparationSnapshot().manualJigsawCalls === 1);
}

assert(post.includes('Terrain owner registry: rootScans='), 'mobile Pixel Probe exposes terrain owner work counters');
assert(post.includes("mapper.mapGeometry(combined, { label: \`\${label}:touching-mesh-batch\` });"), 'cross-mesh plateau UVs use the central mapper');
console.log('Terrain preparation hook, repair ordering and geometry publication passed' + (three ? ' with real Three.js' : ' (Three.js dependency unavailable)'));
