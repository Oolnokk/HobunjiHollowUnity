const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const source = fs.readFileSync('docs/js/character-rig-pixel-probe-runtime.js', 'utf8');

function node(name, options = {}) {
  const result = {
    name,
    visible: options.visible !== false,
    isObject3D: true,
    isMesh: !!options.isMesh,
    isSkinnedMesh: !!options.isSkinnedMesh,
    isSprite: !!options.isSprite,
    isBone: !!options.isBone,
    parent: null,
    children: [],
    userData: {},
    scale: { x: options.scaleX ?? 1, y: options.scaleY ?? 1, z: options.scaleZ ?? 1 },
    position: { x: 0, y: options.y ?? 0, z: 0 },
    add(child) { child.parent = this; this.children.push(child); return this; },
    traverse(callback) {
      for (const child of this.children) {
        callback(child);
        child.traverse?.(callback);
      }
    },
  };
  return result;
}

const playerRoot = node('player_root');
const hiddenPlayerAxes = node('right_hand_grip_axes', { visible: false });
playerRoot.add(hiddenPlayerAxes);

const npcRoot = node('gorobi_root', { scaleX: 1.125, scaleY: 1.125, scaleZ: 1.125 });
const avatar = node('gorobi_avatar');
const npcMesh = node('Temporary_NPC_Portrait_Model_skinned_plane_assembly', { isMesh: true, isSkinnedMesh: true });
const headBone = node('Temporary_NPC_Portrait_Model_skinned_plane_assembly_head_scale_bone', {
  isBone: true, scaleX: 1.02 / 1.125, scaleY: 1.02 / 1.125, scaleZ: 1,
});
headBone.userData.hobunjiHeadOffsetBaseY = 0;
avatar.userData.neckRig = { headScaleJoint: headBone };
avatar.userData.hobunjiCharacterRigHeadRuntime = {
  applied: true,
  species: 'mao-ao',
  gender: 'male',
  bodyScaleX: 1.125,
  bodyScaleY: 1.125,
  headScale: 1.02,
  headOffsetY: 0,
  source: 'PNGPlaneAvatar.buildSinglePlaneAvatarModel',
};
npcRoot.userData.hobunjiCharacterRigScaleState = {
  factor: { x: 1.125, y: 1.125 },
  coordinateSpace: 'character-floor-parent',
};
npcRoot.add(avatar);
avatar.add(npcMesh);
avatar.add(headBone);

const deps = {
  playerMesh: playerRoot,
  getPlayerData: () => ({ appearance: { speciesId: 'tletingan', gender: 'male' } }),
  npcWalkers: [{
    root: npcRoot,
    rec: { name: 'Gorobi Ginju', appearance: { speciesId: 'mao-ao', gender: 'male' } },
  }],
  companionObjects: [],
};

const window = {
  PixelProbe: { init() {} },
  HobunjiTransformDump: {
    dumpSubtree(root) { return { root }; },
    formatReport(dump, options) { return `=== ${options.title} ===\n${dump.root.name}`; },
  },
};
let fallback; // Capture the scheduled fallback without sleeping in this regression test.
const context = vm.createContext({
  window,
  setTimeout(callback, delay) { assert.equal(delay, 500); fallback = callback; return 1; },
  clearTimeout(id) { if (id === 1) fallback = null; },
});
const oldInit = window.PixelProbe.init; // The other game systems own any existing init behavior.
vm.runInContext(source, context, { filename: 'character-rig-pixel-probe-runtime.js' });

const api = window.HobunjiCharacterRigPixelProbe;
assert(api, 'Pixel Probe character-rig runtime helper must install');

// Reproduces the real report: invisible player hand axes are geometrically
// nearer than the visible Gorobi portrait. The visible NPC must win.
const selected = api.selectOwnedHit([
  { object: hiddenPlayerAxes, distance: 1.48 },
  { object: npcMesh, distance: 4.18 },
], deps);
assert.strictEqual(selected?.owner?.kind, 'npc');
assert.strictEqual(selected?.owner?.label, 'Gorobi Ginju');
assert.strictEqual(selected?.owner?.root, npcRoot);

const diagnostic = Array.from(api.headDiagnosticLines(selected.owner));
assert(diagnostic.some(line => line.includes('applied=YES') && line.includes('head=1.0200')), 'runtime authored head tuple must be reported');
assert(diagnostic.some(line => line.includes('expectedLocal=(0.9067,0.9067,1.0000)') && line.endsWith('MATCH')), 'live head-only bone must be compared against the independent compensation expected for Gorobi');

assert.equal(window.PixelProbe.init, oldInit, 'the formatter never wraps Pixel Probe initialization');

(async () => {
  const npcLines = (await api.captureTransformLines(selected.owner)).join('\n'); // The same section the tap handler appends before publishing.
  assert.match(npcLines, /Local transform dump: npc "Gorobi Ginju"/);
  assert.match(npcLines, /gorobi_root/);
  assert.match(npcLines, /Separate head-scale check: expectedLocal=\(0.9067,0.9067,1.0000\)/);
  assert.doesNotMatch(npcLines, /player_root/);

  const childProxy = node('family_baby_child1');
  Object.assign(childProxy.userData, { familyBabyId: 'child1', hobunjiFamilyBabyPhysicalCarry: true, familyBabyArtMode: 'posed-rig', familyBabyHeight: 0.3 });
  const childFoot = node('family_baby_left_foot', { isMesh: true });
  childProxy.add(childFoot);
  playerRoot.add(childProxy);
  deps.npcWalkers.push({ rec: { id: 'child1', name: 'Little One' }, _childPhase: 'toddler' });
  const carried = api.selectOwnedHit([{ object: childFoot, distance: 1 }], deps);
  assert.strictEqual(carried?.owner?.root, childProxy, 'clicking a carried limb reports the child rig');
  assert.match((await api.captureTransformLines(carried.owner)).join('\n'), /Family rig: stage=toddler carryArt=posed-rig height=0.3000/);

  const creatureRoot = node('enemy_root');
  const creatureMesh = node('enemy_mesh', { isMesh: true });
  creatureRoot.add(creatureMesh);
  deps.hostileObjects = [{ creatureKey: 'grehlr', avatarRef: { group: creatureRoot } }];
  assert.equal(api.ownerInfo(creatureMesh, deps)?.speciesId, 'grehlr', 'hit labels and transform selection share hostile ownership');
  assert.equal(api.selectOwnedHit([{ object: creatureMesh }], deps)?.owner?.root, creatureRoot);
  assert.equal(await api.captureTransformLines(api.selectOwnedHit([{ object: node('crop_mesh', { isMesh: true }) }], deps)?.owner), null);

  const toolHolder = node('tool_holder');
  let composed; // The production composer invokes the callback while the temporary body transforms are still installed.
  window.PlayerBodyTransformComposer = { captureNextRenderTransforms(callback) { composed = callback; return true; } };
  const playerOwner = api.ownerInfo(playerRoot, deps);
  const pending = api.captureTransformLines(playerOwner, { toolHolder, readLegLine: () => 'pose snapshot' });
  assert.equal(typeof fallback, 'function');
  composed();
  const playerLines = (await pending).join('\n');
  assert.match(playerLines, /Leg orientation \(composed-render\): pose snapshot/);
  assert.match(playerLines, /tool_holder/);
  assert.equal(fallback, null, 'capturing the composed frame retires the fallback timer');

  const paused = api.captureTransformLines(playerOwner, { readLegLine: () => 'still pose' });
  fallback();
  composed(); // A late frame must be harmless after the fallback publishes.
  assert.match((await paused).join('\n'), /Leg orientation \(between-renders\)/);

  const failed = api.captureTransformLines(playerOwner, { readLegLine: () => { throw Error('fixture dump error'); } });
  composed();
  await assert.rejects(failed, /fixture dump error/);
  console.log('character rig Pixel Probe runtime tests passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
