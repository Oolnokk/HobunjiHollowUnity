'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const repoRoot = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(repoRoot, file), 'utf8');
const parses = file => {
  const source = read(file); // Used by every syntax/source regression assertion below.
  assert.doesNotThrow(() => new vm.Script(source, { filename: file }));
  return source;
};

function grassWorkspace() {
  const cols = 60, rows = 60; // Used to give each one-per-quadrant Root Totem enough room for a 12-tile combat buffer.
  const tiles = {}; // Used by RootTotemSafety's exported-map candidate scan.
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) tiles[`${col},${row}`] = { type: 'grass', elevTier: 0 };
  }
  const workspace = {
    maps: [{ id: 'map_test', cols, rows, tiles, buildings: [], transitions: [] }],
    rootTotems: [
      { id: 'unsafe', x: 12, y: 12, pathAnchor: { x: 13, y: 12 } },
      { id: 'safe', x: 45, y: 45, pathAnchor: { x: 46, y: 45 } },
    ],
    animalDens: [{ id: 'den', x: 15, y: 12, w: 3, h: 3, mouthAnchor: { x: 16, y: 15 } }],
    localeInstances: [{category:'life_totem',totemId:'unsafe',x:12,y:12,footprint:{x:11,y:11,w:3,h:3}}],
  }; // Mimics the final exported workspace shape consumed by game.js.
  for (const totem of workspace.rootTotems) {
    const tile = tiles[`${totem.x},${totem.y}`]; // Recreates wilderness-map-generator.js's rootTotem rock overlay contract.
    tile.type = 'rock';
    tile.generatedObjectId = totem.id;
    tile.generatedObjectType = 'rootTotem';
  }
  return workspace;
}

function distanceToRect(point, rect) {
  const nearestX = Math.max(rect.x, Math.min(point.x, rect.x + rect.w - 1)); // Used to verify the same footprint-distance rule as runtime safety placement.
  const nearestY = Math.max(rect.y, Math.min(point.y, rect.y + rect.h - 1)); // Used with nearestX for the den clearance assertion.
  return Math.hypot(point.x - nearestX, point.y - nearestY);
}

const safetySource = parses('docs/js/root-totem-safety.js');
const configSource = parses('docs/config/root-totem-config.js');
const gameSource = read('docs/game.js');
assert(configSource.includes('combatPoiClearanceTiles:12'), 'Root Totem combat clearance must stay centrally tuned.');
assert(configSource.includes("../js/root-totem-safety.js"), 'Root Totem config must synchronously load the placement-safety companion.');

// Wilderness Root Totem revives already own the requested half-health behavior;
// lock it down here so later respawn refactors cannot silently restore full HP.
const rootToastAt = gameSource.indexOf("showToast('You awaken at the nearest Root Totem...'"); // Locates the wilderness checkpoint branch, not farm/farmhouse fallbacks.
assert(rootToastAt >= 0, 'Wilderness Root Totem respawn branch must exist.');
const halfHealthAt = gameSource.lastIndexOf('player.health = Math.round(player.maxHealth * 0.5);', rootToastAt); // Must occur immediately before the Root Totem wake toast.
assert(halfHealthAt >= 0 && rootToastAt - halfHealthAt < 500, 'Wilderness Root Totem revive must restore exactly half max health.');

let capturedStamp = null; // Receives the final TemporaryLocales options so the injected Root Totem avoidance can be asserted.
const window = {
  HOBUNJI_ROOT_TOTEM_CONFIG: { placement: { combatPoiClearanceTiles: 12 } },
  WildernessMapGenerator: {
    generateWorkspace() { return grassWorkspace(); },
    generateZoneWorkspace() { return grassWorkspace(); },
    zoneMapIds() { return ['map_test']; },
  },
  TemporaryLocales: {
    stamp(zone, locale, opts) { capturedStamp = { zone, locale, opts }; return { ok: true }; },
  },
};
window.window = window;
const context = vm.createContext({ window, console, globalThis: window }); // Browser-shaped sandbox used to exercise the actual adapter code.
new vm.Script(safetySource, { filename: 'docs/js/root-totem-safety.js' }).runInContext(context);

const workspace = window.WildernessMapGenerator.generateZoneWorkspace('map_test', 'seed', []); // Runs the installed generator wrapper and static den avoidance.
const moved = workspace.rootTotems[0];
assert.strictEqual(workspace.localeInstances[0].x,moved.x);
assert.deepStrictEqual(JSON.parse(JSON.stringify(workspace.localeInstances[0].footprint)), {x:moved.x-1,y:moved.y-1,w:3,h:3}); // Unsafe first-quadrant checkpoint should be relocated, while the safe opposite-quadrant one remains untouched.
assert(moved.x < 30 && moved.y < 30, 'Relocated Root Totem must stay in its original quadrant.');
assert(distanceToRect(moved, workspace.animalDens[0]) >= 12, 'Root Totem tile must keep the configured distance from the den footprint.');
assert(distanceToRect(moved.pathAnchor, workspace.animalDens[0]) >= 12, 'Actual revive pathAnchor must keep the same den clearance.');
assert.strictEqual(workspace.maps[0].tiles['12,12'].type, 'grass', 'Old Root Totem overlay must be restored instead of leaving a ghost rock tile.');
assert(!workspace.maps[0].tiles['12,12'].generatedObjectType, 'Old Root Totem overlay metadata must be cleared.');
assert.strictEqual(workspace.maps[0].tiles[`${moved.x},${moved.y}`].generatedObjectType, 'rootTotem', 'Relocated Root Totem must carry the normal exported overlay at its new tile.');
assert.strictEqual(workspace.maps[0].tiles[`${moved.x},${moved.y}`].generatedObjectId, moved.id, 'Relocated Root Totem overlay must retain the checkpoint object id.');
assert.deepStrictEqual(JSON.parse(JSON.stringify(workspace.rootTotems[1])), { id: 'safe', x: 45, y: 45, pathAnchor: { x: 46, y: 45 } }, 'Already-safe Root Totems should not move.');
assert.strictEqual(workspace.maps[0].tiles['45,45'].generatedObjectType, 'rootTotem', 'Already-safe Root Totem overlay must stay intact.');

const zoneTiles = Array.from({ length: 60 }, () => Array.from({ length: 60 }, () => ({ occupiedBy: null }))); // Mimics BanditCamps/PorakanekiCamps' copied TemporaryLocales zone view.
for (const totem of workspace.rootTotems) zoneTiles[totem.y][totem.x].occupiedBy = 'root-totem-blocker';
const zone = { cols: 60, rows: 60, tiles: zoneTiles }; // Matched back to map_test by Root Totem blocker occupancy.
window.TemporaryLocales.stamp(
  zone,
  { id: 'bandit', category: 'bandit_camp', tags: ['hostile'], placement: {} },
  { avoidPoints: [{ col: 2, row: 2, minDistance: 3 }] },
);
assert(capturedStamp.opts.avoidPoints.some(point => point.col === moved.x && point.row === moved.y && point.minDistance === 12), 'Bandit camp placement must inherit Root Totem keep-away points.');
assert(capturedStamp.opts.avoidPoints.some(point => point.col === 2 && point.row === 2 && point.minDistance === 3), 'Existing temporary-locale avoidance rules must be preserved.');

window.TemporaryLocales.stamp(
  zone,
  { id: 'house', category: 'dwelling', tags: [], placement: {} },
  { avoidPoints: [{ col: 2, row: 2, minDistance: 3 }] },
);
assert.strictEqual(capturedStamp.opts.avoidPoints.length, 1, 'Non-combat temporary locales must not be pushed away from Root Totems.');

const debug = window.RootTotemSafety.debugSnapshot(); // Mobile-friendly diagnostic state should expose what the adapter actually did.
assert.strictEqual(debug.totemsMoved, 1);
assert.strictEqual(debug.temporaryCombatSitesProtected, 1);
assert.strictEqual(debug.configuredClearanceTiles, 12);

// No combat POIs: the expanded hill still needs safe terrain across all nine tiles.
const shore = grassWorkspace();
shore.animalDens = [];
shore.maps[0].tiles['11,12'].type = 'river';
shore.maps[0].tiles['12,11'].type = 'path';
const shoreReport = window.RootTotemSafety.relocateRootTotems(shore);
assert.equal(shoreReport.moved, 1);
assert.equal(shoreReport.unresolved, 0);
const shoreTotem = shore.rootTotems[0];
for (let dy=-1; dy<=1; dy++) for (let dx=-1; dx<=1; dx++) {
  const tile = shore.maps[0].tiles[`${shoreTotem.x+dx},${shoreTotem.y+dy}`];
  assert.equal(tile.type, dx || dy ? 'grass' : 'rock');
}
assert.deepStrictEqual(JSON.parse(JSON.stringify(shore.localeInstances[0].footprint)), {x:shoreTotem.x-1,y:shoreTotem.y-1,w:3,h:3});

// A road with the checkpoint's own overlay id must still remain a road.
const road = grassWorkspace();
road.animalDens = [];
road.maps[0].tiles['12,12'].type='path';
assert.equal(window.RootTotemSafety.relocateRootTotems(road).moved,1);
assert.equal(road.maps[0].tiles['12,12'].type,'path');
assert.equal(road.maps[0].tiles['12,12'].generatedObjectId,undefined);

// Plateau child tiles override the root export; neither cliff ring nor old rock may survive relocation.
const plateau = grassWorkspace();
plateau.animalDens = [];
const parent = plateau.maps[0];
const child = {id:'mesa',isSubmap:true,parentMapId:parent.id,plateauGroupId:'mesa-group',anchorC:8,anchorR:8,cols:12,rows:12,tiles:{}};
for(let y=7;y<=20;y++) for(let x=7;x<=20;x++) parent.tiles[`${x},${y}`].plateau='mesa-group';
for(let y=0;y<12;y++) for(let x=0;x<12;x++) child.tiles[`${x},${y}`]={type:'grass'};
child.tiles['4,4']={type:'rock',generatedObjectType:'rootTotem',generatedObjectId:'unsafe'};
delete child.tiles['3,4']; // Unpainted/cliff cell inside the original hill.
plateau.maps.push(child);
const plateauReport = window.RootTotemSafety.relocateRootTotems(plateau);
assert.equal(plateauReport.moved,1);
assert.equal(plateauReport.unresolved,0);
const pt = plateau.rootTotems[0];
assert.equal(child.tiles['4,4'].type,'grass');
assert.equal(child.tiles[`${pt.x-8},${pt.y-8}`].generatedObjectId,pt.id);
for(let dy=-1;dy<=1;dy++) for(let dx=-1;dx<=1;dx++) assert(child.tiles[`${pt.x+dx-8},${pt.y+dy-8}`]);

console.log('root-totem revive/safety regression checks: PASS');
