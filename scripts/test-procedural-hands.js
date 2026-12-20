'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const configSource = read('docs/config/hand-model-profiles.js');
const shoulderPointConfigSource = read('docs/config/hand-shoulder-points.js');
const shoulderPoseProfilesSource = read('docs/config/hand-shoulder-pose-profiles.js');
const handSource = read('docs/js/procedural-hand-attachments.js');
const handOutlineSource = read('docs/js/procedural-hand-outline-parity.js');
assert.match(handOutlineSource, /const MAX_SNAPSHOT_AGE_MS = 1000;/, 'hand outline snapshots must survive up to one second of slow rendering');
const outlinePassClassifier = handOutlineSource.match(/function secondaryPassKind\([\s\S]*?\n  function isVisibleHandDraw/)?.[0] || ''; // Used to constrain the following assertions to the hand depth-pass classifier.
assert.match(outlinePassClassifier, /material\?\.colorWrite === false/, 'colorless hand depth draws must replay the visible pose');
assert.doesNotMatch(outlinePassClassifier, /camera\?\.layers\?\.mask/, 'full-camera-mask hand depth replays must not be excluded');
const gltfLoaderSource = read('docs/js/GLTFLoader.js');
const driverSource = read('docs/js/procedural-hand-frame-driver.js');
const gripConfigSource = read('docs/js/hand-tool-grips.js');
const editorUiSource = read('docs/js/attack-editor-hand-configurator.js');
const inverseEditorSource = read('docs/js/attack-editor-hand-inverse-configurator.js');
const directEditorSource = read('docs/js/attack-editor-hand-direct-attachments.js');
const gripModeSource = read('docs/js/hand-grip-modes.js');
const gripEditorSource = read('docs/js/attack-editor-hand-grip-mode.js');
const shoulderScanSource = read('docs/js/portrait-hand-shoulder-scan.js');
const shoulderScanSpeciesSource = read('docs/js/portrait-hand-shoulder-scan-species.js');
const shoulderPoseRuntimeSource = read('docs/js/hand-shoulder-pose-runtime.js');
const shoulderAimSource = read('docs/js/procedural-hand-shoulder-aim.js');
const scaleFreeHandSource = read('docs/js/procedural-hand-scale-free-world.js'); // Verifies calibration payload survives the world/local placement wrapper.
const attackEditorSource = read('docs/tools/attack-animation-editor/index.html'); // Verifies the isolated tab hides animation/tool presentation.
const shoulderControlsSource = read('docs/js/attack-editor-hand-shoulder-controls.js');
const animationAuthorSource = read('docs/tools/animation-author/index.html');
const npcPreviewSource = read('docs/js/npc-avatar-preview-utils.js');
const heldSource = read('docs/js/held-action-animations.js');
const weaponStanceSource = read('docs/js/weapon-tool-stances.js');
const bridgeSource = read('docs/js/player-body-attachment-bridge.js');
const weaponScaleSource = read('docs/js/weapon-png-scale.js');
const materialRoleSource = read('docs/js/procedural-hand-foot-material-roles.js');
const attachmentRigProfileSource = read('docs/config/attachment-rig-profiles.js'); // Executed below against the Animation Author's config-late loading order.
const proceduralFeetSource = read('docs/js/procedural-leg-animation.js'); // Validates the shared gameplay/shoulder-rig foot runtime and nested-tool asset resolution.
const pixelProbeSource = read('docs/js/pixel-probe.js'); // Guards mobile-readable water/foot contact diagnostics used to distinguish perspective from real submergence.
const indexSource = require('./classic-script-group-index.js').expandClassicScriptGroups(); // Guards the cache-bust for the water/foot diagnostic change (group manifests expanded).
const furnitureAuthorSource = read('docs/tools/furniture-avatar-author/index.html'); // Guards the legacy seated-avatar fallback after body scales become gender maps.
const npcDatabase = JSON.parse(read('docs/config/npcs/hobunji-starter-npc-database.json')); // Confirms child anatomy is driven by authored NPC metadata rather than a name-only runtime exception.
const pngAvatarSource = read('docs/js/png-plane-avatar.js'); // Executes the real child-scale classifier against Garanki's authored record below.

function readGlbJson(relativePath) {
  const buffer = fs.readFileSync(path.join(root, relativePath)); // Used to validate the actual bundled parrot primitive/material layout below.
  for (let offset = 12; offset + 8 <= buffer.length;) {
    const length = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    if (type === 0x4E4F534A) return JSON.parse(buffer.toString('utf8', offset + 8, offset + 8 + length));
    offset += 8 + length;
  }
  throw new Error(`${relativePath} has no glTF JSON chunk`);
}

const parrotGlbJson = readGlbJson('docs/assets/models/hands/hand_parrot.glb');

const storage = new Map();
const sandbox = {
  window: {
    SCRATCHBONES_CONFIG: {
      game: {
        appearanceEditor: { species: {} },
        assets: { pngPlaneAvatar: { proceduralFeet: { footScale: { default: 1, 'mao-ao': { male: 0.7, female: 0.65 } } } } },
      },
    },
  },
  localStorage: {
    getItem: key => storage.get(key) || null,
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: key => storage.delete(key),
  },
};
sandbox.window.localStorage = sandbox.localStorage;
vm.runInNewContext(configSource, sandbox, { filename: 'hand-model-profiles.js' });
const profiles = sandbox.window.HobunjiHandModelProfiles;
assert(profiles, 'profile manager should be installed');
assert.strictEqual(profiles.data.schema, 'hobunji_hand_model_profiles.v1');
assert.strictEqual(profiles.data.sourceBasis.handedness, 'left');
assert.strictEqual(profiles.modelKeyForSpecies('mao-ao'), 'feline');
assert.strictEqual(profiles.modelKeyForSpecies('kenkari'), 'parrot');
assert.strictEqual(profiles.modelKeyForSpecies('rakakoan'), 'parrot');
assert.strictEqual(profiles.data.models.parrot.glb, 'assets/models/hands/hand_parrot.glb');
assert.strictEqual(profiles.speciesScaleFor('mao-ao', 'male'), 0.7, 'hand size should still inherit foot scale by default');
assert.strictEqual(profiles.modelScaleFor('mao-ao'), 1.85, 'ordinary hand GLBs sit halfway between their original and over-small balanced size');
assert(Math.abs(profiles.modelScaleFor('kenkari') - 2.775) < 1e-12, 'parrot hand GLBs retain their relative larger basis at 92.5% size');
assert.strictEqual(profiles.data.models.feline.mirrorX, true, 'Mao\'ao keeps the normal source-X mirror');
assert.strictEqual(profiles.data.models.parrot.mirrorX, false, 'Kenkari/Rakako\'an parrot hands must use the opposite mirror');

const expectedModelGripPositions = {
  pachyderm: { x: -0.01, y: -0.07, z: 0.1 },
  sloth: { x: -0.01, y: -0.32, z: 0.25 },
  feline: { x: -0.01, y: -0.07, z: 0.1 },
  parrot: { x: -0.01, y: -0.02, z: 0.1 },
};
for (const [key, model] of Object.entries(profiles.data.models)) {
  assert.deepStrictEqual({ ...model.handFromTool.position }, expectedModelGripPositions[key], `${key} must use its authored tool-relative hand grip position`);
  assert.deepStrictEqual({ ...model.handFromTool.rotationDeg }, { pitch: 0, yaw: 180, roll: 0 }, `${key} must inherit the Mao'ao-recalibrated child-local orientation`);
  assert.deepStrictEqual({ ...model.handFromTool.rotationCorrectionDeg }, { x: 0, y: 0, z: 0 }, `${key} must start with zero fixed-basis XYZ correction`);
  const q = model.handFromTool.rotationQuaternion;
  assert(q && [q.x, q.y, q.z, q.w].every(Number.isFinite), `${key} must expose an authoritative normalized rotation quaternion`);
  assert(Math.abs(Math.hypot(q.x, q.y, q.z, q.w) - 1) < 1e-12, `${key} hand quaternion must stay normalized`);
  assert.strictEqual(Object.prototype.hasOwnProperty.call(model, 'shoulderAim'), false, `${key} must not retain model-level shoulder aim settings`);
}

const quatDotAbs = (a, b) => Math.abs(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w);
const mulQ = (a, b) => ({
  x: a.w*b.x + a.x*b.w + a.y*b.z - a.z*b.y,
  y: a.w*b.y - a.x*b.z + a.y*b.w + a.z*b.x,
  z: a.w*b.z + a.x*b.y - a.y*b.x + a.z*b.w,
  w: a.w*b.w - a.x*b.x - a.y*b.y - a.z*b.z,
});
const invQ = q => ({ x: -q.x, y: -q.y, z: -q.z, w: q.w });
const normQ = q => {
  const n = Math.hypot(q.x,q.y,q.z,q.w) || 1;
  return { x:q.x/n, y:q.y/n, z:q.z/n, w:q.w/n };
};
const axisOfRelative = (from, to) => {
  let q = normQ(mulQ(to, invQ(from)));
  if (q.w < 0) q = { x:-q.x,y:-q.y,z:-q.z,w:-q.w };
  const n = Math.hypot(q.x,q.y,q.z) || 1;
  return { x:q.x/n, y:q.y/n, z:q.z/n };
};
const axisDotAbs = (a,b) => Math.abs(a.x*b.x + a.y*b.y + a.z*b.z);
const rightVisualTwist = { x: 0, y: 1, z: 0, w: 0 }; // 180° local-Y group rotation used by the rendered right GLB.
const finalRightQ = handQ => normQ(mulQ(handQ, rightVisualTwist));
function rotateVectorByQuatForTest(vector, rawQuat) {
  const q = normQ(rawQuat); // Normalized preserved model base used to derive the expected solo slider axis.
  const tx = 2 * (q.y * vector.z - q.z * vector.y); // Quaternion-vector cross term used only by the axis regression.
  const ty = 2 * (q.z * vector.x - q.x * vector.z); // Quaternion-vector cross term used only by the axis regression.
  const tz = 2 * (q.x * vector.y - q.y * vector.x); // Quaternion-vector cross term used only by the axis regression.
  return {
    x: vector.x + q.w * tx + (q.y * tz - q.z * ty),
    y: vector.y + q.w * ty + (q.z * tx - q.x * tz),
    z: vector.z + q.w * tz + (q.x * ty - q.y * tx),
  };
}

const baseCalibration = profiles.normalizeHandTransform(profiles.data.models.feline.handFromTool);
function renderedAxisResponse(correctionDeg, axis, deltaDeg = 0.5) {
  const baseline = profiles.normalizeHandTransform({
    ...baseCalibration,
    rotationCorrectionDeg: { ...correctionDeg },
  }); // Recreates the exact stored calibration frame at the requested combined correction.
  const perturbedCorrection = { ...correctionDeg }; // Used below to model moving exactly one visible slider while the other two stay fixed.
  perturbedCorrection[axis] = (Number(perturbedCorrection[axis]) || 0) + deltaDeg;
  const perturbed = profiles.normalizeHandTransform({
    ...baseCalibration,
    rotationCorrectionDeg: perturbedCorrection,
  }); // Produces the quaternion the real frame driver consumes after that one-slider edit.
  return axisOfRelative(
    finalRightQ(baseline.rotationQuaternion),
    finalRightQ(perturbed.rotationQuaternion),
  );
}

for (const singularCase of [
  { correction: { x: 0, y: 90, z: 0 }, pair: ['x', 'z'], label: 'Y=+90° must not collapse X onto Z' },
  { correction: { x: 90, y: 0, z: 0 }, pair: ['y', 'z'], label: 'X=+90° must not collapse Y onto Z' },
  { correction: { x: 0, y: 0, z: 90 }, pair: ['x', 'y'], label: 'Z=+90° must not collapse X onto Y' },
  { correction: { x: 120, y: -95, z: 70 }, pair: ['x', 'z'], label: 'mixed large corrections must keep X and Z physically distinct' },
]) {
  const axisA = renderedAxisResponse(singularCase.correction, singularCase.pair[0]); // Physical rendered-hand response to the first slider in this regression case.
  const axisB = renderedAxisResponse(singularCase.correction, singularCase.pair[1]); // Physical rendered-hand response to the second slider; must remain separate from axisA.
  assert(
    axisDotAbs(axisA, axisB) < 0.1,
    `${singularCase.label}; |axis dot|=${axisDotAbs(axisA, axisB).toFixed(6)}`,
  );
}

for (const axis of ['x', 'y', 'z']) {
  const response = renderedAxisResponse({ x: 0, y: 0, z: 0 }, axis, 20); // Confirms each solo control still behaves as a real single-axis rotation, not an arbitrary quaternion component.
  const expected = {
    x: rotateVectorByQuatForTest({ x: 1, y: 0, z: 0 }, baseCalibration.rotationBaseQuaternion),
    y: rotateVectorByQuatForTest({ x: 0, y: 1, z: 0 }, baseCalibration.rotationBaseQuaternion),
    z: rotateVectorByQuatForTest({ x: 0, y: 0, z: 1 }, baseCalibration.rotationBaseQuaternion),
  }[axis];
  assert(axisDotAbs(response, expected) > 0.999, `solo ${axis.toUpperCase()} correction must rotate about the preserved model-basis ${axis.toUpperCase()} axis`);
}
assert.match(configSource, /orthogonalCorrectionQuaternion/, 'hand calibration must use the gimbal-free orthogonal quaternion coordinate mapping');
assert.match(configSource, /Math\.tan\(numberOrZero\(correctionDeg\.x\) \* Math\.PI \/ 720\)/, 'X correction must use the quarter-angle stereographic quaternion coordinate');
assert.match(configSource, /rotationQuaternion = normalizeQuat\(multiplyQuat\(rotationBaseQuaternion, correctionQuaternion\)\)/, 'live correction must compose in the preserved hand-model basis without sequential XYZ multiplication');
assert.match(configSource, /rotationCorrectionDeg/, 'hand profiles must retain explicit visible XYZ correction values');
const legacyRotationVectorRefs = configSource.match(/rotationCorrectionVectorDeg/g) || [];
assert.strictEqual(legacyRotationVectorRefs.length, 2, 'retired rotation-vector storage may remain only as the one-shot migration read/delete pair');
assert.match(configSource, /legacyRotationVectorQuaternion\(legacyRaw\?\.rotationCorrectionVectorDeg \|\| \{\}\)/, 'migration must still read the retired rotation-vector field once to preserve old saves');
assert.match(configSource, /delete model\.handFromTool\.rotationCorrectionVectorDeg/, 'migration must delete the retired rotation-vector field after preserving its visible orientation');

const liveCalibrationStorage = new Map();
const liveCalibrationWindow = {
  SCRATCHBONES_CONFIG: {
    game: {
      appearanceEditor: { species: {} },
      assets: { pngPlaneAvatar: { proceduralFeet: { footScale: { default: 1 } } } },
    },
  },
  location: { pathname: '/docs/tools/attack-animation-editor/index.html' },
  document: { getElementById: id => id === 'toolSpriteSelect' ? { value: 'hatchet' } : null },
  HobunjiHandToolGrips: { gripModeForTool: () => null },
};
const liveCalibrationSandbox = {
  window: liveCalibrationWindow,
  location: liveCalibrationWindow.location,
  document: liveCalibrationWindow.document,
  localStorage: {
    getItem: key => liveCalibrationStorage.get(key) || null,
    setItem: (key, value) => liveCalibrationStorage.set(key, String(value)),
    removeItem: key => liveCalibrationStorage.delete(key),
  },
};
liveCalibrationWindow.localStorage = liveCalibrationSandbox.localStorage;
vm.runInNewContext(configSource, liveCalibrationSandbox, { filename: 'hand-model-profiles-live-calibration.js' });
vm.runInNewContext(gripModeSource, liveCalibrationSandbox, { filename: 'hand-grip-modes-live-calibration.js' });
const liveProfiles = liveCalibrationWindow.HobunjiHandModelProfiles;
const liveModes = liveCalibrationWindow.HobunjiHandGripModes;
const profileEvents = [];
liveProfiles.subscribe((_data, change) => profileEvents.push(change));
const sharedDefaultModels = liveProfiles.defaultData.models;
for (const modelKey of ['pachyderm', 'sloth', 'feline', 'parrot']) {
  const transform = sharedDefaultModels[modelKey].handFromTool;
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(transform.position)),
    expectedModelGripPositions[modelKey],
    `${modelKey} must expose its authored default hand grip position`,
  );
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(transform.rotationDeg)),
    { pitch: 0, yaw: 180, roll: 0 },
    `${modelKey} must inherit the Mao'ao-recalibrated child-local orientation`,
  );
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(transform.rotationCorrectionDeg)),
    { x: 0, y: 0, z: 0 },
    `${modelKey} shared baseline must start with zero correction coordinates`,
  );
}
const v3MigrationProbe = liveProfiles.clone();
v3MigrationProbe.alignmentPreset = 'all-species-direction-90--90-0-v3';
v3MigrationProbe.models.pachyderm.mirrorX = false; // A deliberately non-default handedness proves the v3→v4 calibration migration does not reset unrelated per-model setup.
for (const model of Object.values(v3MigrationProbe.models)) {
  model.handFromTool = {
    position: { x: -0.07, y: -0.13, z: 0.21 },
    rotationDeg: { pitch: 90, yaw: -90, roll: 0 },
  };
}
liveProfiles.replace(v3MigrationProbe);
for (const modelKey of ['pachyderm', 'sloth', 'feline', 'parrot']) {
  const transform = liveProfiles.data.models[modelKey].handFromTool;
  assert.strictEqual(transform.position.x, expectedModelGripPositions[modelKey].x, `${modelKey} v3→v4 migration must apply the authored grip X`);
  assert.strictEqual(transform.position.y, expectedModelGripPositions[modelKey].y, `${modelKey} v3→v4 migration must apply the authored grip Y`);
  assert.strictEqual(transform.position.z, expectedModelGripPositions[modelKey].z, `${modelKey} v3→v4 migration must apply the authored grip Z`);
  assert.strictEqual(transform.rotationDeg.pitch, 0, `${modelKey} v3→v4 migration must snap the recalibrated local pitch`);
  assert.strictEqual(transform.rotationDeg.yaw, 180, `${modelKey} v3→v4 migration must snap the recalibrated local yaw`);
  assert.strictEqual(transform.rotationDeg.roll, 0, `${modelKey} v3→v4 migration must snap the recalibrated local roll`);
}
assert.strictEqual(liveProfiles.data.models.pachyderm.mirrorX, false, 'v3→v4 calibration migration must preserve an existing per-model mirror choice');

const oldSharedGripProbe = liveProfiles.clone();
oldSharedGripProbe.alignmentPreset = 'all-species-maoao-local-0-180-0-v4';
oldSharedGripProbe.models.sloth.handFromTool.position = { x: -0.01, y: -0.07, z: 0.1 };
oldSharedGripProbe.models.parrot.handFromTool.position = { x: -0.01, y: -0.07, z: 0.1 };
liveProfiles.replace(oldSharedGripProbe);
assert.deepStrictEqual(JSON.parse(JSON.stringify(liveProfiles.data.models.sloth.handFromTool.position)), expectedModelGripPositions.sloth, 'untouched old sloth shared grip must migrate to the authored sloth grip offset');
assert.deepStrictEqual(JSON.parse(JSON.stringify(liveProfiles.data.models.parrot.handFromTool.position)), expectedModelGripPositions.parrot, 'untouched old parrot shared grip must migrate to the authored parrot grip offset');

const customSlothGripProbe = liveProfiles.clone();
customSlothGripProbe.models.sloth.handFromTool.position = { x: 0.123, y: -0.222, z: 0.333 };
liveProfiles.replace(customSlothGripProbe);
assert.deepStrictEqual(JSON.parse(JSON.stringify(liveProfiles.data.models.sloth.handFromTool.position)), { x: 0.123, y: -0.222, z: 0.333 }, 'custom sloth grip calibration must not be overwritten by the narrow default migration');
const beforeLiveCalibration = liveModes.effectiveFrameForModel('feline', 'palm-parallel');
liveProfiles.updateModelHandTransform('feline', transform => { transform.position.x += 0.5; });
const afterLivePosition = liveModes.effectiveFrameForModel('feline', 'palm-parallel');
assert.notStrictEqual(afterLivePosition.position.x, beforeLiveCalibration.position.x, 'store-backed position edit must immediately change the effective preview frame');
liveProfiles.updateModelHandTransform('feline', transform => { transform.rotationCorrectionDeg.z = 35; });
const afterLiveRotation = liveModes.effectiveFrameForModel('feline', 'palm-parallel');
assert(quatDotAbs(afterLivePosition.rotationQuaternion, afterLiveRotation.rotationQuaternion) < 0.999, 'store-backed rotation edit must immediately change the effective preview quaternion');
assert(profileEvents.some(change => change?.kind === 'hand-transform' && change?.modelKey === 'feline'), 'hand-transform updates must notify live preview subscribers');
const historyScaleBefore = Number(liveProfiles.data.models.feline.scale);
const historyPresetBefore = liveProfiles.data.modelScalePreset;
const historySnapshot = liveProfiles.clone();
liveProfiles.replace(historySnapshot);
assert.strictEqual(Number(liveProfiles.data.models.feline.scale), historyScaleBefore, 'profile snapshot restore must not multiply model scale');
assert.strictEqual(liveProfiles.data.modelScalePreset, historyPresetBefore, 'profile snapshot restore must preserve the current scale migration marker');
assert.doesNotMatch(gripModeSource, /profiles\.handTransformForSpecies\s*=/, 'Grip Mode must not monkey-patch the profile resolver');
assert.match(gripModeSource, /multiplyQuat\(modeQ, calibrationQ\)/, 'Grip Mode must compose before Hand Model Calibration');
assert.match(gripModeSource, /rotateVectorByQuat\(cp, modeQ\)/, 'calibration translation must be transformed by Grip Mode using ordinary rigid composition');

assert.doesNotMatch(configSource, /shoulderAimForSpecies|shoulderAimDefaults|DEFAULT_SHOULDER_AIM/, 'shoulder axis settings must no longer live in species/model profiles');
assert.match(configSource, /delete model\.shoulderAim/, 'legacy local hand profiles must strip obsolete model-level shoulderAim data');

// Shoulder point defaults are deliberately unauthored 0,0 for every current species/gender.
const shoulderSandbox = { window: {}, localStorage: sandbox.localStorage };
shoulderSandbox.window.localStorage = sandbox.localStorage;
vm.runInNewContext(shoulderPointConfigSource, shoulderSandbox, { filename: 'hand-shoulder-points.js' });
const shoulderPoints = shoulderSandbox.window.HobunjiHandShoulderPoints;
assert(shoulderPoints, 'manual shoulder point profile manager should install');
assert.strictEqual(shoulderPoints.coordinateSpace, 'portrait-200px');
for (const species of ['mao-ao','engh-sho','tletingan','mashtzarr','kenkari','rakakoan']) {
  for (const gender of ['male','female']) {
    for (const side of ['left','right']) {
      const point = shoulderPoints.pointFor(species, gender, side);
      assert.strictEqual(point.x, 0, `${species}/${gender}/${side} shoulder X should start at fallback sentinel 0`);
      assert.strictEqual(point.y, 0, `${species}/${gender}/${side} shoulder Y should start at fallback sentinel 0`);
      assert.strictEqual(shoulderPoints.isAuthored(point), false, '0,0 must mean automatic fallback');
    }
  }
}

assert.match(handSource, /authored origin/i, 'direct hand runtime must preserve the GLB authored origin');
assert.doesNotMatch(handSource, /solveTwoBoneArm|shoulderNode|upper_arm/, 'direct hand runtime must contain no arm-chain implementation');
assert.match(handSource, /THREE\.DoubleSide/, 'direct runtime must keep hand backface culling disabled');
assert.match(handSource, /animation-author.*esm\.sh\/three@\$\{version\}\/examples\/jsm\/loaders\/GLTFLoader\.js/s, 'Animation Author must use an absolute version-matched GLTFLoader module URL');
assert.match(handSource, /RIGHT_SHOULDER_AXIS_TWIST_DEG = 180/, 'right hand must twist 180 degrees around its shoulder-pointing local axis');
assert.match(handSource, /side === 'right'.*group\.rotation\.y = THREE\.MathUtils\.degToRad\(RIGHT_SHOULDER_AXIS_TWIST_DEG\)/, 'right-hand twist must be applied around visual local +Y without changing shoulder aim');
assert.match(handSource, /modelKey === 'parrot' && role === 'body'/, 'Kenkari-family modeled wing continuation must be identified independently of its talons');
assert.doesNotMatch(handSource, /depthWrite: !isParrotWingLayer/, 'bare portrait must not override physically foreground hand geometry');
assert.match(handSource, /HobunjiOverwearHandOcclusion\?\.create/, 'parrot hand attaches only an isolated owner clothing mask');
assert.match(handSource, /hobunjiPortraitOccludedWingLayer === true\) overwearOcclusion\?\.attach/, 'only the body/wing primitive receives clothing occlusion');
assert.match(handSource, /ownedMaterials\.every\(material => material\?\.userData\?\.hobunjiHandRole === 'body'\)/, 'the repository GLTFLoader\'s already-separated parrot body primitive must be tagged directly');
assert.match(handSource, /hobunjiPortraitOccludedWingLayer: true,[\s\S]*hobunjiOutlineOccluderDepthReplay: true,[\s\S]*layers\.enable\(OUTLINE_OCCLUDER_DEPTH_LAYER\)/, 'the body-colored parrot hand must join both shell rendering and the portrait-aware pre-shell depth replay');
assert.match(handSource, /registerDepthMesh\?\.\(child\)/, 'the parrot body primitive must register its material for colorless replay as well as joining layer 4');
assert.doesNotMatch(handSource, /hobunjiPortraitOccludedWingLayer: true, noOutline: true/, 'the visible body-colored parrot hand must not be excluded from shell rendering with its covered wing continuation');
assert.match(handOutlineSource, /hobunjiPortraitOccludedWingLayer === true\) return false/, 'portrait-occluded wing mesh must stay out of the held-object foreground replay');
assert.match(handSource, /group\.userData\.handModelKey = modelKey/, 'permanent GLB hand visuals must retain a marker that distinguishes them from same-named fallbacks');
assert.match(handOutlineSource, /const expectsGlb = !!debug\.glb/, 'outline parity should only wait for a permanent GLB when the hand profile actually configures one');
assert.match(handOutlineSource, /leftVisual\?\.userData\?\.handModelKey/, 'initial outline polling must distinguish the permanent left GLB from the temporary same-named fallback');
assert.match(handOutlineSource, /rightVisual\?\.userData\?\.handModelKey/, 'initial outline polling must distinguish the permanent right GLB from the temporary same-named fallback');
assert.doesNotMatch(handOutlineSource, /const leftLoaded = !!rig\.group\?\.getObjectByName\?\.\('left_hand_visual'\)/, 'same-named fallback presence must never terminate the initial GLB outline scan');

{
  // Behavioral regression for the actual bug: attach() exposes same-named fallback
  // visuals immediately, then replaces them asynchronously with the permanent GLBs.
  // The outline parity wrapper must keep polling through the fallback phase and hook
  // the replacement meshes once handModelKey proves the real models are present.
  const timeoutQueue = []; // Fake browser timer queue used to advance only the outline wrapper's bounded GLB poll.
  class TestMatrix4 {
    copy() { return this; }
    clone() { return new TestMatrix4(); }
  }
  function node(name, options = {}) {
    const value = {
      name,
      isMesh: !!options.isMesh,
      userData: { ...(options.userData || {}) },
      children: [],
      parent: null,
      material: null,
      geometry: null,
      layers: {
        mask: 0,
        enable(layer) { this.mask |= (1 << layer); },
      },
      add(child) {
        child.parent = this;
        this.children.push(child);
        return this;
      },
      traverse(visitor) {
        visitor(this);
        for (const child of this.children) child.traverse(visitor);
      },
      getObjectByName(target) {
        if (this.name === target) return this;
        for (const child of this.children) {
          const found = child.getObjectByName(target);
          if (found) return found;
        }
        return null;
      },
    };
    return value;
  }
  function visual(side, loaded) {
    const root = node(`${side}_hand_visual`, {
      userData: loaded ? { handModelKey: 'feline' } : {},
    });
    const mesh = node(`${side}_mesh`, { isMesh: true });
    root.add(mesh);
    return { root, mesh };
  }

  const leftSocket = node('left_hand_socket');
  const rightSocket = node('right_hand_socket');
  const leftCalibration = node('left_hand_calibration');
  const rightCalibration = node('right_hand_calibration');
  const leftFallback = visual('left', false);
  const rightFallback = visual('right', false);
  leftCalibration.add(leftFallback.root);
  rightCalibration.add(rightFallback.root);
  leftSocket.add(leftCalibration);
  rightSocket.add(rightCalibration);
  const rigGroup = node('test_hand_rig').add(leftSocket).add(rightSocket);
  const rig = {
    group: rigGroup,
    getDebug() { return { glb: 'assets/models/hands/hand_feline.glb', loadError: null }; },
    refreshModelProfile() {},
    dispose() {},
  };
  const fakeHands = { attach() { return rig; } };
  const outlineWindow = {
    THREE: { Matrix4: TestMatrix4, BackSide: -1 },
    ProceduralHandAttachments: fakeHands,
    setTimeout(callback) { timeoutQueue.push(callback); return timeoutQueue.length; },
  };
  vm.runInNewContext(handOutlineSource, { window: outlineWindow }, { filename: 'procedural-hand-outline-parity-behavior.js' });

  const attachedRig = fakeHands.attach();
  assert.strictEqual(attachedRig, rig, 'outline wrapper must preserve the original hand rig');
  assert.strictEqual(timeoutQueue.length, 1, 'same-named fallback hands must keep the initial GLB poll alive');
  assert.strictEqual(attachedRig.getDebug().outlineInitialGlbReady, false, 'fallback hands must not report permanent GLB readiness');

  const leftLoaded = visual('left', true);
  const rightLoaded = visual('right', true);
  leftCalibration.children = [];
  rightCalibration.children = [];
  leftCalibration.add(leftLoaded.root);
  rightCalibration.add(rightLoaded.root);
  timeoutQueue.shift()();

  assert.strictEqual(timeoutQueue.length, 0, 'polling should stop as soon as both permanent GLBs have been observed');
  assert.strictEqual(leftLoaded.mesh.userData.__hobunjiHandOutlineParity, true, 'replacement left GLB mesh must receive the outline matrix hook');
  assert.strictEqual(rightLoaded.mesh.userData.__hobunjiHandOutlineParity, true, 'replacement right GLB mesh must receive the outline matrix hook');
  assert.strictEqual(attachedRig.getDebug().outlineInitialGlbReady, true, 'diagnostics must confirm both permanent GLBs were hooked');
  assert.strictEqual(attachedRig.getDebug().outlineInitialGlbWaitTimedOut, false, 'successful async replacement must not report a timeout');
}
assert.match(handOutlineSource, /return 'occluder-depth'/, 'the parrot body primitive depth replay must be recognized as a secondary hand render pass');
assert.match(handOutlineSource, /lockedOccluderDepthDraws/, 'mobile diagnostics must confirm that the pre-shell hand depth replay uses the visible hand transform');
assert.match(driverSource, /placeHandWorld\?\.\('right'/, 'right hand must follow primary tool grip');
assert.match(driverSource, /const primarySocket = toolSocketWorld\(record, toolHolder, primaryGrip(?:, visualBasis)?\)/, 'frame driver must retain the raw weapon grip target before Grip Mode and hand-model calibration');
assert.match(driverSource, /const ownedHolder = record\?\.avatarRoot\?\.userData\?\.proceduralHandToolHolder/, 'hand socket resolution must distinguish actor-owned hostile holders from the player singleton');
assert.match(driverSource, /const playerOwnedHolder = !ownedHolder[\s\S]*toolHolder === gameDeps\.toolHolder/, 'only the actual player holder may consume WeaponToolStances\' singleton baked matrix');
assert.match(driverSource, /playerOwnedHolder[\s\S]*lastHolderMatrixWorld\?\.\(\)[\s\S]*: null/, 'hostile hands must resolve from their own holder hierarchy instead of the player baked matrix');
assert.match(driverSource, /placePaperHandGuideWorld\?\.\(primarySocket\.position, primarySocket\.quaternion\)[\s\S]*handSocketAfterGripMode\(record, primarySocket\)/, 'locked paper hand must be placed on the raw target before Grip Mode moves the socket');
assert.match(handSource, /right_hand_paper_reference_socket/, 'paper-hand reference must own a socket separate from the calibrated right-hand socket');
assert.match(handSource, /const calibration = new THREE\.Group\(\);[\s\S]*calibration\.name = `\$\{side\}_hand_calibration`/, 'each hand socket must own a dedicated child calibration node');
assert.match(handSource, /rec\.calibration\.add\(visual\)/, 'rendered hand visuals must live below the calibration child, not directly on the shoulder-owned socket');
assert.match(handSource, /applyToolCalibration\(side, null\)/, 'free-hand fallback must disable held-item calibration without rebuilding the GLB');
assert.match(handSource, /function placeHandWorld\(side, worldPosition, worldQuaternion, modelCalibration = null\)[\s\S]*applyToolCalibration\(side, modelCalibration\)/, 'held-item placement must apply the exact calibration supplied by the frame driver');
assert.match(driverSource, /function modelCalibrationForRecord\(record\)[\s\S]*const modelKey = modelKeyForRecord\(record\)/, 'frame driver must use one authoritative selected model identity for calibration');
assert.match(driverSource, /const modelCalibration = modelCalibrationForRecord\(record\)[\s\S]*placeHandWorld\?\.\('right', primary\.position, primary\.quaternion, modelCalibration\)/, 'right-hand placement must pass the selected model calibration explicitly into the rig');
assert.doesNotMatch(handSource, /function normalizedToolCalibration\(|syncToolCalibration\(|setToolCalibrationEnabled\(/, 'attachment rig must not maintain a second species-resolved calibration path');
assert.doesNotMatch(shoulderAimSource, /toolCalibrationLocal|hand_calibration/, 'shoulder-follow must not read or write the model-calibration child at all');
assert.match(shoulderAimSource, /localTargetDirection\.copy\(targetDirection\)\.applyQuaternion\(inverseAuthoredQuaternion\)/, 'shoulder-follow must transform the target into the authored generic hand-socket basis before solving local hinges');
assert.match(shoulderAimSource, /calibrationOwnership: 'read-only-anatomical-basis'/, 'shoulder diagnostics must make the ownership boundary visible');
assert.match(handSource, /lockedTo: 'raw-primary-grip-frame-before-grip-mode-and-hand-model-calibration'/, 'paper-hand diagnostics must identify the raw target before both downstream hand layers');
assert.match(editorUiSource, /id="handModelCalibrationTab"/, '3D hand editor must expose a dedicated Calibrate GLB tab');
assert.match(editorUiSource, /No attack animation, tool transform, Grip Mode, shoulder targeting, character-facing rotation, or animation-derived hand transform/, 'calibration tab must explicitly exclude the normal animation transform stack');
assert.match(driverSource, /function inHandCalibrationMode\(\)[\s\S]*HobunjiAttackEditorHandCalibrationMode\?\.active === true/, 'frame driver must have an explicit isolated calibration mode');
assert.match(driverSource, /function syncCalibrationWorkspace\(record,[\s\S]*worldQuaternion\.identity\(\)[\s\S]*placeCalibrationPreviewWorld/, 'calibration mode must use a fixed neutral world quaternion instead of an animation/tool frame');
assert.match(driverSource, /if \(inHandCalibrationMode\(\)\) \{[\s\S]*syncCalibrationWorkspace\(record\)/, 'render-time hand authority must remain on the calibration workspace while that tab is active');
assert.match(handSource, /function placeCalibrationPreviewWorld\(worldPosition, worldQuaternion, modelCalibration = null\)/, 'attachment rig must expose a dedicated calibration placement path that bypasses placeHandWorld wrappers');
assert.match(handSource, /sockets\.left\.socket\.visible = false/, 'calibration workspace must hide the unrelated left hand');
assert.match(handSource, /calibrationMode \? -1 : \(sourceIsLeft \? -1 : 1\)/, 'calibration paper handedness must stay fixed while GLB mirror settings change only the model');
assert.match(handSource, /calibrationMode \? \(Number\(values\.speciesScale\) \|\| 1\) : \(Number\(values\.effectiveScale\) \|\| 1\)/, 'calibration paper size must exclude model scale so GLB scale can be judged against it');
assert.match(scaleFreeHandSource, /scaleFreePlaceHandWorld\(side, worldPosition, worldQuaternion, modelCalibration = null\)[\s\S]*applyToolCalibration\?\.\(side, modelCalibration\)/, 'scale-free wrapper must forward and apply the fourth model-calibration argument');
assert.match(shoulderAimSource, /shoulderAimPlaceHandWorld\(side, worldPosition, worldQuaternion, modelCalibration = null, gripInfluence = 1\)[\s\S]*originalPlaceHandWorld\(side, worldPosition, worldQuaternion, modelCalibration\)/, 'shoulder wrapper must forward the fourth model-calibration argument unchanged');
assert.match(gripConfigSource, /secondarySpanBlendWorld\(side, worldPosition, worldQuaternion, modelCalibration = null[^)]*\)[\s\S]*originalPlaceHandWorld\(side, worldPosition, worldQuaternion, modelCalibration\)/, 'off-hand span wrapper must forward the fourth model-calibration argument unchanged');
assert.match(gripConfigSource, /if \(rig\.blendsGripBeforeShoulderAim\)[\s\S]*?return originalPlaceHandWorld\(side, worldPosition, worldQuaternion, modelCalibration, influence\)/, 'offhand grip influence must reach the shared wrist solver rather than overwrite its result');
assert.match(shoulderAimSource, /socket\.position\.lerp\(leftIdlePosition, 1 - influence\);[\s\S]*?socket\.quaternion\.slerp\(leftIdleQuaternion, 1 - influence\);[\s\S]*?captureAuthoredBase\(side\);[\s\S]*?aimSide\(side\);/, 'the final blended hand pose must be constrained, not the unblended endpoint');
assert.match(attackEditorSource, /setHandCalibrationPresentation\(active\)[\s\S]*toolBase\.visible = !handCalibrationPresentationActive/, 'calibration tab must hide the animation-derived held-item presentation');
assert.match(attackEditorSource, /if \(handCalibrationPresentationActive\) return;[\s\S]*const action = currentAction\(\)/, 'calibration tab must suppress hitbox/combat overlays');

assert.match(driverSource, /secondaryGripForTool/, 'driver must support an optional second grip');
assert.match(driverSource, /applyFallbackSide\(record, 'left'\)/, 'left hand must use locomotion fallback on one-handed tools');
assert.match(driverSource, /profile: options\.profile \|\| null/, 'avatar profile must be retained for post-build shoulder scanning');
assert.match(driverSource, /profile: record\.profile/, 'hand attachment must receive the original avatar profile');
assert.match(driverSource, /function liftHeldItemIntoReach\(record, target, scratch\)/,
  'held-item presentation must move the object with its wrist when the grip exceeds anatomical reach');
assert.doesNotMatch(driverSource, /clampDeltaWorld|adjustedTool/,
  'held tool/weapon grip positions must remain authored, not clamped independently of their artwork');
const garanki = npcDatabase.npcs.find(npc => npc.id === 'garanki_gabu');
assert(!garanki?.tags?.includes('child'), 'Garanki must not carry the shared child avatar/anatomy scale marker');
assert.strictEqual(garanki.ageBand, 'adult', 'Garanki adult classification must remain visible in authoring tools');
const pngAvatarSandbox = { window: { SCRATCHBONES_CONFIG: { game: { appearanceEditor: { species: {} }, assets: { pngPlaneAvatar: { portraitScaleBySpecies: { 'mao-ao': 1, 'engh-sho': { default: 0.95, male: 1.1, female: 0.9 } }, childScaleMultiplier: 0.5, childMarkers: { roles: ['child'], tags: ['child'] } } } } } } }; // Mirrors legacy and gender-specific production scales without constructing Three.js meshes.
vm.runInNewContext(pngAvatarSource, pngAvatarSandbox, { filename: 'png-plane-avatar.js' });
assert.strictEqual(pngAvatarSandbox.window.PNGPlaneAvatar.avatarScaleMultiplierFor({ npcRecord: garanki }), 1, 'Garanki must resolve to ordinary adult anatomy scale');
assert.strictEqual(pngAvatarSandbox.window.PNGPlaneAvatar.avatarScaleMultiplierFor({ speciesId: 'engh-sho', gender: 'male' }), 1.1, 'male portrait scale must resolve independently');
assert.strictEqual(pngAvatarSandbox.window.PNGPlaneAvatar.avatarScaleMultiplierFor({ speciesId: 'engh-sho', gender: 'female' }), 0.9, 'female portrait scale must resolve independently');
assert.match(furnitureAuthorSource, /seatedPortraitScaleMultiplier\(species,gender\)/, 'furniture avatar fallback must accept gender-specific portrait scales');
assert.match(furnitureAuthorSource, /entry\[String\(gender\|\|''\).*\?\?entry\.default/, 'furniture avatar fallback must preserve the species default when a gender override is absent');
assert.match(proceduralFeetSource, /__HobunjiProceduralFeetDocsBase/, 'nested author tools must provide an explicit docs root to the gameplay feet runtime');
assert.match(proceduralFeetSource, /function loaderForThree/, 'shoulder-rig feet must load their actual GLBs with the author preview’s Three.js version');

const gripSandbox = { window: { requestAnimationFrame: () => 0 }, localStorage: sandbox.localStorage };
gripSandbox.window.localStorage = sandbox.localStorage;
vm.runInNewContext(gripConfigSource, gripSandbox, { filename: 'hand-tool-grips.js' });
const snapTestQuat = (() => {
  const d = Math.PI / 180;
  const qYaw = { x: 0, y: Math.sin(12.34 * d / 2), z: 0, w: Math.cos(12.34 * d / 2) };
  const qPitch = { x: Math.sin(9.22 * d / 2), y: 0, z: 0, w: Math.cos(9.22 * d / 2) };
  const qRoll = { x: 0, y: 0, z: Math.sin(-177.34 * d / 2), w: Math.cos(-177.34 * d / 2) };
  const multiply = (a, b) => ({
    x: a.w*b.x + a.x*b.w + a.y*b.z - a.z*b.y,
    y: a.w*b.y - a.x*b.z + a.y*b.w + a.z*b.x,
    z: a.w*b.z + a.x*b.y - a.y*b.x + a.z*b.w,
    w: a.w*b.w - a.x*b.x - a.y*b.y - a.z*b.z,
  });
  return multiply(multiply(qYaw, qPitch), qRoll);
})();
const snappedDumpRotation = sandbox.window.HobunjiHandModelProfiles.snapQuaternionToRightAngles(snapTestQuat);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(snappedDumpRotation.rotationDeg)),
  { pitch: 0, yaw: 0, roll: -180 },
  'mao-ao dump local calibration 9.22/12.34/-177.34 must snap exactly to child-local 0/0/-180',
);
const grips = gripSandbox.window.HobunjiHandToolGrips;
assert(grips, 'secondary grip config manager should be installed');
const sharedHatchetRotation = { pitch: 90, yaw: -90, roll: 0 };
for (const toolKey of ['hatchet','hoe','bshuakauitl','pickshovel','daggersword','plainssword','dagger','kylie','warcleaver','fishingspear','fishingmace']) {
  const grip = grips.authoredPrimaryGripForTool(toolKey);
  assert.strictEqual(grip.position.x, -0.04, `${toolKey} must inherit hatchet's authored primary-grip X`);
  assert.strictEqual(grip.position.y, -0.04, `${toolKey} must inherit hatchet's authored primary-grip Y`);
  assert.deepStrictEqual(
    JSON.parse(JSON.stringify(grip.rotationDeg)),
    sharedHatchetRotation,
    `${toolKey} must inherit hatchet's primary-grip rotation`,
  );
}
assert.strictEqual(grips.data.rangedGripPreset, 'melee-ranged-split-20260921-v8-spear-end-flip-mirrored', 'Committed grip data must advertise the mirrored end-flip ranged-grip revision.');
assert.strictEqual(grips.toolScaleForTool('dagger'), 0.75, 'Dagger must use the latest editor-authored 0.75 base scale, independent of species height.');
assert.strictEqual(grips.heightMultiplierForTool('dagger'), 0, 'Dagger must not use height-based prescaling by default.');
assert.strictEqual(grips.toolScaleForTool('fishingmace'), 0.9, 'Fishing mace retains the latest authored base scale.');
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'melee').position.z, -0.09, 'Dagger melee grip keeps its authored blade-side Z.');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').position)),
  { x: 0, y: -0.05, z: -0.28 },
  'Dagger ranged grip must use the mirrored end-flip hand target independently of melee.',
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').rotationDeg)),
  sharedHatchetRotation,
  'Dagger ranged grip keeps the authored 90/-90/0 item-local rotation.',
);

assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('fishingspear', 'melee').position)),
  { x: -0.04, y: -0.04, z: 0 },
  'Fishing spear fixed melee grip must use the October 7 editor export.',
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position)),
  { x: 0.04, y: -0.04, z: 0.1522 },
  'Fishing spear ranged grip must mirror both nonzero in-plane coordinates across the visible 180-degree Tool End Flip.',
);

const daggerThrowWindupSpinRad = -0.49 * Math.PI * 2 * 2.5; // Runtime Windup endpoint: 1.225 turns (441°) from the generic Spin Throw.
const daggerThrowPivot = grips.spinPivotOffsetForTool('dagger', daggerThrowWindupSpinRad, 'ranged');
const daggerAuthoredRangedGrip = grips.authoredPrimaryGripForTool('dagger', 'ranged').position;
const spinCos = Math.cos(daggerThrowWindupSpinRad);
const spinSin = Math.sin(daggerThrowWindupSpinRad);
const daggerRotatedGrip = {
  x: daggerAuthoredRangedGrip.x * spinCos + daggerAuthoredRangedGrip.z * spinSin,
  y: daggerAuthoredRangedGrip.y,
  z: -daggerAuthoredRangedGrip.x * spinSin + daggerAuthoredRangedGrip.z * spinCos,
};
assert(Math.abs(daggerThrowPivot.x + daggerRotatedGrip.x - daggerAuthoredRangedGrip.x) < 1e-12, 'throw-spin X pivot must keep the dagger handle on its authored hand target through Windup');
assert(Math.abs(daggerThrowPivot.z + daggerRotatedGrip.z - daggerAuthoredRangedGrip.z) < 1e-12, 'throw-spin Z pivot must keep the dagger handle on its authored hand target through Windup');
const hatchetThrowPivot = grips.spinPivotOffsetForTool('hatchet', daggerThrowWindupSpinRad, 'ranged'); // Uses the same Spin Throw Windup angle to compare the centered-ish axe grip against the offset dagger.
const hatchetAuthoredRangedGrip = grips.authoredPrimaryGripForTool('hatchet', 'ranged').position; // Used to prove the shared helper fixes the axe grip without special-casing dagger geometry.
const hatchetRotatedGrip = { // Reconstructs R(P) independently so the helper is checked against its geometric contract.
  x: hatchetAuthoredRangedGrip.x * spinCos + hatchetAuthoredRangedGrip.z * spinSin,
  y: hatchetAuthoredRangedGrip.y,
  z: -hatchetAuthoredRangedGrip.x * spinSin + hatchetAuthoredRangedGrip.z * spinCos,
};
assert(Math.abs(hatchetThrowPivot.x + hatchetRotatedGrip.x - hatchetAuthoredRangedGrip.x) < 1e-12, 'throw-spin X pivot must also keep the axe grip fixed through Windup');
assert(Math.abs(hatchetThrowPivot.z + hatchetRotatedGrip.z - hatchetAuthoredRangedGrip.z) < 1e-12, 'throw-spin Z pivot must also keep the axe grip fixed through Windup');
const daggerPivotDistance = Math.hypot(daggerThrowPivot.x, daggerThrowPivot.z); // Used to make the regression sensitive to the dagger's visibly large off-center orbit.
const hatchetPivotDistance = Math.hypot(hatchetThrowPivot.x, hatchetThrowPivot.z); // Used as the centered-ish control case for the same shared spin angle.
assert(daggerPivotDistance > hatchetPivotDistance * 4, 'far-offset dagger grip must require substantially more pivot compensation than the centered-ish axe grip');

const spearThrowWindupSpinRad = Math.PI / 2 - 0.49 * Math.PI * 2 * 2.5; // Fishing spear's dedicated +90° spin basis evaluated at the same Windup endpoint.
const spearThrowPivot = grips.spinPivotOffsetForTool('fishingspear', spearThrowWindupSpinRad, 'ranged');
const spearAuthoredRangedGrip = grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position;
const spearSpinCos = Math.cos(spearThrowWindupSpinRad);
const spearSpinSin = Math.sin(spearThrowWindupSpinRad);
const spearRotatedGrip = {
  x: spearAuthoredRangedGrip.x * spearSpinCos + spearAuthoredRangedGrip.z * spearSpinSin,
  y: spearAuthoredRangedGrip.y,
  z: -spearAuthoredRangedGrip.x * spearSpinSin + spearAuthoredRangedGrip.z * spearSpinCos,
};
assert(Math.abs(spearThrowPivot.x + spearRotatedGrip.x - spearAuthoredRangedGrip.x) < 1e-12, 'special +90-degree spear spin must keep the mirrored ranged-grip X fixed through Windup');
assert(Math.abs(spearThrowPivot.z + spearRotatedGrip.z - spearAuthoredRangedGrip.z) < 1e-12, 'special +90-degree spear spin must keep the mirrored ranged-grip Z fixed through Windup');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.spinPivotOffsetForTool('dagger', 0, 'ranged'))),
  { x: 0, y: 0, z: 0 },
  'zero throw spin must add no visual translation, preserving the snug idle dagger grip',
);

const preSpearMirrorSnapshot = grips.clone();
const preSpearMirrorDraft = grips.clone();
preSpearMirrorDraft.rangedGripPreset = 'melee-ranged-split-20260920-v7-end-flip-mirrored';
delete preSpearMirrorDraft.longHaftGripPreset;
preSpearMirrorDraft.tools.fishingspear.rangedPrimaryGrip.position.x = -0.04;
preSpearMirrorDraft.tools.fishingspear.rangedPrimaryGrip.position.z = 0;
grips.replace(preSpearMirrorDraft);
assert.strictEqual(grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position.x, 0.04, 'Untouched v7 fishing-spear ranged X must migrate to the corrected end-flipped side.');
assert.strictEqual(grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position.z, 0.1522, 'Pre-long-haft fishing-spear ranged Z must migrate to the mirrored measured wood-section center.');
const customPreSpearMirrorDraft = grips.clone();
customPreSpearMirrorDraft.rangedGripPreset = 'melee-ranged-split-20260920-v7-end-flip-mirrored';
delete customPreSpearMirrorDraft.longHaftGripPreset;
customPreSpearMirrorDraft.tools.fishingspear.rangedPrimaryGrip.position.x = 0.11;
customPreSpearMirrorDraft.tools.fishingspear.rangedPrimaryGrip.position.z = 0;
grips.replace(customPreSpearMirrorDraft);
assert.strictEqual(grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position.x, 0.11, 'Artist-authored pre-v8 fishing-spear ranged X must not be overwritten by the default migration.');
assert.strictEqual(grips.authoredPrimaryGripForTool('fishingspear', 'ranged').position.z, 0.1522, 'Artist-authored old ranged X still receives the independent measured long-haft Z migration.');
grips.replace(preSpearMirrorSnapshot);

const unsplitSnapshot = grips.clone();
grips.mutate(data => {
  data.tools.dagger.rangedPrimaryGrip.position.z = 0.31;
  data.tools.dagger.rangedPrimaryGrip.rotationDeg.roll = 180;
});
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'melee').position.z, -0.09, 'Editing ranged dagger Z must not alter its melee grip.');
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'ranged').position.z, 0.31, 'Ranged dagger Z must remain independently authorable.');
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'melee').rotationDeg.roll, 0, 'Editing ranged dagger rotation must not alter melee rotation.');
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'ranged').rotationDeg.roll, 180, 'Ranged dagger rotation can still be edited independently.');
grips.replace(unsplitSnapshot);

const oldRangedGripDraft = grips.clone();
delete oldRangedGripDraft.rangedGripPreset;
oldRangedGripDraft.tools.dagger.toolScale = 1;
delete oldRangedGripDraft.tools.dagger.rangedPrimaryGrip;
delete oldRangedGripDraft.tools.dagger.rangedSecondaryGripSpan;
delete oldRangedGripDraft.tools.dagger.rangedGripMode;
grips.replace(oldRangedGripDraft);
assert.strictEqual(grips.toolScaleForTool('dagger'), 1, 'Pre-split saved dagger drafts retain their explicitly stored shared scale.');
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'ranged').position.z, -0.09, 'Pre-split saved dagger drafts with no ranged metadata still clone melee rather than inventing a ranged edit.');

const v1AutoGuessDraft = grips.clone();
v1AutoGuessDraft.rangedGripPreset = 'melee-ranged-split-20260920-v1';
v1AutoGuessDraft.tools.dagger.toolScale = 0.55;
v1AutoGuessDraft.tools.dagger.rangedPrimaryGrip = { position: { x: -0.04, y: -0.04, z: 0.28 }, rotationDeg: { ...sharedHatchetRotation } };
grips.replace(v1AutoGuessDraft);
assert.strictEqual(grips.toolScaleForTool('dagger'), 0.55, 'Untouched short-lived v1 dagger auto-scale must migrate to the final authored scale.');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').position)),
  { x: 0, y: -0.05, z: -0.28 },
  'Untouched short-lived v1 dagger auto-grip must migrate to the final mirrored ranged target.',
);

const v4CloneDraft = grips.clone();
v4CloneDraft.rangedGripPreset = 'melee-ranged-split-20260920-v4-editor-authored';
v4CloneDraft.tools.dagger.toolScale = 1;
v4CloneDraft.tools.dagger.rangedPrimaryGrip = { position: { x: -0.04, y: -0.04, z: -0.09 }, rotationDeg: { ...sharedHatchetRotation } };
grips.replace(v4CloneDraft);
assert.strictEqual(grips.toolScaleForTool('dagger'), 0.55, 'Untouched v4 melee-clone dagger scale must migrate to the authored 0.55 value.');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').position)),
  { x: 0, y: -0.05, z: -0.28 },
  'Untouched v4 melee-clone ranged dagger target must migrate to the mirrored ranged target.',
);

const v5EndFlipDraft = grips.clone();
v5EndFlipDraft.rangedGripPreset = 'melee-ranged-split-20260920-v5-authored-values';
v5EndFlipDraft.tools.dagger.toolScale = 0.55;
v5EndFlipDraft.tools.dagger.rangedPrimaryGrip = { position: { x: 0, y: -0.05, z: -0.3 }, rotationDeg: { ...sharedHatchetRotation } };
grips.replace(v5EndFlipDraft);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').position)),
  { x: 0, y: -0.05, z: -0.28 },
  'Untouched v5 ranged dagger target must migrate from the pre-correction Z to the final mirrored Z.',
);

const v6MirroredTrialDraft = grips.clone();
v6MirroredTrialDraft.rangedGripPreset = 'melee-ranged-split-20260920-v6-end-flip-adjusted';
v6MirroredTrialDraft.tools.dagger.toolScale = 0.55;
v6MirroredTrialDraft.tools.dagger.rangedPrimaryGrip = { position: { x: 0, y: -0.05, z: 0.28 }, rotationDeg: { ...sharedHatchetRotation } };
grips.replace(v6MirroredTrialDraft);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('dagger', 'ranged').position)),
  { x: 0, y: -0.05, z: -0.28 },
  'Untouched v6 +0.28 dagger trial must migrate to the opposite mirrored Z.',
);

const customV5Draft = grips.clone();
customV5Draft.rangedGripPreset = 'melee-ranged-split-20260920-v5-authored-values';
customV5Draft.tools.dagger.rangedPrimaryGrip.position.z = -0.22;
grips.replace(customV5Draft);
assert.strictEqual(grips.authoredPrimaryGripForTool('dagger', 'ranged').position.z, -0.22, 'Custom v5 ranged dagger edits must not be overwritten by the narrow migration.');

const oldRotationDraft = grips.clone();
delete oldRotationDraft.primaryRotationPreset;
oldRotationDraft.tools.hatchet.primaryGrip.position = { x: 0.123, y: -0.456, z: 0.789 };
oldRotationDraft.tools.hatchet.primaryGrip.rotationDeg = { pitch: 11, yaw: 22, roll: 33 };
oldRotationDraft.tools.kylie.primaryGrip.position = { x: -0.222, y: -0.333, z: 0.444 };
oldRotationDraft.tools.kylie.primaryGrip.rotationDeg = { pitch: -44, yaw: -55, roll: -66 };
const oldHatchetScale = oldRotationDraft.tools.hatchet.toolScale;
const oldHatchetSpan = JSON.parse(JSON.stringify(oldRotationDraft.tools.hatchet.secondaryGripSpan));
grips.replace(oldRotationDraft);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('hatchet').position)),
  { x: -0.04, y: -0.04, z: 0.789 },
  'hatchet-example migration must replace X/Y while preserving authored Z',
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('hatchet').rotationDeg)),
  sharedHatchetRotation,
  'old grip drafts must migrate hatchet to the canonical hatchet rotation',
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('kylie').position)),
  { x: -0.04, y: -0.04, z: 0.444 },
  'hatchet-example migration must preserve each other weapon\'s Z while replacing X/Y',
);
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.authoredPrimaryGripForTool('kylie').rotationDeg)),
  sharedHatchetRotation,
  'old grip drafts must migrate every weapon to the hatchet rotation',
);
assert.strictEqual(grips.toolScaleForTool('hatchet'), oldHatchetScale, 'hatchet-example migration must preserve tool scale');
assert.deepStrictEqual(
  JSON.parse(JSON.stringify(grips.data.tools.hatchet.secondaryGripSpan)),
  oldHatchetSpan,
  'hatchet-example migration must preserve the off-hand span',
);
assert.strictEqual(grips.secondaryGripForTool('hatchet'), null, 'hatchet must start with its second-hand grip disabled');
assert.strictEqual(grips.secondaryGripForTool('bronzehoe'), null, 'hoe must start with its second-hand grip disabled');
assert.strictEqual(grips.secondaryGripForTool('pickshovel'), null, 'other tools must remain one-handed unless authored');
const authoredHatchetGrip = grips.authoredPrimaryGripForTool('hatchet');
const effectiveHatchetGrip = grips.primaryGripForTool('hatchet');
const hatchetGripScale = grips.toolScaleForTool('hatchet');
assert.strictEqual(effectiveHatchetGrip.position.x, authoredHatchetGrip.position.x * hatchetGripScale, 'primary grip target X must scale with the visible weapon instead of moving the weapon back to the hand');
assert.strictEqual(effectiveHatchetGrip.position.y, authoredHatchetGrip.position.y * hatchetGripScale, 'primary grip target Y must scale with the visible weapon');
assert.strictEqual(effectiveHatchetGrip.position.z, authoredHatchetGrip.position.z * hatchetGripScale, 'primary grip target Z must scale with the visible weapon');
assert.match(gripConfigSource, /function primaryGripForTool\(value, context = currentGripContext\(\), identity = null\)/, 'primary grip API must resolve an explicit melee/ranged context plus optional character identity.');
assert.match(gripConfigSource, /function spinPivotOffsetForTool\(value, angleRad, context = 'ranged'\)[\s\S]*return \{ x: x - rotatedX, y: 0, z: z - rotatedZ \}/, 'shared throw-spin pivot must translate the visual by P - R(P) around the authored primary grip.');
assert.match(gripConfigSource, /primaryGripFieldForContext[\s\S]*rangedPrimaryGrip/, 'ranged primary grip must be stored independently from melee primaryGrip.');
assert.match(driverSource, /const gripContext = currentGripContext\(record\)[\s\S]*const scaleIdentity = \{ speciesId: record\.speciesId, gender: record\.gender[^}]*\}[\s\S]*primaryGripForTool\(toolKey, gripContext, scaleIdentity\)[\s\S]*secondaryGripForTool\(toolKey, gripContext, scaleIdentity\)/, 'runtime hand driver must switch both hands to the active actor\'s melee\/ranged grip metadata at the same character-height scale as the weapon.');
assert.match(directEditorSource, /id="handGripContextSelect"[\s\S]*Melee grip[\s\S]*Ranged grip/, 'Attack Editor must expose an explicit Melee/Ranged grip-set selector.');
assert.match(gripConfigSource, /grip authoring moves the RIGHT HAND to that frame and never inverse-moves the weapon/, 'shared grip contract must keep weapon animation authoritative');
assert.doesNotMatch(gripConfigSource, /function primaryGripForTool\(\) \{ return identityTransform\(\); \}/, 'primary hand target must no longer be discarded at runtime');

assert.match(gripModeSource, /palm-parallel/, 'palm-parallel grip mode must remain');
assert.match(gripModeSource, /palm-perpendicular/, 'palm-perpendicular grip mode must remain');
assert.match(gripModeSource, /'palm-perpendicular'[\s\S]*rotationDeg:\s*Object\.freeze\(\{\s*pitch:\s*0,\s*yaw:\s*0,\s*roll:\s*-90\s*\}\)/, 'palm-perpendicular must rotate around the weapon\'s own Z (shaft) axis, not local X');
assert.match(gripModeSource, /normalizedCalibration\.rotationQuaternion/, 'grip composition must consume the authoritative quaternion-native hand calibration');
assert.match(gripModeSource, /const rotationQuaternion = normalizeQuat\(multiplyQuat\(modeQ, calibrationQ\)\)/, 'Grip Mode must compose before Hand Model Calibration without Euler re-entry');
assert.doesNotMatch(gripModeSource, /targetRotation\s*=\s*\{[\s\S]*br\.pitch/, 'grip mode must not add calibration Euler channels at the X=90° singularity');
assert.match(inverseEditorSource, /rotationCorrectionDeg\[field\.key\]/, 'Attack Editor hand-model rotation controls must author fixed-basis XYZ corrections');
assert.match(inverseEditorSource, /GLB local X rotation correction°/, 'calibration rotation UI must explicitly present GLB-local axes');
assert.match(inverseEditorSource, /Snap local rotation to 90°/, 'calibration tab must expose a local right-angle snap control');
assert.match(inverseEditorSource, /rotationBaseQuaternion = \{ \.\.\.snapped\.quaternion \}/, 'right-angle snap must bake the snapped child-local quaternion as the new model base');
assert.match(inverseEditorSource, /rotationCorrectionDeg = \{ x: 0, y: 0, z: 0 \}/, 'right-angle snap must zero correction coordinates after baking the final local orientation');
assert.match(inverseEditorSource, /Reads the calibration CHILD's local quaternion only/, 'user-facing orientation display must explicitly exclude parent/world rotation');
assert.doesNotMatch(inverseEditorSource, /transform\.rotationDeg\[field\.key\]\s*=\s*value/, 'Attack Editor must never directly edit the legacy singular Euler orientation');
assert.match(gripEditorSource, /handGripModeSelect/, 'Attack Editor must keep the grip-mode dropdown');
assert.match(gripEditorSource, /JSON\.parse\(jsonView\.value\)/, 'grip export must compose with later JSON extensions instead of bypassing them');
assert.match(directEditorSource, /handSecondaryGripEnabled/, 'Attack Editor must expose secondary grip enablement');
assert.match(directEditorSource, /handSecondaryGripPositionFields/, 'Attack Editor must expose secondary grip position');
assert.match(directEditorSource, /handSecondaryGripRotationFields/, 'Attack Editor must expose secondary grip orientation');
assert.match(directEditorSource, /blue marker is where the right hand is being told to grip/i, 'Attack Editor must explain the blue weapon marker as a right-hand target');
assert.match(directEditorSource, /X rotation°/, 'grip orientation must use X/Y/Z rotation labels instead of pitch/yaw/roll terminology');
assert.match(directEditorSource, /weapon will not move/i, 'grip picking must make its hand-moving semantics explicit');

assert.match(editorUiSource, /GLB size \/ handedness[\s\S]*Model scale/, 'editor must retain model-scale authoring inside the dedicated GLB calibration tab');
assert.match(editorUiSource, /hand-model-profiles\.json/, 'editor must retain reusable hand profile export');
assert.match(heldSource, /hand-shoulder-points\.js/, 'bootstrap must load manual shoulder coordinates');
assert.match(heldSource, /hand-shoulder-pose-profiles\.js/, 'bootstrap must load individually-authored animation shoulder profiles');
assert.match(heldSource, /hand-shoulder-pose-runtime\.js/, 'bootstrap must load per-pose interpolation before hand aiming');
assert.match(heldSource, /portrait-hand-shoulder-scan-species\.js/, 'bootstrap must let fallback scans resolve by species/gender');
assert.match(heldSource, /procedural-hand-attachments\.js/, 'bootstrap must load the direct hand runtime');
assert.match(heldSource, /hand-tool-grips\.js/, 'bootstrap must load tool grip sockets');
assert.match(heldSource, /procedural-hand-shoulder-aim\.js/, 'bootstrap must load hand-only shoulder compass');
assert.match(heldSource, /attack-editor-hand-shoulder-controls\.js/, 'Attack Editor must load per-pose shoulder and arm-preview controls');
assert.match(heldSource, /attack-editor-history\.js/, 'Attack Editor bootstrap must load global Undo/Redo after hand/grip extensions');
assert.match(heldSource, /weapon-png-scale\.js/, 'game bootstrap must load baseline weapon PNG scaling');
assert.doesNotMatch(heldSource, /portrait-arm-compass\.js|procedural-hand-compass-aim\.js/, 'scrapped rotating-arm compass must not return to bootstrap');
assert.doesNotMatch(heldSource, /arm-bones\.js|procedural-arm-animation\.js|portrait-biceps|forearm-follow|arm-length/, 'bootstrap must not load deleted arm systems');
assert.match(bridgeSource, /ProceduralHandAttachments\?\.installGameRuntime/, 'gameplay dependency bridge must target direct hands');

// Fallback shoulder detection: largest connected mass -> top third -> recropped bounds center.
assert.match(shoulderScanSource, /largestOpaqueComponent/, 'fallback must isolate the main connected opaque arm mass');
assert.match(shoulderScanSource, /recropTopThird/, 'fallback must crop main mass to its top third');
assert.match(shoulderScanSource, /\(bounds\.minX \+ bounds\.maxX\) \/ 2/, 'fallback X must be recropped bounds center');
assert.match(shoulderScanSource, /\(bounds\.minY \+ bounds\.maxY\) \/ 2/, 'fallback Y must be recropped bounds center');
assert.match(shoulderScanSource, /mode: 'raw-arm-main-mass-top-third'/, 'fallback debug must identify the new algorithm');
assert.doesNotMatch(shoulderScanSource, /renderPortraitProfile\s*=|renderProfile\s*=|__hobunjiHandShoulderScanWrapped/, 'shoulder scanner must never wrap the portrait renderer');
assert.doesNotMatch(shoulderScanSource, /PlaneGeometry|pivot\.rotation|arm_compass_sprite/, 'shoulder scan must never create or rotate arm visuals');
assert.match(shoulderScanSpeciesSource, /scanSpecies/, 'fallback must resolve arm art directly from species/gender when needed');

// Per-pose influence is continuous, and an ungripped left hand deliberately keeps both idle local hinges.
assert.match(shoulderPoseRuntimeSource, /function weightsAt/, 'pose runtime must interpolate authored shoulder boxes');
assert.match(shoulderPoseRuntimeSource, /RangedWeapons\?\.playerActionState\?\.\(\)/, 'ranged load/fire hand playback must use the real live ranged action timeline');
assert.match(shoulderPoseRuntimeSource, /combatNeutralWeight/, 'committed melee defaults must follow the exact neutral lerp weight');
assert.match(shoulderPoseRuntimeSource, /__weaponToolStanceVisualHooks/, 'runtime must wait until the melee visual wrapper exists before capturing raw authored pose metadata');
assert.match(shoulderPoseRuntimeSource, /triggerWeaponSwingVisual/, 'runtime must preserve custom per-pose melee shoulderAim metadata before numeric pose normalization');
assert.match(shoulderPoseRuntimeSource, /hasAuthoredPoseAim\(rawPose\)/, 'custom authored melee shoulder boxes must override the default animation profile');
assert.match(shoulderPoseRuntimeSource, /hasAuthoredPoseAim\(configuredPose\)/, 'configured ranged pose shoulder boxes must override the default animation profile');

for (const key of ['melee:thrust','melee:chop','melee:sweep','ranged:crossbow:load','ranged:crossbow:fire','ranged:scatterbow:load','ranged:scatterbow:fire','held:drink']) {
  assert(shoulderPoseProfilesSource.includes(`'${key}'`), `${key} must have its own authored shoulder pose profile`);
}
assert.match(shoulderPoseProfilesSource, /grip: true, palmNormal: true/, 'idle endpoints must permit both hand-local shoulder hinges');
assert.match(shoulderPoseProfilesSource, /grip: false, palmNormal: true/, 'active endpoints must keep only the palm-normal hinge');

assert.match(shoulderAimSource, /localWristProximalAxis = new THREE\.Vector3\(0, 1, 0\)/, 'the hand proximal axis must be local +Y because the real GLBs point fingers along local -Y');
assert.match(shoulderAimSource, /localGripAxis = new THREE\.Vector3\(1, 0, 0\)/, 'the across-grip local X axis must be the first allowed shoulder hinge');
assert.match(shoulderAimSource, /localPalmNormalAxis = new THREE\.Vector3\(0, 0, -1\)/, 'the directed palm-normal hinge must follow the authored away-from-camera local -Z normal');
assert.match(shoulderAimSource, /palmNormal:\s*Math\.atan2\(x, y\)/, 'the -Z palm-normal hinge must use the matching positive-X angle equation rather than the old +Z sign');
assert.match(shoulderAimSource, /targetDirection\.copy\(aimTarget\)\.sub\(socket\.position\)/, 'hand targeting must solve from the wrist socket\/origin back toward the resolved elbow (or arm anchor)');
assert.match(shoulderAimSource, /const armAnchorAim = aimsAtArmAnchor\(side\);\s*const parrotArm = armAnchorAim \? solveParrotArm\(side, socket, shoulder, elbowSolve\) : null;/, 'parrot hand GLBs solve their own palm-to-shoulder arm');
assert.match(shoulderAimSource, /const aimTarget = armAnchorAim \? \(parrotArm \? parrotArm\.aimPoint : shoulder\) : elbow;/, 'parrot hand GLBs aim at the arm anchor (or generated elbow) where other hands aim at the elbow');
assert.match(shoulderAimSource, /if \(parrotArm\) targetDirection\.applyMatrix3\(socketFrameFixInverse\);/, 'the parrot bone is aimed in the frame the socket quaternion rotates in, so the drawn cap lands on the target');
assert.match(shoulderAimSource, /if \(rig\.copyGlbUpLocal\?\.\(side, parrotPole\)\) parrotPole\.applyQuaternion\(authoredQuaternion\)\.applyMatrix3\(socketFrameFix\);/, 'the generated parrot elbow bends toward the GLB +Y as the pose orients the hand');
assert.match(handSource, /copySocketToCapLocal\(side, out(, rest = false)?\)/, 'the attachment rig measures the bone from the hand socket to the GLB cap');
assert.match(handSource, /applyMatrix4\(rec\.calibration\.matrix\)\.multiply\(rec\.socket\.scale\)/, 'the socket-to-cap bone includes the calibration offset and the socket scale');
assert.match(shoulderAimSource, /handModelKey === 'parrot'/, 'only the parrot hand model switches to arm-anchor aiming');
assert.match(shoulderAimSource, /localTargetDirection\.copy\(targetDirection\)\.applyQuaternion\(inverseAuthoredQuaternion\)/, 'target direction must be solved in the authored hand-local basis');
assert.match(shoulderAimSource, /outputQuaternion\.copy\(authoredQuaternion\)\.multiply\(localCorrectionQuaternion\)/, 'local hinge correction must right-multiply the authored hand frame');
assert.match(shoulderAimSource, /rig\.shoulderRestWorldPoints\(side === 'left' \? 0 : 1, skinShoulderNeutral, skinShoulderLive, pixel\)/, 'both rigid and skinned hands consume the composed shoulder point');
assert.match(shoulderAimSource, /const point = rawShoulderInParent\(side\);\s*return point \? spineLowered\(point\) : null;/, 'rigid avatars without a skinned portrait keep the analytic spine curve');
assert.match(shoulderAimSource, /skinShoulderRest\.distanceToSquared\(pixel\.raw\) > 1e-12\)\) pixel\.owner = null;/, 'moving the undeformed shoulder anchor rebinds its source pixel');
assert.match(shoulderAimSource, /pixel\.sampler \|\|= global\.ShoulderPetAttachmentRuntime\?\.createPerchSampler/, 'each bound shoulder pixel owns its sampler (one compiled pixel per sampler)');
assert.match(shoulderAimSource, /wristBasis\.identity\(\);\s*rig\.copyGripWristBasis\?\.\(side, wristBasis\);/, 'both hands, free or gripped, must measure the rendered anatomical basis');
assert.doesNotMatch(shoulderAimSource, /!freeSide\[side\]\) rig\.copyGripWristBasis/, 'a free right hand must not lose its half-turn basis (mirrored wrist limits)');
assert.match(shoulderAimSource, /localCorrectionQuaternion\.premultiply\(wristBasis\)\.multiply\(inverseWristBasis\)/, 'anatomical wrist correction must return to the grip socket without editing the visual child');
assert.match(shoulderAimSource, /!freeSide\[side\] \|\| elbowSolve\?\.source === 'pose-authored' \? weights\.grip : 0/, 'shoulder-only gripped hands must honor the same enabled hinges as elbow-targeted grips');
assert.match(shoulderAimSource, /targetFeature: 'elbow'/, 'hand diagnostics must expose the elbow as the proximal aim target');
assert.match(shoulderAimSource, /componentSpace: 'hand-local'/, 'shoulder diagnostics must expose the hand-local hinge space');
assert.doesNotMatch(shoulderAimSource, /weights\.yaw|localYawAxis|rotationVector/, 'the retired third shoulder hinge and parent-space rotation-vector gating must stay removed');
assert.match(shoulderAimSource, /HobunjiHandShoulderPoints/, 'manual shoulder points must override fallback scan');
assert.match(shoulderAimSource, /manual-portrait-200px/, 'debug must distinguish manually authored shoulder points');
assert.match(shoulderAimSource, /scanState = 'error'/, 'scan failures must be isolated from avatar rebuild and exposed in debug state');
assert.match(shoulderAimSource, /freeSide = \{ left: true, right: true \}/, 'shoulder edits must track which hands are available for idle-position feedback');
assert.match(shoulderAimSource, /freeSide\[side\].*alignFreeHandToFallbackAnchor\(side\)/s, 'manual shoulder edits must move free idle hands to shoulder X and posterior Y in the live preview');
assert.match(shoulderAimSource, /armLengthHeightPercentOffset/, 'free-hand fallback must read the exported species/gender arm-length offset');
assert.match(shoulderAimSource, /return Number\.isFinite\(authored\) \? -modelHeight \* authored \/ 100 : 0/, 'positive arm length must push a free hand below the posterior by a portrait-height percentage');
assert.match(shoulderAimSource, /elbowPoseAuthoritative: true/, 'paper-arm preview must draw the same authoritative elbow pose that drives hand orientation');
assert.match(shoulderAimSource, /visualOnly: true/, 'paper-arm geometry itself must remain visualization-only');
assert.match(shoulderAimSource, /setPaperArmGuideVisible/, 'editor must be able to toggle paper-arm guides on already-created rigs');
assert.match(shoulderAimSource, /currentElbow\?\.\(side, avatarRoot\)/, 'runtime hand targeting must sample the interpolated elbow pose for its own avatar rather than leaking player instrument poses to NPCs');
assert.match(shoulderPoseRuntimeSource, /activeThrownChargeItemKey\?\.\(\)[\s\S]*return true/, 'held thrown-weapon Windup must identify the authored active phase before a ranged playerAction exists');
assert.match(shoulderPoseRuntimeSource, /RangedWeapons\?\.isPlayerThrownFireThroughStrike\?\.\(\) === true/, 'ranged hand targeting must consume the real thrown-action phase API rather than debug state');
assert.doesNotMatch(shoulderPoseRuntimeSource, /__rangedDebug|WeaponToolStances\?\.debugSnapshot/, 'gameplay hand targeting must never depend on diagnostic snapshots');
assert.match(shoulderPoseRuntimeSource, /if \(!rangedWindupStrikeActive\(\)\) return weights;[\s\S]*return \{ \.\.\.weights, grip: 0 \}/, 'thrown Windup\/Strike must disable only the local grip-axis correction while preserving palm-normal targeting');
assert.match(shoulderAimSource, /const appliedPalmNormalAngle = \(palmNormalAngle - wristLeeway\.palmNormal\) \* palmNormalWeight/, 'palm-normal targeting must correct only excess wrist deviation');
assert.match(shoulderAimSource, /const palmNormalWeight = armAnchorAim \? \(weights\.palmNormal > 0 \? 1 : 0\) : weights\.palmNormal;/, 'non-parrot hands keep the pose palm-normal weight; parrot hands aim fully on a targeted hinge');
assert.match(shoulderAimSource, /if \(armAnchorAim\) \{ wristLeeway\.grip = 0; wristLeeway\.palmNormal = 0; \}\s*else wristHingeLeeway\(/, 'only parrot hands skip the anatomical wrist leeway');
assert.match(shoulderAimSource, /shoulder\.x \+ Number\(authoredOffset\.x/, 'authored elbow coordinates must be direct shoulder-relative pose offsets');
assert.match(shoulderAimSource, /legacy-shoulder-target/, 'older animations without elbows must retain the old shoulder target instead of calculating a runtime midpoint');
assert.doesNotMatch(shoulderAimSource, /copy\(shoulder\)\.add\(socket\.position\)\.multiplyScalar\(0\.5\)/, 'runtime must never synthesize the authoring midpoint');
assert.match(shoulderAimSource, /upperArmLength/, 'arm length must remain diagnostic rather than constraining the elbow');
assert.match(shoulderAimSource, /forearmLength/, 'paper-arm diagnostics must expose the actual authored forearm length');
assert.match(shoulderAimSource, /armLengthBySide/, 'paper arm diagnostics must retain the rigger-derived species arm length for comparison only');
assert.doesNotMatch(shoulderAimSource, /Math\.sqrt\(Math\.max\(0, segmentLength|bendRadius|overreach/, 'elbow pose must not be projected onto an IK solution or reach limit');
assert.doesNotMatch(shoulderAimSource, /authored \* \(modelHeight \/ 0\.9\)/, 'concrete arm reach must not be scaled by model height a second time');

assert.match(shoulderControlsSource, /const PHASES = \['neutral', 'windup', 'strike'\]/, 'Attack Editor must expose all three pose phases');
assert.match(shoulderControlsSource, /\[\['grip','Grip axis \(local X\)'\],\['palmNormal','Palm-normal axis \(local -Z\)'\]\]/, 'Attack Editor must expose the corrected directed palm-normal hinge');
assert.match(shoulderControlsSource, /`handShoulderAim_\$\{phase\}_\$\{axis\}`/, 'Attack Editor must give each pose-axis checkbox a stable id');
assert.match(shoulderControlsSource, /parsed\.poses\[phase\]\.shoulderAim = \{ \.\.\.aimForPhase\(phase\) \}/, 'per-pose hinge choices must serialize from the core pose-backed state');
assert.match(shoulderControlsSource, /parsed\.poses\[phase\]\.elbows = elbows/, 'per-pose left\/right elbows must serialize as direct pose data');
assert.match(attackEditorSource, /HobunjiAttackEditorPoseState = Object\.freeze/, 'core Attack Editor pose objects must own hand-follow and elbow authoring state');
assert.match(attackEditorSource, /setElbow\(phase, side, point\)/, 'core pose state must expose direct elbow mutation for the active pose editor');
assert.match(attackEditorSource, /loadFromAnimationObject\?\.\(\{ poses: anim\.poses \}\)/, 'switching Actions must reload hand state from the newly selected animation instead of leaking the previous Action');
assert.doesNotMatch(heldSource, /attack-editor-hand-shoulder-animation-state\.js/, 'retired presetSelect-based shoulder state adapter must not load in the modern Action-based editor');
assert.match(attackEditorSource, /poseElbow_\$\{side\}_\$\{axis\}/, 'active attack pose panel must expose direct left\/right elbow X\/Y\/Z inputs alongside tool pose values');
assert.match(attackEditorSource, /Set halfway shoulder↔hand/, 'active attack pose panel must expose an authoring-only shoulder\/hand midpoint button');
assert.match(attackEditorSource, /Object\.entries\(p\.elbows\)[\s\S]*\[side, mirrorPoint\(point\)\]/, 'mirroring an attack must preserve anatomical hand identity while reflecting each elbow X');
assert.doesNotMatch(attackEditorSource, /p\.elbows\.right \? \{ left: mirrorPoint|p\.elbows\.left \? \{ right: mirrorPoint/, 'attack mirroring must never swap left/right elbow records');
assert.match(shoulderPoseRuntimeSource, /activeMirrorSign/, 'elbow playback must consume the active attack mirror sign');
assert.match(shoulderPoseRuntimeSource, /neutralMirrorSign/, 'elbow playback must consume the start-neutral mirror sign');
assert.match(shoulderPoseRuntimeSource, /returnNeutralMirrorSign/, 'elbow playback must consume the return-neutral mirror sign');
assert.match(shoulderPoseRuntimeSource, /snapshot\.combatWindupFrac/, 'hand pose playback must use WeaponToolStances exact normalized windup timing');
assert.match(weaponStanceSource, /runtimeState\.combatDirSign/, 'WeaponToolStances must expose active mirror sign to hand consumers');
assert.match(weaponStanceSource, /runtimeState\.combatReturnNeutralMirrorSign/, 'WeaponToolStances must expose alternating-heavy return mirror sign to hand consumers');
assert.match(shoulderPoseRuntimeSource, /WeaponToolStances\?\.getRuntimeState\?\.\(\)/, 'melee hand playback must consume WeaponToolStances borrowed runtime state instead of its debug snapshot');
assert.match(shoulderControlsSource, /authorMidpointElbow/, 'editor hand controls must provide a one-shot midpoint authoring helper');
// A point exactly on the straight shoulder<->wrist line aims the wrist the same
// direction the unauthored fallback already does (both target the shoulder, which
// sits on that same ray), so the helper must bend off that line or the button is a
// silent no-op. See docs/js/attack-editor-hand-shoulder-controls.js's authorMidpointElbow.
assert.match(shoulderControlsSource, /bendAmount/, 'midpoint helper must bend the elbow off the straight shoulder/wrist line so the button is not a silent no-op');
assert.match(shoulderControlsSource, /Runtime never recalculates, clamps, or\s*\n\s*\/\/ otherwise owns this point/, 'hand controls must document that runtime does not recalculate midpoint elbows');
assert.match(shoulderControlsSource, /poseRuntime\.weightsAt/, 'Attack Editor preview must use the same smooth pose interpolation');
assert.match(shoulderControlsSource, /handHideArmSpritesPreview/, 'Attack Editor must retain preview-only arm hiding');
assert.match(shoulderControlsSource, /handShowPaperArmGuide/, 'Attack Editor must expose the optional paper upper-arm\/elbow\/forearm guide');
assert.match(shoulderControlsSource, /raw\?\.\[legacyKey\]/, 'Attack Editor must migrate legacy Pitch\/Roll shoulder data into the two semantic hinges');
assert.match(shoulderControlsSource, /previewApi\.renderProfileToCanvas/, 'arm hiding should be scoped to the Attack Editor preview adapter');
assert.doesNotMatch(shoulderControlsSource, /global\.renderPortraitProfile\s*=|global\.renderProfile\s*=/, 'preview arm hiding must not monkeypatch global portrait renderers');

// Numerical regression: the semantic hinge signs must actually aim proximal +Y
// at the requested local direction. Literal-axis regexes alone previously let a
// -Z axis ship with the +Z angle equation.
{
  const handStub = { attach() { return null; } };
  const sandbox = { window: { ProceduralHandAttachments: handStub }, console, Math, Number, Object };
  vm.createContext(sandbox);
  vm.runInContext(shoulderAimSource, sandbox, { filename: 'procedural-hand-shoulder-aim.js' });
  const solve = sandbox.window.ProceduralHandShoulderAim?.solveLocalHingeAngles;
  assert.equal(typeof solve, 'function', 'shoulder solver must expose its pure local hinge decomposition for regression');
  const leeway = sandbox.window.ProceduralHandShoulderAim.wristHingeLeeway;
  const rad = degrees => degrees * Math.PI / 180;
  for (const side of ['left', 'right']) {
    const sign = side === 'left' ? -1 : 1;
    for (const [grip, palm, expectedGrip, expectedPalm] of [
      [0, 0, 0, 0], [45, 15, 45, 15], [-45, -15, -45, -15],
      [90, 60, 70, 35], [-90, -60, -80, -20],
      [70, 35, 70, 35], [-80, -20, -80, -20],
    ]) {
      const result = leeway(rad(grip), sign * rad(palm), side, {});
      assert(Math.abs(result.grip - rad(expectedGrip)) < 1e-12, 'flexion/extension limit');
      assert(Math.abs(result.palmNormal - sign * rad(expectedPalm)) < 1e-12, 'mirrored lateral wrist limit');
    }
  }
  const targets = [
    { x: 0.5, y: 0.8, z: 0.2 },
    { x: -0.45, y: 0.72, z: -0.31 },
    { x: 0.3, y: -0.4, z: 0.5 },
  ];
  for (const target of targets) {
    const length = Math.hypot(target.x, target.y, target.z);
    const n = { x: target.x / length, y: target.y / length, z: target.z / length };
    const angles = solve(n);
    // +X grip first: +Y -> (0, cos(g), sin(g)).
    const afterGrip = { x: 0, y: Math.cos(angles.grip), z: Math.sin(angles.grip) };
    // Then rotate around directed -Z by p: (x,y) -> (sin(p)*y, cos(p)*y).
    const aimed = {
      x: Math.sin(angles.palmNormal) * afterGrip.y,
      y: Math.cos(angles.palmNormal) * afterGrip.y,
      z: afterGrip.z,
    };
    for (const axis of ['x','y','z']) {
      assert(Math.abs(aimed[axis] - n[axis]) < 1e-9, `two-hinge solve missed target ${axis}: ${aimed[axis]} vs ${n[axis]}`);
    }
  }

  // Parrot hands aim their palm->proximal-cap bone, not +Y, with the same two hinges (grip about +X
  // first, then palm normal about -Z). It must land exactly on any reachable target, and reduce to the
  // +Y solve for a +Y bone.
  const solveAxis = sandbox.window.ProceduralHandShoulderAim.solveLocalHingeAnglesForAxis;
  assert.equal(typeof solveAxis, 'function', 'shoulder solver must expose the bone-axis hinge decomposition');
  const unit = v => { const l = Math.hypot(v.x, v.y, v.z); return { x: v.x / l, y: v.y / l, z: v.z / l }; };
  const rotate = (b, a) => {
    const g = { x: b.x, y: b.y * Math.cos(a.grip) - b.z * Math.sin(a.grip), z: b.y * Math.sin(a.grip) + b.z * Math.cos(a.grip) };
    const p = a.palmNormal; // About -Z: (x, y) -> (x cos p + y sin p, -x sin p + y cos p).
    return { x: g.x * Math.cos(p) + g.y * Math.sin(p), y: -g.x * Math.sin(p) + g.y * Math.cos(p), z: g.z };
  };
  const parrotBone = unit({ x: 0.07548, y: 3.21670, z: -0.45405 }); // Measured parrot cap from the GLB origin.
  for (const bone of [parrotBone, unit({ x: -0.3, y: 0.9, z: 0.25 }), unit({ x: 0.1, y: 0.6, z: 0.7 })]) {
    for (const target of targets) {
      const n = unit(target);
      const aimed = rotate(bone, solveAxis(bone, n));
      for (const axis of ['x','y','z']) assert(Math.abs(aimed[axis] - n[axis]) < 1e-9, `bone-axis solve missed target ${axis}`);
    }
  }
  for (const target of targets) {
    const n = unit(target), a = solve(n), b = solveAxis({ x: 0, y: 1, z: 0 }, n);
    assert(Math.abs(a.grip - b.grip) < 1e-9 && Math.abs(a.palmNormal - b.palmNormal) < 1e-9, '+Y bone reduces to the ordinary solve');
  }
  const noGrip = solveAxis(parrotBone, unit(targets[0]), false);
  assert.equal(noGrip.grip, 0, 'a pose that leaves the grip hinge at 0 keeps it at 0');

  // Parrot arm: the bicep is a tape measure (zero by default, as long as needed). At least a bone away
  // the arm is straight; closer, the elbow swings toward the pole, level with the shoulder along the line.
  const twoBone = sandbox.window.ProceduralHandShoulderAim.solveTwoBoneElbow;
  assert.equal(typeof twoBone, 'function', 'shoulder solver must expose the parrot two-bone elbow');
  const V = (x, y, z) => ({ x, y, z, set(a, b, c) { this.x = a; this.y = b; this.z = c; return this; }, copy(o) { return this.set(o.x, o.y, o.z); } });
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const hand = V(0, 0, 0), bone = 1;
  for (const reach of [2, 1]) {
    const elbow = V(0, 0, 0);
    assert.equal(twoBone(hand, V(0, reach, 0), bone, V(1, 0, -1), elbow), true, 'a shoulder at least a bone away keeps the arm straight');
    assert(dist(elbow, V(0, 1, 0)) < 1e-12, 'a straight arm puts the elbow one bone along the line; the bicep spans the rest (zero at full reach)');
  }
  for (const [shoulder, pole] of [[V(0, 0.95, 0), V(1, 0, -1)], [V(0.3, 0.5, 0.2), V(0, 0, -1)], [V(0, 0.1, 0), V(-1, 0, 0)]]) {
    const elbow = V(0, 0, 0), d = dist(shoulder, hand);
    assert.equal(twoBone(hand, shoulder, bone, pole, elbow), false, 'a shoulder closer than the bone bends the arm');
    assert(Math.abs(dist(elbow, hand) - bone) < 1e-9, 'the generated elbow keeps the full bone length');
    assert(Math.abs(dist(elbow, shoulder) - Math.sqrt(bone * bone - d * d)) < 1e-9, 'the tape-measure bicep is only as long as it needs to be');
    const u = { x: shoulder.x / d, y: shoulder.y / d, z: shoulder.z / d };
    const along = elbow.x * u.x + elbow.y * u.y + elbow.z * u.z, pa = pole.x * u.x + pole.y * u.y + pole.z * u.z;
    assert(Math.abs(along - d) < 1e-9, 'the elbow sits level with the shoulder along the hand-to-shoulder line');
    const side = (elbow.x - u.x * along) * (pole.x - u.x * pa) + (elbow.y - u.y * along) * (pole.y - u.y * pa) + (elbow.z - u.z * along) * (pole.z - u.z * pa);
    assert(side > 0, 'the generated elbow bends toward the pole');
  }
}

// Hand shoulder targets are ordinary attachment-rig coordinates and therefore use
// the same actor anchors, axes helpers, TransformControls, numeric fields, and reset flow.
assert.match(animationAuthorSource, /HAND_SHOULDER_ANCHORS_V1525 = Object\.freeze\(\['leftHandShoulder', 'rightHandShoulder'\]\)/, 'rig profiles must expose one shoulder target for each hand');
assert.match(animationAuthorSource, /return \['posterior', \.\.\.HAND_SHOULDER_ANCHORS_V1525, 'shoulderPerch'\]/, 'character rig dropdown must include both shoulder targets');
assert.match(animationAuthorSource, /new THREE\.AxesHelper\(\.22\)/, 'hand shoulder targets must use the standard rig axes helper');
assert.match(animationAuthorSource, /actor\.rigAnchors\[name\] = anchor/, 'hand shoulder targets must be normal actor rig anchors for gizmo attachment');
assert.match(animationAuthorSource, /profile\.anchors\[anchorName\] = defaultHandShoulderSnapshotV1525/, 'standard reset must restore a shoulder target default');
assert.match(animationAuthorSource, /publishCharacterHandShouldersV1525/, 'gizmo edits must feed the live idle-hand renderer');
assert.match(animationAuthorSource, /proceduralHandParent = actor\.visualOffset/, 'rigger hands must share the floor-relative parent used by posterior and shoulder anchors');
assert.match(animationAuthorSource, /resolvedPosteriorPosition = structuredCloneSafe\(transformSnapshot\(actor\.rigAnchors\.posterior\)\.position\)/, 'rigger must publish the exact displayed posterior coordinate to the hand runtime');
assert.match(animationAuthorSource, /idle hands render at matching shoulder X and derived posterior Y/, 'rig inspector must explain live hand placement');
assert.doesNotMatch(npcPreviewSource, /animation-author-hand-shoulder-points\.js/, 'Animation Author must not load the retired portrait-click companion workflow');
assert.match(animationAuthorSource, /'js\/held-action-animations\.js'/, 'Animation Author must load the shared idle-hand runtime');
assert.match(animationAuthorSource, /await window\.HobunjiHandRuntimeReady/, 'Animation Author must wait for the hand frame driver before building avatars');
assert.match(animationAuthorSource, /AUTHOR_HAND_RUNTIME_SCRIPT = new URL\('\.\.\/\.\.\/js\/held-action-animations\.js/, 'Animation Author hand preview must use the runtime paired with the author page rather than a stale selected ref');
assert.match(animationAuthorSource, /AUTHOR_FEET_RUNTIME_SCRIPT = new URL\('\.\.\/\.\.\/js\/procedural-leg-animation\.js/, 'Animation Author feet preview must use the runtime paired with the author page rather than a stale selected ref');
assert.match(animationAuthorSource, /authorPairedRuntimeUrl \|\| rawUrl\(path\)/, 'only paired hand/feet preview runtimes should bypass the selected repository runtime ref');
assert.match(animationAuthorSource, /installShoulderRigFeetPreviewV1529/, 'shoulder rig must attach the gameplay feet preview to character actors');
assert.match(animationAuthorSource, /ProceduralLegAnimation\.attach\(state\.three\.THREE, actor\.visualOffset/, 'feet must share the floor-relative parent used by hands and rig anchors');
assert.match(animationAuthorSource, /rigFeetPreview\?\.dispose/, 'actor removal must dispose shoulder-rig foot resources');
for (const controlId of ['maaSpeciesYOffset', 'maaSpeciesPortraitScale', 'maaSpeciesHandScale', 'maaSpeciesFootScale', 'maaArmLengthOffset']) {
  assert(animationAuthorSource.includes(`id="${controlId}"`), `Shoulder Rig must expose ${controlId} as a live species/gender anatomy control`);
}
assert.match(animationAuthorSource, /profile\.anatomy\[field\] = convert\(entered\)/, 'anatomy control edits must write into the selected attachment-rig profile');
assert.match(animationAuthorSource, /data\.anatomySemantics =/, 'attachment-rig export must document its bundled anatomy fields');
assert.match(animationAuthorSource, /hobunji\.attachment-rig-profiles\.v9/, 'floor-relative posterior and anatomy-bearing rig profiles must use the v9 schema');
assert.match(animationAuthorSource, /document\.title = 'Hobunji Animation Author V15\.39'/, 'the published author title must identify the fixed floor-relative posterior build');
assert.match(animationAuthorSource, /function canonicalCharacterRigProfilesV1537\(\)/, 'Animation Author must normalize its final character library from the shared gameplay profiles');
assert.match(animationAuthorSource, /installCanonicalCharacterRigProfilesV1537\(animationAuthor\.attachmentRigProfiles\)/, 'canonical gameplay character profiles must replace stale embedded rigger snapshots during bootstrap');
assert.match(animationAuthorSource, /installCanonicalCharacterRigProfilesV1537\(DEFAULT_ATTACHMENT_RIG_PROFILE_LIBRARY_V1516\)/, 'rig-library reset must restore canonical calibrated character profiles instead of older embedded defaults');
assert.match(animationAuthorSource, /animationAuthorAnchorPositionMaxDelta = maximumPositionDelta/, 'mobile diagnostics must report any remaining rigger-to-runtime anchor position divergence on every axis');
assert.match(animationAuthorSource, /animationAuthorPosteriorPercentMaxDelta = maximumPosteriorPercentDelta/, 'mobile diagnostics must report any remaining derived posterior-Y divergence');
assert.match(animationAuthorSource, /grid\.position\.y = animationAuthor\.mode === 'rig' \? 0 : ANIMATION_AUTHOR_LEGACY_GRID_Y_V1538/, 'Shoulder Rig must show gameplay floor Y=0 instead of the legacy portrait-viewer grid at -0.55');
assert.match(animationAuthorSource, /id="maaRigVerticalParity"/, 'Shoulder Rig must expose mobile-readable portrait, shoulder, foot, and floor Y measurements');
assert.match(animationAuthorSource, /getStandingPoseDebug/, 'Shoulder Rig diagnostics must consume rendered procedural-foot bounds instead of assuming their visual bottom');
assert.match(proceduralFeetSource, /function footBoundsInRoot\(foot\)/, 'the shared foot runtime must measure rendered geometry in avatar floor space');
assert.match(proceduralFeetSource, /HOBUNJI_ATTACHMENT_RIG_MATH\?\.characterPosteriorY/, 'procedural legs must resolve their hip/posterior with the shared floor-relative rule');
assert.match(proceduralFeetSource, /group: root, update, dispose, applyRecordedLegPose, setLegLengthMultiplier, setFootScaleMultiplier/, 'game and rigger share real hip-to-foot reach and independent foot-size controls');
assert.match(proceduralFeetSource, /getStandingPoseDebug/, 'game and rigger feet handles must still expose their live standing-pose diagnostics');
assert.match(proceduralFeetSource, /setHoverMode, isHoverMode/, 'procedural leg handles must expose the shared hover-pose ownership seam');
assert.match(proceduralFeetSource, /applyHoverPose\('left', dt\)[\s\S]*applyHoverPose\('right', dt\)/, 'hover mode must solve both procedural legs every update');
assert.match(pixelProbeSource, /function _pixelProbeWaterFootContactLines\(activeScene, currentArea, playerMesh\)/, 'Pixel Probe must expose a mobile-readable rendered water/foot contact diagnostic');
assert.match(pixelProbeSource, /waterInto=\$\{fmt\(waterIntoFoot\)\} \(\$\{Math\.round\(submergedFraction \* 100\)\}% foot height\)/, 'water/foot diagnostics quantify how much rendered foot height lies below the visible water plane');
assert.match(pixelProbeSource, /hitPointText[\s\S]{0,180}world=\(\$\{hit\.point\.x\.toFixed\(3\)\},\$\{hit\.point\.y\.toFixed\(3\)\},\$\{hit\.point\.z\.toFixed\(3\)\}\)/, 'Pixel Probe ray entries include exact world hit points for foot-versus-water comparisons');
assert.match(indexSource, /js\/pixel-probe\.js\?v=[^"']+/, 'the shipped page must cache-bust Pixel Probe so current water/foot diagnostics are loaded');
assert(animationAuthorSource.lastIndexOf('installCanonicalCharacterRigProfilesV1537(animationAuthor.attachmentRigProfiles)') > animationAuthorSource.indexOf('installApprovedRigLibraryV1524(animationAuthor.attachmentRigProfiles'), 'canonical character profiles must install after the V15.24 full-library replacement');
assert.match(animationAuthorSource, /if \(options\.fromAutosave\)[\s\S]*installCanonicalCharacterRigProfilesV1537\(animationAuthor\.attachmentRigProfiles\)/, 'autosave restoration must not reintroduce pre-calibration embedded character coordinates');
assert.match(animationAuthorSource, /rigReferenceOnly = true/, 'reference NPC must be explicitly marked as comparison-only');
assert.match(animationAuthorSource, /absent from animationAuthor\.actors, selection, gizmos, and exports/, 'reference NPC must remain outside every interactive/exported actor path');
assert.match(animationAuthorSource, /id="maaRandomizeReferenceNpc"/, 'Shoulder Rig must offer one-button reference NPC randomization');
assert.match(animationAuthorSource, /const scaleRoot = actor\?\.visualOffset/, 'body-scale input must target the common portrait, hand, foot, anchor, and rig-box parent');
assert.match(animationAuthorSource, /scaleRoot\.scale\.copy\(actor\.rigBodyVisualOffsetBaseScaleV1535\)\.multiplyScalar\(ratio\)/, 'body-scale input must scale the complete character presentation root');
assert.doesNotMatch(animationAuthorSource, /presentation\.scale\.copy\(actor\.rigBodyPresentationBaseScaleV1532\)/, 'body-scale input must not leave hands, feet, and anchors behind by scaling only the portrait carrier');
assert.doesNotMatch(animationAuthorSource, /rigBodyBoxBaseScaleV1531/, 'whole-root scaling must not double-scale the child rig preview box');
assert.doesNotMatch(animationAuthorSource, /actor\.model\.scale\.copy\(actor\.rigBodyModelBaseScaleV1531\)/, 'body-scale input must not mutate the runtime-managed portrait model');
const builtScaleHelperSource = animationAuthorSource.match(/function rememberRigActorBodyScaleV1531\([\s\S]*?\n\}/)?.[0]; // Execute the actual builder reconciliation: width can be independently scaled by age.
assert(builtScaleHelperSource, 'body-scale measurement must remain directly testable');
const measuredScaleActor = { source: { type: 'npc' }, model: { userData: {
  portraitScaleMultiplier: .54, portraitModelHeight: .486, portraitModelWidth: .72,
} } }; // A nonuniform child whose width is not its body multiplier.
const rememberBuiltScale = new Function('animationAuthorAvatarBaseWidthV1536', builtScaleHelperSource + '\nreturn rememberRigActorBodyScaleV1531;')(() => .9);
rememberBuiltScale(measuredScaleActor);
assert.strictEqual(measuredScaleActor.rigBuiltAvatarScaleV1533, .54, 'body-scale reconciliation uses the scale actually emitted by the gameplay builder');
delete measuredScaleActor.model.userData.portraitScaleMultiplier;
rememberBuiltScale(measuredScaleActor);
assert(Math.abs(measuredScaleActor.rigBuiltAvatarScaleV1533 - .54) < 1e-10, 'older models use measured height, never independently scaled width');
assert.match(animationAuthorSource, /function animationAuthorAvatarBaseWidthV1536\(\)/, 'Animation Author must share one gameplay-width resolver across portrait builds and scale diagnostics');
assert.match(animationAuthorSource, /pngPlaneAvatar\?\.worldModelWidth/, 'Animation Author must use the same configured base avatar width as gameplay');
assert.strictEqual((animationAuthorSource.match(/modelWidth: previewBaseWidth/g) || []).length, 3, 'repository viewer, editable actor, and reference NPC must all build at gameplay width');
assert.strictEqual((animationAuthorSource.match(/modelHeight: previewBaseWidth/g) || []).length, 3, 'all three character preview paths must preserve square base dimensions like game.js');
assert.match(animationAuthorSource, /const targetScale = requestedRigActorAvatarScaleV1534\(actor, portraitScale\)/, 'live body-scale preview must use the entered species\/gender scale instead of re-reading the prior resolver value');
assert.match(animationAuthorSource, /PNGPlaneAvatar\?\.childScaleFor\?\.\(/, 'live body-scale preview must consult the actual gameplay age resolver');
assert.doesNotMatch(animationAuthorSource, /const targetScale = resolvedRigActorAvatarScaleV1533/, 'live body-scale preview must not discard the entered value for a configured resolver result');
assert.match(animationAuthorSource, /portraitModelWidth\) \|\| 1\) \* actorScaleX/, 'reference NPC spacing must include the editable character root\'s live X scale');
assert.match(animationAuthorSource, /previewRigActorBodyScaleV1531\(actor, anatomy\.portraitScale\)/, 'every newly rebuilt rig actor must reapply its measured carrier correction');
assert.match(animationAuthorSource, /id="maaBodyScaleDiagnostic"/, 'Shoulder Rig must expose built, target, and carrier scale diagnostics without DevTools');
const liveBodyScaleHelperSource = animationAuthorSource.match(/function requestedRigActorAvatarScaleV1534\([\s\S]*?\n\}/)?.[0]; // Executes the authored helper so a static call-site assertion cannot hide a constant preview ratio.
assert(liveBodyScaleHelperSource, 'live body-scale target helper must remain directly testable');
const liveBodyScaleSandbox = {
  state: { npcs: [{ id: 'adult' }, { id: 'child', role: 'child' }] },
  window: {
    PNGPlaneAvatar: { childScaleFor: options => {
      assert.strictEqual(options.speciesId, options.npcRecord?.role === 'child' ? 'engh-sho' : 'mashtzarr', 'pass explicit species to the shared age resolver');
      assert.strictEqual(options.gender, 'male', 'pass explicit gender to the shared age resolver');
      return options.npcRecord?.role === 'child' ? { body: 0.8, width: 0.61 } : null;
    } },
  },
}; // Models the adult and child branches of the real PNGPlaneAvatar builder without requiring a WebGL scene.
vm.runInNewContext(`${liveBodyScaleHelperSource}\nthis.liveBodyScaleResults = [
  requestedRigActorAvatarScaleV1534({ source: { type: 'npc', id: 'adult', species: 'mashtzarr', gender: 'male' } }, 1.35),
  requestedRigActorAvatarScaleV1534({ source: { type: 'npc', id: 'child', species: 'engh-sho', gender: 'male' } }, 1.35),
];`, liveBodyScaleSandbox, { filename: 'animation-author-live-body-scale-helper.js' });
assert.deepStrictEqual(Array.from(liveBodyScaleSandbox.liveBodyScaleResults), [1.35, 1.08], 'entered body scale must remain authoritative while child avatars retain their 0.8 multiplier');
assert.match(animationAuthorSource, /rigReferencePreserveDuringActorSwapV1532 = !!preservedReference/, 'rig NPC replacement must guard its reference from the shared actor clear');
assert.match(animationAuthorSource, /if \(!rigReferencePreserveDuringActorSwapV1532\) disposeRigReferenceNpcV1531\(\)/, 'ordinary project clears must still dispose the reference NPC');
assert.match(animationAuthorSource, /positionRigReferenceNpcV1532\(actor\)/, 'a preserved reference NPC must be repositioned beside the newly selected rig actor');
assert.match(animationAuthorSource, /attachmentProfileReady = window\.applyHobunjiAttachmentRigProfileCorrections\?\.\(\)/, 'Animation Author must apply deferred attachment-profile corrections after its repository config loads');
assert.match(animationAuthorSource, /Attachment rig profile corrections could not find/, 'deferred config failures must appear in the author\'s built-in Diagnostics panel');
assert.match(heldSource, /isAnimationAuthor/, 'hand bootstrap must distinguish the lightweight Animation Author preview from the full game runtime');
assert.match(heldSource, /window\.HobunjiHandRuntimeReady = ready/, 'dynamic repository tools need an explicit hand-runtime readiness signal');
assert.match(heldSource, /ready\.then\(\(\) => window\.applyHobunjiAttachmentRigProfileCorrections\?\.\(\)\)/, 'hand bootstrap must apply exported hand scales once the profile manager is available');
assert.match(heldSource, /selfUrl && selfUrl\.protocol !== 'blob:'/, 'blob-executed bootstraps must not pass a null base into the URL constructor');
assert.match(attachmentRigProfileSource, /SCRATCHBONES_CONFIG\?\.game\?\.assets\?\.pngPlaneAvatar/, 'attachment profiles must tolerate Animation Author loading the shared config later');
assert.match(attachmentRigProfileSource, /HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS/, 'delayed attachment-profile setup must expose a mobile-visible diagnostics state');

const attachmentProfileWindow = {}; // Represents Animation Author before its repository configuration script has executed.
const attachmentProfileSandbox = {
  window: attachmentProfileWindow,
};
vm.runInNewContext(attachmentRigProfileSource, attachmentProfileSandbox, { filename: 'attachment-rig-profiles.js' });
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.schema, 'hobunji.attachment-rig-profiles.v10');
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.anatomyProfiles, 'pending');
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.authoredCharacterProfiles, 10);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.suppliedCharacterProfiles, 14);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.exactSuppliedProfiles, 10);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.parrotSharedProfiles, 2);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.anchorPositionScale, 1);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.posteriorCoordinateSpace, 'floor-relative');
const authoredCharacterProfiles = attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters; // Verifies the exact posterior and shoulder values shipped to gameplay and the author.
assert.deepStrictEqual(Array.from(['x', 'y', 'z'], axis => authoredCharacterProfiles['mashtzarr::male'].anchors.shoulderPerch.position[axis]), [-0.3481292844745114, 0.5072329547240978, 0], 'Mashtzarr master shoulder perch must match its master right-hand shoulder target');
assert.deepStrictEqual(Array.from(['x', 'y', 'z'], axis => authoredCharacterProfiles['mashtzarr::male'].anchors.leftHandShoulder.position[axis]), [0.2938287377558306, 0.471474644548211, 0], 'v9 must use the exact main-branch left hand shoulder');
assert.deepStrictEqual(Array.from(['x', 'y', 'z'], axis => authoredCharacterProfiles['engh-sho::female'].anchors.rightHandShoulder.position[axis]), [-0.24815066240089945, 0.46042886220274515, 0], 'master must retain the original approved gender-specific right-hand shoulder target');
assert.strictEqual(authoredCharacterProfiles['mashtzarr::male'].posteriorRule.heightPercentFromFloor, 5.5, 'current posterior coordinates use the portrait-bottom-minus-20-percent calibration instead of preserving the superseded floor height');
assert.strictEqual(authoredCharacterProfiles['rakakoan::male'], authoredCharacterProfiles['kenkari::male'], 'Rakakoan male transforms must alias Kenkari male by object identity');
assert.strictEqual(authoredCharacterProfiles['rakakoan::female'], authoredCharacterProfiles['kenkari::female'], 'Rakakoan female transforms must alias Kenkari female by object identity');
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILES.creatures.drenkirra.anchors.shoulderGrip.position.y, -0.15328485004424916, 'v9 must include the exact main-branch Drenkirra shoulder grip');
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILES.creatures['gar-wolf'].anchors.shoulderGrip.position.z, 0.09330043479846822, 'v9 must include the exact main-branch Gar-wolf shoulder grip');
assert.strictEqual(
  attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY(authoredCharacterProfiles['rakakoan::male'].posteriorRule, 0.675, 0.023625),
  attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY(authoredCharacterProfiles['kenkari::male'].posteriorRule, 0.675, 0.037125),
  'shared Rakakoan/Kenkari posterior profiles must resolve identically even when portrait bottom pixels differ'
);
assert.strictEqual(
  attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_MATH.characterPosteriorY({ heightPercentOffset: 0 }, 0.9, 0),
  0,
  'legacy posterior fallback must preserve a legitimate zero hand/base Y instead of replacing it with half-height'
);
attachmentProfileWindow.SCRATCHBONES_CONFIG = { game: { assets: { pngPlaneAvatar: {
  portraitScaleBySpecies: {}, portraitVerticalPlacement: {}, proceduralFeet: { footScale: { default: 1 } },
} } } };
const appliedHandScales = {};
attachmentProfileWindow.HobunjiHandModelProfiles = {
  data: { speciesScaleOverrides: appliedHandScales },
  mutate(mutator) { mutator(this.data); },
};
attachmentProfileWindow.applyHobunjiAttachmentRigProfileCorrections();
assert.strictEqual(attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitScaleBySpecies.mashtzarr.male, 1.18);
assert.strictEqual(attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitScaleBySpecies.mashtzarr.female, 1.18);
assert.deepStrictEqual(
  { ...attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitVerticalPlacement.mashtzarr },
  { male: 0.755, female: 0.79 },
);
assert.strictEqual(attachmentProfileWindow.HOBUNJI_ATTACHMENT_RIG_PROFILE_STATUS.anatomyProfiles, 'applied');
assert.strictEqual(attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitVerticalPlacement['engh-sho'].male, 1.005, 'profile correction must apply exported portrait Y placement');
assert.strictEqual(attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.portraitScaleBySpecies['engh-sho'].male, 0.95, 'profile correction must apply exported gender-specific body scale');
assert.strictEqual(attachmentProfileWindow.SCRATCHBONES_CONFIG.game.assets.pngPlaneAvatar.proceduralFeet.footScale['engh-sho'].male, 1.275, 'profile correction must apply exported foot scale');
assert.strictEqual(appliedHandScales['engh-sho'].male, 1.15, 'profile correction must apply exported hand scale after that runtime loads');
assert.match(proceduralFeetSource, /!isGaiting && state\.wasGaiting[\s\S]*placeIdleTarget\('left'[\s\S]*placeIdleTarget\('right'/, 'stopping movement must immediately snap both procedural feet out of the last stride pose');

const authorPreviewUrl = new URL('https://raw.githack.com/Oolnokk/HobunjiHollowUnity/example/docs/tools/animation-author/index.html'); // Mirrors the immutable per-commit test URL used for this author.
const authorDocsBase = new URL('../../', authorPreviewUrl);
assert.strictEqual(authorDocsBase.pathname, '/Oolnokk/HobunjiHollowUnity/example/docs/');
assert.strictEqual(new URL('assets/portraitsprites/arm-R_mao-ao_m.png', authorDocsBase).pathname, '/Oolnokk/HobunjiHollowUnity/example/docs/assets/portraitsprites/arm-R_mao-ao_m.png');
assert(!new URL('assets/portraitsprites/arm-R_mao-ao_m.png', authorDocsBase).pathname.includes('/docs/docs/'), 'author hand asset paths must never duplicate the docs root');

assert.match(materialRoleSource, /MAT_None_7a4e2e: 'keratin'/, 'parrot first export material must be flipped to keratin');
assert.match(materialRoleSource, /MAT_EyeSurface_0c0c0c: 'body'/, 'parrot second export material must be flipped to body');
assert.strictEqual(parrotGlbJson.meshes?.[0]?.primitives?.length, 2, 'parrot GLB must retain separate keratin and body-wing primitives');
assert.deepStrictEqual(parrotGlbJson.materials.map(material => material.name), ['MAT_None_7a4e2e', 'MAT_EyeSurface_0c0c0c']);
assert.match(gltfLoaderSource, /meshes\.push\( mesh \)/, 'bundled GLTFLoader must continue creating one runtime mesh per primitive');

assert.match(weaponScaleSource, /BASE_WEAPON_PNG_SCALE = 1\.15/, 'unscaled weapon PNG baseline must be 1.15x');
// bronzehoe (and every other crafted-metal hoe tier) is normalized to its base
// shape key 'hoe' via HobunjiHandToolGrips.toolKeyFor before the eligibility
// check, so all metal tiers share one shape entry instead of listing each item key.
for (const key of ['hatchet', 'hoe', 'pickshovel', 'fishingspear', 'fishingmace']) {
  assert(weaponScaleSource.includes(`'${key}'`), `${key} must receive the baseline weapon PNG scale`);
}
assert.match(weaponScaleSource, /holderScale <= 1\.0001/, 'already enlarged weapon animations must not receive another 1.15 multiplier');
assert.doesNotMatch(weaponScaleSource, /crossbow|scatterbow/, 'already enlarged ranged weapons must not be placed in the 1.15 eligibility list');

for (const removed of [
  'docs/js/arm-bones.js',
  'docs/js/procedural-arm-animation.js',
  'docs/js/procedural-hand-portrait-shoulders.js',
  'docs/js/procedural-arm-portrait-biceps.js',
  'docs/js/procedural-hand-forearm-follow.js',
  'docs/js/procedural-hand-arm-length.js',
  'docs/js/portrait-arm-compass.js',
  'docs/js/procedural-hand-compass-aim.js',
]) assert(!fs.existsSync(path.join(root, removed)), `${removed} should be physically removed`);

// Ranged Windup/Strike disables only the grip-axis correction; palm-normal targeting remains available.
let activeThrownCharge = 'fishingspear_nativeCopper';
let thrownFireThroughStrike = false;
const shoulderPoseGateSandbox = {
  window: {
    setInterval: () => 0,
    HobunjiRangedWeaponArchetypes: { activeThrownChargeItemKey: () => activeThrownCharge },
    RangedWeapons: { isPlayerThrownFireThroughStrike: () => thrownFireThroughStrike },
  },
  console,
};
vm.runInNewContext(shoulderPoseRuntimeSource, shoulderPoseGateSandbox, { filename: 'hand-shoulder-pose-runtime.js' });
const shoulderPoseGate = shoulderPoseGateSandbox.window.HobunjiHandShoulderPoseRuntime;
assert.strictEqual(shoulderPoseGate.rangedWindupStrikeActive(), true, 'held thrown Windup must enter the grip-axis suppression phase');
activeThrownCharge = null;
thrownFireThroughStrike = true;
assert.strictEqual(shoulderPoseGate.rangedWindupStrikeActive(), true, 'released thrown Strike must keep grip-axis targeting suppressed through the real ranged phase API');
thrownFireThroughStrike = false;
assert.strictEqual(shoulderPoseGate.rangedWindupStrikeActive(), false, 'thrown Hold/Return must restore ordinary grip-axis targeting');

console.log('procedural hands: per-pose shoulder lerp + manual/fallback shoulder points + direct sockets PASS');

// Regression for portrait-only compositor tilts; exercise the real hand resolver and frame fingerprint.
{
  const tiltSandbox = { window: {}, console };
  tiltSandbox.self = tiltSandbox.window;
  vm.runInNewContext(read('docs/vendor/three/three.global.min.js'), tiltSandbox);
  const THREE = tiltSandbox.window.THREE;
  const coreSource = read('docs/js/rig-transform-layers.js'), aimSource = shoulderAimSource, frameSource = driverSource;

  const w = {};
  new Function('window', coreSource)(w);
  const ledger = w.ActorRigCompositor;
  w.ProceduralHandAttachments = { attach(_T, parent, options) {
    return { parent, avatarRoot: options.avatarRoot, group: new THREE.Group(), speciesId: options.speciesId, gender: 'male' };
  } };
  w.HOBUNJI_ATTACHMENT_RIG_PROFILES = { characters: {} };
  w.PNGPlaneAvatar = {
    resolveSkinnedPortraitRoot: root => root.userData.neckRig ? root : null,
    resolveSkinnedPixelWorldPosition(root, pixel, out) {
      return root.userData.neckRig.skinnedPlane.localToWorld(out.set(pixel.x / 200 - .5, .5 - pixel.y / 200, 0));
    }
  };
  new Function('window', aimSource)(w);
  const close = (actual, expected, message) => assert.ok(actual.distanceTo(expected) < 1e-7, message);
  for (const speciesId of ['kenkari', 'mao-ao']) for (const skinned of [true, false]) {
    const scene = new THREE.Group(), actor = new THREE.Group(), parent = new THREE.Group(), tilt = new THREE.Group(), portrait = new THREE.Group();
    scene.add(actor); actor.add(parent, tilt); tilt.add(portrait);
    actor.position.set(3, 2, -4); actor.scale.set(-1.2, .8, 1.1); actor.rotation.y = .7;
    portrait.position.y = .5;
    portrait.userData = { portraitModelWidth: 1, portraitModelHeight: 1, sourceCanvas: { width: 200, height: 200 } };
    if (skinned) {
      const plane = new THREE.Group(); portrait.add(plane); portrait.userData.neckRig = { skinnedPlane: plane };
    }
    const frame = portrait.userData.neckRig?.skinnedPlane || portrait;
    const left = new THREE.Vector3(-.2, .65, .025), right = new THREE.Vector3(.2, .65, .025);
    w.HOBUNJI_ATTACHMENT_RIG_PROFILES.characters[speciesId+'::male'] = {
      anchors: { leftHandShoulder: { position: left }, rightHandShoulder: { position: right } }
    };
    scene.updateMatrixWorld(true);
    const bind = point => frame.worldToLocal(parent.localToWorld(point.clone()));
    const leftMaterial = bind(left), rightMaterial = bind(right);
    const rig = w.ProceduralHandAttachments.attach(THREE, parent, { avatarRoot: portrait, speciesId });
    const q1 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1,0,0), .32);
    const q2 = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0,0,1), -.25);
    ledger.setQuaternion(tilt, 'run', q1);
    ledger.setQuaternion(tilt, 'wind', q2);
    const undo = [];
    assert.ok(ledger.captureRenderTransforms([tilt], 'draw', undo, false, ['quaternion']));
    tilt.quaternion.multiply(q1);
    const expected = point => parent.worldToLocal(frame.localToWorld(point.clone()));
    const output = new THREE.Vector3();
    // First bind is deliberately made while three different pose contributions are active.
    close(rig.shoulderPositionLocal('left', output), expected(leftMaterial), speciesId+' left composed point');
    close(rig.shoulderPositionLocal('right', output), expected(rightMaterial), speciesId+' right composed point');
    const pixel = {}, neutral = new THREE.Vector3(), live = new THREE.Vector3();
    assert.ok(rig.shoulderRestWorldPoints(.75, neutral, live, pixel));
    close(live, frame.localToWorld(leftMaterial.clone().lerp(rightMaterial,.75)), 'interpolated shoulder pivot');
    const bindCount = pixel.bindCount;
    const cleanBodyPoint = new THREE.Vector3();
    assert.ok(rig.copyUncomposedShoulderBodyPoint(parent,pixel,live,cleanBodyPoint));
    close(cleanBodyPoint,left.clone().lerp(right,.75),'neutral reference excludes independent composed tilts');
    undo.pop()();
    ledger.clear(tilt, 'wind'); ledger.clear(tilt, 'run');
    close(rig.shoulderPositionLocal('left', output), left, 'no drift after clear');
    close(rig.shoulderPositionLocal('right', output), right, 'no drift after clear');
    assert.ok(rig.shoulderRestWorldPoints(.75, neutral, live, pixel));
    close(live, parent.localToWorld(left.clone().lerp(right,.75)), 'material coordinate restored');
    assert.equal(pixel.bindCount, bindCount, 'tilts must not rebind');
    actor.rotation.x = .45; actor.position.x += 4;
    close(rig.shoulderPositionLocal('left', output), left, 'shared ancestor transform must not double-apply');
    // The actual pre-render optimization must invalidate only on a changed input.
    const stats = { portraitFrameResolves: 0 };
    const fpSource = frameSource.slice(frameSource.indexOf('  function writeMatrix('), frameSource.indexOf('  function disposeSyncSentinel('));
    const fp = new Function('avatarApi','handSyncPerf',fpSource+';return {recordPreRenderSync,unchangedSincePreRender};')(w.PNGPlaneAvatar, stats);
    const record = { avatarRoot: portrait, rig };
    fp.recordPreRenderSync(record, 42, null);
    assert.ok(fp.unchangedSincePreRender(record,42,null), 'unchanged portrait skips duplicate solve');
    ledger.setQuaternion(tilt,'late-wind',q2);
    assert.equal(fp.unchangedSincePreRender(record,42,null),false,'independent portrait tilt must force final solve');
    assert.equal(stats.portraitFrameResolves,1);
    ledger.clear(tilt,'late-wind');
    assert.ok(fp.unchangedSincePreRender(record,42,null),'rollback restores fingerprint');
    rig.dispose();
  }

}
