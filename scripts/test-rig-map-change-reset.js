// A player or NPC that retained an additive pose must be reset when the map changes, and only then.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const cleared = [];
const node = name => ({ name, quaternion: {}, traverse(fn) { fn(this); } });
const window = {
  ActorRigCompositor: {
    clearAll: n => cleared.push(n.name),
    setSolvedQuaternion: n => cleared.push('neutral:' + n.name),
    setSolvedVector: () => true,
  },
  PlayerBodyTransformComposer: { clearTransientChannels: () => cleared.push('channels'), getPlayerMesh: () => node('player') },
};
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../docs/js/rig-map-change-reset.js'), 'utf8'), { window });

let area = 'farm';
const walker = { area: 'town', root: node('npc'), _npcRunLeanPivot: node('lean'), _npcBlackoutContribution: {} };
window.RigMapChangeReset.init({ getCurrentArea: () => area, npcWalkers: [walker] });
window.RigMapChangeReset.tick();
window.RigMapChangeReset.tick();
assert.deepStrictEqual(cleared, [], 'nothing resets without a map change');

walker.area = 'map_i_house';
window.RigMapChangeReset.tick();
assert.deepStrictEqual(cleared, ['npc', 'neutral:lean'], 'an NPC moving maps resets only that NPC');
assert.strictEqual(walker._npcBlackoutContribution, null);

cleared.length = 0;
area = 'map_cave';
window.RigMapChangeReset.tick();
assert.deepStrictEqual(cleared, ['channels', 'player', 'npc', 'neutral:lean'], 'a player map change resets everyone');
console.log('rig map change reset: ok');
