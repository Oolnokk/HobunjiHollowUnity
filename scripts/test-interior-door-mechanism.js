'use strict';

// Hand-operating an interior door tile must drive its authored open/close
// motion: InteriorDoorTiles has to address FurniturePuzzleRuntime by the same
// map id it registered the door under (the interaction used to flip its own
// flag and prompt while the mechanism never moved or stopped blocking).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const calls = [];
const registered = [];
const window = {
  AuthoredFurniture: {
    peek: () => ({ key: 'woodenDoor' }),
    buildGroup: () => ({ name: '', position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } }, rotation: {}, userData: {} }),
  },
  FurniturePuzzleRuntime: {
    registerMap: (mapId, records) => registered.push({ mapId, ids: records.map(record => record.id) }),
    setMechanism: (mapId, id, active) => { calls.push({ mapId, id, active }); return true; },
  },
};
const context = vm.createContext({ window, console, Math, Number, Object, Array, Map, Set, Promise });
vm.runInContext(fs.readFileSync('docs/js/interior-door-tiles.js', 'utf8'), context, { filename: 'interior-door-tiles.js' });

(async () => {
  const interactables = new Map();
  const scene = { add(object) { this.door = object; } };
  const THREE = { Box3: class { setFromObject(group) { // Representative 2-unit authored door used to exercise elevation-aware ray blockers.
    this.min = { y: group.position.y };
    this.max = { y: group.position.y + 2 };
    return this;
  } } };
  await window.InteriorDoorTiles.build({
    THREE, scene, mapId: 'map_i_test', mapData: { doorTiles: [[3, 3]] },
    floorSet: new Set(['3,3', '3,2']), surfaceYAt: () => 0,
    registerInteractable: (c, r, interactable) => interactables.set(`${c},${r}`, interactable),
  });

  assert.equal(window.InteriorDoorTiles.blocksBox('map_i_test',3.5,3.5,.1), true, 'walkers are blocked by a closed door at any unspecified height');
  assert.equal(window.InteriorDoorTiles.blocksBox('map_i_test',3.5,3.5,.1,1), true, 'rays intersecting the authored closed door are blocked');
  assert.equal(window.InteriorDoorTiles.blocksBox('map_i_test',3.5,3.5,.1,3), false, 'high shots may pass above the door');
  assert.equal(window.InteriorDoorTiles.blocksBox('map_i_test',3.5,3.5,.1,-1), false, 'low shots may pass below an elevated door');
  assert.equal(registered.length, 1);
  assert.equal(registered[0].mapId, 'interiorDoors:map_i_test');
  const door = interactables.get('3,3');
  assert.ok(door, 'door interaction is filed on its tile');
  assert.equal(door.getButtons()[0].label, 'Open Door');
  scene.door.userData.puzzleProgress = 0.5; // Mirrors the in-flight eased mechanism value written by FurniturePuzzleRuntime.
  const blockers = window.InteriorDoorTiles.getLightBlockers('map_i_test', scene);
  assert.equal(blockers.length, 1, 'active scene exposes its interior doorway to the lighting compositor');
  assert.equal(blockers[0].x, 3.5);
  assert.equal(blockers[0].z, 3.5);
  assert.equal(blockers[0].openProgress, 0.5, 'light transmission reads the same intermediate door animation progress');
  assert.equal(window.InteriorDoorTiles.getLightBlockers('map_i_test', {}).length, 0, 'stale map ids cannot return blockers from another active scene');
  scene.door.userData.puzzleProgress = 0.25;
  const refreshed = window.InteriorDoorTiles.getLightBlockers('map_i_test', scene);
  assert.equal(refreshed[0], blockers[0], 'light blockers are refreshed in place so the per-frame lighting pass allocates nothing');
  assert.equal(refreshed[0].openProgress, 0.25, 'the reused record carries the current door progress');

  assert.equal(door.onAction('obj_door_toggle').ok, true);
  assert.deepEqual(calls.pop(), { mapId: 'interiorDoors:map_i_test', id: 'door_3_3', active: true }, 'opening drives the registered mechanism');
  assert.equal(door.getButtons()[0].label, 'Close Door');

  assert.equal(door.onAction('obj_door_toggle').ok, true);
  assert.deepEqual(calls.pop(), { mapId: 'interiorDoors:map_i_test', id: 'door_3_3', active: false }, 'closing drives the registered mechanism');
  const scripted = window.InteriorDoorTiles.acquireCutsceneDoor(scene.door);
  assert.ok(scripted, 'cinematic control resolves the exact generated door');
  assert.equal(window.InteriorDoorTiles.acquireCutsceneDoor(scene.door), null, 'one owner per door');
  assert.equal(scripted.set(true, 0.55), true);
  assert.equal(calls.pop().active, true);
  window.InteriorDoorTiles.tick('map_i_test', 5, [], null);
  assert.equal(calls.length, 0, 'normal auto-close cannot override the cutscene');
  assert.equal(scripted.set(false, 0.55), true);
  assert.equal(calls.pop().active, false);
  window.InteriorDoorTiles.tick('map_i_test', 5, [[3.5,3.5]], null);
  assert.equal(calls.length, 0, 'nearby NPC cannot open a scripted closed door');
  scripted.release();
  assert.equal(calls.pop().active, false);
  window.InteriorDoorTiles.tick('map_i_test', 1, [[3.5,3.5]], null);
  assert.equal(calls.pop().active, true, 'normal proximity resumes');
  assert.equal(scripted.set(false, 0), false, 'released ownership cannot mutate the door');
  console.log('interior door mechanism ok');
})().catch(error => { console.error(error); process.exit(1); });
