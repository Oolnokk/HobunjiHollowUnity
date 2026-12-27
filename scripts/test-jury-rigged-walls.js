'use strict';
// Jury-rigged boards swing about their own feet, cross-planks sit behind them,
// and openings are left clear.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const context = vm.createContext({ console, URL });
context.window = context;
for (const file of ['vendor/three/three.global.min.js', 'js/jury-rigged-walls.js']) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../docs', file), 'utf8'), context);
}
const { THREE: T, JuryRiggedWalls } = context;
const material = new T.MeshBasicMaterial();

function planks(panel, options = {}) {
  const mesh = JuryRiggedWalls.buildGroup(T, [panel], { material, ...options }).children[0];
  return Array.from({ length: mesh.count }, (_, i) => {
    const m = new T.Matrix4();
    mesh.getMatrixAt(i, m);
    const axis = new T.Vector3(), side = new T.Vector3(), face = new T.Vector3();
    m.extractBasis(side, axis, face);
    return { foot: new T.Vector3().setFromMatrixPosition(m), axis: axis.normalize() };
  });
}

const wall = planks({ id: 'w', width: 3, height: 2 });
const boards = wall.filter(p => p.foot.z > -0.05), bars = wall.filter(p => p.foot.z < -0.05);
assert.ok(boards.length >= 8 && bars.length >= 2, 'boards over cross-planks');
assert.ok(boards.every(p => Math.abs(p.foot.y) < 0.01), 'every board is pivoted on the ground, however it leans');
assert.ok(boards.every(p => p.axis.y > 0.96) && bars.every(p => Math.abs(p.axis.x) > 0.98), 'upright boards, level planks');
assert.ok(new Set(boards.map(p => p.axis.x.toFixed(4))).size > 5, 'each board leans its own way');
const holed = planks({ id: 'w', width: 3, height: 2 }, { excludeQuads: [[[-0.5, 0, 0], [0.5, 0, 0], [0.5, 1.5, 0], [-0.5, 1.5, 0]]] });
assert.ok(holed.every(p => !(Math.abs(p.foot.x) < 0.4 && p.foot.y < 1.4)), 'doorways stay open');
const boardMesh = id => JuryRiggedWalls.buildGroup(T, [{ id, width: 3, height: 2 }], { material }).children[0];
assert.strictEqual(boardMesh('a').geometry, boardMesh('b').geometry, 'one board shape, so a fort can draw all its decks in one batch');
console.log('jury-rigged walls OK');
