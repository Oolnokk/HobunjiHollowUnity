// Exercises the actual reticle selector, interaction policy, and command wheel.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const spouse = { rec: { id: 'spouse' }, area: 'home', _bedLieActive: true, root: { position: { x: 1, z: 0 } } };
const resident = { ...spouse, rec: { id: 'resident' } };
const banubu = { rec: { id: 'banubu', talkOnly: true }, area: 'home', _animalSleepRequested: true, root: { position: { x: 1, z: 0 } } };
let target = spouse, talkedTo = null; // Controlled live target and Talk dispatch.
let unconscious = false, busy = false;
const window = {
  addEventListener() {},
  RomanceSystem: { commandOptionsFor: walker => walker === spouse ? [{ id: 'spouse_kiss' }, { id: 'follow' }] : [] },
  NpcFollowing: { commandOptionsFor: () => [{ id: 'follow' }] },
  HobunjiDrunkGameplayBridge: { isNpcBlackedOut: () => unconscious },
  NpcConversations: { isBusy: () => busy },
};
const ctx = { window, performance: { now: () => 1000 }, setInterval() {}, setTimeout: () => 1, clearTimeout() {} };
for (const name of ['npc-interaction-policy', 'furniture-table-system', 'npc-command-wheel'])
  vm.runInNewContext(fs.readFileSync('docs/js/' + name + '.js', 'utf8'), ctx);
const policy = window.NpcInteractionPolicy;
const tables = window.FurnitureTableSystem;
const wheel = window.NpcCommandWheel;
tables.init({
  getPlayerPosition: () => ({ x: 0, z: 0 }),
  getWalkers: () => [target],
  actorHitbox: () => ({}),
  focusCandidates: candidates => candidates.length ? { candidate: candidates[0] } : null,
});
wheel.init({ getNearbyNpcWalker: () => tables.focusedTarget('home')?.walker, openNpcDialogue: walker => { talkedTo = walker; } });
for (const sleeper of [spouse, resident, banubu]) {
  target = sleeper;
  assert.equal(policy.unavailableReason(sleeper), '', 'sleep alone does not prohibit deliberate interaction');
  assert.equal(policy.activityLabel(sleeper), 'asleep');
  assert.equal(tables.focusedTarget('home')?.walker, sleeper, 'reticle can select ' + sleeper.rec.id);
}
assert.equal(policy.isPassiveGreatFey(banubu.rec), true, 'Banubu remains exempt from ambient greetings/gifts');
assert.deepEqual(Array.from(wheel.optionsFor(banubu), x => x.id), [], 'Talk-only NPC retains normal dialogue, not commands');
assert.deepEqual(Array.from(wheel.optionsFor(resident), x => x.id), [], 'ordinary sleeper retains normal Talk, not social commands');
target = spouse;
assert.deepEqual(Array.from(wheel.optionsFor(spouse), x => x.id), ['talk', 'spouse_kiss']);
wheel._test.syncClaims();
wheel._test.onPress();
wheel._test.onRelease({});
assert.equal(talkedTo, spouse, 'tap on sleeping spouse dispatches ordinary Talk');
for (const blocked of ['unconscious', 'busy', 'dead', 'hidden']) {
  unconscious = blocked === 'unconscious';
  busy = blocked === 'busy';
  spouse.rec.dead = blocked === 'dead';
  spouse.root.visible = blocked !== 'hidden';
  assert.ok(policy.unavailableReason(spouse), blocked + ' is still excluded even while sleeping');
  assert.equal(tables.focusedTarget('home'), null);
  assert.equal(wheel.optionsFor(spouse).length, 0);
}
console.log('Sleeping NPCs: reticle, Talk-only Banubu, spouse command and availability guards OK.');
