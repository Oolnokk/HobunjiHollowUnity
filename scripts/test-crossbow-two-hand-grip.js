// Both crossbow shapes share their exported fixed trigger grip across loaded/unloaded variants.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = path => fs.readFileSync(path, 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const playerMesh = {};
const snapshot = { activeSlot: 'ranged', itemKey: 'crossbow' };
let action = null;
const window = {
  location: { pathname: '/index.html' },
  RuntimeFrameScheduler: { register() {} },
  Combat: { deps: { playerMesh } },
  WeaponToolStances: { getRuntimeState: () => snapshot },
  RangedWeapons: { config: { crossbow: {}, scatterbow: {} }, playerActionState: () => action },
};
const context = vm.createContext({
  window, document: { getElementById() { return null; } },
  localStorage: { getItem() { return null; }, setItem() {}, removeItem() {} },
  performance: { now() { return 0; } },
});
for (const path of ['docs/js/hand-tool-grips.js', 'docs/config/hand-shoulder-pose-profiles.js', 'docs/js/hand-shoulder-pose-runtime.js']) {
  vm.runInContext(read(path), context);
}
const grips = window.HobunjiHandToolGrips;
const runtime = window.HobunjiHandShoulderPoseRuntime;
const profiles = window.HobunjiHandShoulderPoseProfiles;
const root = { parent: playerMesh };
const old = grips.clone(); // Simulate an older local draft with the legacy rail attachment and wrong trigger position.
delete old.singleHandBowPreset;
old.tools.hatchet.primaryGrip.position.z = 0.123;
for (const key of ['crossbow', 'scatterbow']) {
  old.tools[key].rangedPrimaryGrip.position.z = 0.9;
  old.tools[key].rangedSecondaryGripSpan = { enabled: true, startZ: 0.04, endZ: 0.07 };
}
grips.replace(old);
assert.equal(grips.data.tools.hatchet.primaryGrip.position.z, 0.123, 'migration does not reset unrelated weapons');
for (const [key, z] of [['crossbow', -0.11], ['scatterbow', -0.1]]) {
  for (const alias of [key, key + 'Loaded', key + '-loaded', key + '-tinbronze']) {
    for (const contextName of ['melee', 'ranged']) {
      const grip = grips.authoredPrimaryGripForTool(alias, contextName);
      assert.deepEqual(plain(grip.position), { x: -0.04, y: -0.04, z });
      assert.deepEqual(plain(grip.rotationDeg), { pitch: 90, yaw: -90, roll: 0 });
      assert.equal(grips.secondaryGripForTool(alias, contextName), null, alias + ' has no offhand rail grip');
      assert.equal(grips.secondaryGripSpanForTool(alias, contextName), null);
      assert.equal(grips.weaponHandModeForTool(alias), 'single');
    }
  }
  // A marked current draft and direct mutation must not restore the old rail hand.
  grips.mutate(draft => { draft.tools[key].rangedSecondaryGripSpan = { enabled: true, startZ: 0.04, endZ: 0.07 }; });
  assert.equal(grips.data.tools[key].rangedSecondaryGripSpan.enabled, false);
  grips.data.tools[key].rangedSecondaryGripSpan.enabled = true;
  assert.equal(grips.secondaryGripForTool(key, 'ranged'), null);
  grips.data.tools[key].rangedSecondaryGripSpan.enabled = false;
  snapshot.itemKey = key;
  const idle = { grip: 1, palmNormal: 0 };
  const active = { grip: 0, palmNormal: 1 };
  action = null;
  assert.deepEqual(plain(runtime.currentWeights('right', root, true)), idle);
  assert.deepEqual(plain(runtime.currentWeights('left', root, false)), { grip: 1, palmNormal: 1 });
  for (const kind of ['load', 'fire']) {
    const p = profiles.forKey('ranged:' + key + ':' + kind);
    assert.deepEqual(plain(p.neutral.shoulderAim), { grip: true, palmNormal: false });
    assert.deepEqual(plain(p.windup.shoulderAim), { grip: false, palmNormal: true });
    assert.deepEqual(plain(p.strike.shoulderAim), { grip: false, palmNormal: true });
    for (const t of [0, 1]) {
      action = { itemKey: key, kind, durationS: 1, t };
      assert.deepEqual(plain(runtime.currentWeights('right', root, true)), idle);
    }
    action = { itemKey: key, kind, durationS: 1, t: kind === 'load' ? 0.56 : 0.18 };
    assert.deepEqual(plain(runtime.currentWeights('right', root, true)), active);
    assert.deepEqual(plain(runtime.currentWeights('right', { parent: {} }, true)), { grip: 1, palmNormal: 1 }, 'unrelated NPC cannot inherit player bow follow');
    const npc = { userData: { proceduralHandGripContext: 'ranged', proceduralHandToolKey: key, proceduralHandRangedAction: { kind, durationS: 1, t: 0 } } };
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), idle, 'NPC has independent timeline');
    npc.userData.proceduralHandRangedAction.t = action.t;
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), active);
    npc.userData.proceduralHandRangedAction = null;
    assert.deepEqual(plain(runtime.currentWeights('right', npc, true)), idle);
  }
}
action = null;
snapshot.activeSlot = 'weapon';
assert.deepEqual(plain(runtime.currentWeights('right', root, true)), { grip: 1, palmNormal: 1 });
assert.deepEqual(plain(profiles.forKey('melee:thrust').neutral.shoulderAim), { grip: true, palmNormal: true });
grips.mutate(draft => { draft.tools.crossbow.rangedPrimaryGrip.position.z = -0.12; });
assert.equal(grips.data.tools.crossbow.rangedPrimaryGrip.position.z, -0.12, 'current revision remains authorable');
// Execute the exact production Action-template block, not a duplicate of the settings.
const editor = read('docs/tools/attack-animation-editor/index.html');
const start = editor.indexOf('  const bowAction = /');
const end = editor.indexOf('  // The selected Action owns hand-follow', start);
assert.ok(start >= 0 && end > start);
const applyBowProfile = new Function('preset', 'anim', 'window', editor.slice(start, end));
for (const key of ['crossbow', 'scatterbow']) for (const kind of ['load', 'fire']) {
  const anim = { poses: { neutral: {}, windup: {}, strike: {} } };
  applyBowProfile({ id: key + '_' + kind }, anim, window);
  assert.deepEqual(plain(anim.poses), plain(profiles.forKey('ranged:' + key + ':' + kind)));
  anim.poses.neutral.shoulderAim.palmNormal = true;
  applyBowProfile({ id: key + '_' + kind }, anim, window);
  assert.equal(anim.poses.neutral.shoulderAim.palmNormal, true, 'explicit later author edits are retained');
}
console.log('one-handed crossbow and scatterbow grips and Neutral hand follow: ok');
