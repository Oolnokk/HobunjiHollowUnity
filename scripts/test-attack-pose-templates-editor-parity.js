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
  assert.equal(visual.style, runtime.style);
  assert.equal(visual.dirSign, runtime.dirSign);
  for (const key of ['neutral','windup','strike']) assert.equal(JSON.stringify(runtime[key]), JSON.stringify(visual[key]));
}
console.log('all Quick Attack editor entries use the matching shared authored pose');

// Sweep and thrust must use distinct sprite bases and distinct trajectories.
vm.runInNewContext(fs.readFileSync(path.join(root,'js/combat/shared-attack-pose.js'),'utf8'),{window});
const held = fs.readFileSync(path.join(root,'js/held-action-animations.js'),'utf8');
const heldOwner = held.indexOf('window.HeldActionAnimations =');
vm.runInNewContext(held.slice(0,held.indexOf('\n',heldOwner))+'\n})();',{window});
vm.runInNewContext(fs.readFileSync(path.join(root,'js/combat/melee-pose-spacing.js'),'utf8'),{window});
const olderPoses = [T.TEMPLATES.hatchet_swing, T.TEMPLATES.pickshovel_swing,
  window.SharedAttackPose.LEGACY_CHOP_POSE, window.HeldActionAnimations.counterShield.poses];
const reference = olderPoses.flatMap(p => [p.windup,p.strike]);
const xReach = Math.max(...reference.map(p=>Math.abs(p.x)));
const yMin = Math.min(...reference.map(p=>p.y)), yMax = Math.max(...reference.map(p=>p.y));
const zMin = Math.min(...reference.map(p=>p.z)), zMax = Math.max(...reference.map(p=>p.z));
const trajectories = new Set();
for (const id of Object.keys(T.QUICK_ATTACKS)) {
  assert.equal(T.quickTemplateId(id),'quick:'+id,'old editor IDs keep their original poses');
  for (const [combo,form] of [['pokeCombo','thrust'],['swingCombo','sweep']]) {
    const variant = T.TEMPLATES[T.quickTemplateId(id,combo)];
    assert.equal(variant.form,form,id+' follows its equipped combo');
    assert.equal(variant.style,form,id+' uses the corresponding sprite basis');
    for(const p of [variant.windup,variant.strike]) {
      assert(Math.abs(p.x)<=xReach && p.y>=yMin && p.y<=yMax && p.z>=zMin && p.z<=zMax,id+' within older authored melee reach');
    }
    const {windup,strike} = variant;
    trajectories.add([windup.x,windup.y,windup.z,strike.x,strike.y,strike.z].join(','));
    if (form === 'thrust') {
      assert(windup.z < 0 && strike.z - windup.z >= .32, id + ' has clear forward extension');
      assert(strike.x > windup.x && Math.abs(strike.bodyYaw - windup.bodyYaw) <= 30,
        id+' thrust converges inward without turning into a sweep');
      // Use the actual runtime calibration, not hand-relative x/yaw alone.
      // A thrust can point straight forward yet miss the aim line entirely.
      const spacing = window.MeleePoseSpacing;
      const a = spacing.characterLocalPoint(spacing.adjustEndpoint(windup, 'windup'));
      const b = spacing.characterLocalPoint(spacing.adjustEndpoint(strike, 'strike'));
      const chordYaw = Math.atan2(b.x - a.x, b.z - a.z) * 180 / Math.PI;
      assert(b.z > .5 && b.x < 0 && Math.abs(b.x) < .15 && b.x > a.x,
        id+' travels from its side chamber into the forward corridor');
      for (const pose of [windup, strike]) {
        const aimYaw = pose.yaw + pose.bodyYaw;
        assert(Math.abs(aimYaw - chordYaw) <= 2,
          id+' shaft points along its inward-forward travel');
      }
      const aimYaw = (strike.yaw + strike.bodyYaw) * Math.PI / 180;
      const crossZ = b.z - b.x / Math.tan(aimYaw);
      assert(crossZ > b.z && crossZ < 1.2,
        id+' weapon axis intersects the aim centerline ahead of the character');
    } else {
      assert(strike.bodyYaw-windup.bodyYaw>=100, id+' sweeps a broad arc through the body turn');
      assert(Math.abs(strike.z-windup.z)<.1, id+' sweeps rather than extending like a thrust');
      assert(Math.abs(strike.yaw)<=12, id+' uses the Hatchet edge, not a wrist counter-turn');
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
console.log('Quick Attack form contrast, authored travel limits and UI names match');

// Both forms should communicate the same combat opportunity, not simply use
// different weapon bases. Check the authored intent without pinning every
// keyframe, so future visual polish can still adjust the poses.
for (const combo of ['pokeCombo', 'swingCombo']) {
  const get = id => T.TEMPLATES[T.quickTemplateId(id, combo)];
  const heightChange = id => get(id).strike.y - get(id).windup.y;
  const grounding = get('groundingStrike'), balance = get('balanceBreaker');
  assert(heightChange('groundingStrike') > .20 && grounding.strike.pitch < 0,
    combo + ': reach up toward riders and airborne targets');
  assert(heightChange('balanceBreaker') < 0 && balance.strike.pitch > 0 &&
    balance.strike.bodySink > balance.windup.bodySink,
    combo + ': drop toward compromised footing');
  const momentum = get('momentumBreaker');
  assert(momentum.windup.bodySink >= 12 && momentum.strike.bodySink >= 12 &&
    Math.abs(heightChange('momentumBreaker')) < .03,
    combo + ': keep a planted brace during interception');
  assert(heightChange('crushingCorner') < -.15,
    combo + ': compress the cornered target with a descending strike');
  const resolve = get('bloodiedResolve');
  assert(heightChange('bloodiedResolve') > .15 &&
    resolve.windup.bodySink - resolve.strike.bodySink >= 10,
    combo + ': rise from the wounded crouch');
  assert(get('mercySpike').strike.z > get('opportunistJab').strike.z,
    combo + ': long precision finisher versus short opportunistic snap');
  assert(Math.abs(heightChange('reelingStrike')) < .04,
    combo + ': follow a staggered target at a consistent height');
}
const arc = id => {
  const {windup, strike} = T.TEMPLATES[T.quickTemplateId(id, 'swingCombo')];
  return strike.bodyYaw - windup.bodyYaw;
};
assert(arc('backstabFlick') > arc('reelingStrike') &&
  arc('reelingStrike') > arc('opportunistJab'),
  'blindside and stagger follow-through are broader than the opportunistic snap');
console.log('Quick Attack poses reflect their combat opportunities');


// Sample the actual strike interpolator, including body-clear routing, spacing
// and torso rotation. Test the forward axis of a range of representative
// weapon lengths (not just the holder endpoints). These are canonical
// authoring-space probes, not a substitute for rendered species/weapon tests.
{
  const sap = window.SharedAttackPose;
  const spacing = window.MeleePoseSpacing;
  const baseX = spacing.calibration.maoAoToolBase.x;
  const lengths = [.20, .35, .50, .75, 1.0];
  const wf = .3, sf = .5, hf = .7;
  for (const id of Object.keys(T.QUICK_ATTACKS)) {
    for (const combo of ['pokeCombo', 'swingCombo']) {
      const raw = T.poseFor(T.quickTemplateId(id, combo));
      const pose = spacing.adjustPoseSet(raw);
      const thrust = combo === 'pokeCombo';
      // Probe both handednesses and a range of hypothetical hand-anchor widths.
      for (const sign of (thrust ? [1, -1] : [raw.dirSign])) {
        for (const width of (thrust ? [.15, Math.abs(baseX), .35] : [Math.abs(baseX)])) {
          const anchor = -width * sign;
          const sample = sap.createSample();
          const nearest = lengths.map(() => Infinity);
          const previousTipZ = lengths.map(() => -Infinity);
          let previous = null, maxForward = -Infinity;
          for (let i = 0; i <= 100; i++) {
            sap.samplePose(sample, pose, sap.STYLE_NEUTRAL_POSE[raw.style],
              wf + (sf - wf) * i / 100, wf, sf, hf, sign, 1, 'attack',
              -anchor, 0, width * .6);
            const b = sample.bodyYawRad, yaw = b + sample.yawRad;
            const x = anchor + sample.x, z = sample.z;
            const point = { x: x * Math.cos(b) + z * Math.sin(b),
              y: sample.y, z: -x * Math.sin(b) + z * Math.cos(b) };
            const axis = { x: Math.sin(yaw) * Math.cos(sample.pitchRad),
              y: -Math.sin(sample.pitchRad), z: Math.cos(yaw) * Math.cos(sample.pitchRad) };
            assert(Object.values(point).every(Number.isFinite), id + ': finite strike path');
            maxForward = Math.max(maxForward, point.z);
            if (thrust) {
              for (let j = 0; j < lengths.length; j++) {
                const tipX = point.x + lengths[j] * axis.x;
                const tipZ = point.z + lengths[j] * axis.z;
                assert(tipZ >= previousTipZ[j] - 1e-8, id + ': tip advances throughout the thrust');
                previousTipZ[j] = tipZ;
                if (tipZ > 0) nearest[j] = Math.min(nearest[j], Math.abs(tipX));
              }
            } else if (previous && i > 1 && i < 100) {
              // In the Hatchet sweep basis its cutting edge points along +Z.
              // Test that the edge leads the holder, rather than dragging behind.
              const dx = point.x - previous.x, dy = point.y - previous.y, dz = point.z - previous.z;
              assert(dx * axis.x + dy * axis.y + dz * axis.z > 0,
                id + ': sweep edge leads the sampled travel');
            }
            previous = point;
          }
          assert(maxForward > .5, id + ': holder reaches the forward space');
          if (thrust) {
            const tolerance = width === Math.abs(baseX) ? .06 : width * .46;
            for (const distance of nearest) assert(distance < tolerance,
              id + ': representative thrust tip traverses the front corridor');
          }
        }
      }
    }
  }
}
console.log('Sampled Quick Attack thrust corridors and leading sweep edges match authored intent');
