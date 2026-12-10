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
assert.equal(quickEditorTemplates.length, 24);
assert.equal(new Set(quickEditorTemplates.map(([a]) => a.id)).size, quickEditorTemplates.length);
for (const [action, visual] of quickEditorTemplates) {
  assert.deepEqual(Array.from(action.statsPath), ['quickAttacks', 'techniques', action.quickTechniqueId]);
  assert.equal(visual.toolKey, undefined, 'Quick Attack presets must not replace the selected preview weapon');
  const runtime = T.poseFor(action.quickTemplateId);
  for (const key of ['neutral','windup','strike']) assert.equal(JSON.stringify(runtime[key]), JSON.stringify(visual[key]));
}
console.log('all Quick Attack editor entries use the matching shared authored pose');

// Keep the exact pre-review turns, tilt, body sink and route; adjust only XYZ.
const originalTurns = {
  opportunistJab: [[14,-10,-28,-7,5],[1,-26,30,0,4],'body-clear'],
  balanceBreaker: [[39,-34,-21,-28,10],[-22,5,29,22,6],'calculated'],
  crossStrike: [[-25,63,37,39,5],[37,-34,-34,-36,6],'calculated'],
  groundingStrike: [[-144,4,-15,-38,2],[24,-20,22,-24,8],'overhead'],
  momentumBreaker: [[0,-11,-8,76,13],[6,-12,3,76,11],'body-clear'],
  retaliator: [[-45,48,32,63,9],[6,-41,-34,-32,4],'calculated'],
  reelingStrike: [[9,-78,-47,-43,6],[-1,29,44,31,6],'calculated'],
  crushingCorner: [[-107,-40,-20,-68,6],[46,-19,15,-63,13],'overhead'],
  bloodiedResolve: [[62,-36,-34,-30,15],[-39,2,25,46,4],'calculated'],
  exhaustCutter: [[4,-61,-32,52,5],[4,18,20,-42,7],'calculated'],
  backstabFlick: [[-12,-25,-9,-49,5],[-10,-45,14,44,3],'calculated'],
  mercySpike: [[16,-14,-28,2,3],[20,-16,35,2,10],'body-clear'],
};
vm.runInNewContext(fs.readFileSync(path.join(root,'js/combat/shared-attack-pose.js'),'utf8'),{window});
const held = fs.readFileSync(path.join(root,'js/held-action-animations.js'),'utf8');
const heldOwner = held.indexOf('window.HeldActionAnimations =');
vm.runInNewContext(held.slice(0,held.indexOf('\n',heldOwner))+'\n})();',{window});
const olderPoses = [T.TEMPLATES.hatchet_swing, T.TEMPLATES.pickshovel_swing,
  window.SharedAttackPose.LEGACY_CHOP_POSE, window.HeldActionAnimations.counterShield.poses];
const reference = olderPoses.flatMap(p => [p.windup,p.strike]);
const xReach = Math.max(...reference.map(p=>Math.abs(p.x)));
const yMin = Math.min(...reference.map(p=>p.y)), yMax = Math.max(...reference.map(p=>p.y));
const zMin = Math.min(...reference.map(p=>p.z)), zMax = Math.max(...reference.map(p=>p.z));
const poseSignature = p => [p.pitch,p.yaw,p.bodyYaw,p.roll,p.bodySink];
const trajectories = new Set();
for (const [id, original] of Object.entries(T.QUICK_ATTACKS)) {
  assert.deepStrictEqual([poseSignature(original.windup),poseSignature(original.strike),original.strike.path], originalTurns[id], id);
  assert.equal(T.quickTemplateId(id),'quick:'+id,'old editor IDs keep their original poses');
  for (const [combo,form] of [['pokeCombo','thrust'],['swingCombo','sweep']]) {
    const variant = T.TEMPLATES[T.quickTemplateId(id,combo)];
    assert.equal(variant.form,form,id+' follows its equipped combo');
    for(const p of [variant.windup,variant.strike]) {
      assert(Math.abs(p.x)<=xReach && p.y>=yMin && p.y<=yMax && p.z>=zMin && p.z<=zMax,id+' within older authored melee reach');
    }
    const {windup,strike} = variant;
    trajectories.add([windup.x,windup.y,windup.z,strike.x,strike.y,strike.z].join(','));
    if (variant !== original) {
      if(form==='thrust') assert(windup.z<0 && strike.z>0 && Math.abs(strike.yaw+strike.bodyYaw)<=5);
      else assert(Math.abs(windup.bodyYaw-strike.bodyYaw)>=70);
    }
  }
}
assert.equal(trajectories.size,24,'every form has a distinct translation profile');
const definitions = JSON.parse(fs.readFileSync(path.join(root,'config/combat/attack-values.json'),'utf8')).quickAttacks.techniques;
const stock = fs.readFileSync(path.join(root,'config/shops/shop-stock.json'),'utf8');
const tutorial = fs.readFileSync(path.join(root,'js/combat/combat-tutorial-content.js'),'utf8');
for (const old of ['Opportunist Jab','Exhaust Cutter','Backstab Flick','Mercy Spike']) {
  assert(!stock.includes(old) && !tutorial.includes(old));
}
for(const [id,visual] of Object.entries(T.QUICK_ATTACKS)) {
  if(definitions[id]) assert.equal(visual.label,definitions[id].label,id+' uses the same UI and editor name');
}
console.log('Quick Attack originals, alternate forms, authored travel limits and UI names match');
