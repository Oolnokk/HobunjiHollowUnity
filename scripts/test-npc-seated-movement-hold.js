'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

// A movement-only hold (a drink, say) must not stand a seated NPC up.
const window = { CharacterActionLocks: { isLocked: (id, channel) => channel === 'movement' } };
vm.runInNewContext(fs.readFileSync('docs/js/npc-character-state.js', 'utf8'), { window });
const calls = [];
const walker = () => ({
  rec: { id: 'npc' }, area: 'interior', currentScheduleTarget: null,
  root: { position: { x: 1, y: 0.2, z: 1 } }, legs: { update: (...args) => calls.push(args) },
});
const seated = Object.assign(walker(), { _seatedStationKey: 'chair', _seatedPose: { seatY: 0.23 } });
assert.equal(window.NpcCharacterState.update(seated, 0.1, { surfaceY: () => 0 }), true);
assert.equal(calls.at(-1)[3], seated._seatedPose, 'legs stay in the seat pose');
assert.equal(seated.root.position.y, 0.2, 'and at seat height');
const standing = walker();
window.NpcCharacterState.update(standing, 0.1, { surfaceY: () => 0 });
assert.equal(calls.at(-1)[3], undefined);
assert.ok(standing.root.position.y < 0.2);
console.log('npc seated movement hold: ok');
