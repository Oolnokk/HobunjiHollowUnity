#!/usr/bin/env node
'use strict';

// Native GPU frozen-pose parity using both shipped Three engines (no optional dependencies).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/combat/combat-blink-dodge.js', 'utf8');

function testVendor(THREE, nodeMaterials) {
const skin = (mesh,index,vertex) => (mesh.applyBoneTransform || mesh.boneTransform).call(mesh,index,vertex);
function gridPortrait(segX, segY, withUserData = true) {
  const positions = [], uvs = [], skinIndex = [], skinWeight = [];
  const W = 2, H = 3;
  const vertex = (px, py) => { // px/py in 0..1 plane space, like appendVertex.
    positions.push(-W / 2 + px * W, H / 2 - py * H, 0); uvs.push(px, 1 - py);
    skinIndex.push(0, 1, 0, 0); const t = 1 - py; skinWeight.push(1 - t, t, 0, 0); // Bottom follows bone 0, top follows bone 1.
  };
  const cell = (c, r, back) => {
    const x0 = c / segX, x1 = (c + 1) / segX, y0 = r / segY, y1 = (r + 1) / segY;
    const front = [[x0, y1], [x1, y1], [x0, y0], [x1, y1], [x1, y0], [x0, y0]];
    for (const [x, y] of back ? [...front].reverse() : front) vertex(x, y);
  };
  for (let r = 0; r < segY; r += 1) for (let c = 0; c < segX; c += 1) cell(c, r, false);
  const frontCount = positions.length / 3;
  for (let r = 0; r < segY; r += 1) for (let c = 0; c < segX; c += 1) cell(c, r, true);
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geometry.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(skinIndex, 4));
  geometry.setAttribute('skinWeight', new THREE.Float32BufferAttribute(skinWeight, 4));
  geometry.addGroup(0, frontCount, 0); geometry.addGroup(frontCount, frontCount, 1);
  if (withUserData) geometry.userData = { segmentsX: segX, segmentsY: segY };
  const root = new THREE.Bone(), top = new THREE.Bone();
  top.position.y = 1; root.add(top);
  const skeleton = new THREE.Skeleton([root, top]);
  const Material = nodeMaterials ? THREE.MeshBasicNodeMaterial : THREE.MeshBasicMaterial;
  const mesh = new THREE.SkinnedMesh(geometry, [new Material(), new Material()]);
  mesh.add(root); mesh.bind(skeleton);
  mesh.name = 'portrait_grid';
  for (const material of mesh.material) {
    material.name = 'npc_avatar_skinned_front_grid';
    material.map = new THREE.Texture({width:16,height:16,face:"original"});
    material.skinning = true;
  }
  mesh.updateMatrixWorld(true);
  top.rotation.z = 0.4; top.position.x = 0.3; // Pose the upper bone so positions differ from bind.
  mesh.updateMatrixWorld(true);
  return mesh;
}

function runner(mesh) {
  const scene = new THREE.Scene(); const root = new THREE.Group(); scene.add(root); root.add(mesh);
  root.position.set(4,1,-2);root.rotation.y=.28;root.scale.setScalar(1.15);scene.updateMatrixWorld(true);
  const player = { x: 0, y: 0, lunging: false, dodging: false, stamina: 200 };
  const combat = { abilities: { register() {} }, deps: { player, playerMesh: root, TILE: 64, hostileObjects: [], getCurrentArea: () => null }, update() {}, setMovementSpeedMul() {} };
  const windowStub = { Combat: combat, THREE, BanditCombat: { setCombatExpression() {} }, WorldPortraitLife: { setPlayerCombatExpression() {}, isPlayerCombatExpressionApplied: () => true }, HobunjiSpritePngSurface: { alphaTest: () => 0.001 } };
  let now = 1000;
  vm.runInNewContext(source, { window: windowStub, document: { createElement: () => ({ width: 0, height: 0, getContext: () => ({ clearRect() {}, drawImage() {} }) }) }, performance: { now: () => now }, console }, { filename: 'combat-blink-dodge.js' });
  assert.equal(windowStub.HobunjiDodgeFeedback.getDebug().blink.afterimages.enabled, false, 'runtime defaults off');
  windowStub.HobunjiDodgeFeedback.setAfterimagesEnabled(true); // Geometric correctness is tested with the optional legacy effect explicitly enabled.
  player.lunging = true; combat.update(0.016);
  const step = () => { player.x += 64; now += 60; scene.updateMatrixWorld(true); combat.update(0.06); };
  const ghosts = () => scene.children.filter(child => child.name === 'combat_portrait_afterimage');
  return { step, ghosts, debug: () => windowStub.HobunjiDodgeFeedback.getDebug().blink.afterimages };
}

const segX = 28, segY = 36, mesh = gridPortrait(segX, segY);
const run = runner(mesh);
run.step();
const ghost = run.ghosts()[0];
assert.ok(ghost, 'a lunge produced a ghost');
const g = ghost.geometry, pos = g.getAttribute('position'), uv = g.getAttribute('uv');
const sourceTris = mesh.geometry.getAttribute('position').count / 3;
assert.equal(sourceTris, 4032, 'the fixture matches the real 28x36 two-sided grid');
assert.equal(pos.count / 3, sourceTris / 4, 'the ghost has a quarter of the triangles');
assert.equal(g.groups.length, 2, 'front and back material groups are kept');
assert.deepEqual(Array.from(g.groups, group => [group.start, group.count, group.materialIndex]), [[0, pos.count / 2, 0], [pos.count / 2, pos.count / 2, 1]]);
assert.ok(ghost.isSkinnedMesh && g.getAttribute('skinIndex') && g.getAttribute('skinWeight'), 'native skinning retains immutable bind pose and weights');
assert.notEqual(ghost.skeleton,mesh.skeleton);
assert(ghost.skeleton.bones.every(b=>!mesh.skeleton.bones.includes(b)));
assert.equal(ghost.bindMode,'detached');
assert.notEqual(ghost.material[0].map.image,mesh.material[0].map.image,'ghost pixel source is independent');
assert.equal(mesh.material[0].map.image.face,'original','cloning a texture must not overwrite the source image via shared Source');
assert.equal(run.debug().gpuPoseSamples,1);
assert.equal(run.debug().gpuBoneMatrices,2);
assert.equal(run.debug().cpuSkinVerticesAvoided,pos.count);

// Every ghost vertex must equal the stock-skinned source vertex whose UV it carries (corner vertices of a block).
mesh.skeleton.update();
const sourceUv = mesh.geometry.getAttribute('uv'), sourcePos = mesh.geometry.getAttribute('position');
const v = new THREE.Vector3();
const expectedByUv = new Map(); // "face|u|v" -> posed position of that corner (each plane position is a unique grid corner).
const half = sourcePos.count / 2;
for (let i = 0; i < sourcePos.count; i += 1) {
  v.fromBufferAttribute(sourcePos, i); skin(mesh,i,v);
  expectedByUv.set(`${i < half ? 0 : 1}|${sourceUv.getX(i).toFixed(5)}|${sourceUv.getY(i).toFixed(5)}`, [v.x, v.y, v.z]);
}
let worst = 0;
for (let i = 0; i < pos.count; i += 1) {
  const key = `${i < pos.count / 2 ? 0 : 1}|${uv.getX(i).toFixed(5)}|${uv.getY(i).toFixed(5)}`;
  const want = expectedByUv.get(key);
  assert.ok(want, `ghost vertex ${i} maps to a source corner (${key})`);
  v.fromBufferAttribute(pos,i);skin(ghost,i,v);
  worst = Math.max(worst, Math.abs(v.x - want[0]), Math.abs(v.y - want[1]), Math.abs(v.z - want[2]));
}
assert.ok(worst < 1e-5, `ghost corners are the posed source vertices (worst error ${worst})`);
// The ghost covers the same rectangle as the source: min/max of its positions match.
const bounds = (attribute, count) => { let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity; for (let i = 0; i < count; i += 1) { v.fromBufferAttribute(attribute,i);skin(ghost,i,v); minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x); minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y); } return [minX, maxX, minY, maxY]; };
const gb = bounds(pos, pos.count);
const sb = [...expectedByUv.values()].reduce((b, p) => [Math.min(b[0], p[0]), Math.max(b[1], p[0]), Math.min(b[2], p[1]), Math.max(b[3], p[1])], [Infinity, -Infinity, Infinity, -Infinity]);
for (let i = 0; i < 4; i += 1) assert.ok(Math.abs(gb[i] - sb[i]) < 1e-5, 'the ghost spans the same posed silhouette extent');

// Changing the live rig does not move the already frozen ghost, even when
// the source is translated and its bones animate under a nonidentity parent.
const frozenBefore = new THREE.Vector3().fromBufferAttribute(pos,0);skin(ghost,0,frozenBefore);
const vertexVersion = pos.version;
mesh.skeleton.bones[1].rotation.z=-.6;mesh.skeleton.bones[1].position.x=-.5;
mesh.updateMatrixWorld(true);mesh.skeleton.update();
let still=new THREE.Vector3().fromBufferAttribute(pos,0);skin(ghost,0,still);
assert(still.distanceTo(frozenBefore)<1e-6,'live bone pose cannot mutate a frozen palette');
assert.equal(pos.version,vertexVersion);
// Pool reuse keeps the decimated topology and refreshes its pose.
const createdBefore = run.debug().entriesCreated;
for (let i = 0; i < 6; i += 1) run.step();
assert.equal(run.ghosts().length, 3, 'one actor keeps at most three live ghosts');
assert.ok(run.debug().entriesReused > 0, 'evicted ghosts are reused from the pool');
assert.equal(run.debug().entriesCreated, createdBefore + 2, 'only the first three ghosts were allocated');
assert(run.debug().frozenGeometryReuses>0,'steady-state ghost snapshots reuse bind-pose geometry without vertex uploads');
assert(run.debug().textureCopiesAvoided>0,'unchanged versioned texture copies are skipped during pool reuse');
const latest=run.ghosts().at(-1);const p0=new THREE.Vector3().fromBufferAttribute(latest.geometry.getAttribute('position'),0);skin(latest,0,p0);assert(p0.distanceTo(frozenBefore)>.01,'new ghost has the changed pose');
for (const ghostMesh of run.ghosts()) assert.equal(ghostMesh.geometry.getAttribute('position').count / 3, 1008, 'reused ghosts stay decimated');

// Changing UV transforms does not increment Texture.version, and must affect only new ghosts.
const liveMap = mesh.material[0].map, oldMap = latest.material[0].map;
const oldOffset = oldMap.offset.clone(), liveVersion = liveMap.version;
liveMap.offset.set(.17,.31);liveMap.repeat.set(.7,.86);liveMap.center.set(.25,.6);liveMap.rotation=.22;
liveMap.matrixAutoUpdate=false;liveMap.updateMatrix();
assert.equal(liveMap.version,liveVersion);
run.step();
const updatedMap=run.ghosts().at(-1).material[0].map;
assert(oldMap.offset.equals(oldOffset),'an active ghost keeps its old UV transform');
assert(updatedMap.offset.equals(liveMap.offset) && updatedMap.repeat.equals(liveMap.repeat) && updatedMap.center.equals(liveMap.center));
assert.equal(updatedMap.rotation,liveMap.rotation);assert.equal(updatedMap.matrixAutoUpdate,false);assert(updatedMap.matrix.equals(liveMap.matrix));
assert.equal(liveMap.image.face,'original','UV refresh never replaces the live pixel source');


// A segment count that does not divide by 2 still tiles (edge blocks are narrower) and keeps every cell covered.
const odd = runner(gridPortrait(5, 7)); odd.step();
assert.equal(odd.ghosts()[0].geometry.getAttribute('position').count / 6, 2 * 3 * 4, 'odd 5x7 grid merges into 3x4 blocks per face');

// Not the grid (no segment metadata) -> full clone, old behaviour.
const plain = runner(gridPortrait(4, 4, false)); plain.step();
assert.equal(plain.ghosts()[0].geometry.getAttribute('position').count, 4 * 4 * 6 * 2, 'a geometry without grid metadata keeps the full-density clone');
// A custom interleaved stream is valid in Three but is not supported by the retained GPU copier.
const custom = gridPortrait(4,4);
const originalUV = custom.geometry.getAttribute('uv');
const interleaved = new THREE.InterleavedBuffer(new Float32Array(originalUV.array),2);
custom.geometry.setAttribute('uv',new THREE.InterleavedBufferAttribute(interleaved,2,0));
const fallback=runner(custom);fallback.step();
assert(!fallback.ghosts()[0].isSkinnedMesh,'unsupported custom rig uses the CPU path');
for(let i=0;i<7;i++)fallback.step();
assert.equal(fallback.debug().entriesCreated,3,'fallback entries are actually pooled, not recreated every lunge');
assert(fallback.debug().entriesReused>0);
// In-place authoring can rebuild the grid without replacing the Geometry object.
const edited=gridPortrait(4,4), editable=runner(edited);for(let i=0;i<4;i++)editable.step();
const originalGeometry=edited.geometry, bigger=gridPortrait(6,6).geometry;
for(const [name,attribute] of Object.entries(bigger.attributes))originalGeometry.setAttribute(name,attribute);
originalGeometry.userData={...bigger.userData};originalGeometry.clearGroups();
for(const group of bigger.groups)originalGeometry.addGroup(group.start,group.count,1-group.materialIndex);
editable.step();
const rebuilt=editable.ghosts().at(-1).geometry;
assert.equal(rebuilt.getAttribute('position').count,3*3*6*2,'new topology invalidates the old decimation map even with the same source geometry');
assert.deepEqual(Array.from(rebuilt.groups,group=>group.materialIndex),[1,0],'new material groups use the updated face assignment');

console.log('OK: '+(nodeMaterials?'WebGPU vendor':'WebGL vendor')+' native GPU ghost palette parity, texture independence, pooling and cap');
}
for(const nodeMaterials of [false,true]){
  const ctx={console,navigator:{},self:{}};ctx.window=ctx;vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('docs/vendor/three/three.'+(nodeMaterials?'webgpu.':'')+'global.min.js','utf8'),ctx);
  testVendor(ctx.THREE,nodeMaterials);
}
