'use strict';
const assert = require('assert');
const Trees = require('../docs/js/tree-asset-library.js');

assert.equal(Trees.SCHEMA, 'hobunji_tree_assets.v1');
assert.equal(Trees.BASE_PATH, 'assets/models/trees/');
assert.equal(Trees.MODE_KEY, 'hobunji_tree_asset_mode_v1');
assert.deepStrictEqual(Trees.MODES, ['baked', 'procedural']);
assert.equal(Trees.getMode(), 'procedural', 'baked GLB trees must be off on a fresh boot without a saved preference');
assert.equal(Trees.LOD_SWITCH_DISTANCE, 3);
assert.equal(Trees.ASSETS.length, 6, 'exactly six base full-size tree variants are expected');

const expected = [
  'crowned_pine_01.glb',
  'crowned_pine_02.glb',
  'crowned_pine_03.glb',
  'shadewood_01.glb',
  'shadewood_02.glb',
  'shadewood_03.glb',
];
const expectedLods = expected.map(name => name.replace(/\.glb$/, '_lod-decimate-90.glb'));
const expectedBranched = [
  'shadewood-branched_01.glb',
  'shadewood-branched_02.glb',
  'shadewood-branched_03.glb',
];
const expectedBranchedLods = expectedBranched.map(name => name.replace(/\.glb$/, '_lod-decimate-90.glb'));

assert.deepStrictEqual(Trees.ASSETS.map(x => x.filename), expected);
assert.deepStrictEqual(Trees.ASSETS.map(x => x.lodFilename), expectedLods);
assert.deepStrictEqual(Trees.entriesFor('shadewood').map(x => x.branchedFilename), expectedBranched);
assert.deepStrictEqual(Trees.entriesFor('shadewood').map(x => x.branchedLodFilename), expectedBranchedLods);
assert.equal(new Set(expected).size, 6, 'base filenames must remain unique');
assert.equal(new Set(expectedLods).size, 6, 'base LOD filenames must remain unique');
assert.equal(new Set(expectedBranched).size, 3, 'branched filenames must remain unique');
assert.equal(new Set(expectedBranchedLods).size, 3, 'branched LOD filenames must remain unique');
assert.equal(Trees.entriesFor('crowned_pine').length, 3);
assert.equal(Trees.entriesFor('shadewood').length, 3);
assert.equal(Trees.entryFor('crowned_pine', 0).filename, 'crowned_pine_01.glb');
assert.equal(Trees.entryFor('crowned_pine', 3).filename, 'crowned_pine_01.glb', 'variant lookup must wrap');
assert.equal(Trees.entryFor('shadewood', -1).filename, 'shadewood_03.glb');
assert.equal(Trees.urlFor('shadewood', 1), 'assets/models/trees/shadewood_02.glb');
assert.equal(Trees.lodUrlFor('shadewood', 1), 'assets/models/trees/shadewood_02_lod-decimate-90.glb');
assert.equal(Trees.branchedUrlFor('shadewood', 1), 'assets/models/trees/shadewood-branched_02.glb');
assert.equal(Trees.branchedLodUrlFor('shadewood', 1), 'assets/models/trees/shadewood-branched_02_lod-decimate-90.glb');
assert.strictEqual(Trees.entryForCoordinates('shadewood', 4, 7), Trees.entryForCoordinates('shadewood', 4, 7), 'coordinate variant selection must be deterministic');

const index = Trees.makeIndex();
assert.equal(index.schema, Trees.SCHEMA);
assert.equal(index.basePath, Trees.BASE_PATH);
assert.equal(index.lodSwitchDistance, Trees.LOD_SWITCH_DISTANCE);
assert.deepStrictEqual(index.assets.map(x => x.filename), expected, 'index and runtime manifest must use identical base names');
assert.deepStrictEqual(index.assets.map(x => x.lodFilename), expectedLods, 'index must advertise the base far LODs');
assert.deepStrictEqual(index.assets.filter(x => x.species === 'shadewood').map(x => x.branchedFilename), expectedBranched, 'index must advertise perch-bearing shadewoods');
assert.deepStrictEqual(index.assets.filter(x => x.species === 'shadewood').map(x => x.branchedLodFilename), expectedBranchedLods, 'index must advertise perch-bearing far LODs');
assert.deepStrictEqual(index.assets.map(x => x.seed), [1,2,3,1,2,3]);
assert.deepStrictEqual(index.assets.map(x => x.builder), [
  'buildCrownedPineMesh','buildCrownedPineMesh','buildCrownedPineMesh',
  'buildShadewoodMesh','buildShadewoodMesh','buildShadewoodMesh',
]);

// Current runtime integrates through the public builders. In procedural mode
// installation must be behaviorally transparent and preserve opts, which is
// also how forceClimbBranch reaches the shadewood exporter.
Trees.setMode('procedural');
const foliage = {
  buildCrownedPineMesh: (col, row, opts) => ({ kind: 'pine', col, row, opts }),
  buildShadewoodMesh: (col, row, opts) => ({ kind: 'shade', col, row, opts }),
};
assert.equal(Trees.install(foliage), true, 'adapter should install against the current tree builder API');
assert.deepStrictEqual(foliage.buildCrownedPineMesh(2, 9), { kind: 'pine', col: 2, row: 9, opts: undefined });
assert.deepStrictEqual(
  foliage.buildShadewoodMesh(3, 8, { forceClimbBranch: true }),
  { kind: 'shade', col: 3, row: 8, opts: { forceClimbBranch: true } },
  'procedural mode must preserve forceClimbBranch and all builder args',
);
const status = Trees.status();
assert.equal(status.mode, 'procedural');
assert.equal(status.installMode, 'builders');
assert.equal(status.assets.length, 6);
assert.equal(status.expectedBranched, 3);
assert.ok(status.assets.every(asset => asset.lodUrl?.endsWith('_lod-decimate-90.glb')));
assert.ok(status.assets.filter(asset => asset.species === 'shadewood').every(asset => asset.branchedLodUrl?.includes('shadewood-branched_')));

console.log(`PASS tree assets: ${Trees.ASSETS.length} base pairs + 3 branched shadewood pairs, 3-unit LOD switch, builder adapter, and procedural branch authority.`);

// The near/far and branch families share the measured source trunk anchor.
for (const entry of Trees.ASSETS) {
  const anchor = Trees.trunkBaseFor(entry, {});
  assert.ok(anchor.length === 3 && anchor.every(Number.isFinite));
  assert.deepStrictEqual(Trees.trunkBaseFor(entry, {userData:{trunkBaseLocal:[0,0,0]}}), [0,0,0], 'centered new exports must never be corrected twice');
}
assert.deepStrictEqual(Trees.trunkBaseFor(Trees.entryFor('shadewood',0),{}),[-1.6041261,1.0251553,.7912789]);
assert.deepStrictEqual(Trees.trunkBaseFor(Trees.entryFor('shadewood',2),{}),[.5206275,-.1524325,-1.8178425]);


// Inspect the actual GLB JSON headers: a filename alone does not prove that
// the asset includes the branch. No Three renderer or binary geometry load
// is necessary for this contract test.
const fs = require('fs');
const path = require('path');
function glbTemplate(filename) {
  const bytes = fs.readFileSync(path.join(__dirname, '../docs', Trees.BASE_PATH, filename));
  assert.equal(bytes.toString('ascii', 0, 4), 'glTF');
  const json = JSON.parse(bytes.toString('utf8', 20, 20 + bytes.readUInt32LE(12)));
  const scene = json.scenes[json.scene || 0];
  const node = json.nodes[scene.nodes[0]];
  const identity = [1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1];
  const template = {
    userData: node.extras || {},
    json, bytes, // Raw buffer and metadata are used to verify the actual branch vertices.
    traverse(fn) {
      function walk(i, parent) {
        const n = json.nodes[i];
        const primitive = json.meshes[n.mesh]?.primitives?.[0];
        const position = primitive && json.accessors[primitive.attributes.POSITION];
        const child = i === scene.nodes[0] ? template : {
          isMesh: n.mesh !== undefined, name: n.name, userData: n.extras || {},
          parent, matrix: { elements: n.matrix || identity },
          geometry: { getAttribute: name => name === 'position' && position },
          material: { visible: true, opacity: 1 },
        };
        fn(child);
        for (const index of n.children || []) walk(index, child);
      }
      walk(scene.nodes[0], null);
    },
  };
  return template;
}

for (const entry of Trees.entriesFor('shadewood')) {
  const near = glbTemplate(entry.branchedFilename);
  const far = glbTemplate(entry.branchedLodFilename);
  const chosen = Trees.selectClimbBranchTemplates(entry, near, far);
  assert.ok(chosen.local, 'shipped branched family must have a validated visual');
  const source = chosen.near || chosen.far;
  const raw = source.userData.climbBranchLocal;
  assert.ok(raw, 'selected visible branch must provide authored endpoints');
  const anchor = Trees.trunkBaseFor(entry, source);
  for (const end of ['a', 'b']) {
    for (const [i, axis] of ['x', 'y', 'z'].entries()) {
      assert.equal(chosen.local[end][axis], raw[end][axis] - anchor[i]);
    }
  }
  assert.equal(chosen.local.radius, raw.radius);
  assert.ok(!chosen.far || chosen.far === far);
  const missing = { userData: { climbBranchLocal: raw }, traverse() {} };
  assert.equal(Trees.selectClimbBranchTemplates(entry, missing, null).local, null,
    'root extras without a visible branch mesh must not register a ghost perch');
  assert.strictEqual(Trees.selectClimbBranchTemplates(entry, missing, far).far, far,
    'valid far asset must remain visible even at close range');
  const make = (local, visible = true, translated = false, vertexCount = 3) => ({
    userData: { trunkBaseLocal: [0, 0, 0] },
    traverse(fn) {
      fn({ isMesh: true, visible, name: 'climbBranch', parent: this,
        userData: { climbBranchLocal: local }, material: { opacity: 1 },
        geometry: { getAttribute: () => ({ count: vertexCount }) },
        matrix: { elements: [1,0,0,0,0,1,0,0,0,0,1,0,translated ? 1 : 0,0,0,1] },
      });
    },
  });
  const good = make(raw), matching = make(raw), shifted = make({ ...raw, b: { ...raw.b, x: raw.b.x + 1 } });
  assert.strictEqual(Trees.selectClimbBranchTemplates(entry, good, matching).far, matching);
  assert.equal(Trees.selectClimbBranchTemplates(entry, good, shifted).far, null,
    'changing LOD must never change the walkable segment');
  assert.equal(Trees.selectClimbBranchTemplates(entry, make(raw, false), null).local, null);
  assert.equal(Trees.selectClimbBranchTemplates(entry, make(raw, true, true), null).local, null,
    'a translated mesh with root-local metadata must not be accepted');
  assert.equal(Trees.selectClimbBranchTemplates(entry, make(raw, true, false, 0), null).local, null,
    'an empty branch mesh must not support walking');

  // The shipped branch is an actual tube along its authored local segment,
  // not just a named node with plausible metadata. Check raw vertex bounds.
  const { json, bytes } = source;
  const branchNode = json.nodes.find(n => n.name === 'climbBranch' || n.extras?.isClimbBranch);
  const primitive = json.meshes[branchNode.mesh].primitives[0];
  const accessor = json.accessors[primitive.attributes.POSITION];
  const view = json.bufferViews[accessor.bufferView];
  assert.equal(accessor.componentType, 5126);
  assert.equal(accessor.type, 'VEC3');
  const binaryStart = 28 + bytes.readUInt32LE(12);
  const start = binaryStart + (view.byteOffset || 0) + (accessor.byteOffset || 0);
  const stride = view.byteStride || 12;
  const a = raw.a, b = raw.b;
  const axis = [b.x-a.x, b.y-a.y, b.z-a.z];
  const len = Math.hypot(...axis);
  let minAlong = Infinity, maxAlong = -Infinity, maxSide = 0;
  for (let i = 0; i < accessor.count; i++) {
    const at = start + i * stride;
    const p = [bytes.readFloatLE(at)-a.x, bytes.readFloatLE(at+4)-a.y, bytes.readFloatLE(at+8)-a.z];
    const along = p.reduce((sum, v, k) => sum + v*axis[k]/len, 0);
    minAlong = Math.min(minAlong, along);
    maxAlong = Math.max(maxAlong, along);
    maxSide = Math.max(maxSide, Math.hypot(...p.map((v,k) => v - along*axis[k]/len)));
  }
  assert.ok(Math.abs(minAlong) < raw.radius * 2 && Math.abs(maxAlong-len) < raw.radius * 2,
    'walkable segment reaches both ends of the real branch geometry');
  assert.ok(maxSide < raw.radius * 2, 'walkable segment follows the actual branch tube');
}
console.log('PASS baked climb-branch visual and LOD parity');
