#!/usr/bin/env node
'use strict';
// The captain's door of a ruined fort is one furniture piece: door, frame and
// the bars across it. The bars rest against the door leaf, and each pulled
// lever slides one back into the frame.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const definition = JSON.parse(fs.readFileSync('docs/config/furniture-authored/barredDoor.json', 'utf8'));
const wooden = JSON.parse(fs.readFileSync('docs/config/furniture-authored/woodenDoor.json', 'utf8'));
const index = JSON.parse(fs.readFileSync('docs/config/furniture-authored/index.json', 'utf8'));
assert(index.furniture.some(entry => entry.key === 'barredDoor'), 'the piece is in the furniture index');

// Same door and frame as the plain one, with the same swing.
for (const part of wooden.parts) assert.deepEqual(definition.parts.find(p => p.id === part.id), part);
assert.deepEqual(definition.puzzle.motion, wooden.puzzle.motion);

// Closed, every bar touches the leaf without cutting through it, and reaches both posts.
const byId = new Map(definition.parts.map(part => [part.id, part]));
const named = name => wooden.parts.find(part => part.name === name).transform;
const slab = named('Wooden Door Slab'), left = named('Left Door Post'), right = named('Right Door Post');
const leafFront = slab.z + slab.sy / 2, leafBack = slab.z - slab.sy / 2; // The leaf is laid on its side: sy is its thickness.
assert.equal(definition.lockBars.length, 3);
for (const bar of definition.lockBars) {
  const t = byId.get(bar.partId).transform;
  const near = t.z + t.sz / 2;
  assert(near >= leafBack && near < leafBack + 0.02 && near < leafFront, `${bar.partId} rests on the door leaf`);
  assert(t.x - t.sx / 2 < left.x && t.x + t.sx / 2 > right.x, `${bar.partId} spans from post to post`);
  assert(Math.abs(bar.slideX) - t.sx / 2 > slab.x + slab.sx / 2, `${bar.partId} clears the doorway once drawn`);
  assert(!definition.puzzle.motion.parts[bar.partId], `${bar.partId} does not swing with the leaf`);
  for (const id of bar.partIds) assert(byId.has(id), `${id} exists`);
}

const drawn = new Set(), asked = [];
let locked = true;
const window = {
  AuthoredFurniture: {
    load: async key => { asked.push(key); return key === 'barredDoor' ? definition : wooden; },
    buildGroup: data => ({ name: '', position: { set(x, y, z) { Object.assign(this, { x, y, z }); } }, rotation: {},
      userData: { data, meshById: new Map(data.parts.map(p => [p.id, { position: { ...p.transform } }])) } }),
  },
  FurniturePuzzleRuntime: { registerMap() {}, setMechanism: () => true, clearMap() {} },
  RuinedForts: { doorLock: (_m, c) => (c === 3 && locked ? { label: 'Barred', message: 'Bars hold it.' } : null), barDrawn: (_m, i) => drawn.has(i) },
};
vm.runInNewContext(fs.readFileSync('docs/js/interior-door-tiles.js', 'utf8'), { window, console });
const doors = window.InteriorDoorTiles;

(async () => {
  const build = async (bars, mapId = 'fort') => {
    const interactables = new Map(), groups = [];
    await doors.build({ THREE: {}, scene: { add: g => groups.push(g) }, mapId, surfaceYAt: () => 0,
      mapData: { doorTiles: [[3, 3], [7, 3]], barredDoors: [{ tile: [3, 3], bars }] },
      floorSet: new Set(['3,3', '3,2', '3,4', '7,3', '7,2', '7,4']),
      registerInteractable: (c, r, it) => interactables.set(c + ',' + r, it) });
    return { interactables, groups };
  };
  const { interactables, groups } = await build(3);
  assert.equal(groups.length, 2, 'one piece per doorway: no loose bars in the scene');
  assert.equal(groups[0].userData.data.key, 'barredDoor');
  assert.equal(groups[1].userData.data.key, 'woodenDoor', 'other doors stay plain');
  const x = i => groups[0].userData.meshById.get('lock_bar_' + i).position.x;
  const button = () => interactables.get('3,3').getButtons()[0];
  assert.deepEqual([x(1), x(2), x(3)], [0, 0, 0]);
  doors.tick('fort', 1, [], null);
  assert.equal(x(1), 0, 'a bar waits for its lever');
  drawn.add(0);
  doors.tick('fort', 0.8, [], null);
  assert(x(1) > 0.2 && x(1) < 0.6 && x(2) === 0, 'only that lever\'s bar slides, over time');
  doors.tick('fort', 1, [], null);
  assert.equal(x(1), definition.lockBars[0].slideX);
  drawn.add(1); drawn.add(2); locked = false;
  assert.equal(button().allowed, false, 'the door waits for bars still on the move');
  doors.tick('fort', 0.1, [[3.5, 2.5]], null);
  assert.equal(doors.blocksBox('fort', 3.5, 3.5, 0.1), true);
  assert(x(2) !== 0 && x(3) === 0, 'two levers pulled together still move one bar at a time');
  doors.tick('fort', 2, [], null);
  assert.equal(x(2), definition.lockBars[1].slideX);
  assert.equal(x(3), 0, 'the next bar starts only once the last has cleared');
  assert.equal(button().allowed, false);
  doors.tick('fort', 0.8, [], null);
  assert(x(3) > 0.2 && x(3) < 0.6);
  doors.tick('fort', 1, [], null);
  assert.equal(button().label, 'Open Door');
  assert.equal(button().allowed, true);

  // Built again later, drawn bars start drawn; a tower's door only has two.
  const tower = await build(2, 'tower');
  const ids = tower.groups[0].userData.data.parts.map(p => p.id);
  assert(ids.includes('lock_bar_2') && !ids.some(id => id.startsWith('lock_bar_3')), 'the third bar and its fittings are left off');
  assert.equal(tower.groups[0].userData.meshById.get('lock_bar_1').position.x, definition.lockBars[0].slideX);
  assert.equal(definition.lockBars.length, 3, 'the shared definition is untouched');

  // Maps without a barred door never ask for the piece.
  asked.length = 0;
  await doors.build({ THREE: {}, scene: { add() {} }, mapId: 'plain', surfaceYAt: () => 0, mapData: { doorTiles: [[3, 3]] }, floorSet: new Set(['3,3', '3,2']) });
  assert(!asked.includes('barredDoor'));
  console.log('Barred door: bars rest on the leaf, slide per lever, and belong to one piece.');
})().catch(error => { console.error(error); process.exit(1); });
