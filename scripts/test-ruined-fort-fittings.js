#!/usr/bin/env node
'use strict';
// A ruined fort's ladders and hatches are drawn as one mesh per material, without moving a vertex.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const read = file => fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8');
const window = {};
const sandbox = { window, console, self: window, performance, setTimeout, clearTimeout };
sandbox.globalThis = sandbox;
vm.createContext(sandbox);
vm.runInContext(read('vendor/three/three.global.min.js'), sandbox);
const THREE = window.THREE || sandbox.THREE;
sandbox.THREE = window.THREE = THREE;
THREE.TextureLoader = class { load() { return null; } };
vm.runInContext(read('js/HousePieceGen.js'), sandbox);
const HousePieceGen = window.HousePieceGen || sandbox.HousePieceGen;
assert(HousePieceGen.mergeStaticMeshes);

const build = merge => {
  window.HousePieceGen = merge ? HousePieceGen : undefined;
  vm.runInContext(read('js/ruined-fort-locks.js'), sandbox);
  const locks = window.RuinedFortLocks, scene = new THREE.Group();
  scene.position.set(3, 1, -2);
  return {
    outer: locks.buildOuterLadder(THREE, scene, { x: 1, y: 0, z: 2 }, { x: 1, y: 2.4, z: 2.5 }, { x: 0, z: -1 }),
    inner: locks.buildLadder(THREE, scene, { col: 4, row: 5, wall: 'w', floorY: 0.5, height: 2 }),
    hatch: locks.buildHatch(THREE, scene, 6, 2.4, 7),
    scene,
  };
};
const meshes = o => { const list = []; o.traverse(n => { if (n.isMesh) list.push(n); }); return list; };
const corners = o => {
  const out = [], v = new THREE.Vector3();
  for (const m of meshes(o)) {
    const p = m.geometry.getAttribute('position'), uv = m.geometry.getAttribute('uv');
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m.matrixWorld);
      out.push([v.x, v.y, v.z, uv.getX(i), uv.getY(i)].map(n => (Math.round(n * 1e3) / 1e3 + 0).toFixed(3)).join(','));
    }
  }
  return out.sort();
};
const plain = build(false), merged = build(true);
plain.scene.updateMatrixWorld(true);
merged.scene.updateMatrixWorld(true);
for (const [part, materials] of [['outer', 1], ['inner', 1], ['hatch', 2]]) { // One untinted wood, plus the hatch's bronze pull.
  assert(meshes(plain[part]).length > materials, part);
  assert.strictEqual(meshes(merged[part]).length, materials, `${part}: one mesh per material`);
  assert(meshes(merged[part]).every(m => m.castShadow && m.receiveShadow), `${part} keeps its shadows`);
  assert(meshes(merged[part]).every(m => !/shingle/i.test(m.name)), `${part} is not mistaken for roofing`);
  assert.deepStrictEqual(corners(merged[part]), corners(plain[part]), `${part}: every timber stays put with its own texture face`);
}

// Mixed static geometry: an unsupported multi-material mesh must not prevent
// ordinary opaque meshes from merging, nor change the unsupported draw.
{
  const group=new THREE.Group(), material=new THREE.MeshBasicMaterial();
  const a=new THREE.Mesh(new THREE.PlaneGeometry(),material);
  const b=new THREE.Mesh(new THREE.PlaneGeometry(),material);
  a.position.set(2,3,4);b.position.set(-2,1,3);
  const unsupported=new THREE.Mesh(new THREE.BoxGeometry(),[material,material]);
  const transparent=new THREE.Mesh(new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial({transparent:true}));
  group.add(a,b,unsupported,transparent);group.updateMatrixWorld(true);
  const before=corners(group);
  assert.strictEqual(HousePieceGen.mergeStaticMeshes(group),false);
  assert.strictEqual(HousePieceGen.mergeStaticMeshes(group,true),true);
  group.updateMatrixWorld(true);
  assert.strictEqual(meshes(group).length,3,'two matching opaque draws become one');
  assert.strictEqual(unsupported.parent,group);
  assert.strictEqual(transparent.parent,group);
  assert.deepStrictEqual(corners(group),before,'partial batching preserves every vertex and UV');
}

// A mask/shader-specific draw cannot safely become an ordinary opaque batch.
{
  const group=new THREE.Group(),material=new THREE.MeshBasicMaterial();
  const ordinary=[0,1].map(i=>{const m=new THREE.Mesh(new THREE.PlaneGeometry(),material);m.position.x=i;return m;});
  const special=new THREE.Mesh(new THREE.PlaneGeometry(),material);
  special.customDepthMaterial=new THREE.MeshDepthMaterial();
  const customShader=new THREE.Mesh(new THREE.PlaneGeometry(),new THREE.MeshBasicMaterial());
  customShader.material.onBeforeCompile=()=>{};
  group.add(...ordinary,special,customShader);
  assert.strictEqual(HousePieceGen.mergeStaticMeshes(group,true),true);
  assert.strictEqual(special.parent,group,'custom depth material retained');
  assert.strictEqual(customShader.parent,group,'custom shader retained');
  assert.strictEqual(meshes(group).length,3);
}

// The fort batch's immutable local matrices follow a moved or tilted parent.
{
  window.HousePieceGen=HousePieceGen;
  vm.runInContext(read('js/ruined-forts.js'),sandbox);
  const g=new THREE.Group(), mat=new THREE.MeshBasicMaterial();
  const a=new THREE.Mesh(new THREE.PlaneGeometry(),mat), b=new THREE.Mesh(new THREE.PlaneGeometry(),mat);
  a.position.set(2,3,4);b.position.set(-2,1,3);
  g.add(a,b);g.updateMatrixWorld(true);
  const before=corners(g);
  window.RuinedForts._test.batch(g);g.updateMatrixWorld(true);
  assert.deepStrictEqual(corners(g),before,'freezing the local matrices does not move the geometry');
  assert(meshes(g).every(mesh=>!mesh.matrixAutoUpdate),'static mesh local transforms are immutable');
  g.position.x+=7;g.updateMatrixWorld(true);
  const shifted=before.map(row=>{const parts=row.split(',');parts[0]=(Number(parts[0])+7).toFixed(3);return parts.join(',');}).sort();
  assert.deepStrictEqual(corners(g),shifted,'world matrices still follow the parent');
}

// Every fixed fitting of a fort is then baked together, still without moving a vertex.
const together = window.RuinedFortLocks.bakeTogether(THREE, merged.scene, [merged.outer, merged.inner, merged.hatch]);
merged.scene.updateMatrixWorld(true);
assert.strictEqual(meshes(together).length, 2, 'one mesh per material for all of them');
assert.deepStrictEqual(corners(merged.scene), corners(plain.scene), 'baked together, every timber stays put');
console.log('ok - ruined fort ladders and hatches draw once per material');

// A ladder faces out from its wall however the fort has tipped: a line that only
// leans sideways must not turn its rungs into the wall.
{
  const locks = window.RuinedFortLocks, near = (a, b, label) => assert(Math.abs(a - b) < 1e-6, `${label}: ${a} vs ${b}`);
  for (const out of [{ x: 0, z: 1 }, { x: 0, z: -1 }, { x: 1, z: 0 }, { x: -1, z: 0 }]) for (const side of [-0.5, 0, 0.5]) for (const lean of [-0.4, 0, 0.4]) {
    const foot = { x: 3, y: 1, z: 4 }, top = { x: 3 - out.z * side + out.x * lean, y: 3, z: 4 + out.x * side + out.z * lean };
    const { up, across, face } = locks.ladderFrame(foot, top, out), dot = (a, b) => a.x * b.x + (a.y || 0) * (b.y || 0) + a.z * b.z;
    near(dot(across, out), 0, 'rungs run along the wall');
    near(dot(up, across) + dot(up, face) + dot(across, face), 0, 'square frame');
    assert(dot(face, out) > 0.9, 'faces away from the wall');
    const ladder = locks.buildOuterLadder(THREE, new THREE.Group(), foot, top, out), rung = new THREE.Vector3(1, 0, 0).applyQuaternion(ladder.quaternion);
    near(Math.abs(dot(rung, across)), 1, 'the drawn ladder uses it');
  }

  // Masonry standing in front of a wall does not pull its ladder off it.
  const site = new THREE.Group(), block = (z, name) => {
    const bricks = new THREE.InstancedMesh(new THREE.BoxGeometry(4, 6, 0.1), new THREE.MeshBasicMaterial(), 1);
    bricks.setMatrixAt(0, new THREE.Matrix4().makeTranslation(0, 0, z));
    bricks.name = 'Wall:' + name;
    site.add(bricks);
  };
  block(-0.05, 'own'); // Its face is at z = 0.
  block(0.8, 'neighbour');
  const clear = locks.ladderClearance(THREE, site, { x: 0, y: 0, z: 0 }, { x: 0, y: 2, z: 0 }, { x: 0, z: 1 }, { near: 0.3 });
  assert(clear.low > 0 && clear.low < 0.1 && clear.high > 0 && clear.high < 0.1, `rests on its own wall: ${clear.low}, ${clear.high}`);
}
console.log('ok - outside ladders face out from their own wall');
