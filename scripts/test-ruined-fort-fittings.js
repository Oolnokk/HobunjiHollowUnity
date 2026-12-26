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
    outer: locks.buildOuterLadder(THREE, scene, { x: 1, y: 0, z: 2 }, { x: 1, y: 2.4, z: 2.5 }),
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

// Every fixed fitting of a fort is then baked together, still without moving a vertex.
const together = window.RuinedFortLocks.bakeTogether(THREE, merged.scene, [merged.outer, merged.inner, merged.hatch]);
merged.scene.updateMatrixWorld(true);
assert.strictEqual(meshes(together).length, 2, 'one mesh per material for all of them');
assert.deepStrictEqual(corners(merged.scene), corners(plain.scene), 'baked together, every timber stays put');
console.log('ok - ruined fort ladders and hatches draw once per material');
