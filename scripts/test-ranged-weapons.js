#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');
const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const game = read('docs/game.js');
const ranged = read('docs/js/combat/ranged-weapons.js');
const pngAvatar = read('docs/js/png-plane-avatar.js');
const portraitUtils = read('docs/js/portrait-utils.js');
const audioSystem = read('docs/js/audio-system.js');
const bandit = read('docs/js/combat/combat-bandit.js');
const editor = read('docs/tools/attack-animation-editor/index.html');
const index = require('./classic-script-group-index.js').expandClassicScriptGroups();
const combatConfig = JSON.parse(read('docs/config/combat/attack-values.json'));
const gangConfig = JSON.parse(read('docs/config/bandits/bandit-gang-config.json'));
const scratchbonesConfig = read('docs/config/scratchbones-config.js');
const actionArcUi = read('docs/js/action-arc-ui.js');

assert.match(index, /js\/combat\/ranged-weapons\.js/, 'runtime must load the ranged module');
assert.match(game, /ranged:\s*\['shoot', 'ammo_select', 'potion_select'\]/, 'ranged slot must expose fire, ammo-selection, and contextual potion actions');
assert.match(game, /ranged:\s*null/, 'equipment must own a dedicated ranged slot');
assert.match(game, /activeTool === 'weapon'\) setActiveTool\('ranged'\)/, 'combat toggle must swap melee to ranged');
assert.match(game, /activeTool === 'ranged'\) setActiveTool\('weapon'\)/, 'combat toggle must swap ranged to melee');

assert.strictEqual(combatConfig.rangedWeapons.crossbow.projectileCount, 1, 'crossbow must be single-shot');
assert.ok(combatConfig.rangedWeapons.scatterbow.projectileCount > 1, 'scatterbow must fire multiple projectiles');
assert.ok(combatConfig.rangedWeapons.scatterbow.spreadDeg > 0, 'scatterbow must have a cone spread');
assert.match(ranged, /arrow_long\.png/, 'crossbow must use the long arrow visual');
assert.match(ranged, /arrow_short\.png/, 'scatterbow must use the short arrow visual');
assert.match(ranged, /SphereGeometry/, 'projectile collision body must be a sphere');
assert.match(ranged, /visible:\s*false/, 'projectile collider must remain hidden');
assert.match(ranged, /Math\.abs\(diff\) > PROJECTILE_PERP_DEAD_RAD/, 'projectile PNG must retain the shared animal-style 15-degree camera-facing deadzone');
assert.match(ranged, /facePivot\.rotation\.y = p\.faceTwistRad/, 'visual deadzone must stay isolated to the projectile sprite child instead of steering the projectile');
assert.ok(fs.existsSync(path.join(root, 'docs/assets/audio/sfx/combat/sfx_loading_mechanism.m4a')), 'loading mechanism recording must be present');
assert.ok(fs.existsSync(path.join(root, 'docs/assets/audio/sfx/combat/sfx_shootarrow.m4a')), 'arrow firing recording must be present');
assert.ok(fs.existsSync(path.join(root, 'docs/assets/audio/sfx/combat/sfx_arrow_hit.mp3')), 'arrow impact recording must be present');
assert.match(scratchbonesConfig, /"rangedLoad":\s*\{\s*"url":\s*"assets\/audio\/sfx\/combat\/sfx_loading_mechanism\.m4a"/, 'combat audio config must register the ranged loading cue');
assert.match(scratchbonesConfig, /"rangedFire":\s*\{\s*"url":\s*"assets\/audio\/sfx\/combat\/sfx_shootarrow\.m4a"/, 'combat audio config must register the ranged firing cue');
assert.match(scratchbonesConfig, /"rangedImpact":\s*\{\s*"url":\s*"assets\/audio\/sfx\/combat\/sfx_arrow_hit\.mp3"/, 'combat audio config must register the ranged impact cue');
assert.match(ranged, /playProjectileImpactSfx\(p, coverHit\.t, true\)/, 'cover impacts must carry the cover flag while arrows retain their impact sound');
assert.match(ranged, /playProjectileImpactSfx\(p, nearest\.interval\.enter\)/, 'arrows must sound at actor impacts');
assert.match(scratchbonesConfig, /"rangedLoad":[^\n]*"volume":\s*0\.42/, 'loading mechanism cue must use the quieter mix');
assert.match(scratchbonesConfig, /"rangedFire":[^\n]*"volume":\s*1\.0/, 'arrow cue must use full mobile-safe media-element volume');
assert.doesNotMatch(scratchbonesConfig.match(/"rangedFire":[^\n]*/)?.[0] || '', /gainBoost/, 'delayed arrow playback must not depend on a suspendable AudioContext gain path');
assert.match(audioSystem, /function playOneShotSfx\([\s\S]*playSfxAudioElement\(snd, volume, Number\(cfgEntry\.gainBoost\) \|\| 1\)/, 'combat one-shots must honor optional gain boost');
assert.match(ranged, /SCATTERBOW_LOAD_CHORUS_MS\s*=\s*\[0, 55, 110\]/, 'scatterbow loading must use a delayed mechanism chorus');
assert.match(ranged, /SCATTERBOW_FIRE_CHORUS_MS\s*=\s*\[0, 28, 56, 84, 112, 140\]/, 'scatterbow firing must stagger one sound per projectile');
assert.match(ranged, /const layerVolumeScale = itemKey === 'scatterbow' \? \(kind === 'load' \? 0\.55 : 0\.52\) : 1/, 'scatterbow chorus layers must be normalized after cue rebalancing');
assert.match(ranged, /if \(kind === 'load'\) playRangedActionSfx\(itemKey, 'load'\)/, 'player loading must trigger its cue at animation start');
assert.match(ranged, /playRangedActionSfx\(action\.itemKey, 'fire'\)[\s\S]*spawnVolley/, 'player firing cue must align with projectile release');
assert.match(ranged, /PROJECTILE_PERP_DEAD_DEG\s*=\s*15/, 'projectile PNGs must use dedicated 15-degree rotation windows');
assert.match(ranged, /Math\.abs\(diff\) > PROJECTILE_PERP_DEAD_RAD/, 'projectile rotation must use its dedicated 15-degree deadzone rather than the wider animal threshold');
assert.match(ranged, /function projectileTrailColors\([\s\S]*ResourceRings\?\.AFFLICTION_COLORS[\s\S]*ResourceRings\?\.neonizeColor/, 'projectile trails must reuse the melee/resource-ring affliction palette');
assert.match(ranged, /function projectileAfflictionBonuses\([\s\S]*team === 'player'\)[\s\S]*ammoPayload\?\.afflictionBonuses[\s\S]*afflictionBonusesForTag/, 'player arrows must use their ammo loadout while enemy arrows retain their tag affliction');
assert.match(ranged, /function createProjectileTrails\([\s\S]*CombatProjectileTrails\?\.create/, 'ranged projectiles delegate trail presentation to the GPU renderer');
assert.match(index, /js\/combat\/projectile-trail-renderer\.js/, 'runtime loads dedicated trail owner');
// Impacts may scale the strength, but must retain the exact ammo affliction identities
// that were used to construct the trail. Exercise the shipped resolver for both hit types.
const impactPowerStart=ranged.indexOf('  function impactPower(');
const impactPowerEnd=ranged.indexOf('  function actorDebugHitbox(',impactPowerStart);
assert(impactPowerStart>=0&&impactPowerEnd>impactPowerStart,'projectile impact has a shared power resolver');
let headshot=false;
const resolvePower=new Function('headshotForImpact','let lastHeadshot=null; const HEADSHOT_MULTIPLIER=2, RANGED_POWER_SCALE=0.5;\n'+ranged.slice(impactPowerStart,impactPowerEnd)+'\nreturn impactPower;')(()=>headshot);
const testAmmo={itemKey:'crossbow',afflictionBonuses:{bleedingHealth:.15,woundedStamina:.2}};
const bodyPower=resolvePower(testAmmo,null,null,null,0);
assert.deepStrictEqual(bodyPower.afflictionBonuses,{bleedingHealth:.075,woundedStamina:.1},'body impact applies ranged buildup at the global scale under the original identities');
headshot=true;
const headPower=resolvePower(testAmmo,null,null,null,0);
assert.deepStrictEqual(headPower.afflictionBonuses,{bleedingHealth:.15,woundedStamina:.2},'headshots double potency but preserve trail affliction identities');
assert.deepStrictEqual(testAmmo.afflictionBonuses,{bleedingHealth:.15,woundedStamina:.2},'headshot scaling never mutates the original ammo payload');
assert.strictEqual((ranged.match(/afflictionBonuses:\s*power\.afflictionBonuses/g)||[]).length,3,'player, hostile/companion and player-victim impact adapters all use the shared resolved afflictions');
assert.match(ranged, /snapshot:\s*\(\) => \(\{[\s\S]*projectileDeadzoneDeg:[\s\S]*activeTrailMeshes:/, 'mobile ranged debug snapshot must report deadzone and comet-trail state');
assert.match(ranged, /deps\.debugLog\?\.\('Ranged update:/, 'ranged startup must summarize the latest change in the visible mobile debug log');
assert.match(game, /awardRangedMastery:[\s\S]*debugLog,\s*\/\/ Lets the ranged module report/, 'game bootstrap must supply the visible debug logger to the ranged module');
assert.match(index, /ranged-weapons\.js\?v=[A-Za-z0-9_.-]+/, 'game bootstrap must invalidate the ranged projectile/orbit cache');
assert.match(index, /scratchbones-config\.js\?v=[A-Za-z0-9_.-]+/, 'game bootstrap must keep the current mobile-safe ranged/audio config cache tag');
assert.match(index, /game\.js\?v=\d+\w*/, 'game bootstrap must invalidate the ranged loadout/input wiring cache');

assert.match(ranged, /SPECIAL_AMMO_MAX\s*=\s*8/, 'special ammo must use the shared 0/8 cap');
assert.match(ranged, /SPECIAL_AMMO_LOOT_CHANCE\s*=\s*0\.72/, 'all enemy corpses must have a high special-ammo drop chance');
assert.match(ranged, /BASIC_AMMO_EFFECTS[\s\S]*knockbackMul:\s*0\.25/, 'basic ranks must offer afflictions or a stacking knockback boost');
assert.match(ranged, /shrapnelUntil[\s\S]*bleedingHealth[\s\S]*woundedStamina/, 'Shrapnel must turn the target’s movement into both requested afflictions');
assert.match(ranged, /disorientUntil[\s\S]*movementDirectionMultiplier/, 'Concussive must expose a three-second reversed-movement debuff');
assert.match(game, /footingDamageMultiplier[\s\S]*Math\.max\(0, footingOverride\)/, 'damage routing must support explicit zero Footing damage for normal ranged hits');
assert.match(ranged, /footingDamageMultiplier:\s*2\.25/, 'Concussive ammo must explicitly opt into high Footing damage');
assert.match(game, /activeTool === 'ranged'[\s\S]*_desktopSelectionArc\?\.openAmmo/, 'holding ranged Action 2 must open the ammo selection arch');
assert.match(actionArcUi, /scrollAmmo\(dir\)[\s\S]*_setActive\([\s\S]*Highlight only/, 'scrolling ammo must highlight without equipping before release');
assert.doesNotMatch(actionArcUi.match(/scrollAmmo\(dir\)[\s\S]*?\n\s*},\n\s*scrollEntries/)?.[0] || '', /cycleAmmo/, 'the shared ammo arch must not cycle/equip ammo during navigation');
assert.match(game, /rangedAmmoAction2Press\.held\) window\._desktopSelectionArc\?\.releaseSelection\(\)/, 'releasing the original held ammo input must commit the highlighted ammo');
assert.match(actionArcUi, /_openAmmoArc\(\)[\s\S]*_openEntries\('ammo',[\s\S]*ordinary-radius arch primitive/, 'special ammo must use the normal shared arch radius and icon presentation');
assert.match(editor, /heavy_weapon_idle[\s\S]*light_weapon_idle/, 'attack editor must expose the two runtime Heavy/Light weapon stances');
assert.match(editor, /neutralWeight[\s\S]*const sweepBasisZ = anim\.style === 'sweep'[\s\S]*toolPlane\.rotation\.z = [^\n]*sweepBasisZ/, 'attack editor weapon orientation must derive from the previewed animation and runtime Neutral correction');

assert.match(editor, /value="load">Load: Neutral → Windup → Neutral/, 'editor must expose loading playback');
assert.match(editor, /value="fire">Fire: Neutral → Strike → Neutral/, 'editor must expose firing playback');
assert.match(editor, /Crossbow — Load/, 'editor must include crossbow load preset');
assert.match(editor, /Scatterbow — Fire/, 'editor must include scatterbow fire preset');
assert.match(editor, /Tool scale \(uniform\)/, 'editor must expose neutral tool scale');
assert.match(editor, /neutralOnly:\s*true/, 'tool scale must only be authored on the neutral pose');
assert.match(editor, /id="neckStrength"[^>]*min="0"[^>]*max="4"[^>]*value="1"/, 'editor must expose the preview-only neck skin-weight strength slider');
assert.match(editor, /id="neckRadius"[^>]*min="0\.005"[^>]*max="2\.00"[^>]*value="0\.30"/,
  'editor starts at the restored native 30% shoulder blend');
assert.match(editor, /const overrideWeights = neckPreviewRadiusCustomized \|\| neckPreviewWeightStrength !== 1;/,
  'either explicitly edited diagnostic may request a reversible weight override');
assert.match(editor, /if \(overrideWeights && neckRig\.headOffsetJoint\)[\s\S]*weights\.setXYZW\(index, skin\.wa, skin\.turn, skin\.scale, skin\.wb\)/,
  'only an explicit diagnostic edit rewrites the real spine/rotation/scale skin weights');
assert.match(editor, /neckPreviewOriginalSkin\.get\(geometry\)[\s\S]*indices\.array\.set\(baseline\.indices\)[\s\S]*weights\.array\.set\(baseline\.weights\)/,
  'preview radius tweaks restore original four-slot indices and weights before reapplying');
{
  const start = editor.indexOf('  const neckJoint = avatarModel?.userData?.neckRig?.neckJoint;', editor.indexOf('function applyPoseToRig(pose)')); // Actual neck composition in the pose preview.
  const end = editor.indexOf('  applyBodySink(', start);
  assert(start >= 0 && end > start, 'editor neck composition must exist');
  const compose = new Function('avatarModel', 'rig', 'handCalibrationPresentationActive', 'rotationPreviewHasHead', 'rotationPreview', 'restoreRotationPreviewNeck', editor.slice(start, end));
  const neckJoint = { rotation: { x: .1, y: 0, z: .2, order: 'XYZ', set(x,y,z,order) { Object.assign(this, {x,y,z,order}); } } }; // Fake neck joint records real Euler assignments.
  const avatarModel = { userData: { neckRig: { neckJoint } } }; // Minimal live rig shape consumed by the extracted code.
  const rig = { rotation: { y: .6 } }; // Authored body yaw should be cancelled by automatic head yaw.
  const preview = { neckJoint, pitch: .25, yaw: -.3 }; // Explicit head preview combines with the baseline correction.
  const apply = (calibration, testingHead) => compose(avatarModel, rig, calibration, () => testingHead, preview, () => assert.fail('existing preview joint should not be restored'));
  apply(false, false);
  assert.equal(neckJoint.rotation.y, -.6, 'automatic body-yaw counter-turn is independent of neck weight strength');
  apply(false, true);
  assert(Math.abs(neckJoint.rotation.y - (-.9)) < 1e-9, 'explicit preview yaw is additive to automatic counter-turn');
  assert.equal(neckJoint.rotation.x, .25, 'explicit preview pitch is applied');
  assert.equal(neckJoint.rotation.order, 'YXZ', 'preview follows runtime Euler order');
  apply(true, true);
  assert.equal(neckJoint.rotation.y, 0, 'calibration must neutralize head yaw even during explicit preview');
}
assert.match(editor, /applyNeckPreviewWeightStrength\(skin, rawTurn, neckPreviewWeightStrength, spineWeight\)/,
  'strength changes real rotation skin weights independently of the neck angle');
{
  const start = editor.indexOf('function applyNeckPreviewWeightStrength(');
  const end = editor.indexOf('\n}', start) + 2;
  assert(start >= 0 && end > start, 'production preview weight function exists');
  const apply = new Function(editor.slice(start, end) + '\nreturn applyNeckPreviewWeightStrength;')();
  // Test the actual production arithmetic at zero, neutral, intermediate, and saturated influence.
  for (const [strength, expected] of [[0, .2], [1, .4], [2, .8], [4, 1]]) {
    const skin = apply({ scale: .2 }, .4, strength, .25);
    assert(Math.abs(skin.turn + skin.scale - expected) < 1e-9, 'rotation weight scales and clamps');
    assert.strictEqual(skin.scale, .2, 'painted scale influence is preserved');
    assert(Math.abs(skin.wa + skin.wb + skin.turn + skin.scale - 1) < 1e-9, 'skin weights sum to one');
    assert(Math.abs(skin.wb - (1 - expected) * .25) < 1e-9, 'remaining body weight preserves spine interpolation');
  }
}
assert.match(editor, /id="showHeadSkinVertices"/, 'editor must expose a head-skinned vertex overlay toggle');
assert.match(editor, /function rebuildHeadSkinVertexOverlay\(\)[\s\S]*neckTurnWeightAtVertex\(indices, weights, index\)[\s\S]*new THREE\.Points/,
  'head overlay must visualize only the rotating head bones, never the separate placement bone');
assert.match(editor, /if \(bone === 8 \|\| bone === 9\) total \+= weights\.array\[offset\]/,
  'head-weight heatmap must sum actual neck and head-scale influence slots');
assert.match(editor, /function updateHeadSkinVertexOverlay\(\)[\s\S]*(?:boneTransform|applyBoneTransform)/, 'head overlay markers must follow the live skinned deformation');
assert.match(editor, /lightBlendColor[\s\S]*fullHeadColor[\s\S]*\.lerp\(fullHeadColor, vertex\.headWeight\)/, 'head overlay must use a visible weight heatmap');
const exportFunction = editor.slice(editor.indexOf('function exportAnimObject()'), editor.indexOf("$('exportBtn').onclick"));
assert.doesNotMatch(exportFunction, /neckPreview|neckStrength|neckRadius|headSkinVertex/, 'preview neck diagnostics must not leak into attack exports');
assert.match(game, /toolHolder\.scale\.setScalar\(sampled\.scale\)/, 'runtime must apply authored neutral tool scale'); // The sampled scale comes from SharedAttackPose.samplePose (covered by test-shared-attack-pose.js).
assert.match(game, /playerIdlePose\?\.\(equipmentSlots\.ranged\)/, 'runtime must select the loaded or empty ranged neutral pose');
assert.match(game, /function updatePlayerHeadAim\(\)/, 'runtime must own global player head aim tracking');
assert.match(game, /angleDiff\(targetWorldYaw, playerMesh\.rotation\.y \+ composerYawDelta\)/, 'head aim must counter the fully composed rendered body yaw');
assert.match(pngAvatar, /top \+ totalHeight \* fraction/, 'neck pivot must be measured from the avatar top rather than its feet');
assert.match(pngAvatar, /const fraction = Number\.isFinite\(neckHeightFraction\) \? neckHeightFraction : 0\.13/, 'neck weighting must default to the head-only region');
const sharedNeckRig = pngAvatar.slice(pngAvatar.indexOf('function buildSkinnedSinglePlaneAssembly'), pngAvatar.indexOf('function createSinglePlaneAssembly'));
assert.match(sharedNeckRig, /y:\s*modelHeight \/ 2 - \(pivotPx\.y \/ pxH\) \* modelHeight/, 'shared neck pivot must use the plane-local coordinate used by the Multi-Avatar Animation Author');
assert.doesNotMatch(sharedNeckRig, /neckLocal[\s\S]*- assemblyY/, 'shared neck pivot must not subtract the assembly placement twice');
assert.match(portraitUtils, /onlyHeadSprite[\s\S]*fighter's undecorated base head only/, 'portrait renderer must support an undecorated base-head alpha mask');
assert.match(pngAvatar, /function detectHeadRigPixels\([\s\S]*headMask\.centroidPx\.x[\s\S]*method: 'head-sprite-alpha-centroid'/, 'shared neck rig must derive its horizontal pivot from the base-head alpha centroid');
assert.match(pngAvatar, /function buildSkinnedPlaneGeometry\([\s\S]*coverageMode: cropped \? 'bounded-png-plane' : 'full-png-plane'/, 'shared neck geometry retains a full-plane fallback and reports bounded coverage');
assert.match(pngAvatar, /const fullRows = neckBlendRows\(fullSegmentsY, pixelHeight, band\.topPx, band\.bottomPx\)/, 'bounded geometry starts with the original full-canvas neck-adaptive grid');
assert.match(pngAvatar, /const x0 = \(firstColumn \+ column\) \/ fullSegmentsX \* pixelWidth/, 'bounded neck geometry preserves original source-space vertex positions');
assert.match(pngAvatar, /planeBoundsPx:[\s\S]*planeCellCount:/, 'shared neck geometry must expose plane-coverage diagnostics');
assert.match(pngAvatar, /const band = neckBlendBand\(neckLocal\.y, modelHeight, pixelHeight\)/,
  'shared player and NPC rigs anchor the broad blend to the exact species base-head bottom');
assert.match(pngAvatar, /const height = safeHeight \* \.30;/,
  'portrait resolution must not alter the restored 30% rotation falloff');
assert.match(editor, /PNGPlaneAvatar\.humanoidSpineSkinAt\(y, neckRig\.neckLocal\.y, modelHeight, pixelX, neckRig\.headBoundsPx, radius, originalRadius/,
  'diagnostic slider uses the same skin calculation with independent turn and scale radii');
assert.match(pngAvatar, /neckBlendWeight\(y, neckY, turnHeight, modelHeight, true\)/,
  'shared broad falloff remains continuous at small diagnostic radii');
assert.match(sharedNeckRig, /frontMaterial\.skinning = true;[\s\S]*backMaterial\.skinning = true;/, 'r128 portrait materials must explicitly compile their skinning shader path');
assert.match(editor, /renderProfileToCanvas\(headCanvas, profile, \{ onlyHeadSprite: true/, 'attack editor must render the head-only centroid mask');
assert.strictEqual((game.match(/renderProfileToCanvas\(headCanvas, profile, \{ onlyHeadSprite: true/g) || []).length, 1, 'player neck rig must use the head-only centroid mask');
assert.match(game, /renderProfileToCanvas\(headCanvas, profile, \{ \.\.\.staticRenderOptions, onlyHeadSprite: true \}\)/, 'walking NPC neck rig must also use the head-only centroid mask');
assert.match(index, /png-plane-avatar\.js\?v=\d+\w*/, 'game bootstrap must invalidate the broad-deformation cache');
assert.match(editor, /png-plane-avatar\.js\?v=[A-Za-z0-9_.-]+/, 'attack editor must invalidate the sprite-anchored neck cache');
assert.doesNotMatch(editor, /Head Yaw|headYaw/, 'head turn must not be an authored attack-pose channel');

for (const itemKey of ['crossbow', 'scatterbow']) {
  const def = combatConfig.rangedWeapons[itemKey];
  assert.strictEqual(def.reloadDurationS, 1.04, `${itemKey} must preserve the authored load duration`);
  assert.strictEqual(def.reloadSequence, 'attack', `${itemKey} load must include windup and strike stages`);
  assert.strictEqual(def.reloadWindupFrac, 0.55, `${itemKey} must preserve the authored load windup timing`);
  assert.strictEqual(def.reloadStrikeFrac, 0.56, `${itemKey} must preserve the authored load strike timing`);
  assert.strictEqual(def.reloadHoldFrac, 0.692, `${itemKey} must preserve the authored load hold timing`);
  assert.strictEqual(def.fireDurationS, 1.04, `${itemKey} must preserve the authored fire duration`);
  assert.strictEqual(def.fireSequence, 'attack', `${itemKey} fire must include windup and strike stages`);
  assert.strictEqual(def.fireWindupFrac, 0.05, `${itemKey} must preserve the authored fire windup timing`);
  assert.strictEqual(def.fireAtFrac, 0.08, `${itemKey} must preserve the authored fire strike timing`);
  assert.strictEqual(def.fireHoldFrac, 0.17, `${itemKey} must preserve the authored fire hold timing`);
}
assert.match(ranged, /AUTHORED_FIRE_POSE[\s\S]*neutral:\s*\{[^}]*scale:\s*1\.77/, 'fire neutral must use the higher authored tool scale');
assert.match(ranged, /AUTHORED_LOAD_POSE[\s\S]*neutral:\s*\{[^}]*scale:\s*1\.77/, 'load neutral must use the higher authored tool scale');
assert.strictEqual((ranged.match(/firePose:\s*clonePoseSet\(AUTHORED_FIRE_POSE\)/g) || []).length, 2, 'both weapons must use the authored fire pose set');
assert.strictEqual((ranged.match(/loadPose:\s*clonePoseSet\(AUTHORED_LOAD_POSE\)/g) || []).length, 2, 'both weapons must use the authored load pose set');
assert.match(ranged, /sequence === 'attack'[\s\S]*poses\.neutral, poses\.windup[\s\S]*poses\.windup, poses\.strike/, 'full ranged playback must traverse windup and strike');
assert.match(editor, /crossbow_load[\s\S]*?sequence: 'attack'[\s\S]*?scale: 1\.77/, 'crossbow load preset must include every pose stage at the higher scale');
assert.match(editor, /scatterbow_load[\s\S]*?sequence: 'attack'[\s\S]*?scale: 1\.77/, 'scatterbow load preset must include every pose stage at the higher scale');

assert.strictEqual(gangConfig.rangedWeaponChanceByRank.captain, 1, 'captains must always retain a ranged option');
assert.match(bandit, /weaponKey:\s*weapon\.weaponKey,[\s\S]*rangedWeaponKey/, 'bandits must retain both melee and ranged weapon keys');
assert.match(ranged, /distToPlayer < minRange[\s\S]*_rangedMode = false/, 'bandits must fall back to melee at close range');
assert.match(ranged, /window\.__rangedDebug/, 'debug surface must be available by default');

console.log('ranged weapon integration tests passed');
