const assert = require('assert');
const fs = require('fs');

const editor = fs.readFileSync('docs/tools/attack-animation-editor/index.html', 'utf8');
const heldActions = fs.readFileSync('docs/js/held-action-animations.js', 'utf8');
const meleeSpacing = fs.readFileSync('docs/js/combat/melee-pose-spacing.js', 'utf8');

// Parse-check the browser module after stripping static ESM imports.
const moduleMatch = editor.match(/<script type="module">([\s\S]*?)<\/script>/);
assert(moduleMatch, 'editor module script must exist');
const parseSource = moduleMatch[1].replace(/^\s*import\s+.*?;\s*$/gm, '');
assert.doesNotThrow(() => new Function(parseSource), 'editor module must remain syntactically valid');

// One gameplay action selector owns both animation and practical context.
assert.match(editor, /id="actionSelect"/, 'unified Action selector must exist');
assert.match(editor, /const ACTION_DEFS = \[/, 'Action registry must drive editor state');
assert.match(editor, /applySelectedAction\(\)/, 'Action changes must apply animation and practical context together');
assert.doesNotMatch(editor, /id="presetSelect"|\$\('presetSelect'\)/, 'retired preset selector must not return');
assert.doesNotMatch(editor, /id="statSlotSelect"|\$\('statSlotSelect'\)/, 'retired independent stats selector must not return');

// Non-attacks are first-class actions with zero practical attack effects.
for (const id of ['crossbow_load', 'scatterbow_load', 'drink']) {
  assert.match(editor, new RegExp(`id: '${id}'[^\\n]*practical: false`), `${id} must be a non-attack Action`);
}
for (const id of ['weapon_throw', 'flask_throw']) {
  assert.match(editor, new RegExp(`id: '${id}'[^\\n]*heldAnimationKey:`), `${id} must be a first-class Action backed by HeldActionAnimations`);
}
assert.match(editor, /const ZERO_PRACTICAL_FIELDS = \[/, 'non-attacks must render explicit zero practical fields');
assert.match(editor, /value="0" disabled data-zero-practical/, 'zero practical fields must be locked rather than mutating shared combat config');
assert.match(editor, /Effective attack damage, range, hit cone, knockback, and attack stamina cost are all 0/, 'non-attack zero semantics must be visible');

// One editPhase owns tabs, sliders, and TransformControls.
assert.match(editor, /let editPhase = 'windup'/, 'single editPhase state must exist');
assert.match(editor, /id="activePosePanel"/, 'only one pose control panel should be rendered');
assert.match(editor, /selectEditPhase\(phase/, 'pose tabs must drive the unified edit state');
assert.match(editor, /const p = anim\.poses\[editPhase\]/, 'gizmo must edit the same selected pose');
assert.doesNotMatch(editor, /id="gizmoPhase"|\$\('gizmoPhase'\)/, 'separate gizmo phase selector must not return');
assert.doesNotMatch(editor, /id="panelNeutral"|id="panelWindup"|id="panelStrike"/, 'three always-open pose panels must not return');
assert.doesNotMatch(editor, /scrubNeutralBtn|scrubWindupBtn|scrubStrikeBtn/, 'separate scrub-to-pose buttons must not return');
assert.match(editor, /js\/combat\/melee-pose-spacing\.js/, 'Attack Editor must load the exact shared melee spacing math used by gameplay');
// Execute the real preparation function rather than pinning its mirror
// predicate to one syntax: legacy Backhand and authored Quick Attack signs
// must both calibrate the original ray before reflecting the poses.
{
  const extract = name => {
    const start = editor.indexOf('function ' + name + '(');
    const end = editor.indexOf('\n}\n', start);
    assert(start >= 0 && end > start, name + ' must exist');
    return editor.slice(start, end + 2);
  };
  const spacingWindow = {}; // Real shared calibration, with a call-order probe.
  new Function('window', meleeSpacing)(spacingWindow);
  const spacing = spacingWindow.MeleePoseSpacing;
  const calls = [];
  const raw = {
    style: 'sweep', neutral: { x: 0, y: 0, z: .16 },
    windup: { x: -.1, y: .1, z: .16, bodyYaw: -70 },
    strike: { x: -.05, y: .05, z: .2, bodyYaw: 80 },
  };
  const prepare = new Function('templateForAction', 'window', 'flipPose', 'safeNum',
    extract('actionUsesMeleeSpacing') + '\n' +
    extract('prepareTemplateForAction') + '\nreturn prepareTemplateForAction;')(
    action => ({ ...raw, dirSign: action.authoredSign, neutral: { ...raw.neutral },
      windup: { ...raw.windup }, strike: { ...raw.strike } }),
    { MeleePoseSpacing: { adjustEndpoint(pose, phase) {
      calls.push('space:' + phase);
      return spacing.adjustEndpoint(pose, phase);
    } } },
    pose => { calls.push('mirror'); return { ...pose, x: -pose.x }; },
    (value, fallback) => Number.isFinite(value) ? value : fallback
  );
  for (const action of [
    { id: 'swing_backhand', group: 'Melee attacks', mirror: true },
    { id: 'quick_crossStrike', group: 'Quick / held attacks', authoredSign: -1 },
    { id: 'quick_crossStrike_alt', group: 'Quick / held attacks', authoredSign: 1 },
    { id: 'swing_forehand', group: 'Melee attacks' },
  ]) {
    calls.length = 0;
    const mirrored = action.mirror === true || action.authoredSign === -1;
    const pose = prepare(action, {});
    assert.deepStrictEqual(calls, ['space:windup', 'space:strike',
      ...(mirrored ? ['mirror', 'mirror', 'mirror'] : [])],
      action.id + ': spacing precedes any mirroring');
    for (const phase of ['windup', 'strike']) {
      const expected = spacing.adjustEndpoint(raw[phase], phase);
      assert.strictEqual(pose[phase].x, expected.x * (mirrored ? -1 : 1),
        action.id + ': reflect the calibrated ray, not the raw endpoint');
      assert.strictEqual(pose[phase].y, expected.y);
      assert.strictEqual(pose[phase].z, expected.z);
    }
  }
}
assert.match(meleeSpacing, /const Y_LIFT = 0\.17/, 'shared melee spacing must retain the uploaded +0.17 Y calibration');
assert.match(meleeSpacing, /targetRange = Math\.max\(0, originalRange \+ delta\)/, 'shared spacing must add the measured Forehand horizontal range delta instead of copying Forehand X');
assert.match(meleeSpacing, /y: numberOrZero\(raw\.y\) \+ Y_LIFT/, 'shared spacing must preserve the +0.17 authored Y as an independent vertical lift');
assert.match(editor, /resetPosesBtn'[\s\S]*applySelectedAction\(\{ play: false \}\)/, 'Reset action must restore the selected Action source, not generic pose defaults');

// Action choice drives concrete runtime timing where attack-values owns it.
assert.match(editor, /function applyRuntimeTimingForAction\(/, 'runtime timing mapper must exist');
assert.match(editor, /entry\?\.reloadDurationS/, 'crossbow/scatterbow load must use reload timing');
assert.match(editor, /entry\?\.fireDurationS/, 'crossbow/scatterbow fire must use fire timing');
assert.match(editor, /runtimeSwingTiming\(entry\?\.windupS, entry\?\.strikeS/, 'combo Action timing must come from its combat record');
assert.match(editor, /id="strikeFrac"[^>]*max="1"/, 'exact 100% strike endpoints must be authorable');
assert.match(editor, /id="holdFrac"[^>]*max="1"/, 'exact 100% hold endpoints must be authorable');

// Shared held actions are consumed directly; old DOM injection bridge is retired.
assert.doesNotMatch(heldActions, /presetSelect|loadPresetBtn|statSlotSelect|installCounterShieldEditorPreset/, 'held-action library must not mutate Attack Editor DOM state');
assert.match(editor, /window\.HeldActionAnimations\?\.\[action\.heldAnimationKey\]/, 'editor resolves authored held actions directly');
assert.match(heldActions, /window\.HeldActionAnimations = Object\.freeze\(/, 'shared library publishes the authored registry');
assert.doesNotMatch(heldActions, /_sharedHeldActionPoseBridge|installCounterShieldRuntimePoseBridge/, 'runtime must not replace the combat callback');

console.log('attack animation editor unified workflow regression: ok');


// A rotation gizmo drag must preserve the requested translation even when
// the displayed point has been constrained; reuse the same channel adapter.
{
  const begin=editor.indexOf('function applyHandRelativeRotation(');
  const end=editor.indexOf('function setGizmoMode(',begin);
  assert(begin>=0&&end>begin);
  const run=new Function('assert',editor.slice(begin,end)+'\n'+[
    'const calibration={}; let calls=[];',
    'const window={HobunjiSpeciesPoseScale:{editGripPercentChannel:(p,c,a,v)=>{assert.strictEqual(c,calibration);calls.push(a);return {...p,[a]:v};}}};',
    'const gripPercentCalibration=()=>calibration;',
    'const p={x:100,y:-100,z:80,gripYPercent:-100,pitch:0,yaw:0,roll:0};',
    'assert(applyHandRelativeRotation(p,{pitch:12,yaw:34,roll:56}));',
    'assert.deepStrictEqual(calls,["pitch","yaw","roll"]);',
    'assert.deepStrictEqual(p,{x:100,y:-100,z:80,gripYPercent:-100,pitch:12,yaw:34,roll:56});'
  ].join('\n'));
  run(assert);
  assert.match(editor,/readHandRelativeHolderPose\(p, toolHolder, gizmoMode === 'rotate'\)/);
}

// The first neck-control sync renders debug text before constructing animation
// state. Execute the real debug function in that startup state, then in Heavy
// and non-Heavy modes. Parse checks alone cannot catch temporal dead zones.
{
  const declarations = editor.match(/let anim = null;[^\n]*\nlet currentActionId = null;[^\n]*\nlet toolHolder = null;[^\n]*/);
  assert(declarations, 'startup diagnostics have initialized nullable state');
  const firstSync = editor.indexOf('\nsyncNeckPreviewControls();');
  assert(firstSync > declarations.index && firstSync < editor.indexOf('\nanim = {'), 'fixture exercises the actual early startup order');
  const holderInit = editor.indexOf('\ntoolHolder = new THREE.Object3D();');
  assert(holderInit > firstSync, 'first neck sync must exercise the pre-holder state');
  const start = editor.indexOf('function shoulderRestPreviewSnapshot()');
  const end = editor.indexOf('function syncNeckPreviewControls()', start);
  assert(start >= 0 && end > start, 'production debug functions exist');
  const debugSource = editor.slice(start,end);
  const run = new Function('assert', declarations[0] + '\n' + debugSource + '\n' + [
    'let output = "";',
    'let lastGripReauthorReport = null;', // The migration diagnostic exists before the first neck sync.
    'const position = {}; let reachCalls = 0;',
    'const window = {SharedAttackPose:{shoulderRestSnapshot:()=>({bakes:1,lastOffset:.2})},HobunjiSpeciesPoseScale:{gripReachDebugFor:p=>{assert.strictEqual(p,position);reachCalls++;return {primary:{side:"right",source:"fixture",requestedLength:.4,armLength:.2,resolvedLength:.2,clamped:true}};}}};',
    'const $ = () => ({checked:false,textContent:"idle"});',
    'const setDebug = value => {output=value;};',
    'const neckPreviewWeightStrength=1,neckPreviewRadiusFrac=.3,neckWeightSummary="pending",headSkinVertexCount=0;',
    'const currentSpeciesId="mao-ao",currentGender="male",currentAvatarModelHeight=.9,currentArmLength=.558;',
    'const lastAuthoredPose={x:0,y:0,z:0},lastRawRigPose=lastAuthoredPose,lastScaledRigPose=lastAuthoredPose,lastScaledWorldPose=lastAuthoredPose;',
    'refreshPreviewDebug(); assert.match(output,/Shoulder rest: off/); assert.match(output,/Grip keyframe reauthor: waiting/); assert.match(output,/Grip reach: waiting for weapon holder/); assert.strictEqual(reachCalls,0);',
    'toolHolder={position}; refreshPreviewDebug(); assert.match(output,/200.0%.*constrained/); assert.strictEqual(reachCalls,1);',
    'lastGripReauthorReport={action:"fixture",changed:[]}; refreshPreviewDebug(); assert.match(output,/fixture/);',
    'currentActionId="heavy_idle"; refreshPreviewDebug(); assert.match(output,/Shoulder rest: off/);',
    'anim={poses:{neutral:{shoulderRested:true}},headRelative:false}; refreshPreviewDebug(); assert.match(output,/"bakes":1/);',
    'anim.headRelative=true; const callsBeforeMouth=reachCalls; refreshPreviewDebug(); assert.match(output,/Shoulder rest: off/); assert.match(output,/Grip reach: mouth-relative pose/); assert.strictEqual(reachCalls,callsBeforeMouth);',
    'anim.headRelative=false;currentActionId="light_idle";refreshPreviewDebug();assert.match(output,/Shoulder rest: off/);',
    'const SharedAttackPose=window.SharedAttackPose; // Still in its TDZ during all previous calls.'
  ].join('\n'));
  run(assert);
}
