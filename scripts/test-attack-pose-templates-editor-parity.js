'use strict';
// Every gameplay attack the attack-animation editor lists must show a template
// from js/combat/attack-pose-templates.js, the same template the game plays for
// it, so an attack looks in-game the way it looks when selected in the editor.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..', 'docs');
const window = {};
vm.runInContext(fs.readFileSync(path.join(root, 'js/combat/attack-pose-templates.js'), 'utf8'), vm.createContext({ window, JSON }));
const T = window.AttackPoseTemplates;
const editor = fs.readFileSync(path.join(root, 'tools/attack-animation-editor/index.html'), 'utf8');
const actions = new Map([...editor.matchAll(/\{ id: '([a-z_]+)', group: '[^']+', label: '[^']+',[^\n]*templateId: '([a-z_]+)'/g)].map(m => [m[1], m[2]]));

// Which template each game module plays (combat-combo.js registerCombo, quick
// attacks, charged breaker, flurry).
const GAME = {
  swing_forehand: 'hatchet_swing', swing_backhand: 'hatchet_swing', swing_cleave: 'hatchet_swing',
  poke_short: 'pickshovel_swing', poke_step: 'pickshovel_swing', poke_long: 'pickshovel_swing',
  charged_breaker: 'hatchet_swing', flurry: 'hatchet_swing',
};
for (const [actionId, templateId] of Object.entries(GAME)) {
  assert.strictEqual(actions.get(actionId), templateId, `${actionId}: editor shows ${actions.get(actionId)}, game plays ${templateId}`);
  assert.ok(T.TEMPLATES[templateId], `${templateId} is a shared template`);
}
for (const templateId of new Set(Object.values(GAME))) {
  assert.ok(editor.includes(`...sharedAttackPoses('${templateId}')`), `editor sources ${templateId} from the shared module`);
}

// The editor's power rule: power turns only a sweep's body further.
const cleave = T.poseFor('hatchet_swing', 1.3);
assert.ok(Math.abs(cleave.windup.bodyYaw - T.TEMPLATES.hatchet_swing.windup.bodyYaw * 1.3) < 1e-9);
assert.strictEqual(cleave.windup.yaw, T.TEMPLATES.hatchet_swing.windup.yaw);
assert.deepStrictEqual(T.poseFor('pickshovel_swing', 1.35), T.poseFor('pickshovel_swing'), 'thrust templates ignore power, like the editor');
assert.ok(Object.isFrozen(T.TEMPLATES.hatchet_swing.windup), 'templates cannot be mutated through poseFor callers');
console.log('attack pose templates: editor/game parity ok');


// Run the editor's real registry and template path. This also keeps old
// animation exports for the original four Quick Attacks loadable.
const editorScope = vm.createContext({ window, TOOL_PRESETS: [] });
function editorFunction(name) {
  const start = editor.indexOf('function ' + name + '(');
  const end = editor.indexOf('\n}\n', start);
  assert(start >= 0 && end > start);
  return editor.slice(start, end + 2);
}
const start = editor.indexOf('const ACTION_DEFS = [');
const end = editor.indexOf('\n];', start) + 3;
assert(start >= 0 && end > start);
const quickEditorTemplates = vm.runInContext(editor.slice(start, end) + '\n' +
  ['clonePoseData', 'cloneAnimationTemplate', 'templateForAction'].map(editorFunction).join('\n') +
  '\nACTION_DEFS.filter(action => action.quickTechniqueId).map(action => [action, templateForAction(action)])', editorScope);
assert(quickEditorTemplates.length >= 12);
assert.equal(new Set(quickEditorTemplates.map(([a]) => a.id)).size, quickEditorTemplates.length);
for (const [action, visual] of quickEditorTemplates) {
  assert.deepEqual(Array.from(action.statsPath), ['quickAttacks', 'techniques', action.quickTechniqueId]);
  const runtime = T.poseFor('quick:' + action.quickTechniqueId);
  for (const key of ['neutral','windup','strike']) assert.equal(JSON.stringify(runtime[key]), JSON.stringify(visual[key]));
}
console.log('all Quick Attack editor entries use the matching shared authored pose');

// Reference frames: the weapon plane is already laid flat by the mesh
// builder. The old jab points forward via counter-yaw, the old sweep turns
// the torso, and the old chop presents the edge via holder roll.
vm.runInNewContext(fs.readFileSync(path.join(root,'js/combat/shared-attack-pose.js'),'utf8'),{window});
const authoredChop = window.SharedAttackPose.LEGACY_CHOP_POSE;
const authoredJab = T.TEMPLATES.pickshovel_swing.strike;
const heading = pose => pose.yaw + pose.bodyYaw;
for (const [id, visual] of Object.entries(T.QUICK_ATTACKS)) {
  assert(Math.abs(heading(visual.strike) - heading(authoredJab)) <= 12, id + ' reaches toward the attack cone, not across it');
  if (visual.strike.path === 'overhead') {
    for (const phase of ['windup','strike']) assert(Math.abs(visual[phase].roll - authoredChop[phase].roll) <= 10, id + ' presents the edge like the authored chop');
    assert(visual.strike.pitch > 0 && visual.windup.pitch < -90, id + ' raises then brings the head down');
  } else if (visual.strike.path === 'body-clear') {
    for (const phase of ['windup','strike']) assert(Math.abs(visual[phase].roll - authoredJab.roll) <= 10, id + ' retains the authored thrust plane');
  }
}
for (const id of ['reelingStrike','exhaustCutter']) {
  const swing = T.QUICK_ATTACKS[id];
  assert(Math.abs(swing.strike.bodyYaw - swing.windup.bodyYaw) > 45, id + ' uses body turn like the authored Forehand Swing');
  assert(Math.abs(swing.strike.roll - T.TEMPLATES.hatchet_swing.strike.roll) < 10);
}
console.log('Quick Attack weapon axes match the authored thrust, sweep and chop references');
