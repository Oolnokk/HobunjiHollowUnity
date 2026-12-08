'use strict';
// Executable render-scope regression test for the production wilderness culler.
// Node-only fakes cover the scene graph and translated Box3 bounds without WebGL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/wilderness-distance-cull.js', 'utf8'); // Production module under test.
const clock = { now: 0 }; // Controlled scan cadence and teleport sequencing.
class Box3 {
  constructor(min = { x: 0, y: 0, z: 0 }, max = { x: 0, y: 0, z: 0 }) {
    this.min = { ...min }; this.max = { ...max };
  }
  copy(other) { this.min = { ...other.min }; this.max = { ...other.max }; return this; }
  applyMatrix4(matrix) {
    // The harness intentionally uses translation-only matrices. The browser
    // supplies real Three.Box3.applyMatrix4 for rotated/meshed terrain.
    for (const endpoint of [this.min, this.max]) {
      endpoint.x += matrix.elements[12];
      endpoint.y += matrix.elements[13];
      endpoint.z += matrix.elements[14];
    }
    return this;
  }
  isEmpty() { return this.min.x > this.max.x || this.min.z > this.max.z; }
}
const logs = []; // Captures fail-open diagnostics without a DevTools console.
const window = {
  THREE: { Box3, Sphere: class Sphere { constructor() { this.center = { x: 0, y: 0, z: 0 }; this.radius = 0; } }, Object3D: function Object3D() {} },
  InstancedMeshBounds: {
    worldSphere(mesh, target) {
      const spec = mesh.userData?.testSphere; // Same conservative world-sphere contract as the game's instance bounds owner.
      if (!spec) return null;
      target.center.x = spec.x; target.center.y = 0; target.center.z = spec.z;
      target.radius = spec.radius;
      return target;
    },
  },
  __farmLog: message => logs.push(message),
};
vm.runInNewContext(source, { window, performance: { now: () => clock.now } }, { filename: 'wilderness-distance-cull.js' });
const api = window.WildernessDistanceCull; // Same exported runtime API game.js uses.

const matrixAt = (x, z = 0) => ({ elements: [
  1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, 0, z, 1,
] }); // A translated world matrix with no rotation in this harness.
const attach = (parent, child) => { parent.children.push(child); child.parent = parent; return child; };
const group = (name, userData = {}) => ({
  name, userData, children: [], visible: true,
}); // Generic Three.Object3D test owner.
function mesh(name, x, userData = {}, options = {}) {
  const localMinX = options.minX ?? -1; // Optional long geometry for nearest-edge tests.
  const localMaxX = options.maxX ?? 1;
  const position = { version: 0 }; // Simulates BufferAttribute version invalidation.
  const geometry = {
    attributes: { position },
    boundingBox: new Box3({ x: localMinX, y: -1, z: -1 }, { x: localMaxX, y: 1, z: 1 }),
    computeBoundingBox() { this.computed = (this.computed || 0) + 1; },
  }; // World geometry is not cloned or modified by the culler.
  return {
    name, userData, geometry, matrixWorld: matrixAt(x), children: [], visible: true,
    isMesh: true, frustumCulled: true, ...options,
  };
}
const scene = Object.assign(group('Northern Cliffs'), { isScene: true }); // Render-active wilderness zone.
const chunk = attach(scene, group('WildernessChunk_cloud_forest_12_12', { wildernessChunk: true }));
const nearRock = attach(chunk, mesh('rock', 12));
const farRock = attach(chunk, mesh('rock', 164));
const farTree = attach(chunk, mesh('tree_branches', 169));
const farGrass = attach(chunk, mesh('grass_tuft', 162));
const farHooked = attach(chunk, mesh('rock_with_hook', 166, {}, { onBeforeRender() {} }));
const farSkinned = attach(chunk, mesh('rigged_rock', 171, {}, { isSkinnedMesh: true }));
const farInstanced = attach(chunk, mesh('instanced_rock', 171, {}, { isInstancedMesh: true }));
const taggedInstancedWall = attach(scene, mesh('wall_bricks', 171, {
  hobunjiInstanceBounds: true, testSphere: { x: 171, z: 0, radius: 4 },
}, { isInstancedMesh: true, frustumCulled: false })); // Only authoritative bounded instances may be distance-culled.
const farWater = attach(chunk, mesh('water_surface', 172));
const nearEdge = attach(chunk, mesh('long_cliff', 175, {}, { minX: -100, maxX: 1 }));
const invisibleGroup = attach(chunk, group('invisible_group'));
const invisibleChild = attach(invisibleGroup, mesh('rock', 180));
invisibleGroup.visible = false;
const batch = attach(scene, mesh('zone_prop_render_batch', 160, { hobunjiZonePropBatch: true, hobunjiZonePropKind: 'furniture' }));
const plantBatch = attach(scene, mesh('zone_prop_render_batch', 165, { hobunjiZonePropBatch: true, hobunjiZonePropKind: 'reagent' }));
const standalone = attach(scene, mesh('distant_mesa_rock', 182));
const terrainSource = attach(scene, mesh('river_floor', 0, { terrainRenderChunkSource: true },
  { frustumCulled: false })); // TerrainRenderChunks keeps the source as parent of draw-range children.
const terrainChunk = attach(terrainSource, mesh('zone_floor__spatial_chunk_10_0', 0,
  { terrainRenderChunk: true, hobunjiTerrainEdgeIdColor: { r: 1 } },
  { minX: 159, maxX: 175, onBeforeRender() {} })); // Production _markTerrainEdgeId installs this render hook.
const unsafeTerrainHook = attach(scene, mesh('zone_floor__spatial_chunk_12_0', 0,
  { terrainRenderChunk: true }, { minX: 190, maxX: 200, onBeforeRender() {} }));
// An unrelated custom render hook on a spatial chunk is NOT proven safe to skip.
terrainChunk.geometry.computeBoundingBox = function () {
  this.computed = (this.computed || 0) + 1;
  this.boundingBox = new Box3({ x: 0, y: -1, z: -1 }, { x: 220, y: 1, z: 1 });
}; // Actual THREE computes every vertex in the shared buffer, ignoring the chunk's drawRange.
const protectedChunk = attach(scene, group('WildernessChunk_rain_99', { wildernessChunk: true, hobunjiNeverDistanceCull: true }));
const protectedRock = attach(protectedChunk, mesh('rock', 190)); // Explicit exclusions must still win over geographic names.
const unsplitTerrain = attach(scene, mesh('terrain_far', 190, { terrainRenderChunkEligible: true }));
const unsplitEdgeFloor = attach(scene, mesh('zone_floor', 190, { hobunjiTerrainEdgeIdColor: { r: 1 } }));
// TerrainRenderChunks runs its first spatial split after this cull begins;
// source.visible must stay true or its newly created children inherit false forever.
const actor = attach(scene, mesh('npc_walker_01', 190));
const untagged = attach(scene, mesh('ordinary_debug_mesh', 195));
const camera = { isCamera: true, matrixWorld: matrixAt(0), updateMatrixWorld() {} };
const focus = { x: 0, z: 0 }; // Player's authoritative tile-space location.
const render = (active = scene, opts = { isZone: true }) => api.suspendForRender(active, camera, focus, opts);
let release;

assert.equal(render(scene, { isZone: false }), null, 'non-wilderness scenes keep their ordinary renderer');
release = render();
assert.equal(farRock.visible, false, 'distant chunk mesh culled');
assert.equal(batch.visible, false, 'post-batching mesh culled');
assert.equal(standalone.visible, false, 'independent mesa culled');
assert.equal(terrainChunk.visible, false, 'distant spatial terrain bucket culled despite sharing vertices with near buckets');
assert.equal(terrainChunk.geometry.computed, undefined, 'authoritative terrain bucket bounds are not overwritten by full-buffer computeBoundingBox');
assert.equal(taggedInstancedWall.visible, false, 'authoritatively bounded wall instances culled');
for (const [object, message] of [
  [nearRock, 'near geometry'], [farTree, 'tree vegetation'], [farGrass, 'grass vegetation'],
  [farHooked, 'render-hook mesh'], [unsafeTerrainHook, 'unknown terrain render hook'],
  [farSkinned, 'skinned rig'], [farInstanced, 'other instanced culler'],
  [farWater, 'water surface'], [nearEdge, 'large bounds intersect near space'],
  [invisibleChild, 'hidden ancestor'], [plantBatch, 'reagent vegetation batch'],
  [actor, 'actor'], [protectedRock, 'explicitly no-cull chunk'],
  [unsplitTerrain, 'unpartitioned explicit terrain source'], [unsplitEdgeFloor, 'unpartitioned edge-ID floor source'],
  [untagged, 'untagged unrelated mesh'],
]) assert.equal(object.visible, true, message + ' must not be altered');
assert.equal(api.snapshot().hidden, 5, 'only five actually drawable distant meshes are suppressed');
assert.equal(api.snapshot().hiddenInstanced, 1, 'tagged instanced meshes are measured separately');
assert.equal(typeof release, 'function', 'scope returns a restore callback');
release();
assert.equal(farRock.visible, true, 'first render restores static object before simulation');
assert.equal(batch.visible, true, 'first render restores batch before prop rendering tears it down');
assert.equal(taggedInstancedWall.visible, true, 'first render restores instanced structure');
assert.equal(terrainChunk.visible, true, 'spatial terrain draw-range visibility restored');

clock.now += 800;
scene.name = 'River'; // A geographical area name must not be mistaken for a water-effects subtree.
release = render();
assert.equal(terrainChunk.visible, false, 'geographic scene name does not suppress culling of all terrain');
release?.();
scene.name = 'Northern Cliffs';

camera.matrixWorld = matrixAt(160);
release = render();
assert.equal(batch.visible, true, 'cutscene camera protects the mesh near its own origin');
assert.equal(terrainChunk.visible, true, 'camera proximity protects the spatial terrain bucket');
assert.equal(farRock.visible, true, 'camera proximity overrides distant player safely');
release?.();

camera.matrixWorld = matrixAt(0);
release = render();
assert.equal(farRock.visible, false, 'ordinary view continues to cull at a distance');
const interruptedRestore = release;
release = render();
interruptedRestore();
assert.equal(farRock.visible, false, 'late cleanup cannot restore a newer scope');
release();
release();
assert.equal(farRock.visible, true, 'scope cleanup is idempotent');
farRock.matrixWorld = matrixAt(105);
release = render();
assert.equal(farRock.visible, false, 'previously hidden geometry remains hidden in the 12-tile hysteresis band');
release();
farRock.matrixWorld = matrixAt(97);
release = render();
assert.equal(farRock.visible, true, 'bounds crossing the conservative wake distance show immediately');
release?.();

farRock.matrixWorld = matrixAt(164);
release = render();
assert.equal(farRock.visible, false);
api.setEnabled(false);
assert.equal(farRock.visible, true, 'A/B switch cleans up an interrupted frame even without caller finally');
assert.equal(render(), null, 'disabled mode retains all scene objects');
api.setEnabled(true);
assert.equal(api.setDistanceTiles(NaN), 112, 'invalid threshold cannot poison culling');
assert.equal(api.setDistanceTiles(20), 112, 'dangerously short draw threshold rejected');
assert.equal(api.setDistanceTiles(128), 128, 'distance can be tuned for different fog/landmark coverage');

const late = attach(chunk, mesh('late_cliff', 220)); // Emulates a chunk object streamed after the previous scan.
release = render();
assert.equal(late.visible, true, 'new arrivals are retained until the next controlled scan');
release?.();
clock.now += 800;
release = render();
assert.equal(late.visible, false, 'next low-frequency scene scan includes streaming additions');
release();
assert.equal(late.visible, true, 'newly discovered object also restores correctly');

farRock.visible = false; // A different gameplay/render system intentionally hid this mesh.
release = render();
assert.equal(farRock.visible, false);
release?.();
assert.equal(farRock.visible, false, 'culling never overwrites a pre-existing hidden flag');
farRock.visible = true;
focus.x = 180;
release = render();
assert.equal(batch.visible, true, 'player teleport keeps newly nearby props rendered');
release?.();
focus.x = 0;

clock.now += 800;
const broken = attach(scene, group('faulty-geometry-owner'));
Object.defineProperty(broken, 'children', { get() { throw new Error('scan-injected'); } });
assert.equal(render(), null, 'scan exceptions fail open before render visibility mutation');
assert.equal(farRock.visible, true, 'scan exception does not strand previous objects hidden');
assert(logs.some(line => line.includes('scan failed open')), 'scan failures surface to in-game diagnostics');
scene.children.splice(scene.children.indexOf(broken), 1);
clock.now += 800;
release = render();
assert.equal(batch.visible, false, 'later scans recover after a transient scene error');
release?.();

assert(api.snapshot().scans >= 3, 'low-frequency scan count is exposed');
assert.equal(api.snapshot().renderOnly, true);
terrainChunk.geometry.attributes.position.version++; // A procedural vertex edit invalidates authoritative bucket bounds.
release = render();
assert.equal(terrainChunk.visible, true, 'updated shared position buffer falls back to a conservative whole-buffer box');
assert.equal(terrainChunk.geometry.computed, 1, 'position version change recomputes the box once');
release?.();

const loader = fs.readFileSync('docs/js/bootstrap/classic-groups/render.js', 'utf8'); // Ordered parser loader must install the module before game.js.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Actual renderWorldPasses must wrap ALL outline/replay passes.
assert(loader.includes('js/wilderness-distance-cull.js?v='), 'classic rendering bootstrap includes the module');
const chunks = fs.readFileSync('docs/js/wilderness-chunks.js', 'utf8');
const index = fs.readFileSync('docs/index.html', 'utf8');
assert(index.includes('id="wildernessDistanceCullBtn"'), 'mobile wildlife debug pane exposes a distance culling A/B button');
assert(chunks.includes('culler.setEnabled(culler.snapshot().enabled === false)'), 'debug button toggles the real renderer feature');
assert(index.includes('js/wilderness-chunks.js?v='), 'wilderness chunk debug wiring loads through a versioned browser script');

// Execute actual wilderness debug wiring with a minimal touch-button DOM; no
// console or browser developer tools are needed to run the in-game A/B switch.
const events = {}; // Simulated DOM listeners installed by WildernessChunks.init().
const attributes = {}; // Tracks the accessible aria-pressed toggle state.
const cullButton = {
  dataset: {}, textContent: 'Distance Cull: ON',
  addEventListener(type, callback) { events[type] = callback; },
  getAttribute(key) { return attributes[key] ?? null; },
  setAttribute(key, value) { attributes[key] = value; },
  click() { events.click?.(); },
};
function debugToggle(textContent) {
  const attrs = {}, handlers = {}; // Separate state and listener for each actual mobile control.
  return { dataset: {}, textContent, addEventListener(type,cb) { handlers[type]=cb; },
    getAttribute(key) { return attrs[key] ?? null; }, setAttribute(key,val) { attrs[key]=val; }, click() { handlers.click?.(); } };
}
const predictiveButton = debugToggle('Predictive Distance: OFF'), shadowButton = debugToggle('Predictive Shadow: OFF');
const debugElements = {
  wildernessDistanceCullBtn: cullButton,
  wildernessPredictiveCullBtn: predictiveButton,
  wildernessPredictiveShadowBtn: shadowButton,
  wildernessChunkStatus: { textContent: '' },
};
vm.runInNewContext(chunks, {
  window,
  document: { getElementById(id) { return debugElements[id] || null; } },
  performance: { now: () => clock.now },
}, { filename: 'wilderness-chunks.js' });
window.WildernessChunks.init({ getCurrentArea: () => 'wilderness' });
assert.equal(cullButton.textContent, 'Distance Cull: ON', 'debug controller initializes as enabled');
cullButton.click();
assert.equal(api.snapshot().enabled, false, 'touch click disables the runtime culler');
assert.equal(cullButton.textContent, 'Distance Cull: OFF', 'label updates on tap');
assert.equal(attributes['aria-pressed'], 'false', 'accessible control state tracks disabled culling');
cullButton.click();
assert.equal(api.snapshot().enabled, true, 'second tap re-enables the runtime culler');
assert.equal(attributes['aria-pressed'], 'true', 'accessible state follows the live culler');
assert.equal(predictiveButton.textContent,'Predictive Distance: OFF');
predictiveButton.click();
assert.equal(api.predictiveEnabled(),true);
assert.equal(predictiveButton.getAttribute('aria-pressed'),'true');
shadowButton.click();
assert.equal(api.snapshot().predictiveShadow,true);
assert.equal(shadowButton.getAttribute('aria-pressed'),'true');
predictiveButton.click();
assert.equal(api.predictiveEnabled(),false);
assert.equal(api.snapshot().predictiveShadow,false);
shadowButton.click();
assert.equal(api.predictiveEnabled(),true,'shadow can be started on mobile without console');
assert.equal(api.snapshot().predictiveShadow,true);
predictiveButton.click();
{ // Executes the shipped world render pipeline (js/world-render-pipeline.js).
  const { createWorldRenderPipelineHarness } = require('./lib/world-render-pipeline-harness.js');
  const h = createWorldRenderPipelineHarness().init();
  const events = h.frame();
  const at = (kind, id) => events.findIndex(e => e.kind === kind && e.id === id);
  const firstRender = events.findIndex(e => e.kind === 'render');
  assert(at('suspend', 'zone-prop-batches') >= 0 && at('suspend', 'wilderness-distance-cull') > at('suspend', 'zone-prop-batches')
    && firstRender > at('suspend', 'wilderness-distance-cull'),
    'distance cull begins after prop batching, before every world render pass');
  assert(at('restore', 'wilderness-distance-cull') > events.findLastIndex(e => e.kind === 'render')
    && at('restore', 'instanced-view-cull') > at('restore', 'wilderness-distance-cull')
    && at('restore', 'zone-prop-batches') > at('restore', 'wilderness-distance-cull'),
    'distance cull is restored after the last pass, before wall/prop restore');
}
assert.equal(api.measurementCounters().hideWrites, 0);
window.ProbePerformanceCapture = { active: true };
const measuredScene = Object.assign(group('measured'), { isScene: true });
const measuredMesh = attach(measuredScene, mesh('rock', 164, { terrainRenderChunk: true }, { matrixAutoUpdate: false }));
api.setDistanceTiles(112);
const releaseMeasured = api.suspendForRender(measuredScene, { isCamera: true, position: { x: 0, z: 0 } }, { x: 0, z: 0 }, { isZone: true });
assert.equal(measuredMesh.visible, false);
releaseMeasured();
assert.equal(measuredMesh.visible, true);
const counters = api.measurementCounters();
assert.equal(counters.groupTravelBudgetTiles, 63);
assert.equal(counters.staticCandidates, 1);
assert.equal(counters.hideWrites, counters.restoreWrites);
// Exact paired per-frame oracle over independent production module instances.
// The real producer boundary is exercised separately in test-zone-prop-render-batches.js.
function predictiveFixture(opt, count = 96) {
  const time = { now: 0 };
  const s = Object.assign(group('oracle'), { isScene: true, userData: {} });
  const holder = attach(s, group('zone_prop_render_batches', { hobunjiZonePropBatchHolder: true }));
  const owned = new WeakSet();
  const members = [];
  for (let i = 0; i < count; i++) {
    const m = attach(holder, mesh('zone_prop_render_batch', count === 1 ? 0 : i * 5 - 240,
      { hobunjiZonePropBatch: true, hobunjiZonePropKind: 'furniture' }, { matrixAutoUpdate: false }));
    owned.add(m); members.push(m);
  }
  const fallback = attach(s, mesh('unowned_rock', 160));
  const unknown = attach(s, mesh('unknown_rock', 180)); unknown.geometry.boundingBox = null;
  const proof = { holder, predictiveMembers: owned, predictiveEpoch: 1 };
  let residency = 1, ready = true;
  const host = { THREE: window.THREE, InstancedMeshBounds: window.InstancedMeshBounds,
    ProbePerformanceCapture: { active: true }, WildernessChunks: { residencyVersion: () => residency },
    ZonePropRenderBatches: { predictiveCohort: () => ready && holder.visible && s.visible ? proof : null } };
  vm.runInNewContext(source, { window: host, performance: { now: () => time.now } });
  const api = host.WildernessDistanceCull;
  assert.equal(api.predictiveEnabled(), false, 'new module defaults to legacy');
  api.setPredictiveEnabled(opt);
  const camera = { isCamera: true, matrixWorld: matrixAt(0), updateMatrixWorld() {} };
  return { api, s, holder, members, fallback, unknown, camera, time, change() { residency++; proof.predictiveEpoch++; },
    ready(v) { ready = v; }, host };
}
const legacy = predictiveFixture(false), predictive = predictiveFixture(true);
const groupCountFixture = predictiveFixture(true);
const groupCountRestore = groupCountFixture.api.suspendForRender(groupCountFixture.s,groupCountFixture.camera,{x:0,z:0},{isZone:true});
assert.equal(groupCountFixture.api.snapshot().predictiveGroups,6,'96 contiguous proxies require six budget checks, not 96');
groupCountRestore?.();
let seed = 2511;
function random() { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; }
let px = 0, pz = 0, cx = 0, cz = 0;
for (let frame = 0; frame < 4000; frame++) {
  if (frame < 400) { px = 0; cx = frame * .25 - 50; }
  else if (frame < 800) { px = frame * .25 - 150; cx = 0; }
  else if (frame % 307 === 0) { px = (random() - .5) * 400; cx = (random() - .5) * 400; }
  else if (frame % 7 === 0) { px += random() - .5; pz += random() - .5; cx += random() - .5; cz += random() - .5; }
  if (frame === 50) { px = 112; cx = 112; }
  if (frame === 51) { px = 100; cx = 100; }
  for (const f of [legacy, predictive]) {
    f.time.now += 16;
    f.camera.matrixWorld = matrixAt(cx, cz);
    if (frame % 139 === 0) { f.change(); f.fallback.matrixWorld = matrixAt(frame % 270); }
    if (frame === 1000 || frame === 1001) {
      f.ready(frame === 1001);
      f.members[2].visible = frame === 1001;
      f.members[3].geometry.attributes.position.version++;
      f.members[3].matrixWorld = matrixAt(145);
      f.change();
    }
    if (frame === 1250 || frame === 1251) { f.holder.visible = frame === 1251; f.change(); }
    if (frame === 1500) { f.api.setDistanceTiles(128); f.change(); }
    if (frame === 1600) { f.api.setDistanceTiles(112); f.change(); }
    if (frame === 2000) f.camera.matrixWorld = matrixAt(NaN);
    if (frame === 2100) f.ready(false);
    if (frame === 2101) f.ready(true);
    if (frame === 2200) { f.api.setEnabled(false); f.change(); }
    if (frame === 2201) f.api.setEnabled(true);
    if (frame === 2300) f.api.setPredictiveEnabled(false);
    if (frame === 2301 && f === predictive) f.api.setPredictiveEnabled(true);
    if (frame === 2400 && f === predictive) f.api.setPredictiveShadowEnabled(true);
    if (frame === 2600 && f === predictive) f.api.setPredictiveShadowEnabled(false);
    if (frame === 2700) {
      const removed = f.members.pop(); f.holder.children.splice(f.holder.children.indexOf(removed), 1); removed.parent = null;
      const replacement = attach(f.holder, mesh('zone_prop_render_batch', 211,
        { hobunjiZonePropBatch: true, hobunjiZonePropKind: 'furniture' }, { matrixAutoUpdate: false }));
      f.members.push(replacement); // An unproven replacement stays legacy.
      f.s.userData.hobunjiZonePropBatchRevision = 1; f.change();
    }
  }
  const position = { x: frame === 2001 ? NaN : px, z: pz };
  const l = legacy.api.suspendForRender(legacy.s, legacy.camera, position, { isZone: true });
  const p = predictive.api.suspendForRender(predictive.s, predictive.camera, position, { isZone: true });
  const a = [...legacy.members, legacy.fallback, legacy.unknown], b = [...predictive.members, predictive.fallback, predictive.unknown];
  for (let i = 0; i < a.length; i++) {
    assert.equal(b[i].visible, a[i].visible, 'decision parity frame ' + frame + ' candidate ' + i);
    assert.equal(predictive.api.historyFor(b[i]), legacy.api.historyFor(a[i]), 'history parity frame ' + frame + ' candidate ' + i);
  }
  try { if (frame === 3100) throw Error('render failed'); } catch (_) {} finally { p?.(); l?.(); }
  for (let i = 0; i < a.length; i++) assert.equal(b[i].visible, a[i].visible, 'restore parity');
}
const predicted = predictive.api.measurementCounters(), ordinary = legacy.api.measurementCounters();
assert(predicted.predictiveSkipped > 0, 'stable producer groups skip exact evaluations');
assert(predicted.predictiveShadowChecks > 0, 'shadow mode checks predictions against the real legacy evaluator');
assert.equal(predicted.predictiveMismatches, 0);
assert.equal(predicted.hideWrites, ordinary.hideWrites, 'hide writes are independent of decision savings');
assert.equal(predicted.restoreWrites, ordinary.restoreWrites, 'restore writes are independent of decision savings');
console.log('Predictive oracle: ' + predicted.predictiveSkipped + ' distance decisions avoided; ' + predicted.hideWrites + ' hide/restore writes remain');

// Independent precise boundary/witness tests with a single owned AABB.
const exact = predictiveFixture(true, 1);
exact.camera.matrixWorld = matrixAt(400);
function step(f, x, z = 0) {
  f.time.now += 16;
  const done = f.api.suspendForRender(f.s, f.camera, { x, z }, { isZone: true });
  const hide = !f.members[0].visible;
  done?.();
  assert.equal(f.members[0].visible, true, 'restore of single proxy');
  return hide;
}
for (const [x, hide] of [[112.999999, false], [113, false], [113.000001, true], [112, true], [101.000001, true], [101, false], [101.000001, false]]) {
  assert.equal(step(exact,x),hide,'exact hide/wake boundary and history at '+x);
}
const shadowLifetime = predictiveFixture(true,1);
shadowLifetime.camera.matrixWorld = matrixAt(400);
shadowLifetime.api.setPredictiveShadowEnabled(true);
assert.equal(step(shadowLifetime,0),false);
for (let x=1;x<=113;x++) assert.equal(step(shadowLifetime,x),false);
assert.equal(step(shadowLifetime,114),true);
const shadowStats = shadowLifetime.api.measurementCounters();
assert.equal(shadowStats.predictiveMismatches,0);
assert.equal(shadowStats.predictiveShadowExpiredGroups,4,'shadow must preserve the original expiry until boundary, not renew per hit');
assert(shadowStats.predictiveShadowChecks>100);

// A deliberately broken producer contract must be detected in shadow mode,
// use the real answer for this frame, and disable further prediction.
const brokenProof = predictiveFixture(true,1);
brokenProof.camera.matrixWorld = matrixAt(400);
brokenProof.api.setPredictiveShadowEnabled(true);
assert.equal(step(brokenProof,0),false);
brokenProof.members[0].matrixWorld = matrixAt(200); // no revision: intentionally violates producer proof
assert.equal(step(brokenProof,0),true,'shadow still renders the legacy decision');
assert.equal(brokenProof.api.measurementCounters().predictiveMismatches,1);
assert.equal(brokenProof.api.predictiveEnabled(),false);
assert.equal(brokenProof.api.snapshot().predictiveShadow,false);
assert(brokenProof.api.snapshot().predictiveFault.includes('shadow'));
const brokenProvider = predictiveFixture(true,1);
brokenProvider.camera.matrixWorld = matrixAt(400);
brokenProvider.host.ZonePropRenderBatches.predictiveCohort = () => { throw Error('injected proof failure'); };
assert.equal(step(brokenProvider,200),true,'optional proof failure falls back to legacy instead of dropping culling');
assert.equal(brokenProvider.api.measurementCounters().predictivePlanErrors,1);
assert.equal(brokenProvider.api.predictiveEnabled(),false);

// A throwing unowned bounds provider must not reorder legacy's partial
// history updates. The scene scan is reverse-sibling depth-first.
for (const opt of [false,true]) for (const ownedFirst of [false,true]) {
  const fixture = predictiveFixture(opt,1);
  fixture.camera.matrixWorld = matrixAt(400);
  assert.equal(step(fixture,0),false);
  const faulty = mesh('faulty_rock', 200);
  faulty.geometry.computeBoundingBox = () => { throw Error('injected late bounds failure'); };
  faulty.parent = fixture.s;
  if (ownedFirst) fixture.s.children.unshift(faulty); else fixture.s.children.push(faulty);
  fixture.s.userData.hobunjiZonePropBatchRevision = 1;
  fixture.change();
  fixture.time.now += 16;
  const restoreFault = fixture.api.suspendForRender(fixture.s,fixture.camera,{x:200,z:0},{isZone:true});
  assert.equal(restoreFault,null,'bounds failure still fails open');
  assert.equal(fixture.members[0].visible,true,'partial visibility is released');
  assert.equal(fixture.api.historyFor(fixture.members[0]),ownedFirst,'partial history follows original scan order');
}
console.log('PASS wilderness distance cull: pre-split terrain sources, terrain hooks/bucket bounds, geographic owner names, explicit opt-outs, batches, chunks, instances, exclusions, streaming, hysteresis, camera, mobile A/B, restore and fail-open');
