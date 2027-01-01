#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict'); // Runs the actual move-height functions without booting a WebGL world.
const fs = require('node:fs'); // Reads production game and elevation modules, not duplicate test implementations.
const vm = require('node:vm'); // Installs the real walkable-elevation owner so NPC footing runs production support selection.
const game = fs.readFileSync('docs/game.js', 'utf8'); // Checks normal movement, NPC footing and water behavior.
const jump = fs.readFileSync('docs/js/player-jump.js', 'utf8'); // Checks jump launch and landing physics.
const walkable = fs.readFileSync('docs/js/town-player-body-elevation-bridge.js', 'utf8'); // Checks real porch top selection and render-bridge removal.

function extract(source, start, end) {
  const first = source.indexOf(start); // Bounds the original shipping function used by each behavior test.
  const last = source.indexOf(end, first + start.length);
  assert(first >= 0 && last > first, 'missing production function: ' + start);
  return source.slice(first, last);
}

const topForExtensionCell = new Function('finite',
  extract(walkable, '  function topForExtensionCell(', '  function registerPiecePorches(') +
  '\nreturn topForExtensionCell;')((v, fallback = 0) => Number.isFinite(Number(v)) ? Number(v) : fallback);
const cell = { x: 1, y: 2 }; // Same source tile can contain a roof, a porch deck and a stair riser.
const face = (extensionFace, h) => ({
  extensionType: 'porch', sourceTile: cell, extensionFace,
  v: [[0, h, 0], [1, h, 0], [1, h, 1], [0, h, 1]],
});
const piece = { tileSize: 1, base: { groundY: 0, faces: [
  face('top', 0.18), face('tunnelCeiling', 1.29), face('north', 0.85),
] } }; // The old max-any-face algorithm selected the tunnel ceiling instead of the deck.
assert.equal(topForExtensionCell(piece, cell, 'porch'), 0.18, 'porch walk height comes from its tread, not the ceiling');
assert.equal(topForExtensionCell({ tileSize: 1, base: { groundY: 0, faces: [] } }, cell, 'porch'), 0.18,
  'legacy porch without explicit faces keeps the authored default');

const sampleActiveSurface = new Function('currentArea', '_isZoneArea', 'farmSurfaceYAtWorld',
  'surfaceYAtWorld', 'window', 'tileSurfaceYInArea',
  extract(game, '      function activeSurfaceYAtWorld(', '      function drawWeaponTrailEffects(') +
  '\nreturn activeSurfaceYAtWorld;')(
  'town', () => false, () => 0.2, () => 0.9,
  {
    GridTileAccessors: { getActiveGrid: () => [[{ type: 'grass' }]] },
    HobunjiTownSubtleElevation: { sampleHeightAt: () => 0.37 },
  },
  () => 0.1,
);
assert.equal(sampleActiveSurface(0.5, 0.5), 0.47, 'town standing ground includes smooth authored visual terrain, once');

// Real owner module + real game.js NPC footing functions. Town base terrain
// is tile 0.1 + subtle 0.23 = 0.33 everywhere below.
const npcWindow = {
  PlayerBodyTransformComposer: { clearChannel() {}, getPlayerMesh: () => null, getVisualRoots: () => [] },
  HobunjiTownSubtleElevation: { sampleHeightAt: () => 0.23 },
  PlayerJump: { config: { maxStepUp: 0.25 } }, // Same step-up the player walking rule reads.
};
npcWindow.window = npcWindow;
vm.runInNewContext(walkable, {
  console, Map, Set, Promise, Math, Number, String, Object, Array, JSON,
  window: npcWindow,
  location: { search: '', pathname: '/docs/index.html' },
  document: { readyState: 'complete', getElementById: () => null },
}, { filename: 'town-player-body-elevation-bridge.js' });
const walkableApi = npcWindow.HobunjiWalkableElevation;
assert.ok(walkableApi?.npcSurfaceYAt, 'walkable elevation owner exposes NPC footing');
// Stage deck spanning tiles x=0..2 (centres on-deck) but not their edges.
walkableApi.registerBox({ minX: 0.2, maxX: 2.8, minZ: 0.2, maxZ: 0.8, baseY: 0, topY: 0.55 }, { id: 'test-stage' });
// Overhead bridge deck no ground walker can step onto.
walkableApi.registerBox({ minX: 5.2, maxX: 5.8, minZ: 0.2, maxZ: 0.8, baseY: 0, topY: 1.2 }, { id: 'test-overhead' });
// Inn-stage-like deck 0.27 above base terrain: past the bare 0.25 step-up,
// inside it once the owner's edge epsilon applies, as for the player.
walkableApi.registerBox({ minX: 8.2, maxX: 8.8, minZ: 0.2, maxZ: 0.8, baseY: 0, topY: 0.6 }, { id: 'test-inn-stage' });

const npcFooting = new Function('npcGridForArea', 'farmSurfaceYAtWorld', '_isZoneArea',
  'surfaceYAtWorld', 'tileSurfaceYInArea', 'window', 'characterGroundShadowSurfaceOffset',
  extract(game, '      function cardTerrainYAt(', '      function resolveNpcSpawnPosition(') +
  '\nreturn { npcSurfaceY, npcSurfaceYAt, syncNpcWalkingGround: typeof syncNpcWalkingGround === "function" ? syncNpcWalkingGround : null };')(
  () => [Array.from({ length: 10 }, () => ({ type: 'grass' }))],
  () => 0.2, () => false, () => 0.9, () => 0.1, npcWindow, () => 0.02,
);
const npcGround = npcFooting.npcSurfaceY;
const npcGroundAt = npcFooting.npcSurfaceYAt;
assert.equal(npcGround('town', 0, 0), 0.55, 'NPCs stand on absolute bridge/porch top, not base plus a relative lift');
assert.equal(npcGround('farm', 0, 0), 0.55, "a supported farm NPC also uses the surface's true top");
// Walking samples the actual XZ: beside the deck inside a tile whose centre
// is on-deck, footing stays on terrain instead of floating at deck height.
assert.equal(npcGroundAt('town', 0.05, 0.5, 0.33), 0.33, 'off-deck NPC is not lifted by its tile centre being on-deck');
assert.equal(npcGroundAt('town', 2.95, 0.5, 0.33), 0.33, 'off-deck NPC past the far edge is not lifted either');
// Equal XZ (or equal footing across a tile boundary) means equal height,
// regardless of which tile each NPC is counted in or crossing order.
assert.equal(npcGroundAt('town', 0.9, 0.5, 0.33), npcGroundAt('town', 1.1, 0.5, 0.33),
  'NPCs side by side across a tile boundary on the same deck share one height');
assert.equal(npcGroundAt('town', 1.5, 0.5, 0.33), 0.55, 'on-deck walker within step-up reaches the deck top');
// Reachability ceiling: a ground walker under an overhead deck stays on
// terrain; one already on that deck keeps it; placement still resolves it.
assert.equal(npcGroundAt('town', 5.5, 0.5, 0.33), 0.33, 'ceiling prevents snapping up to an unreachable overhead top');
assert.equal(npcGroundAt('town', 5.5, 0.5, 1.2), 1.2, 'NPC already on the overhead deck keeps its footing');
assert.equal(npcGroundAt('town', 5.5, 0.5), 1.2, 'station placement on a deck resolves to the deck top');
// Musician step-up: 0.27 deck over 0.33 base is reachable while walking
// (0.25 step-up + owner edge epsilon, same as the player) and at the station.
assert.equal(npcGroundAt('town', 8.5, 0.5, 0.33), 0.6, 'musician can step up onto the 0.27 inn-stage deck while walking');
assert.equal(npcGroundAt('town', 8.5, 0.5), 0.6, 'musician station still reaches the deck top');

// Exercise the real cross-area schedule branch, not just the surface sampler.
// A resident exits on the raised porch, then heads to another building via town.
// Direct and grid path moves must both ground the accepted XZ before returning.
const exitLeg = new Function('root', 'targetArea', 'differentHome', 'target', 'dt', 'cfg', 'npcHomeRouteOptions',
  '_isZoneArea', '_isBuildingArea', 'npcGridForArea', 'currentArea', 'findNpcAreaLink', 'npcMovementConfig',
  'syncNpcWalkingGround', 'window', 'rec',
  extract(game, '            if (targetArea !== this.area || differentHome) {',
    '\n            this._exitSpot = null;\n            // Station wander'));
for (const mode of ['beeline', 'new-grid', 'cached-grid']) {
  const root = { position: { x: 2.5, y: 0.55, z: 0.5 } }; // Starts on the last raised porch tile.
  const walker = {
    root, area: 'town', _npcFootingArea: 'town', _npcFootingX: 2.5, _npcFootingZ: 0.5, _npcFootingY: 0.55,
    groundShadow: { position: { y: 0 } }, _exitSpot: { c: 7, r: 0 }, _exitToArea: 'shop',
    _exitRouteFrom: 'town', _exitRouteTarget: 'shop',
    canBeelineDecision: () => mode === 'beeline',
    moveToward() { root.position.x += 0.5; }, // Accepted, post-collision movement.
    _stepGridPath() { root.position.x += 0.5; },
    transferToArea(area) { this.area = area; root.position.y = 0.91; }, // Destination placement owns the transfer frame's height.
  };
  if (mode === 'cached-grid') { walker._gridPath = [{}]; walker._gridPathTargetKey = 'exit:shop|7,0'; }
  const tickExit = () => exitLeg.call(walker, root, 'shop', false, {}, 0.1, {}, () => ({}), () => false, () => false,
    () => [[]], 'town', () => null, () => ({}), npcFooting.syncNpcWalkingGround, npcWindow, {}); // Actual schedule leg.
  for (let i = 0; i < 10; i++) {
    tickExit();
    assert.equal(walker._npcFootingY, 0.33, mode + ': physical footing leaves the door immediately and stays below the unreachable overhead bridge');
  }
  assert.ok(Math.abs(root.position.y - 0.33) < 0.002, mode + ': drawn body settles onto ground while en route');
  assert.ok(Math.abs(root.position.y + walker.groundShadow.position.y - 0.35) < 1e-9, mode + ': shadow remains on ground');
  tickExit();
  assert.equal(walker.area, 'shop', mode + ': arrives at the correct next area');
  assert.equal(root.position.y, 0.91, mode + ': never overwrites the destination placement height on transfer');
}

// A committed cliff traversal has exclusive XYZ ownership; the walking tail may not pull it to terrain.
const cliffWalker = { area: 'town', _npcCliffClimb: {}, root: { position: { x: 3.5, y: 1.8, z: 0.5 } }, groundShadow: { position: { y: -0.6 } } };
npcFooting.syncNpcWalkingGround(cliffWalker, 0.25);
assert.equal(cliffWalker.root.position.y, 1.8, 'active cliff travel retains its own height');
assert.equal(cliffWalker.groundShadow.position.y, -0.6, 'active cliff travel retains its own shadow');

const physicalJumpGround = new Function('deps', 'window', 'tileAt',
  extract(jump, '  function groundAt(', '  function coverAtTile(') + '\nreturn groundAt;')(
  {
    TILE: 64, isSolid: () => false, getCurrentArea: () => 'town',
    worldSurfaceY: () => 0.37, tileSurfaceYInArea: () => 0.1,
  },
  {
    AreaFootprintBlockers: { surfaceYAt: () => null },
    HobunjiWalkableElevation: { worldSurfaceTopAt: (_x, _z, baseY, _area, maxTopY = Infinity) =>
      maxTopY >= 0.55 ? Math.max(baseY, 0.55) : baseY },
  },
  () => ({ type: 'grass', incline: false, mapBoundary: false }),
);
assert.equal(physicalJumpGround(2.5, 5.5), 0.55, 'a jump starts and lands on the same raised walking surface');
assert.equal(physicalJumpGround(2.5, 5.5, 0.2), 0.37, 'a jump below an overhead bridge takes off from the terrain');
assert.equal(physicalJumpGround(2.5, 5.5, 0.58), 0.55, 'a descending jump can land on a bridge as soon as it reaches that deck');
const flatJumpGround = new Function('deps', 'window', 'tileAt',
  extract(jump, '  function groundAt(', '  function coverAtTile(') + '\nreturn groundAt;')(
  { TILE: 64, isSolid: () => false, getCurrentArea: () => 'town', worldSurfaceY: () => 0.37 },
  { AreaFootprintBlockers: { surfaceYAt: () => null } },
  () => ({ type: 'grass' }),
);
assert.equal(flatJumpGround(2.5, 5.5), 0.37, 'without raised furniture the jump uses continuous terrain rather than a flat tile');
assert.match(game, /const reachableSupport = physicalGroundOwnedByWalk[\s\S]{0,240}playerReachableWalkableSupportAt/,
  'normal walking checks which physical floor is reachable from the actor under a bridge');
assert.match(game, /let physicalSurfaceY = reachableSupport/,
  'a reachable porch deck determines the real standing height');
assert.match(game, /player\.physicalFeetY = physicalSurfaceY/,
  'grounded walkers report their real physical foot height to downstream systems');
assert.match(game, /const onBridge = !projectile && !!playerReachableWalkableSupportAt/,
  'bridge water slowdown is disabled only if a walkable deck is reachable');
assert.match(game, /!stoodOnRaisedSupport && tile\.water > 0\.05/,
  'water under a bridge does not visually lift the player above its deck');
assert.match(game, /isPlayerInWater:[\s\S]{0,200}!playerReachableWalkableSupportAt/,
  'water under a bridge does not extinguish the person on top, but still wets someone below');
assert.match(game, /const shadowSurfaceY = player\._freeJump[\s\S]{0,700}playerGroundShadow\.position\.set/,
  'ground shadows use raised platform height, not the old terrain');
assert.doesNotMatch(game, /ResourceRings\.updateRingHud\(player\b/,
  'the player has no ground-projected resource ring now that the on-screen bars own its vitals');
assert.match(game, /ResourceRings\.updateRingHud\(c, ringScene, ringRadius, \{ isTarget \}\)/,
  'creature resource rings and hostile target indicators remain enabled');
assert.match(game, /const walkedOffLedge = stoodOnPreviousSupport[\s\S]{0,500}PlayerJump\?\.beginFlight/,
  'walking off a substantial raised deck triggers physical falling instead of downward snapping');
assert.match(jump, /reset\(player, 'landed on ground'\);\s*player\.physicalFeetY = support\.y/,
  'a character who lands on a porch retains that support height after jump reset');
assert.match(walkable, /composer\.clearChannel\(CHANNEL\);[\s\S]{0,80}lastDebug =/,
  'the old player render-only elevation channel is cleared after physical grounding takes ownership');


const reachableWalkSupportAt = new Function('activeSurfaceYAtWorld', 'player', 'TILE', 'window', 'currentArea',
  extract(game, '      function playerReachableWalkableSupportAt(', '      function drawWeaponTrailEffects(') +
  '\nreturn playerReachableWalkableSupportAt;')(
  () => 0.1, { x: 32, y: 32, physicalFeetY: 0.02 }, 64, {
    HobunjiWalkableElevation: {
      supportAt: (_x, _z, _area, maxTopY) => maxTopY >= 0.55 ? { bounds: { topY: 0.55 }, id: 'upper-deck' } : null,
    },
  }, 'town',
); // Executes the shipping reachability helper, not a parallel test implementation.
assert.equal(reachableWalkSupportAt(2.5, 5.5), null, 'ground-level walker cannot rise through an overhead deck');
assert.equal(reachableWalkSupportAt(2.5, 5.5, 0.6)?.id, 'upper-deck',
  'standing on an adjacent stair places the bridge deck within step reach');

console.log('physical walkable surfaces: actual porch tops, walking, NPC grounding, jumps and bridges passed');
