// Companions only pass doorways to reach their owner, never to chase an enemy.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

const window = {};
const context = vm.createContext({ window, console });
vm.runInContext(read('docs/js/interior-door-tiles.js'), context);
vm.runInContext(read('docs/js/companion-combat-response.js'), context);

(async () => {
  // Two 3x3 rooms joined by one doorway at (3,1).
  const floor = [];
  for (let c = 0; c < 7; c++) for (let r = 0; r < 3; r++) if (c !== 3 || r === 1) floor.push([c, r]);
  window.AuthoredFurniture = { load: async () => null, buildGroup: () => null };
  await window.InteriorDoorTiles.build({ mapId: 'm', mapData: { floor, doorTiles: [[3, 1]] }, floorSet: new Set(floor.map(t => t.join(','))), scene: { add() {} } }).catch(() => {});
  const between = window.InteriorDoorTiles.doorwayBetween;
  assert.equal(between('m', 1.5, 1.5, 5.5, 1.5), true, 'the next room is through a doorway');
  assert.equal(between('m', 1.5, 1.5, 2.5, 0.5), false, 'same room');
  assert.equal(between('m', 3.5, 1.5, 5.5, 1.5), false, 'a pet standing in the doorway is in both rooms');
  assert.equal(between('elsewhere', 1.5, 1.5, 5.5, 1.5), false, 'areas without doors are unrestricted');
  const at = (x, z) => ({ x: x * 55, y: z * 55, areaId: 'm', health: 5, def: {} });
  const response = window.CompanionCombatResponse;
  assert.equal(response.reachable(at(1.5, 1.5), at(5.5, 1.5), 'm'), false, 'no chasing through the doorway');
  assert.equal(response.reachable(at(4.5, 1.5), at(5.5, 1.5), 'm'), true, 'fair game once the pet has followed its owner in');
  assert(read('docs/game.js').includes('!window.CompanionCombatResponse.reachable(c, target, currentArea)'), 'Sicced and committed targets obey the same rule');
  console.log('companion doorways ok');
})();
