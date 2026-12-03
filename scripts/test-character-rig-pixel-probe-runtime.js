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
const context = vm.createContext({
  window,
  document: { getElementById() { return null; } },
  THREE: { Raycaster: class Raycaster {} },
  MutationObserver: class MutationObserver {},
  setTimeout() { return 1; },
  console,
});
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

const oldReport = [
  'Pixel Probe report',
  '',
  '=== Local transform dump: player "player" (compare against the same dump taken in the Attack Animation Editor) ===',
  '=== player rig ===',
  'player_root',
  '',
  '=== player tool holder (parented as a sibling of playerMesh, not a child) ===',
  'tool holder',
  '',
  '=== Blend check (isolates the player + each active creature avatar independently, live, on this device) ===',
  'blend data',
].join('\n');
const corrected = api.replaceTransformSection(oldReport, selected.owner);
assert(corrected.includes('=== Local transform dump: npc "Gorobi Ginju" (selected from the nearest visible owned ray hit) ==='));
assert(corrected.includes('gorobi_root'));
assert(corrected.includes('Separate head-scale check: expectedLocal=(0.9067,0.9067,1.0000)'));
assert(!corrected.includes('player_root'), 'wrong player transform subtree must be removed, not merely followed by another dump');
assert(corrected.includes('=== Blend check'), 'later Pixel Probe sections must survive transform-section replacement');

const childProxy = node('family_baby_child1');
Object.assign(childProxy.userData, { familyBabyId: 'child1', hobunjiFamilyBabyPhysicalCarry: true, familyBabyArtMode: 'posed-rig', familyBabyHeight: 0.3 });
const childFoot = node('family_baby_left_foot', { isMesh: true });
childProxy.add(childFoot);
playerRoot.add(childProxy);
deps.npcWalkers.push({ rec: { id: 'child1', name: 'Little One' }, _childPhase: 'toddler' });
const carried = api.selectOwnedHit([{ object: childFoot, distance: 1 }], deps);
assert.strictEqual(carried?.owner?.root, childProxy, 'clicking a carried limb reports the child rig instead of its carrier');
assert(api.replaceTransformSection(oldReport, carried.owner).includes('Family rig: stage=toddler carryArt=posed-rig height=0.3000'));

const noisyReport = [
  'Pixel Probe report',
  'Crop sprite: heftroot',
  '',
  '=== Shoulder-pet diagnostics ===',
  'Live active shoulder pet this frame: drenkirra',
  '>>> MISMATCH — intentional pet orientation that should not distract crop debugging.',
  '',
  '=== Crop billboard diagnostics ===',
  'rootY=0.10 surfaceY=0.00',
  '',
  '=== Shoulder-pet motion transform trace ===',
  'f00 pet orientation detail',
  '',
  '=== NPC scheduling diagnostics ===',
  'npc data',
].join('\n');
const filteredReport = api.stripShoulderPetSections(noisyReport);
assert(!filteredReport.includes('=== Shoulder-pet diagnostics ==='), 'shoulder-pet diagnostic section must be removed from copied probe reports');
assert(!filteredReport.includes('=== Shoulder-pet motion transform trace ==='), 'shoulder-pet transform trace must be removed from copied probe reports');
assert(!filteredReport.includes('intentional pet orientation'), 'shoulder-pet mismatch prose must not survive the filter');
assert(filteredReport.includes('=== Crop billboard diagnostics ==='), 'crop diagnostics must survive shoulder-pet filtering');
assert(filteredReport.includes('=== NPC scheduling diagnostics ==='), 'later unrelated probe sections must survive shoulder-pet filtering');
assert.match(source, /installReportNoiseFilter\(\);[\s\S]{0,120}installCapture\(api, injectedDeps\)/, 'the filter installs for every probe, not only character-owned clicks');


// Reproduce the report's split: a foot ray hit uses a lifted cached world
// matrix while its local rig is still grounded. Capture without matrix updates.
function translation(x, y, z) {
  return {
    elements: [1,0,0,0, 0,1,0,0, 0,0,1,0, x,y,z,1],
    clone() { return translation(this.elements[12], this.elements[13], this.elements[14]); },
    multiply(other) { for (let i=12;i<15;i++) this.elements[i] += other.elements[i]; return this; },
  };
}
const footRoot = node('right_foot'); // Grounded attachment; child mesh still holds a displaced cached matrix.
const footMesh = node('mesh_0', { isMesh: true });
npcRoot.add(footRoot);
footRoot.add(footMesh);
for (const part of [npcRoot, footRoot, footMesh]) {
  part.matrix = translation(0,0,0); // Cached local matrix composition should remain grounded.
  part.matrixWorld = translation(0,0,0);
  part.updateWorldMatrix = () => { throw new Error('click evidence must not refresh the scene'); };
}
footMesh.matrixWorld = translation(0,.38,0);
footMesh.geometry = { attributes: { position: { count: 2, getX: () => 0, getY: i => i*.02, getZ: () => 0 } } };
footMesh.onBeforeRender = () => {}; // Existing parity metadata can supply the last visible pose without a draw.
footMesh.__hobunjiXrayBoundParity = { hook: footMesh.onBeforeRender, visibleMatrixWorld: translation(0,.37,0), isFresh: () => true };
const clicked = api.selectOwnedHit([{object:footMesh, point:{x:0,y:.39,z:0}, distance:1}],deps);
const clickPose = api.captureClickPose(clicked);
assert(clickPose.some(line => line.includes('rayHit=(0.0000,0.3900,0.0000)')));
assert(clickPose.some(line => line.includes('cached=(0.0000,0.3800,0.0000) rebuilt=(0.0000,0.0000,0.0000) drift=0.3800')));
assert(clickPose.some(line => line.includes('lastVisible=(0.0000,0.3700,0.0000) localY=[0.0000,0.0200] worldY=[0.3800,0.4000]')));
footMesh.matrixWorld.elements[13] = 0; // A later probe render must not change the snapshot.
assert(api.replaceTransformSection(oldReport, clicked.owner, clickPose).includes('drift=0.3800'));
assert(api.replaceTransformSection(oldReport, clicked.owner, clickPose).includes('Later rig dump (after async probe work'));
assert.equal(footMesh.matrixWorld.elements[13], 0);

console.log('character rig Pixel Probe runtime tests passed');
