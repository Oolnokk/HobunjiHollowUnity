#!/usr/bin/env node
'use strict';
// Wilderness props are drawn as merged world-space batches during the world render only (js/zone-prop-render-batches.js).
// Runs the real module with real three r128: batching, restore, still/moving rules, eligibility, and that the merged
// vertices/normals/winding match each source mesh's world transform.
//
// Needs `three@0.128.0` (CI installs it; locally: npm install --no-save three@0.128.0, or set THREE_MIN_JS).
const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

function loadThreeSource() {
  for (const candidate of [process.env.THREE_MIN_JS, 'three/build/three.min.js'].filter(Boolean)) {
    try { return fs.readFileSync(candidate.startsWith('three/') ? require.resolve(candidate, { paths: [process.cwd(), __dirname] }) : candidate, 'utf8'); } catch (_) { /* try next */ }
  }
  return null;
}
const threeSource = loadThreeSource();
if (!threeSource) {
  console.log('SKIPPED zone prop render batches: three@0.128.0 is not installed (npm install --no-save three@0.128.0).');
  process.exit(0);
}

let clock = 0;
const win = { console, performance: { now: () => clock } };
win.window = win; win.globalThis = win; win.self = win;
vm.createContext(win);
vm.runInContext(threeSource, win, { filename: 'three.min.js' });
vm.runInContext(fs.readFileSync('docs/js/zone-prop-render-batches.js', 'utf8'), win, { filename: 'zone-prop-render-batches.js' });
const THREE = win.THREE, Batches = win.ZonePropRenderBatches;
assert(Batches, 'module installed');
assert.strictEqual(Batches.snapshot().stagedEnabled,true,'staging is the shipped default');
assert.strictEqual(Batches.snapshot().slicedEnabled,true,'slicing is the shipped default');
Batches.setStagedEnabled(false); // Existing tests exercise exact legacy synchronous semantics; staged path has dedicated cases below.
// Add-time surface passes (natural-surface-stretch-runtime.js wraps Object3D.add) must see a batch already marked as a render proxy.
const batchFlagsAtAdd = [];
const plainAdd = THREE.Object3D.prototype.add;
THREE.Object3D.prototype.add = function spyAdd(...objects) {
  for (const o of objects) if (o?.name === 'zone_prop_render_batch') batchFlagsAtAdd.push(o.userData.hobunjiRenderProxy === true && o.userData.hobunjiZonePropBatch === true);
  return plainAdd.apply(this, objects);
};

const scene = new THREE.Scene();
const canvas = new THREE.MeshLambertMaterial({ color: 0x886644 });
const panel = new THREE.PlaneGeometry(1, 1);
function tent(x, z, extra = {}) {
  const group = new THREE.Group();
  group.userData.projectileCoverKind = 'bandit-tent';
  group.position.set(x, 0, z);
  for (let i = 0; i < 4; i++) {
    const mesh = new THREE.Mesh(panel, canvas);
    mesh.position.set(i * 0.3, 0.5, 0);
    mesh.rotation.y = i * 0.7;
    group.add(mesh);
  }
  Object.assign(group.userData, extra);
  scene.add(group);
  return group;
}
const tents = [tent(1, 1), tent(3, 2), tent(40, 40)];
const scaled = tent(5, 5); scaled.scale.set(2, 1, -1); // Non-uniform and mirrored.
const glass = tent(2, 6); glass.children.forEach(m => { m.material = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.5 }); });
const rockGeo = panel.clone(); rockGeo.setAttribute('rockSourceFace', new THREE.BufferAttribute(new Float32Array(rockGeo.attributes.position.count), 1));
const rock = tent(30, 30); rock.children.forEach(m => { m.geometry = rockGeo; }); // Built-in material: the extra bookkeeping attribute is dropped, not a blocker.
const rockShader = tent(31, 31); const bakeSafe = new THREE.ShaderMaterial({ vertexShader: 'void main(){gl_Position=vec4(0.);}', fragmentShader: 'void main(){gl_FragColor=vec4(1.);}' }); bakeSafe.userData.hobunjiWorldBakeSafe = true;
rockShader.children.forEach(m => { m.geometry = rockGeo; m.material = bakeSafe; }); // A custom shader might read it: rejected.
const plain = new THREE.Mesh(panel, canvas); plain.position.set(2, 0, 2); scene.add(plain); // No owner tag: never batched.
const shader = tent(6, 1); const shaderMat = new THREE.ShaderMaterial({ vertexShader: 'void main(){gl_Position=vec4(0.);}', fragmentShader: 'void main(){gl_FragColor=vec4(1.);}' });
shader.children.forEach(m => { m.material = shaderMat; });

const frame = () => { scene.updateMatrixWorld(); const restore = Batches.suspendForRender(scene, { isZone: true }); clock += 100; return restore; };
const holder = () => scene.children.find(c => c.userData.hobunjiZonePropBatchHolder);

assert.strictEqual(Batches.suspendForRender(scene, { isZone: false }), null, 'only wilderness zones are batched');
assert.strictEqual(frame(), null, 'fresh spawns wait out the still period before batching');
clock += 1000;
let restore = frame();
assert(restore, 'still props batch');
const snap = Batches.snapshot();
assert.strictEqual(snap.batches, 3, 'one batch per 8x8 cell + material: tents 1, 2 and the scaled tent share cell 0,0; the far tent and the rock tent have their own');
assert(rock.children.every(m => !m.visible), 'extra attributes do not block a built-in material');
assert(snap.rejectReasons['tent:attribute:rockSourceFace'] >= 4 && rockShader.children.every(m => m.visible), 'but do block a custom shader');
assert(snap.rejectReasons['tent:transparent'] >= 4 && snap.rejectReasons['tent:customShader'] >= 4, 'transparent and unmarked shader materials are left alone (rejections are reported per prop kind)');
for (const t of [tents[0], tents[1], tents[2], scaled]) for (const m of t.children) assert.strictEqual(m.visible, false, 'batched sources are hidden for the render');
for (const m of glass.children) assert.strictEqual(m.visible, true);
assert.strictEqual(plain.visible, true);
assert.strictEqual(holder().visible, true);
const batchMeshes = holder().children.filter(m => m.visible);
assert(batchMeshes.every(m => m.userData.hobunjiZonePropBatch && m.userData.hobunjiZonePropKind === 'tent' && m.material === canvas));

// Merged geometry equals each member's world-space triangles, including the mirrored, non-uniformly scaled tent.
const worldTriangles = meshes => {
  const out = [];
  for (const m of meshes) {
    const g = m.geometry, p = g.attributes.position, idx = g.index, normalMatrix = new THREE.Matrix3().getNormalMatrix(m.matrixWorld);
    for (let i = 0; i < idx.count; i += 3) {
      const v = [0, 1, 2].map(k => new THREE.Vector3().fromBufferAttribute(p, idx.getX(i + k)).applyMatrix4(m.matrixWorld));
      const face = new THREE.Vector3().subVectors(v[1], v[0]).cross(new THREE.Vector3().subVectors(v[2], v[0])).normalize();
      if (m.matrixWorld.determinant() < 0) face.negate(); // Three draws a mirrored mesh with clockwise front faces; the batch (identity matrix) must show that same side.
      const n = new THREE.Vector3().fromBufferAttribute(g.attributes.normal, idx.getX(i)).applyMatrix3(normalMatrix).normalize();
      out.push({ v, face, n });
    }
  }
  return out;
};
const sameCell = batchMeshes.find(m => m.geometry.index.count === (3 * 4 * 2) * 3);
assert(sameCell, 'tents 1, 2 and the scaled tent share one batch (12 panels)');
const expected = worldTriangles([...tents[0].children, ...tents[1].children, ...scaled.children]);
const merged = worldTriangles([sameCell]);
for (const e of expected) {
  const match = merged.find(m => m.v.every(p => e.v.some(q => q.distanceTo(p) < 1e-5)));
  assert(match, 'every source triangle is in the batch');
  assert(match.face.dot(e.face) > 0.999, 'winding (front face) is preserved, mirrored members included');
  assert(match.n.distanceTo(e.n) < 1e-4, 'normals follow the inverse-transpose world transform');
}

restore();
for (const t of tents) for (const m of t.children) assert.strictEqual(m.visible, true, 'restore shows the props again');
assert.strictEqual(holder().visible, false);

// A prop that moves leaves its batch until it has been still for the still period, then rejoins.
const rebuildsBefore = Batches.snapshot().rebuilds;
const fullCollectsBefore = Batches.snapshot().fullCollects;
frame()();
assert.strictEqual(Batches.snapshot().rebuilds, rebuildsBefore, 'unchanged batches are not rebuilt');
assert.strictEqual(Batches.snapshot().fullCollects, fullCollectsBefore, 'settled props do not repeat owner traversal/group construction');
assert(Batches.snapshot().fastReuseFrames >= 1, 'diagnostics count the zero-regrouping fast path');
tents[1].position.x += 0.5;
frame()();
assert(Batches.snapshot().moving >= 4, 'moved panels are drawn normally');
tents[1].children.forEach(m => assert.strictEqual(m.visible, true));
restore = frame();
assert(tents[1].children.every(m => m.visible), 'still moving within the still period');
restore();
clock += 1000;
restore = frame();
assert(tents[1].children.every(m => !m.visible), 'rejoins after holding still');
restore();

// Eligibility changes do not necessarily bump geometry attribute versions.
// No settled-frame optimization may draw an obsolete merged copy after such edits.
const reuseBeforePartial = Batches.snapshot().fastReuseFrames;
panel.setDrawRange(0, 3); // One triangle rather than the previous full two-triangle panel.
restore = frame();
assert(tents[0].children.every(m => m.visible), 'partial draw ranges unbatch originals immediately');
assert.strictEqual(Batches.snapshot().fastReuseFrames, reuseBeforePartial,
  'partial draw range invalidates settled fast reuse in the same frame');
restore?.();
panel.setDrawRange(0, Infinity);
clock += 1000;
restore = frame();
assert(tents[0].children.every(m => !m.visible), 'full draw ranges can resume batching');
restore();
const defaultHook = canvas.onBeforeCompile;
canvas.onBeforeCompile = function changedShader() {}; // Existing material ID/geometry versions remain unchanged.
const reuseBeforeShader = Batches.snapshot().fastReuseFrames;
restore = frame();
assert(tents[0].children.every(m => m.visible), 'a new non-bake-safe material hook immediately disables merging');
assert.strictEqual(Batches.snapshot().fastReuseFrames, reuseBeforeShader,
  'custom shader invalidates the settled fast path in the same frame');
restore?.();
canvas.onBeforeCompile = defaultHook;
clock += 1000;
restore = frame();
assert(tents[0].children.every(m => !m.visible), 'removing the hook restores legal batching');
restore();

// Ore rocks (faceted-rocks.js): world-space vertices under an identity transform, the ridge isolation's [m, m] top/side
// material pair, and the x-ray elevation compile hook (which declares itself bake-safe).
const rockMat = new THREE.MeshBasicMaterial({ color: 0x888888 });
rockMat.onBeforeCompile = function elevationLike() {};
rockMat.onBeforeCompile.__hobunjiWorldBakeSafe = true;
const otherRockMat = new THREE.MeshBasicMaterial({ color: 0x444444 });
function oreRock(col, row, { material = [rockMat, rockMat], groups = 'full' } = {}) {
  const geometry = new THREE.BoxGeometry(1, 1, 1).toNonIndexed();
  geometry.translate(col + 0.5, 0.5, row + 0.5); // Built in world space, like TerrainGeometry.buildRockTileGeo.
  const count = geometry.attributes.position.count;
  geometry.clearGroups(); // BoxGeometry's six face groups; keep only the ridge split's two.
  geometry.addGroup(0, 12, 0);
  if (groups === 'full') geometry.addGroup(12, count - 12, 1);
  const group = new THREE.Group();
  group.name = 'faceted_ore_rock_group';
  group.userData.facetedOreRock = true;
  const stone = new THREE.Mesh(geometry, material);
  group.add(stone);
  scene.add(group);
  return stone;
}
const cellA = [oreRock(100, 100), oreRock(102, 101)]; // Cell 12,12.
const cellB = [oreRock(130, 100), oreRock(131, 102)]; // Cell 16,12.
const mixed = oreRock(101, 103, { material: [rockMat, otherRockMat] });
const partial = oreRock(103, 103, { groups: 'top-only' });
const rockShaderMat = new THREE.ShaderMaterial({ vertexShader: 'void main(){gl_Position=vec4(0.);}', fragmentShader: 'void main(){gl_FragColor=vec4(1.);}' });
rockShaderMat.onBeforeCompile = rockMat.onBeforeCompile; // A flagged hook cannot vouch for a whole custom program.
const shaderRock = oreRock(104, 100, { material: [rockShaderMat, rockShaderMat] });
const rockBatches = () => holder().children.filter(m => m.visible && m.userData.hobunjiZonePropKind === 'oreRock');
clock += 1000;
frame()?.(); // The owner rescan (RESCAN_MS) finds the new rocks; first sight starts their still period.
clock += 1000;
restore = frame();
let rejects = Batches.snapshot().rejectReasons;
assert.strictEqual(rockBatches().length, 2, 'cells come from the world-space geometry centre, not the shared 0,0 origin');
for (const stone of [...cellA, ...cellB]) assert.strictEqual(stone.visible, false, 'stones batched');
for (const batch of rockBatches()) {
  assert.strictEqual(batch.material, rockMat, 'a repeated material draws once, as itself');
  assert.strictEqual(batch.geometry.index.count, 72, 'both stones, every triangle of every group');
  assert.strictEqual(batch.geometry.groups.length, 0);
  assert.strictEqual(batch.userData.hobunjiRenderProxy, true);
}
assert(mixed.visible && rejects['oreRock:multiMaterial'] >= 1, 'two different materials stay a multi-material mesh');
assert(partial.visible, 'groups that leave triangles undrawn are not merged (the batch would draw them)');
assert(shaderRock.visible && rejects['oreRock:customShader'] >= 1, 'a ShaderMaterial needs its owner\'s userData mark');
restore();
restore = frame(); // Settled frame: the fast path compares the array's one material with the batch's.
assert([...cellA, ...cellB].every(stone => !stone.visible), 'settled stones stay batched');
restore();
cellA[1].material = [rockMat, otherRockMat]; // A recolour that splits the slots: drops out at once.
restore = frame();
assert.strictEqual(cellA[1].visible, true);
assert.strictEqual(cellA[0].visible, true, 'its cell partner is alone now: a lone mesh is left as it is');
restore?.();
cellA[1].material = [rockMat, rockMat];
// Mining removes the rock group: the batch drops it.
cellB[1].parent.parent.remove(cellB[1].parent);
restore = frame();
assert.strictEqual(cellB[0].visible, true, 'the remaining lone stone draws itself');
restore?.();
assert(batchFlagsAtAdd.length >= 3 && batchFlagsAtAdd.every(Boolean), 'every batch is a marked render proxy when it is added');
for (const stone of [...cellA, cellB[0], mixed, partial, shaderRock]) scene.remove(stone.parent);

// Hidden owners draw nothing and leave the batch; disabling restores everything.
tents[2].visible = false;
frame()();
Batches.setEnabled(false);
assert.strictEqual(frame(), null);
Batches.setEnabled(true);

// Ore-rock grass rims: one material clone per rock (terrain-render-chunks.js), identical state, the seam pass's ID hook.
{
  const stamped = [];
  win.WorldRenderPipeline = { stampSeamIdColor(mesh, color) { const hook = () => stamped.push(color); hook.__hobunjiSeamIdHook = true; hook.__hobunjiSeamChained = null; mesh.onBeforeRender = hook; } };
  const s = new THREE.Scene(), map = new THREE.Texture(), id = new THREE.Color(0.2, 0.4, 0.6);
  const rim = (x, color = 0x2f711e, seam = id) => {
    const group = new THREE.Group(); group.userData.facetedOreRock = true; group.position.set(x, 0, 1);
    const mesh = new THREE.Mesh(panel.clone(), new THREE.MeshBasicMaterial({ map, color }));
    mesh.material.userData.terrainJigsawMaterial = true;
    mesh.userData.hobunjiTerrainEdgeIdColor = seam;
    mesh.layers.enable(3); win.WorldRenderPipeline.stampSeamIdColor(mesh, seam);
    group.add(mesh); s.add(group); return mesh;
  };
  const same = [rim(1), rim(2), rim(3)], tinted = rim(4, 0xffffff), otherSeam = rim(5, 0x2f711e, new THREE.Color(1, 0, 0)), chained = rim(6);
  chained.onBeforeRender.__hobunjiSeamChained = () => {}; // Does more than stamp a colour.
  const draw = () => { s.updateMatrixWorld(); const back = Batches.suspendForRender(s, { isZone: true }); clock += 100; return back; };
  draw()?.(); clock += 1000;
  let back = draw();
  assert(same.every(m => !m.visible) && tinted.visible && otherSeam.visible && chained.visible, 'only rims that draw identically merge');
  const batch = s.children.find(c => c.userData.hobunjiZonePropBatchHolder).children[0];
  assert(!same.some(m => m.material === batch.material) && batch.material.map === map && batch.material.color.getHex() === 0x2f711e, 'the batch owns a clone of the shared look');
  assert.strictEqual(batch.layers.mask, same[0].layers.mask, 'stays in the seam pass');
  batch.onBeforeRender(); assert(stamped.at(-1).equals(id), 'and stamps the rims\' ID colour there');
  back();
  same[0].material.color.set(0xff0000); // A live edit of one rock.
  back = draw();
  assert(same[0].visible && !same[1].visible && !same[2].visible, 'a rim whose look changed leaves the batch at once');
  back();
  Batches.releaseScene(s); delete win.WorldRenderPipeline;
}
// Roadside hedges and fort banner rods are owners; the swinging cloth is not merged.
{
  const s = new THREE.Scene(), hedges = [1, 2].map(x => { const g = new THREE.Group(); g.userData.komaRoadsideHedge = true; g.position.x = x; g.add(new THREE.Mesh(panel, canvas)); s.add(g); return g.children[0]; });
  hedges.forEach(m => m.layers.enable(1));
  const banners = new THREE.Group(); banners.name = 'RuinedFortBanners'; s.add(banners);
  const rods = [1, 2].map(x => { const m = new THREE.Mesh(panel, canvas); m.position.x = x; banners.add(m); return m; });
  const cloth = new THREE.Mesh(panel, canvas); cloth.onBeforeRender = () => {}; banners.add(cloth);
  const draw = () => { s.updateMatrixWorld(); return Batches.suspendForRender(s, { isZone: true }); };
  draw()?.(); clock += 1100;
  const back = draw(), made = s.children.find(c => c.userData.hobunjiZonePropBatchHolder).children;
  assert(hedges.every(m => !m.visible) && rods.every(m => !m.visible) && cloth.visible);
  assert.deepStrictEqual([...made.map(m => m.userData.hobunjiZonePropKind + m.layers.mask)].sort(), ['fortBanner1', 'hedge3'], 'the hedge batch keeps its outline layer');
  back(); Batches.releaseScene(s);
}

// An engraved part joins its batch; only its own draw is suppressed, never the engraving child.
{
  const s = new THREE.Scene(), g = new THREE.Group(); g.userData.projectileCoverKind = 'bandit-tent'; s.add(g);
  const stones = [0, 1, 2].map(x => { const m = new THREE.Mesh(panel, canvas); m.position.x = x; g.add(m); return m; });
  const carving = new THREE.Mesh(panel, new THREE.MeshBasicMaterial({ transparent: true }));
  carving.userData.furniturePattern = { mode: 'engraving' }; stones[0].add(carving); stones[0].layers.enable(1); stones[1].layers.enable(1); stones[2].layers.enable(1);
  const draw = () => { s.updateMatrixWorld(true); return Batches.suspendForRender(s, { isZone: true }); };
  draw()?.(); clock += 1500; let back = draw();
  const batch = s.children.find(c => c.userData.hobunjiZonePropBatchHolder).children[0];
  assert.strictEqual(batch.geometry.attributes.position.count, 3 * panel.attributes.position.count);
  assert.strictEqual(batch.layers.mask, 3);
  assert(stones[0].visible && stones[0].layers.mask === 0 && carving.visible && carving.layers.mask === 1, 'the carving still draws');
  assert(!stones[1].visible && stones[1].layers.mask === 3);
  assert(Batches.drawsEngraved(stones[0]) && !Batches.drawsEngraved(stones[1]));
  back(); back(); assert(!Batches.drawsEngraved(stones[0]));
  assert(stones.every(m => m.visible && m.layers.mask === 3), 'layers and visibility are put back');
  back = draw(); assert.strictEqual(s.children.find(c => c.userData.hobunjiZonePropBatchHolder).children[0], batch, 'and the batch is kept'); back();
  stones[0].add(new THREE.Mesh(panel, canvas)); back = draw();
  assert(stones[0].visible && stones[0].layers.mask === 3, 'any other child still keeps a part out'); back();
}

// Actual Three.js integration for separate furniture source materials. Untextured
// transparent= true/opacity=1 is provably opaque without needing a browser.
const furnitureScene = new THREE.Scene();
const furniture = new THREE.Group();
furniture.userData.authoredFurnitureKey = 'campfire';
furniture.position.x = 7.8; // Across a cell border: one placement is still one batch.
furnitureScene.add(furniture);
const parts = Array.from({length: 3}, (_, i) => {
  const part = new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2),
    new THREE.MeshLambertMaterial({ color: 0x887766, transparent: true }));
  part.position.set(i * .3, 0, 0);
  part.userData.authoredPart = { kind: 'box' };
  furniture.add(part);
  return part;
});
function furnitureFrame() {
  furnitureScene.updateMatrixWorld(true);
  const restore = Batches.suspendForRender(furnitureScene, {isZone:true});
  clock += 100;
  return restore;
}
const furnitureHolder = () => furnitureScene.children.find(c => c.userData.hobunjiZonePropBatchHolder);
assert.strictEqual(furnitureFrame(), null);
clock += 1000;
let restoreFurniture = furnitureFrame();
assert(restoreFurniture);
assert(parts.every(m => !m.visible));
const furnitureBatch = furnitureHolder().children[0];
assert.strictEqual(furnitureBatch.material.transparent, false);
assert(parts.every(m => m.material.transparent && m.material !== furnitureBatch.material));
restoreFurniture();
const stableFurniture = Batches.snapshot().fastReuseFrames;
restoreFurniture = furnitureFrame();
assert(Batches.snapshot().fastReuseFrames > stableFurniture);
restoreFurniture();
parts[0].material.opacity = .4;
restoreFurniture = furnitureFrame();
assert(parts[0].visible, 'fading part leaves the batch immediately');
assert(parts.slice(1).every(m => !m.visible), 'unchanged siblings remain batched');
restoreFurniture();
parts[1].geometry.setAttribute('position', parts[1].geometry.attributes.position.clone());
restoreFurniture = furnitureFrame();
assert(parts.every(m => m.visible), 'replacement attribute resets stillness immediately');
restoreFurniture?.();
assert.strictEqual(furnitureHolder().children.length, 0);
assert(parts.every(m => m.material.transparent), 'render-proxy disposal never changes source material');

// Independent dirty groups: the untouched cell must preserve its exact proxy
// and geometry, and a dirty source must never leave a stale merged copy visible.
const isolated = new THREE.Scene();
const isolatedMat = new THREE.MeshLambertMaterial({color:0x778855});
function isolatedGroup(x) {
  const root = new THREE.Group();
  root.userData.projectileCoverKind='tent';
  root.position.x=x;
  for(let i=0;i<3;i++) {
    const part=new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2),isolatedMat);
    part.position.x=i*.3; root.add(part);
  }
  isolated.add(root); return root;
}
const left=isolatedGroup(1), right=isolatedGroup(24);
const step=()=>{isolated.updateMatrixWorld(true);return Batches.suspendForRender(isolated,{isZone:true});};
assert.strictEqual(step(),null);
const emptyStart=Batches.snapshot();
clock+=100;
assert.strictEqual(step(),null);
assert.equal(Batches.snapshot().fullCollects,emptyStart.fullCollects,'empty unsettled scene does not rescan on every frame');
assert.equal(Batches.snapshot().emptyReuseFrames,emptyStart.emptyReuseFrames+1);
clock+=1000;
step()();
const proxies=isolated.children.find(m=>m.userData.hobunjiZonePropBatchHolder);
const rightProxy=proxies.children.find(m=>m.geometry.boundingSphere.center.x>16);
assert(rightProxy);
const rightGeometry=rightProxy.geometry;
const beforeRepair=Batches.snapshot();
clock+=100;
left.children[0].position.y+=1;
const undo=step();
assert(undo);
assert(left.children[0].visible && left.children.slice(1).every(m=>!m.visible),'only moved source leaves its cell batch');
assert(right.children.every(m=>!m.visible),'unrelated cell stays batched');
assert(proxies.children.includes(rightProxy) && rightProxy.geometry===rightGeometry,'unrelated proxy and buffers are not rebuilt');
assert.equal(Batches.snapshot().fullCollects,beforeRepair.fullCollects,'dirty group did not force full collection');
assert.equal(Batches.snapshot().partialRepairFrames,beforeRepair.partialRepairFrames+1);
assert.equal(Batches.snapshot().repairedGroups,beforeRepair.repairedGroups+1);
undo();
assert([...left.children,...right.children].every(m=>m.visible) && !proxies.visible,'gameplay visibility restored');
clock+=50;
left.children[1].geometry.attributes.position.needsUpdate=true;
step()();
assert.equal(proxies.children.length,1,'a group that shrinks to one member is removed');
assert.strictEqual(proxies.children[0],rightProxy);
clock+=1100;
step()();
assert.equal(proxies.children.length,2,'settled sources rediscovered after the usual interval');
assert(proxies.children.includes(rightProxy),'timed discovery also reuses unaffected geometry');

// Adding a child to a previously batchable source must not hide that child.
clock+=100;
const independent=new THREE.Mesh(panel,canvas);
independent.onBeforeRender=()=>{}; // Independently drawn, never eligible for a proxy.
left.children[0].add(independent);
const childUndo=step();
assert(left.children[0].visible && independent.visible,'source with an independently drawn child leaves the batch immediately');
assert(left.children.slice(1).every(m=>!m.visible),'other leaf sources remain batched');
childUndo();
// Discovery cadence: a full owner/group collect is a fixed cost, so at low frame rates it must not land on most frames.
{
  const run = (dtMs, frames) => {
    const before = Batches.snapshot().fullCollects;
    for (let i = 0; i < frames; i++) { scene.updateMatrixWorld(); Batches.suspendForRender(scene, { isZone: true })?.(); clock += dtMs; }
    return Batches.snapshot().fullCollects - before;
  };
  clock += 2000; run(16, 3); // Settle, then measure from a fresh collect.
  const slow = run(200, 25); // ~5 fps for 5 s.
  assert(slow <= 6, `at 5 fps full collects wait for frames or the 1 s ceiling (${slow} in 25 frames; time-only cadence did ~12)`);
  assert(slow >= 4, `the 1 s ceiling still rediscovers props at low frame rates (${slow})`);
  const fast = run(16, 60); // ~60 fps for ~1 s: the 300 ms cadence is unchanged.
  assert(fast >= 2 && fast <= 4, `ordinary frame rates keep the 300 ms discovery cadence (${fast} in 60 frames)`);
}
// C.1: bound construction across independent groups, never hide pending sources.
{
  Batches.setStagedEnabled(true);
  const s=new THREE.Scene(), mat=new THREE.MeshLambertMaterial({color:0x667755});
  function addGroup(x) {
    const root=new THREE.Group();root.userData.projectileCoverKind='tent';root.position.x=x;
    for(let i=0;i<3;i++){const m=new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2),mat);m.position.x=i*.3;root.add(m);}
    s.add(root);return root;
  }
  const roots=[0,16,32,48,64,80].map(addGroup);
  const step=()=>{s.updateMatrixWorld(true);const before=Batches.snapshot().rebuilds;const undo=Batches.suspendForRender(s,{isZone:true});assert(Batches.snapshot().rebuilds-before<=1,'at most one build per world render');return undo;};
  const h=()=>s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  assert.strictEqual(step(),null);
  clock+=1000;
  let undo=step();assert(undo);assert.strictEqual(h().children.length,1);
  assert.strictEqual(roots.filter(r=>r.children.every(m=>!m.visible)).length,1,'only published group hidden');
  assert.strictEqual(Batches.snapshot().stagedPending,5);
  const first=h().children[0],firstGeometry=first.geometry;
  undo();assert(roots.every(r=>r.children.every(m=>m.visible))&&!h().visible,'restore is complete');
  // Mutate a pending group before its turn: the queued old group must not publish stale vertices.
  const pendingRoot=roots.find(r=>r.children.every(m=>m.visible)&&Math.abs(r.position.x-first.geometry.boundingSphere.center.x)>4);
  pendingRoot.children[0].position.y+=1;
  s.remove(roots.find(r=>r!==pendingRoot&&Math.abs(r.position.x-first.geometry.boundingSphere.center.x)>4));
  for(let i=0;i<6;i++){clock+=16;undo=step();assert(pendingRoot.children[0].visible,'moving queued source remains visible');undo?.();}
  assert(h().children.includes(first)&&first.geometry===firstGeometry,'unrelated valid proxy retained');
  assert.strictEqual(Batches.snapshot().stagedPending,0,'queue drains without starvation');
  // Expanding a valid existing group must keep its old geometry until replacement.
  const oldRoot=roots.find(r=>r.parent===s&&Math.abs(r.position.x-first.geometry.boundingSphere.center.x)<4);
  const extra=new THREE.Mesh(new THREE.BoxGeometry(.2,.2,.2),mat);extra.position.x=.9;oldRoot.add(extra);
  clock+=1100;undo=step();undo?.(); // Discover new member; its stillness starts now.
  clock+=1100;undo=step();
  assert(!oldRoot.children.slice(0,3).some(m=>m.visible),'published old sources still draw exactly once during expansion');
  if(extra.visible) assert(h().children.includes(first),'valid old batch survives pending expansion');
  undo?.();
  // Dirty several groups together; all invalid originals draw immediately, not stale copies.
  const live=roots.filter(r=>r.parent===s);
  live.forEach(r=>r.children[1].position.y+=2);
  clock+=16;undo=step();
  assert(live.every(r=>r.children[1].visible),'every dirty source is immediately visible');
  undo?.();
  assert(live.every(r=>r.children.every(m=>m.visible))&&!h().visible,'dirty repair restores original visibility');
  // Turning off batching invalidates waiting work; switching back on discovers anew.
  Batches.setEnabled(false);assert.strictEqual(step(),null);
  Batches.setEnabled(true);clock+=16;undo=step();undo?.();
  assert(Batches.snapshot().stagedBuildsPerFramePeak===1,'mobile diagnostics expose bounded publication');
  Batches.setStagedEnabled(false);
  clock+=1100;s.updateMatrixWorld(true);undo=Batches.suspendForRender(s,{isZone:true});undo?.();
  assert.strictEqual(Batches.snapshot().stagedEnabled,false,'legacy A/B rollback');
  Batches.setStagedEnabled(true);
}
// A large scene's discovery cannot consume an entire frame or publish partial membership.
{
  const s=new THREE.Scene(),other=new THREE.Scene();
  const root=new THREE.Group();root.userData.projectileCoverKind='tent';
  const mat=new THREE.MeshLambertMaterial();for(let i=0;i<2;i++){const m=new THREE.Mesh(new THREE.PlaneGeometry(1,1),mat);m.position.x=i;root.add(m);}
  s.add(root);
  for(let i=0;i<5000;i++)s.add(new THREE.Object3D());
  const step=()=>{s.updateMatrixWorld(true);return Batches.suspendForRender(s,{isZone:true});};
  const before=Batches.snapshot();
  assert.strictEqual(step(),null,'large discovery yields with originals visible');
  assert(root.children.every(m=>m.visible));
  assert.strictEqual(Batches.snapshot().discoverySlices,before.discoverySlices+1);
  Batches.suspendForRender(other,{isZone:true})?.();
  assert.strictEqual(Batches.snapshot().discoveryCancelled,before.discoveryCancelled+1,'scene switch cancels provisional traversal');
  for(let i=0;i<25;i++){clock+=1100;step()?.();}
  const h=s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  assert(h.children.length===1&&root.children.every(m=>m.visible),'eventual complete discovery creates one proxy and restores sources');
  Batches.releaseScene(s);Batches.releaseScene(other);
}
// Audit: stale owner roots can become nested between timed rescans.
{
  const s=new THREE.Scene(), material=new THREE.MeshLambertMaterial();
  function root(x) {
    const g=new THREE.Group();g.userData.projectileCoverKind='tent';g.position.x=x;
    for(let i=0;i<2;i++){const m=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material);m.position.x=i;g.add(m);}
    s.add(g);return g;
  }
  const a=root(0),b=root(16);
  const step=()=>{s.updateMatrixWorld(true);return Batches.suspendForRender(s,{isZone:true});};
  step()?.();clock+=1000;step()?.();clock+=16;step()?.();
  const holder=s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  assert.strictEqual(holder.children.length,2);
  a.add(b); // Same world matrix, cached roots are now ancestors/descendants.
  for(let i=0;i<8;i++){clock+=50;step()?.();}
  assert.strictEqual(holder.children.length,2);
  assert(holder.children.every(o=>o.geometry.index.count===12),'nested cached owner roots cannot duplicate source triangles');
  const lost=holder.children.find(o=>o.geometry.boundingSphere.center.x<8);
  const sources=a.children.filter(o=>o.isMesh);
  holder.remove(lost);
  // Simulate a publication listener silently removing the attempted replacement.
  const originalAdd=holder.add;
  holder.add=function(...objects){const result=originalAdd.apply(this,objects);for(const o of objects)this.remove(o);return result;};
  const errors=Batches.snapshot().stagedErrors;
  clock+=16;let undo=step();
  assert(sources.every(m=>m.visible),'detached proxy and failed publication must leave original meshes visible');
  assert(!holder.children.includes(lost),'removed proxy is not republished');
  assert.strictEqual(Batches.snapshot().stagedErrors,errors+1,'failed attachment is reported');
  undo?.();
  holder.add=originalAdd;
  clock+=1100;undo=step();
  assert(sources.every(m=>!m.visible)&&holder.children.some(o=>o.geometry.boundingSphere.center.x<8),'normal discovery recovers from failed publication');
  undo?.();
  assert(sources.every(m=>m.visible)&&!holder.visible,'visibility restored after recovery');
}
// C.2: a large *single* group spans renders, with exact buffers and bounds.
{
  function fixture(segments=110) {
    const s=new THREE.Scene(), owner=new THREE.Group();
    owner.userData.projectileCoverKind='tent';s.add(owner);
    const material=new THREE.MeshLambertMaterial({color:0x667755,vertexColors:true});
    const g=new THREE.PlaneGeometry(3,3,segments,segments);
    g.setAttribute('color',new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*3).fill(.25),3));
    const a=new THREE.Mesh(g,material), b=new THREE.Mesh(g.clone(),material);
    a.position.set(2,.5,2);b.position.set(4,.25,3);b.scale.set(-1,.7,1.2);b.rotation.y=.4;
    owner.add(a,b);return {s,owner,a,b};
  }
  const step=x=>{x.s.updateMatrixWorld(true);return Batches.suspendForRender(x.s,{isZone:true});};
  const holder=x=>x.s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  const sourceVisible=x=>x.a.visible&&x.b.visible;
  const init=x=>{step(x)?.();clock+=1000;return step(x);};
  const sliced=fixture();const before=Batches.snapshot();
  assert.strictEqual(init(sliced),null,'large single group cannot publish in first slice');
  assert(sourceVisible(sliced)&&holder(sliced).children.length===0,'incomplete CPU buffers are not visible Three meshes');
  assert(Batches.snapshot().slicedBytes>0,'partial buffer memory is reported');
  let frames=1,undo;
  while(frames<100&&!holder(sliced).children.length){clock+=16;undo=step(sliced);frames++;if(!holder(sliced).children.length)assert(sourceVisible(sliced),'originals draw through every incomplete slice');undo?.();}
  assert(frames>2&&frames<100,'large merge progresses to completion without starvation');
  assert.strictEqual(holder(sliced).children.length,1);
  assert(holder(sliced).children[0].userData.geometryAutoLODExclude===true,'merged proxy excluded from independent AutoLOD');
  const merged=holder(sliced).children[0].geometry;
  assert(Batches.hasPreparedBounds(merged),'completed full bounds are certified');
  assert(Batches.snapshot().slicedSteps-before.slicedSteps===frames);
  assert(Batches.snapshot().slicedOpsPeak<=Batches.snapshot().mergeSliceOps);
  assert.strictEqual(Batches.snapshot().slicedBytes,0,'completed job releases temporary-memory accounting');
  assert(sourceVisible(sliced)&&!holder(sliced).visible,'restore preserved gameplay visibility');
  Batches.setSlicedEnabled(false);
  const sync=fixture();undo=init(sync);assert(undo&&holder(sync).children.length===1,'C.1 rollback publishes same large group synchronously');undo();
  const expected=holder(sync).children[0].geometry;
  for(const name of ['position','normal','uv','color'])assert.strictEqual(JSON.stringify(Array.from(merged.attributes[name].array)),JSON.stringify(Array.from(expected.attributes[name].array)),name+' exactly equals synchronous merge');
  assert.strictEqual(JSON.stringify(Array.from(merged.index.array)),JSON.stringify(Array.from(expected.index.array)),'index and mirrored winding match');
  assert.strictEqual(JSON.stringify(merged.boundingBox),JSON.stringify(expected.boundingBox),'box matches');
  assert.strictEqual(JSON.stringify(merged.boundingSphere),JSON.stringify(expected.boundingSphere),'sphere matches');
  const box=merged.boundingBox.clone(),sphere=merged.boundingSphere.clone();
  merged.computeBoundingBox();merged.computeBoundingSphere();
  assert(box.equals(merged.boundingBox)&&sphere.equals(merged.boundingSphere),'incremental bounds equal native Three bounds');
  merged.attributes.position.needsUpdate=true;
  assert(!Batches.hasPreparedBounds(merged),'position version invalidates prepared bounds');
  Batches.setSlicedEnabled(true);
  // Change already-copied geometry while the job is partway through another block.
  const changed=fixture();assert.strictEqual(init(changed),null);
  const cancels=Batches.snapshot().slicedCancelled;
  changed.a.geometry.attributes.position.setX(0,42);changed.a.geometry.attributes.position.needsUpdate=true;
  for(let i=0;i<20&&Batches.snapshot().slicedCancelled===cancels;i++){clock+=16;step(changed)?.();}
  assert(Batches.snapshot().slicedCancelled>cancels&&holder(changed).children.length===0&&sourceVisible(changed),'mutated partial geometry never publishes');
  // Leaving a scene and toggling release the only active CPU job immediately.
  const left=fixture();assert.strictEqual(init(left),null);assert(Batches.snapshot().slicedBytes>0);
  const other=new THREE.Scene();Batches.suspendForRender(other,{isZone:false});
  assert.strictEqual(Batches.snapshot().slicedBytes,0,'scene exit cancels incomplete buffers');
  clock+=1000;step(left)?.();assert(Batches.snapshot().slicedBytes>0,'return starts a fresh merge');
  Batches.setSlicedEnabled(false);assert.strictEqual(Batches.snapshot().slicedBytes,0,'rollback releases incomplete buffers');
  assert(sourceVisible(left)&&!holder(left).children.length);
  Batches.setSlicedEnabled(true);
  const detached=fixture();assert.strictEqual(init(detached),null);detached.owner.remove(detached.b);
  for(let i=0;i<20&&Batches.snapshot().slicedBytes>0;i++){clock+=16;step(detached)?.();}
  assert(detached.a.visible&&holder(detached).children.length===0,'removed member invalidates incomplete merge');
  const replaced=fixture();assert.strictEqual(init(replaced),null);
  const attr=replaced.a.geometry.attributes.position;attr.array=attr.array.slice();attr.array[0]+=1; // No version change: identity alone invalidates the partial snapshot.
  const beforeArrayCancel=Batches.snapshot().slicedCancelled;
  for(let i=0;i<20&&Batches.snapshot().slicedCancelled===beforeArrayCancel;i++){clock+=16;step(replaced)?.();}
  assert(Batches.snapshot().slicedCancelled>beforeArrayCancel&&holder(replaced).children.length===0&&sourceVisible(replaced),'changed backing array cancels partial merge');
  // Time deadline independent of work count, with a deterministic clock tick per probe.
  const timed=fixture(60);let reads=0;win.performance.now=()=>clock+reads++*.26;
  const begin=Batches.snapshot().slicedOps;step(timed)?.();clock+=1100;reads=0;assert.strictEqual(step(timed),null);
  assert(Batches.snapshot().slicedOps-begin<Batches.snapshot().mergeSliceOps,'time deadline stops before the deterministic cap');
  win.performance.now=()=>clock;Batches.setSlicedEnabled(false);Batches.setSlicedEnabled(true);
  // A published source backing-array edit must also invalidate the old proxy.
  const live=fixture(4);undo=init(live);assert(undo&&holder(live).children.length===1);undo();
  const liveAttr=live.a.geometry.attributes.position;liveAttr.array=liveAttr.array.slice();liveAttr.array[0]+=1;
  clock+=16;undo=step(live);
  assert(live.a.visible&&holder(live).children.length===0,'published stale proxy retires immediately on backing-array change');undo?.();
  // Synthetic count-only oversize fixture: no oversized allocation or draw is needed.
  const oversized=fixture(4);const sourceAttr=oversized.a.geometry.attributes.position;
  oversized.a.geometry.computeBoundingSphere();oversized.b.geometry.computeBoundingSphere();
  const realCount=sourceAttr.count;sourceAttr.count=2000000;
  const refusals=Batches.snapshot().slicedOversize,jobs=Batches.snapshot().slicedJobs;
  assert.strictEqual(init(oversized),null);
  assert.strictEqual(Batches.snapshot().slicedOversize,refusals+1);
  assert.strictEqual(Batches.snapshot().slicedJobs,jobs,'oversize rejected before starting a job');
  const skipped=Batches.snapshot().slicedOversizeSkips;
  for(let i=0;i<3;i++){clock+=1100;step(oversized)?.();}
  assert.strictEqual(Batches.snapshot().slicedOversize,refusals+1,'unchanged oversized group not retried');
  assert(Batches.snapshot().slicedOversizeSkips>skipped);
  assert.strictEqual(Batches.snapshot().slicedBytes,0);
  sourceAttr.count=realCount;clock+=1100;step(oversized)?.();clock+=1100;undo=step(oversized);
  assert(undo&&holder(oversized).children.length===1,'shrinking group can batch after settling');undo();
}
// C.4: valid expansion retains the proxy's native render-object cache identity.
{
  const s=new THREE.Scene(),owner=new THREE.Group();owner.userData.projectileCoverKind='tent';s.add(owner);
  const material=new THREE.MeshLambertMaterial();
  const add=()=>{const mesh=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material);mesh.position.x=owner.children.length*.6;owner.add(mesh);return mesh;};
  const a=add(),b=add();
  const step=()=>{s.updateMatrixWorld(true);return Batches.suspendForRender(s,{isZone:true});};
  const h=()=>s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  step()?.();clock+=1100;step()?.();
  const proxy=h().children[0],oldGeometry=proxy.geometry;
  let renderReleases=0,geometryReleases=0,materialReleases=0;
  proxy.addEventListener('dispose',()=>renderReleases++);
  oldGeometry.addEventListener('dispose',()=>geometryReleases++);
  material.addEventListener('dispose',()=>materialReleases++);
  const extra=add();clock+=1100;step()?.();clock+=1100;let undo=step();
  assert(undo&&[a,b,extra].every(m=>!m.visible),'expanded members draw once');undo();
  assert.strictEqual(h().children[0],proxy,'compatible expansion keeps object identity');
  assert(proxy.geometry!==oldGeometry&&geometryReleases===1&&renderReleases===0,'only old geometry retired');
  assert.strictEqual(proxy.geometry.index.count,18);
  Batches.setReuseProxyEnabled(false);
  add();clock+=1100;step()?.();clock+=1100;step()?.();
  assert(h().children[0]!==proxy&&renderReleases===1,'rollback replaces proxy and retires native render records');
  Batches.setReuseProxyEnabled(true);
  const last=h().children[0];last.addEventListener('dispose',()=>renderReleases++);
  assert(Batches.releaseScene(s));assert.strictEqual(renderReleases,2,'zone eviction releases native render objects');
  assert.strictEqual(materialReleases,0,'source material is never disposed');
  assert(!h()&&owner.children.every(m=>m.visible),'holder detached and originals remain visible');
  assert.strictEqual(Batches.releaseScene(s),false,'eviction idempotent');
  const game=fs.readFileSync('docs/game.js','utf8');
  const eviction=game.slice(game.indexOf('function _disposeZoneScene('),game.indexOf('// ── Inactive wilderness zone cache'));
  assert(eviction.indexOf('ZonePropRenderBatches?.releaseScene?.(zi.scene)')>=0&&eviction.indexOf('ZonePropRenderBatches?.releaseScene?.(zi.scene)')<eviction.indexOf('zi.scene.traverse'),'actual zone teardown releases proxies before geometry traversal');
}
// C.4 audit: custom bake-safe and wireframe programs still batch, but never retain proxy identity across expansion.
{
  for(const material of [bakeSafe,new THREE.MeshLambertMaterial({wireframe:true})]) {
    const s=new THREE.Scene(),owner=new THREE.Group();owner.userData.projectileCoverKind='tent';s.add(owner);
    const add=()=>{const mesh=new THREE.Mesh(new THREE.PlaneGeometry(1,1),material);mesh.position.x=owner.children.length*.6;owner.add(mesh);};
    add();add();const step=()=>{s.updateMatrixWorld(true);Batches.suspendForRender(s,{isZone:true})?.();};
    const h=()=>s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
    step();clock+=1100;step();const proxy=h().children[0];assert(proxy,'eligible custom/wireframe group still batches');
    let releases=0;proxy.addEventListener('dispose',()=>releases++);
    add();clock+=1100;step();clock+=1100;step();assert(h().children[0]!==proxy&&releases===1,'special program expansion replaces and releases native proxy');
    Batches.releaseScene(s);
  }
}
// C.3: exercise the actual renderer adapter with a native-manager contract fake.
(async()=>{
  const realThree=win.THREE; // CI may supply r128; only the adapter's revision gate is simulated here.
  win.THREE={...realThree,REVISION:'187'};
  vm.runInContext(fs.readFileSync('docs/js/renderer-backend.js','utf8'),win);
  win.THREE=realThree;
  const R=win.HobunjiRenderer;
  const uploaded=new Map(), registered=new Set();let uploads=0,destroys=0,fail=false;
  const backendData=new Map();
  const attributes={data:uploaded,has:a=>uploaded.has(a),get:a=>uploaded.get(a),delete(a){if(uploaded.delete(a)){destroys++;backendData.delete(a);}},update(a,type){
    if(uploaded.has(a))return; // First-use native cache contract.
    uploaded.set(a,{});if(fail){backendData.set(a,{});throw Error('injected allocation failure');}
    uploaded.set(a,{version:a.version,type});backendData.set(a,{buffer:{destroy(){destroys++;}}});uploads++;
  }};
  const scopes=[];let asyncError=null,holdScope=null;
  const device={pushErrorScope(filter){scopes.push(filter);},popErrorScope(){assert(scopes.length,'scope stack balanced');const filter=scopes.pop();const error=filter==='validation'?asyncError:null;return holdScope||Promise.resolve(error);}};
  const backend={isWebGPUBackend:true,device,getBufferAttribute:a=>a,has:a=>backendData.has(a),get:a=>backendData.get(a),delete:a=>backendData.delete(a)};
  const geometries={has:g=>registered.has(g),initGeometry(g){assert(!registered.has(g),'native geometry registered once');registered.add(g);g.addEventListener('dispose',()=>{for(const a of Object.values(g.attributes))attributes.delete(a);if(g.index)attributes.delete(g.index);registered.delete(g);});}};
  const renderer={isWebGPURenderer:true,_initialized:true,backend,_attributes:attributes,_geometries:geometries,hobunjiDeviceState:{status:'ok'}};
  win.__hobunjiGameRenderer=renderer;
  function fixture(n=70){
    const s=new THREE.Scene(),owner=new THREE.Group();owner.userData.projectileCoverKind='tent';s.add(owner);
    const material=new THREE.MeshLambertMaterial(),a=new THREE.Mesh(new THREE.PlaneGeometry(2,2,n,n),material),b=new THREE.Mesh(a.geometry.clone(),material);
    a.position.set(2,0,2);b.position.set(4,0,2);owner.add(a,b);return{s,owner,a,b};
  }
  const holder=x=>x.s.children.find(o=>o.userData.hobunjiZonePropBatchHolder);
  const frame=x=>{x.s.updateMatrixWorld(true);const n=uploads;const undo=Batches.suspendForRender(x.s,{isZone:true});assert(uploads-n<=1,'at most one native attribute upload per invocation');return undo;};
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();}; // Advance only promise callbacks, no wall-clock timer.
  const waitGpu=x=>{frame(x)?.();clock+=1100;for(let i=0;i<100&&!Batches.snapshot().gpuUploadPendingBytes;i++){frame(x)?.();clock+=16;}assert(Batches.snapshot().gpuUploadPendingBytes>0,'large merge enters unpublished GPU phase');};
  // The actual native adapter arbitrates across both producers, not per job.
  {
    let frameId=100;win.RuntimeFrameScheduler={frameId:()=>frameId};
    const terrainGeo=new THREE.PlaneGeometry(2,2,100,100),propGeo=terrainGeo.clone();
    const terrain=R.createPropUpload(renderer,terrainGeo,'terrain'),prop=R.createPropUpload(renderer,propGeo);
    assert(terrain&&prop);
    const baseline=uploads;
    assert(terrain.step().bytes>0);assert(prop.step().deferred,'second producer cannot submit in the same browser frame');
    await flush();assert(terrain.step().deferred,'even the same job cannot submit twice in one browser frame');
    frameId++;assert(terrain.step().deferred,'denied prop producer gets next frame');assert(prop.step().bytes>0);
    await flush();frameId++;assert(terrain.step().bytes>0);assert(prop.step().deferred);
    assert.strictEqual(uploads-baseline,3,'three frames, three total native submissions');
    terrainGeo.dispose();propGeo.dispose();await flush();assert.strictEqual(uploaded.size,0);assert.strictEqual(registered.size,0);
    assert(R.claimRenderPreparation('prop'));assert(!R.claimRenderPreparation('terrain'));frameId++;
    assert(!R.claimRenderPreparation('prop'));assert(R.claimRenderPreparation('terrain'));frameId++;
    assert(R.claimRenderPreparation('prop'),'CPU slice rotates to the denied owner');assert(!R.claimRenderPreparation('terrain'));
    frameId+=2;assert(R.claimRenderPreparation('prop'),'obsolete reservation expires after a skipped frame');
    delete win.RuntimeFrameScheduler;
  }
  const a=fixture(), before=uploads;waitGpu(a);assert.strictEqual(uploads,before,'CPU completion frame does not upload');assert.strictEqual(holder(a).children.length,0);
  let undo;for(let i=0;i<4;i++){clock+=16;undo=frame(a);assert(a.a.visible&&a.b.visible&&!holder(a).children.length,'originals draw until final buffer validation');assert.strictEqual(scopes.length,0,'no error scope spans a render');undo?.();await flush();}
  clock+=16;undo=frame(a);assert(undo);undo();
  assert.strictEqual(uploads-before,4,'position, normal, UV and index uploaded separately');
  assert.strictEqual(holder(a).children.length,1);assert.strictEqual(Batches.snapshot().gpuUploadPendingBytes,0);
  const geo=holder(a).children[0].geometry;assert(registered.has(geo));
  for(const attr of Object.values(geo.attributes))assert.strictEqual(uploaded.get(attr).type,1);
  assert.strictEqual(uploaded.get(geo.index).type,2);
  const firstDraw=uploads;for(const attr of Object.values(geo.attributes))attributes.update(attr,1);attributes.update(geo.index,2);assert.strictEqual(uploads,firstDraw,'ordinary first draw uses native cached buffers');
  // A reuse preflight exception must not orphan the already uploaded replacement geometry.
  const proxy=holder(a).children[0],extra=new THREE.Mesh(a.a.geometry.clone(),a.a.material);extra.position.set(6,0,2);a.owner.add(extra);
  Object.defineProperty(proxy.userData,'auditThrow',{enumerable:true,configurable:true,get(){throw Error('injected reuse preflight failure');}});
  waitGpu(a);const errors=Batches.snapshot().stagedErrors;
  for(let i=0;i<4;i++){clock+=16;frame(a)?.();await flush();}clock+=16;frame(a)?.();
  assert.strictEqual(Batches.snapshot().stagedErrors,errors+1,'publication failure observed');
  assert.strictEqual(holder(a).children[0],proxy,'old valid proxy remains authoritative');assert.strictEqual(proxy.geometry,geo);assert.strictEqual(uploaded.size,4,'only old published buffers remain');assert.strictEqual(registered.size,1);assert(extra.visible,'new source still draws');
  delete proxy.userData.auditThrow;Batches.releaseScene(a.s);assert.strictEqual(uploaded.size,0,'published geometry disposal releases its native buffers');
  // Cancel after one attribute, no visible proxy or leaked native registration.
  const b=fixture();waitGpu(b);clock+=16;frame(b)?.();assert.strictEqual(uploaded.size,1);
  const d=destroys;Batches.setGpuUploadEnabled(false);assert.strictEqual(uploaded.size,0);assert.strictEqual(registered.size,0);assert.strictEqual(destroys,d+1);assert(b.a.visible&&b.b.visible);
  Batches.setGpuUploadEnabled(true);
  const c=fixture();waitGpu(c);clock+=16;frame(c)?.();renderer.hobunjiDeviceState.status='recovering';clock+=16;frame(c)?.();
  assert.strictEqual(uploaded.size,0,'device loss disposes partial upload');assert(c.a.visible&&c.b.visible&&!holder(c).children.length);
  renderer.hobunjiDeviceState.status='ok';
  const e=fixture();waitGpu(e);clock+=16;frame(e)?.();await flush();fail=true;clock+=16;frame(e)?.();fail=false;
  assert.strictEqual(uploaded.size,0,'allocation failure cleans incomplete manager entry and earlier buffers');assert.strictEqual(backendData.size,0);assert.strictEqual(registered.size,0);assert(e.a.visible&&e.b.visible);
  const failedJobs=Batches.snapshot().gpuUploadJobs;
  clock+=1100;for(let i=0;i<20;i++){frame(e)?.();clock+=16;}
  assert(!holder(e).children.length&&e.a.visible&&e.b.visible,'failed group stays original rather than repeating failed allocation on first draw');
  assert.strictEqual(Batches.snapshot().gpuUploadJobs,failedJobs,'failed allocation not repeatedly retried');
  // Different group in the same scene remains eligible.
  const otherRoot=new THREE.Group();otherRoot.userData.projectileCoverKind='tent';otherRoot.position.x=16;
  const smallMaterial=new THREE.MeshLambertMaterial();for(let i=0;i<2;i++)otherRoot.add(new THREE.Mesh(new THREE.PlaneGeometry(1,1),smallMaterial));e.s.add(otherRoot);
  clock+=1100;frame(e)?.();clock+=1100;frame(e)?.();assert.strictEqual(holder(e).children.length,1,'failure does not disable unrelated groups');
  Batches.setGpuUploadEnabled(false);clock+=1100;for(let i=0;i<100&&holder(e).children.length<2;i++){frame(e)?.();clock+=16;}
  assert.strictEqual(holder(e).children.length,2,'explicit rollback retains ordinary first-draw option');Batches.setGpuUploadEnabled(true);
  // Unresolved scope must not upload again or publish; async validation failure cancels.
  const rejected=fixture();waitGpu(rejected);let resolveScope;holdScope=new Promise(resolve=>{resolveScope=resolve;});clock+=16;frame(rejected)?.();const count=uploads;
  clock+=16;frame(rejected)?.();assert.strictEqual(uploads,count,'pending scope does not repeat upload');assert.strictEqual(holder(rejected).children.length,0);
  resolveScope({message:'injected asynchronous validation failure'});holdScope=null;await flush();clock+=16;frame(rejected)?.();
  assert.strictEqual(uploaded.size,0,'async failure releases native buffers');assert.strictEqual(registered.size,0);assert(rejected.a.visible&&rejected.b.visible);
  // Unresolved error reports cannot indefinitely occupy the active build slot.
  const stalled=fixture();waitGpu(stalled);let resolveStall;holdScope=new Promise(resolve=>{resolveStall=resolve;});clock+=16;frame(stalled)?.();
  const timeouts=Batches.snapshot().gpuUploadTimeouts;clock+=5100;frame(stalled)?.();assert.strictEqual(Batches.snapshot().gpuUploadTimeouts,timeouts+1);assert.strictEqual(uploaded.size,0);assert(stalled.a.visible&&stalled.b.visible);
  resolveStall(null);holdScope=null;await flush();assert(!holder(stalled).children.length,'late resolution cannot publish cancelled job');
  const evicted=fixture();waitGpu(evicted);clock+=16;frame(evicted)?.();assert.strictEqual(uploaded.size,1);
  assert(Batches.releaseScene(evicted.s));assert.strictEqual(uploaded.size,0);assert.strictEqual(registered.size,0);assert(!holder(evicted),'eviction cancels unpublished GPU job');await flush();
  // Replacement renderer identity, even with the same old managers still alive.
  const replaced=fixture();waitGpu(replaced);clock+=16;frame(replaced)?.();await flush();win.__hobunjiGameRenderer={...renderer};clock+=16;frame(replaced)?.();
  assert.strictEqual(uploaded.size,0,'renderer replacement cancels old-device job');win.__hobunjiGameRenderer=renderer;
  // Unsupported actual backend and small geometry keep first-draw path.
  const tiny=fixture(2);assert.strictEqual(R.createPropUpload(renderer,tiny.a.geometry),null);
  assert.strictEqual(R.createPropUpload({...renderer,backend:{gl:{}}},new THREE.PlaneGeometry(2,2,150,150)),null);
  delete win.__hobunjiGameRenderer;delete win.HobunjiRenderer;
  console.log(`ok zone prop render batches (${JSON.stringify(Batches.snapshot())})`);
})().catch(error=>{console.error(error);process.exitCode=1;});
