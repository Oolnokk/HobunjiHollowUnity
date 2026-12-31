'use strict';
// Wagon parts are baked into one mesh per look for each rigid piece, without moving a vertex, without losing the
// boards the camera raycasts or the painted overlays, and with finished materials shared between wagons.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const context = vm.createContext({ console, performance, structuredClone, setTimeout, clearTimeout });
context.window = context;
for (const file of ['docs/vendor/three/three.global.min.js', 'docs/js/HousePieceGen.js']) vm.runInContext(read(file), context);
const THREE = context.THREE, DEG = Math.PI / 180;
assert.equal(typeof context.HousePieceGen?.mergeStaticMeshes, 'function', 'the shared merger loads');

const maps = new Map(); // One texture per fill, as ProceduralFurniture shares them.
context.ProceduralFurniture = {
  buildPartMesh(part) {
    const t = part.transform, key = part.materialTexture + part.materialFillColor;
    if (!maps.has(key)) maps.set(key, new THREE.Texture());
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(t.sx, t.sy, t.sz),
      new THREE.MeshLambertMaterial({ map: maps.get(key), transparent: !!part.textureTransparent }));
    mesh.position.set(t.x || 0, t.y || 0, t.z || 0);
    mesh.rotation.set((t.rx || 0) * DEG, (t.ry || 0) * DEG, (t.rz || 0) * DEG);
    for (const decal of part.patternSurfaces || []) {
      const overlay = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial());
      overlay.name = 'pattern:' + decal.slot;
      mesh.add(overlay);
    }
    return mesh;
  },
};
for (const file of ['vehicle-defs', 'wagon-deck', 'wagon-body', 'wagon-batches']) vm.runInContext(read(`docs/js/vehicles/${file}.js`), context);
vm.runInContext(read('docs/js/vehicles/wagon-prototype.js').replace(/\}\)\(\);\s*$/, 'window.__t = { buildModel };\n})();'), context);
context.WagonPrototype.setChassis(JSON.parse(read('docs/config/vehicles/wagon-chassis.json')));
const Batches = context.WagonBatches;

const drawn = root => { const out = []; root.traverse(o => { if (o.isMesh && o.visible && o.material.visible) out.push(o); }); return out; };
// Every triangle's corners in world space, order-independent.
function triangles(root) {
  root.updateMatrixWorld(true);
  const out = [], v = new THREE.Vector3();
  for (const mesh of drawn(root)) {
    const at = mesh.geometry.getAttribute('position'), index = mesh.geometry.index;
    for (let i = 0; i < index.count; i += 3) {
      out.push(mesh.material.map.uuid + ':' + [0, 1, 2].map(k => v.fromBufferAttribute(at, index.getX(i + k)).applyMatrix4(mesh.matrixWorld)
        .toArray().map(n => (Math.round(n * 1e3) || 0) / 1e3).join(',')).join(' '));
    }
  }
  return out.sort();
}
const build = (record, batched = true) => {
  context.WagonBatches = batched ? Batches : undefined;
  const model = context.__t.buildModel(record);
  model.wheels.forEach(wheel => { wheel.rotation.z = -0.7; }); // Rolled: wheels must still turn on their own.
  model.wagon.rotation.set(0.05, 0.6, 0.1, 'YXZ');
  return model;
};

const loose = build(null, false), baked = build(null);
assert.ok(drawn(loose.group).length > 60, 'an unbatched wagon is dozens of draws');
assert.ok(drawn(baked.group).length <= 16, `a batched wagon draws little (${drawn(baked.group).length})`);
assert.deepEqual(triangles(baked.group), triangles(loose.group), 'same triangles with the same textures, wheels rolled');
assert.deepEqual(JSON.parse(JSON.stringify(baked.body)), JSON.parse(JSON.stringify(loose.body)), 'collision still reads every separate part');
assert.ok(drawn(baked.group).every(mesh => mesh.castShadow && mesh.receiveShadow), 'shadows survive');
assert.equal(new Set(baked.wheels.map(wheel => wheel.children[0].geometry.uuid)).size, 1, 'plain wheels share geometry');

assert.equal(baked.cameraObstacles.length, 12);
for (const mesh of baked.cameraObstacles) assert.ok(mesh.parent === baked.wagon && !mesh.material.visible, 'camera boards stay in the bed, undrawn');

const second = build(null);
assert.equal(new Set([...drawn(baked.group), ...drawn(second.group)].map(mesh => mesh.material.uuid)).size,
  new Set(drawn(baked.group).map(mesh => mesh.material.uuid)).size, 'a second wagon adds no materials');
let freed = 0;
const kept = drawn(second.group)[0].material;
kept.addEventListener('dispose', () => { freed++; });
context.WagonPrototype.disposeShowroom(baked.group);
assert.equal(freed, 0, 'sending one wagon home leaves the shared materials alone');

const paint = { patternId: 'x' };
const painted = build({ paint: { sides: paint, wheels: paint } });
const overlays = drawn(painted.group).filter(mesh => mesh.name.startsWith('pattern:'));
const paintedLoose = drawn(build({ paint: { sides: paint, wheels: paint } }, false).group).filter(mesh => mesh.name.startsWith('pattern:'));
assert.ok(overlays.length > 0);
assert.equal(overlays.length, paintedLoose.length, 'every painted overlay still draws');
assert.equal(drawn(painted.group).length - overlays.length, drawn(second.group).length, 'the timber under the paint is batched too');
console.log(`wagon batches passed (${drawn(loose.group).length} -> ${drawn(second.group).length} draws)`);
