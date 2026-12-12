const assert = require('assert');
const fs = require('fs');
const vm = require('vm');

const helperSource = fs.readFileSync('docs/js/species-pose-scaling.js', 'utf8');
const handGripSource = fs.readFileSync('docs/js/hand-tool-grips.js', 'utf8'); // Weapon SIZE now uses per-weapon height influence; species pose-orbit data remains only for pose positioning.
const sandbox = { window: {}, console };
vm.runInNewContext(helperSource, sandbox, { filename: 'species-pose-scaling.js' });
const api = sandbox.window.HobunjiSpeciesPoseScale;

assert(api, 'shared species pose scaler must load');
assert.strictEqual(api.MAO_AO_ARM_LENGTH, 0.558);
assert.strictEqual(api.scaleForPose(0.73, 9), 0.73, 'explicit weapon orbit scale must win over anatomical arm length');
assert.strictEqual(api.resolveScale('mao-ao', 'male', 9), 1, "Mao'ao male authored orbit must be exactly 1");
assert.strictEqual(api.resolveScale('mao-ao', 'female', 9), 0.9, "Mao'ao female authored orbit must be exactly 0.9");
assert.strictEqual(api.resolveScale('engh-sho', 'male', 9), 0.7, 'Engh-sho male authored orbit must be exactly 0.7');
assert.strictEqual(api.resolveScale('engh-sho', 'female', 9), 0.65, 'Engh-sho female authored orbit must be exactly 0.65');
assert.strictEqual(api.resolveScale('kenkari', 'male', 9), 0.5, 'Kenkari male authored orbit must be exactly 0.5');
assert.strictEqual(api.resolveScale('kenkari', 'female', 9), 0.4, 'Kenkari female authored orbit must be exactly 0.4');
assert.strictEqual(api.resolveScale('rakakoan', 'male', 9), 0.5, "Rakako'an male authored orbit must be exactly 0.5");
assert.strictEqual(api.resolveScale('rakakoan', 'female', 9), 0.4, "Rakako'an female authored orbit must be exactly 0.4");
assert.strictEqual(api.resolveScale('mashtzarr', 'male', 9), 0.8, 'Mashtzarr male authored orbit must be exactly 0.8');
assert.strictEqual(api.resolveScale('mashtzarr', 'female', 9), 0.65, 'Mashtzarr female authored orbit must be exactly 0.65');
assert.strictEqual(api.resolveScale('tletingan', 'male', 0.1), 0.5, 'Tletingan male authored orbit must be exactly 0.5');
assert.strictEqual(api.resolveScale('tletingan', 'female', 0.1), 0.47, 'Tletingan female authored orbit must be exactly 0.47');
assert.strictEqual(api.resolveScale('nuhongan', 'male', 9), 0.5, 'Nuhongan default orbit must not temporarily inherit anatomical arm length before async config loads');
assert.strictEqual(api.resolveScale('longoran', 'female', 9), 0.47, 'Longoran default orbit must not temporarily inherit anatomical arm length before async config loads');
assert(Math.abs(api.scaleForPose(null, 0.612) - (0.612 / 0.558)) < 1e-12, 'missing explicit orbit may use arm length only as a legacy fallback');

api.setScale('kenkari', 'female', 0.72);
assert.strictEqual(api.resolveScale('kenkari', 'female', 99), 0.72, 'editor-authored orbit scale must update independently from anatomy');
assert.strictEqual(api.getConfig().species.kenkari.female, 0.72, 'edited orbit scale must be exportable');

const raw = { x: -0.21, y: 0.77, z: 0.19 };
const centroid = { x: 0.03, y: 0.41, z: -0.02 };
const mao = { ...raw };
api.scalePointAroundCentroid(mao, centroid.x, centroid.y, centroid.z, 99, 1);
assert.deepStrictEqual(mao, raw, 'explicit scale-1 point must use the exact fast path');

for (const orbitScale of [0.65, 1.25]) {
  const point = { ...raw };
  api.scalePointAroundCentroid(point, centroid.x, centroid.y, centroid.z, 999, orbitScale);
  for (const axis of ['x', 'y', 'z']) {
    const expected = centroid[axis] + (raw[axis] - centroid[axis]) * orbitScale;
    assert(Math.abs(point[axis] - expected) < 1e-12, `${axis} displacement must scale by explicit horizontal orbit scale`);
  }
  assert(Math.abs(Math.hypot(point.x - centroid.x, point.y - centroid.y, point.z - centroid.z) -
    Math.hypot(raw.x - centroid.x, raw.y - centroid.y, raw.z - centroid.z) * orbitScale) < 1e-12,
    'numeric orbit must preserve a spherical radius');
  api.unscalePointAroundCentroid(point, centroid.x, centroid.y, centroid.z, 0.001, orbitScale);
  for (const axis of ['x', 'y', 'z']) {
    assert(Math.abs(point[axis] - raw[axis]) < 1e-12, `spherical orbit inverse round-trip failed on ${axis}`);
  }
}

// Synthetic rigger-height fixture: portrait model height and whole-character
// rigScaleY jointly define vertical proportions; head/hand/foot settings do not.
sandbox.window.SCRATCHBONES_CONFIG = {
  game: { assets: { pngPlaneAvatar: { worldModelWidth: 0.9, portraitScaleBySpecies: { 'mao-ao': { male: 1 } } } } },
};
sandbox.window.HobunjiCharacterRigScaleDefaults = {
  scaleFor(species, gender) {
    return String(species) === 'mao-ao' && String(gender) === 'male'
      ? { x: 1, y: 0.99, head: 3, offsetY: 0.4 }
      : { x: 1, y: 1, head: 1, offsetY: 0 };
  },
};
const height = api.heightMetrics('engh-sho', 'male', 0.72, 0.8);
assert(Math.abs(height.referenceHeight - 0.891) < 1e-12, 'Mao-ao male reference height must compose portrait model height with rigger Y');
assert(Math.abs(height.effectiveHeight - 0.576) < 1e-12, 'target rendered height must compose portrait model height with rigger Y');
assert(Math.abs(height.heightRatio - (0.576 / 0.891)) < 1e-12, 'vertical pose scale must be proportional to rendered character height');

const splitRaw = { x: 0.5, y: 0.6, z: -0.25 };
const splitPoint = { ...splitRaw };
api.transformPosePoint(splitPoint, {
  cx: 0, cy: 0.45, cz: 0, floorY: 0, baseY: 0.4,
  speciesId: 'engh-sho', gender: 'male',
  modelHeight: 0.72, rigScaleY: 0.8,
  armLength: 999, poseOrbitScale: 0.5,
});
assert(Math.abs(splitPoint.x - 0.25) < 1e-12, 'X must use authored horizontal orbit scale');
assert(Math.abs(splitPoint.z + 0.125) < 1e-12, 'Z must use authored horizontal orbit scale');
assert(Math.abs(splitPoint.y - (0.32 + (0.05 + 0.15 * 0.5) * (0.576 / 0.891))) < 1e-12,
  'Y must follow height mapping then scalar orbit about the body centroid');
api.untransformPosePoint(splitPoint, {
  cx: 0, cy: 0.45, cz: 0, floorY: 0, baseY: 0.4,
  speciesId: 'engh-sho', gender: 'male',
  modelHeight: 0.72, rigScaleY: 0.8,
  armLength: 999, poseOrbitScale: 0.5,
});
for (const axis of ['x', 'y', 'z']) assert(Math.abs(splitPoint[axis] - splitRaw[axis]) < 1e-12, `full split transform inverse failed on ${axis}`);

const orbitConfig = JSON.parse(fs.readFileSync('docs/config/combat/species-pose-orbit-scales.json', 'utf8'));
assert.strictEqual(orbitConfig.schema, 'hobunji_species_pose_orbit_scales.v1');
assert.deepStrictEqual(orbitConfig.species, {
  'mao-ao': { male: 1, female: 0.9 },
  'engh-sho': { male: 0.7, female: 0.65 },
  kenkari: { male: 0.5, female: 0.4 },
  rakakoan: { male: 0.5, female: 0.4 },
  mashtzarr: { male: 0.8, female: 0.65 },
  tletingan: { male: 0.5, female: 0.47 },
  nuhongan: { male: 0.5, female: 0.47 },
  longoran: { male: 0.5, female: 0.47 },
}, 'repo defaults must exactly match the complete authored species+gender orbit table');

const game = fs.readFileSync('docs/game.js', 'utf8');
const editor = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
const bandit = fs.readFileSync('docs/js/combat/combat-bandit.js', 'utf8');
const ranged = fs.readFileSync('docs/js/combat/ranged-weapons.js', 'utf8');
const npc = fs.readFileSync('docs/js/npc-held-equipment-v4.js', 'utf8');
const png = fs.readFileSync('docs/js/png-plane-avatar.js', 'utf8');
const localDb = fs.readFileSync('docs/js/local-db-overrides.js', 'utf8');
const lifePreview = fs.readFileSync('docs/js/onboarding-character-creation-life-preview.js', 'utf8');
const weaponPreview = fs.readFileSync('docs/js/onboarding-character-creation-weapon-view-fix.js', 'utf8');
const heldActions = fs.readFileSync('docs/js/held-action-animations.js', 'utf8');
const idleConfig = fs.readFileSync('docs/config/combat/weapon-idle-stances.json', 'utf8');

assert.match(png, /root\.userData\.poseOrbitScale = poseOrbitScale/, 'avatar must cache explicit orbit scale separately from arm length');
assert(png.includes('?? { x: fallbackOrbit, y: fallbackOrbit, z: fallbackOrbit }'), 'avatar emergency fallback must also use a 3D spherical orbit');
assert.match(png, /orbitScaler\?\.resolveAxes\?\.\(speciesId, gender, legacyArmLength\)/, 'avatar construction must resolve species+gender orbit from authored config');
assert.match(game, /let playerPoseOrbitScale = 1/, 'player must cache explicit pose orbit scale');
assert.match(game, /scaleForPose\?\.\(playerPoseOrbitScale, playerArmLength\)/, 'player final pose scale must prefer explicit orbit over anatomy');
assert.match(game, /transformPosePoint\(point, \{[\s\S]*baseY,[\s\S]*modelHeight: playerAvatarModelHeight[\s\S]*poseOrbitScale: playerPoseOrbitScale/, 'player finished point must split horizontal orbit from rigger-derived vertical height mapping');
assert.match(game, /function playerRangedReticleOrbitFrame\(targetOverride = null\)[\s\S]*targetOverride \|\| currentPlayerPerspectiveTarget\(\)\?\.point[\s\S]*yawRad: Math\.atan2\(dx, dz\)[\s\S]*pitchRad: Math\.atan2\(dy, horizontal\)/, 'ranged pose frame must derive yaw and vertical aim from either fishing\'s fixed cast target or the shared finite 3D reticle point, never camera pitch sign conventions');
assert.match(game, /function orbitScaledRangedToolPointTowardReticle\(point, reticleFrame[\s\S]*const pitch = Number\(reticleFrame\?\.pitchRad\) \|\| 0[\s\S]*pitchedY = dy \* cosPitch \+ forward \* sinPitch/, 'explicit orbit math uses positive elevation to raise forward points');
assert.match(game, /const reticleFrame = rangedTracksAim \? playerRangedReticleOrbitFrame\(\) : null[\s\S]*toolAimPitchRad = rangedTracksAim \? -\(reticleFrame\?\.pitchRad \?\? currentPlayerAimPitch\(\)\) : 0[\s\S]*orbitScaledRangedToolPointTowardReticle\(toolHolder\.position, reticleFrame, toolVθ\)/, 'idle ranged stance must use the shared reticle target while applying the corrected visual pitch sign');
assert.match(game, /const reticleAligned = combatSwingAlignToReticle && \(activeTool === 'ranged' \|\| activeTool === 'harpoon' \|\| activeTool === 'adventuring'\)[\s\S]*const reticleFrame = aimWeight > 0 \? playerRangedReticleOrbitFrame\(combatSwingAimTargetOverride\) : null[\s\S]*orbitScaledRangedToolPointTowardReticle\(toolHolder\.position, reticleFrame, vθ\)/, 'ranged and fishing share the scaled reticle frame, with fishing able to pin the selected water tile');
assert.match(game, /rangedReticleOrbit:[\s\S]*species-scale-then-shared-reticle-orbit/, 'mobile pose debug must expose the shared reticle target and reticle-driven orbit mode');
// Player/hostile rig height and orbit equality is executed in test-enemy-mask-slots-and-rig.js.
assert.match(bandit, /poseOrbitScale/, 'bandit melee must propagate explicit orbit scale');
assert.match(bandit, /scaleForPose/, 'bandit melee debug/result scale must not derive primarily from arm length');
assert.match(npc, /transformPosePoint[\s\S]*baseWorld[\s\S]*rigScaleY: 1/, 'NPC held equipment must map authored Y after its real parent hierarchy contributes body scale exactly once');
assert.match(lifePreview, /transformPosePoint[\s\S]*rigScaleY: 1/, 'onboarding life preview must use the same full pose transform contract');
assert.match(weaponPreview, /transformPosePoint[\s\S]*rigScaleY: 1/, 'onboarding weapon view must use the same full pose transform contract');
assert.match(localDb, /speciesPoseOrbitScales/, 'local database override system must expose orbit-scale authoring for in-game testing');

assert.doesNotMatch(editor, /id="poseOrbitScale"|orbitScalesDownloadBtn|orbitScalesSaveOverrideBtn|orbitScalesClearOverrideBtn/, 'Attack Editor must not expose retired per-species weapon-scale authoring controls');
assert.doesNotMatch(editor, /setOverride\('speciesPoseOrbitScales'|setScale\?\.\(\$\('avatarSpecies'\)\.value, \$\('avatarGender'\)\.value/, 'Attack Editor must not author per-species weapon scale anymore');
assert.match(editor, /character-dimensions\.js\?v=/, 'Attack Editor must load the calculated character-height service used by weapon sizing');
assert.match(handGripSource, /'handToolHeightMultiplier', 'Species scale multiplier'/, 'Attack Editor held-item metadata UI must replace species scale authoring with a per-weapon height multiplier');
assert.match(handGripSource, /effectiveToolScaleForTool/, 'held-item runtime must expose the shared base + calculated-height effective scale');
assert.match(editor, /currentPoseOrbitScale/, 'editor may still consume legacy species pose-orbit data internally for pose POSITION mapping');
assert.match(editor, /untransformPosePoint[\s\S]*currentAvatarModelHeight[\s\S]*currentPoseOrbitScale/, 'editor gizmo inverse must undo both horizontal pose orbit and rigger-height Y mapping');
assert.match(editor, /transformPosePoint[\s\S]*currentAvatarModelHeight[\s\S]*currentPoseOrbitScale/, 'editor preview must apply internal pose-position mapping independently from weapon size');
assert.match(editor, /characterBodyScaleRoot/, 'Attack Editor must keep CharacterRigScale on the body root instead of double-scaling the weapon hierarchy');
assert.match(editor, /character-rig-scale\.js/, 'Attack Editor must load the actual whole-body scale runtime used by the visible preview');
assert.match(editor, /HobunjiCharacterRigScale\?\.applyToParent\?\.\(characterBodyScaleRoot/, 'Attack Editor must visibly apply the same body scale its weapon-Y math assumes');
assert.match(editor, /character-rig-scale-defaults\.js/, 'Attack Editor must consume the same character-rigger height defaults as Multi-Avatar Animation Author');

assert.match(helperSource, /let loadGeneration = 0/, 'pose-orbit config loader must version concurrent source requests');
assert.match(helperSource, /loaded && generation === loadGeneration/, 'only the newest repo\/LocalDB request may replace live orbit config');
assert.match(helperSource, /get ready\(\) \{ return readyPromise; \}/, '.ready must always expose the newest selected-source load rather than the parser-time fetch');
assert.match(helperSource, /shoulderGap = Math\.hypot\(/, 'sphere diameter must measure the true 3D separation between shoulder targets');
assert.match(helperSource, /diameter = 2 \* finalArmLength \+ shoulderGap/, 'shoulder sphere must fit twice the final arm reach plus shoulder separation');
assert.doesNotMatch(helperSource, /\.setLength\(|\.clampLength\(|lengthSq\(\)/, 'shared pose scaler must not clamp authored attack animation paths to a sphere surface');
assert.match(helperSource, /A numeric species orbit scale then scales the resulting X\/Y\/Z/, 'shared helper must document isotropic 3D scaling after body-height mapping');
assert.match(helperSource, /head scale\/Y offset, age hunch, hand[\s\S]*foot scale/i, 'vertical weapon scaling must explicitly exclude head-only and attachment-only scale controls');
assert.doesNotMatch(heldActions, /HobunjiSpeciesPoseScale/, 'timing/rotation action data must remain independent of translation scaling');
assert.doesNotMatch(idleConfig, /armLength|poseOrbitScale|poseCentroid|SpeciesPoseScale/i, 'authored idle pose data must not contain species scaling');

const tletingan = JSON.parse(fs.readFileSync('docs/config/species/tletingan.json', 'utf8'));
assert.strictEqual(tletingan.male.armLength, 0.612, 'anatomical arm length must remain intact');
assert.strictEqual(tletingan.female.armLength, 0.603, 'anatomical arm length must remain intact');


// Execute the real orbit helper at every cardinal heading, with positive/negative elevation
// and a legitimate world-zero pivot (not the deliberately nonzero player fallback).
{
  const orbitSource = game.slice(game.indexOf('      function orbitScaledRangedToolPointTowardReticle('), game.indexOf('      window.HobunjiAttackArmReachDebug'));
  const orbit = vm.runInNewContext(orbitSource + '\n orbitScaledRangedToolPointTowardReticle;', {
    scaleToolWorldPointAroundPlayerCentroid() {},
    _toolPoseCentroidDebug: { finalWorld: {} },
    THREE: { MathUtils: { radToDeg: n => n * 180 / Math.PI } },
    playerMesh: { position: { x: 9, y: 9, z: 9 } },
  });
  for (const yaw of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    for (const pitch of [-Math.PI / 6, 0, Math.PI / 6]) {
      const point = { x: Math.sin(yaw), y: 0, z: Math.cos(yaw), set(x,y,z) { Object.assign(this,{x,y,z}); } };
      orbit(point, { yawRad: yaw, pitchRad: pitch, pivotX: 0, pivotY: 0, pivotZ: 0 }, yaw);
      assert(Math.abs(point.y - Math.sin(pitch)) < 1e-10, 'reticle elevation must raise/lower a forward weapon point at every heading');
      assert(Math.abs(Math.hypot(point.x, point.y, point.z) - 1) < 1e-10, 'aim orbit preserves radius');
    }
  }
}
// Both reloadable bow definitions opt in; their authored ready and empty
// stances remain distinct, and NPC recovery uses the opposite endpoint.
{
  const start = ranged.indexOf('  const POSE_CHANNELS =');
  const end = ranged.indexOf('  function playerActionLabel(', start);
  const source = ranged.slice(start, end);
  const sample = vm.runInNewContext(source + '\n poseAtAction;', {
    poseForAction: (def, kind) => kind === 'load' ? def.loadPose : def.firePose,
    fireReleaseFrac: () => 0.08, fireWindupFrac: () => 0.05,
  });
  const neutral = { x: 0.23, y: 0.08, z: 0.14, pitch: 16, yaw: 65, roll: 11, bodyYaw: -52 };
  const empty = { x: 0, y: 0.12, z: 0.18, pitch: -8, yaw: 0, roll: 0, bodyYaw: 0 };
  const def = { switchReadyOnRecovery: true, fireSequence: 'attack', reloadSequence: 'attack',
    fireHoldFrac: 0.17, reloadHoldFrac: 0.692, firePose: { neutral, windup: neutral, strike: neutral },
    loadPose: { neutral: empty, windup: empty, strike: empty } };
  for (const [kind, from, to] of [['fire', neutral, empty], ['load', empty, neutral]]) {
    for (const key of Object.keys(from)) {
      assert(Math.abs(sample(def, kind, 0)[key] - from[key]) < 1e-10);
      assert(Math.abs(sample(def, kind, 1)[key] - to[key]) < 1e-10);
    }
  }
  assert.equal(sample({ ...def, switchReadyOnRecovery: false }, 'fire', 1).yaw, neutral.yaw, 'other ranged archetypes retain their own recovery');
  assert.match(ranged, /returnNeutral: poseForAction\(def, kind === 'load' \? 'fire' : 'load'\)\?\.neutral/);
  assert.match(game, /readyTransition === 'fire' \? 1 - recovery : readyTransition === 'load' \? recovery/);
}


// Execute the actual stance aiming helper with independent attack/idle preferences.
{
  const orbitSource = game.slice(game.indexOf('      function orbitScaledRangedToolPointTowardReticle('), game.indexOf('      window.HobunjiAttackArmReachDebug'));
  const idleSource = game.slice(game.indexOf('      const _qIdleStanceAim ='), game.indexOf('      function updateToolMesh(dt)'));
  class Axis { set(x,y,z) { Object.assign(this,{x,y,z}); return this; } }
  class Rotation { setFromAxisAngle(axis, angle) { this.axis = {...axis}; this.angle = angle; return this; } }
  const frame = { yawRad: Math.PI/2, pitchRad: Math.PI/6, pivotX: 0, pivotY: 0, pivotZ: 0 };
  let scales = 0;
  const ctx = {
    THREE: { Quaternion: Rotation, Vector3: Axis, MathUtils: { radToDeg: n=>n*180/Math.PI } },
    scaleToolWorldPointAroundPlayerCentroid() { scales++; },
    _toolPoseCentroidDebug: { finalWorld: {} }, playerMesh: { position: {x:0,y:0,z:0} },
    playerRangedReticleOrbitFrame: ()=>frame, playerFacing: 0,
    s_meleeStanceReticleOrbit: false, s_meleeReticleOrbit: true,
    activeTool:'weapon', heldMode:'tool', combatSwingAnim:null, toolSwingT:0,
    window:{ CharacterActionLocks:{isLocked:()=>false} },
  };
  vm.createContext(ctx);
  const aim = vm.runInContext(orbitSource + idleSource + '\n aimPlayerMeleeIdleStance;', ctx);
  const rotations = [];
  const holder = { visible:true, position:{x:0,y:0,z:1,set(x,y,z){Object.assign(this,{x,y,z});}},
    quaternion:{premultiply(q){rotations.push({axis:{...q.axis},angle:q.angle});return this;}} };
  assert.equal(aim(holder,0), false, 'default attack aiming must not enable stance aiming');
  assert.equal(scales,0);
  assert.equal(holder.position.z,1);
  ctx.s_meleeStanceReticleOrbit=true;
  ctx.s_meleeReticleOrbit=false;
  assert.equal(aim(holder,0),true,'stance aiming remains independently available with attack aiming disabled');
  assert.equal(scales,1,'aimed stance is species-scaled exactly once');
  assert(Math.abs(holder.position.x-Math.cos(frame.pitchRad))<1e-10);
  assert(Math.abs(holder.position.y-Math.sin(frame.pitchRad))<1e-10);
  assert(Math.abs(holder.position.z)<1e-10);
  assert.equal(rotations.length,2);
  assert.equal(rotations[0].angle,frame.yawRad);
  assert.equal(rotations[1].angle,-frame.pitchRad);
  assert(Math.abs(rotations[1].axis.z+1)<1e-10,'pitch uses the reticle-right axis, not the authored weapon yaw');
  for(const state of [{activeTool:'ranged'},{heldMode:'none'},{combatSwingAnim:'sweep'},{toolSwingT:0.5}]) {
    Object.assign(ctx,{activeTool:'weapon',heldMode:'tool',combatSwingAnim:null,toolSwingT:0},state);
    assert.equal(aim(holder,0),false,'non-idle melee states do not enter stance aiming');
  }
  assert.equal(scales,1);
  assert.match(game,/let s_meleeReticleOrbit = true;/);
  assert.match(game,/let s_meleeStanceReticleOrbit = false;/);
  const stanceSource = fs.readFileSync('docs/js/weapon-tool-stances.js','utf8');
  assert.match(stanceSource,/if \(!idleReticleApplied && \(activeSlot === 'weapon' \|\| torchIdle\)\)/,'ordinary scale must not run a second time after aimed stance');
  assert.match(stanceSource,/clearanceContext\.preserveOrientation=idleReticleApplied\|\|/);
}

console.log('species/gender authored pose orbit scaling regression: ok');
