#!/usr/bin/env node
'use strict';
// Integration: creature wall travel consumes CliffWallTravel sessions
// behaviorally -- continuous face-profile entry/top-out/descent, finite
// knock-off landings (including descending), slide-catch anti-loop,
// prone/death/capture falls, and no budget-bypassing hop fallbacks.
// Executes the real modules in a vm window, like the game loads them.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const TILE = 64;
function loadWindow({ withRoutes = true } = {}) {
  const window = { performance, console };
  window.window = window;
  const context = vm.createContext(window); // UMD modules register on globalThis === window.
  for (const file of ['cliff-wall-travel.js',
    ...(withRoutes ? ['cliff-route-network.js'] : []),
    'creature-cliff-climb.js'])
    vm.runInContext(fs.readFileSync(__dirname + '/../docs/js/' + file, 'utf8'), context);
  return window;
}
const approx = (a, b, msg) => assert(Math.abs(a - b) < 1e-6, `${msg}: ${a} != ${b}`);

// Route like a generated one: foot tile, face-projected holds across two
// wall tiles, plateau node. Normal points back toward the foot.
function makeRoute(window, over = {}) {
  const nodes = over.nodes || [
    { id: 0, x: 4.5, y: 0, z: 4.5, links: [1] },
    { id: 1, x: 5.16, y: 0.5, z: 4.5, links: [0, 2] },
    { id: 2, x: 5.76, y: 1.0, z: 4.5, links: [1, 3] },
    { id: 3, x: 6.36, y: 1.5, z: 4.5, links: [2, 4] },
    { id: 4, x: 6.96, y: 2.0, z: 4.5, links: [3, 5] },
    { id: 5, x: 7.5, y: 2.5, z: 4.5, links: [4] },
  ];
  const route = { id: over.id ?? 7, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 },
    upperNode: over.upperNode ?? nodes.length - 1, faceProjected: true, nodes };
  route.resetPoints = window.CliffRouteNetwork.resetPointsForRoute(route);
  route.maxResetGap = window.CliffRouteNetwork.maxResetGap(route.resetPoints);
  route.feasibleForBudget = budget => window.CliffRouteNetwork.feasibleForBudget(route, budget);
  return route;
}
function setup(window, depsOver = {}) {
  const footing = [];
  window.ResourceSystem = {
    applyDamage: (e, amt) => amt,
    spendFooting: (e, amt) => { footing.push(amt); return amt; },
  };
  window.CreatureCliffClimb.init({
    TILE, isSolid: () => false, tileSurfaceYInArea: tile => (tile.elevTier || 0) * 2.5,
    isZoneArea: () => true, getCurrentArea: () => 'zone',
    getActiveGrid: () => null, getActiveCols: () => 16, getActiveRows: () => 16,
    creatureCanEnterTile: () => true,
    ...depsOver,
  });
  return footing;
}
function actorAt(node, over = {}) {
  return { id: 'c1', creatureKey: 'wolf', x: node.x * TILE, y: node.z * TILE,
    health: 10, areaId: 'zone', state: 'chase', vx: 0, vy: 0, ...over };
}
function startTravel(c, route, descending) {
  const entry = descending ? route.upperNode : 0;
  c._cliffRouteTravel = { route, entry, node: entry, exit: descending ? 0 : route.upperNode };
}
function drive(window, c, seconds, dt = 1 / 60) {
  for (let t = 0; t < seconds && (c._cliffWall || c._cliffClimb || c._cliffRouteTravel); t += dt)
    window.CreatureCliffClimb.update(c, dt, null);
}

// --- Continuous ascent and descent, no exit teleport -------------------------
{
  const window = loadWindow(); setup(window);
  const route = makeRoute(window);
  const c = actorAt(route.nodes[0]);
  startTravel(c, route, false);
  let prev = { x: c.x, y: c.y }, maxJump = 0, sawMidFace = false;
  for (let i = 0; i < 900 && (c._cliffWall || c._cliffRouteTravel); i++) {
    window.CreatureCliffClimb.update(c, 1 / 60, null);
    maxJump = Math.max(maxJump, Math.hypot(c.x - prev.x, c.y - prev.y) / TILE);
    prev = { x: c.x, y: c.y };
    if (c._cliffClimb?.surfaceY > 1 && c._cliffClimb.surfaceY < 2 &&
        c.x / TILE > 5 && c.x / TILE < 7) sawMidFace = true;
  }
  assert.equal(c._cliffWall, null, 'ascent completes');
  assert(sawMidFace, 'climber rides the face profile, not the foot tile');
  assert(maxJump < 0.08, `ascent/top-out continuous, max jump ${maxJump} tiles`);
  approx(c.x, route.nodes[route.upperNode].x * TILE, 'top-out lands on plateau line');
  approx(c.y, route.nodes[route.upperNode].z * TILE, 'top-out keeps lateral line');

  const down = actorAt(route.nodes[route.upperNode]);
  startTravel(down, route, true);
  prev = { x: down.x, y: down.y }; maxJump = 0;
  for (let i = 0; i < 900 && (down._cliffWall || down._cliffRouteTravel); i++) {
    window.CreatureCliffClimb.update(down, 1 / 60, null);
    maxJump = Math.max(maxJump, Math.hypot(down.x - prev.x, down.y - prev.y) / TILE);
    prev = { x: down.x, y: down.y };
  }
  assert.equal(down._cliffWall, null, 'descent completes');
  assert(maxJump < 0.08, `descent continuous, max jump ${maxJump} tiles`);
  approx(down.x, route.nodes[0].x * TILE, 'descent lands on foot line');
}

// --- Descending knock-off lands finite at the base (ranged and prone) -------
for (const prone of [false, true]) {
  const window = loadWindow(); setup(window);
  const route = makeRoute(window);
  const c = actorAt(route.nodes[route.upperNode]);
  startTravel(c, route, true);
  drive(window, c, 0.8);
  assert(c._cliffWall, 'descending on the wall');
  assert(window.CreatureCliffClimb.isOnWall(c), 'isOnWall while descending');
  if (prone) {
    c.prone = true;
    window.CreatureCliffClimb.update(c, 1 / 60, null);
  } else {
    assert.equal(window.CreatureCliffClimb.knockOff(c, 'shot while climbing', true), true);
  }
  assert.equal(c._cliffClimb.phase, 'fall', `prone=${prone} converts to a fall`);
  approx(c._cliffClimb.endX, route.nodes[0].x * TILE, 'fall destination is the base node');
  approx(c._cliffClimb.endY, route.nodes[0].z * TILE, 'fall destination row is the base node');
  approx(c._cliffClimb.surfaceEndY, route.nodes[0].y, 'fall surface is the base height');
  drive(window, c, 2);
  assert.equal(c._cliffClimb, null, 'fall lands');
  assert(Number.isFinite(c.x) && Number.isFinite(c.y), 'landing position finite, never NaN');
  approx(c.x, route.nodes[0].x * TILE, 'lands at the base');
  approx(c.y, route.nodes[0].z * TILE, 'lands at the base row');
}
{
  // Ascending knock-off falls back to the foot, finite.
  const window = loadWindow(); setup(window);
  const route = makeRoute(window);
  const c = actorAt(route.nodes[0]);
  startTravel(c, route, false);
  drive(window, c, 0.8);
  assert(c._cliffWall && c._cliffClimb.surfaceY > 0.3, 'partway up');
  assert.equal(window.CreatureCliffClimb.knockOff(c, 'shot while climbing'), true);
  drive(window, c, 2);
  assert(Number.isFinite(c.x) && Number.isFinite(c.y));
  approx(c.x, route.nodes[0].x * TILE, 'ascending knock-off lands at the foot');
}

// --- Slide-catch cycles are capped: abandon, exclude, climb down ------------
{
  const window = loadWindow(); setup(window);
  // Main chain is height-feasible, but the second hold is too far lateral
  // for a forward-only wild climber: ceiling -> grace -> slide -> catch
  // the same low hold forever, unless attempts cap the cycle.
  const route = makeRoute(window, { id: 11, nodes: [
    { id: 0, x: 4.5, y: 0, z: 4.5, links: [1] },
    { id: 1, x: 5.0, y: 0.6, z: 4.5, links: [0, 2] },
    { id: 2, x: 5.5, y: 1.6, z: 5.3, links: [1, 3] },
    { id: 3, x: 6.0, y: 2.6, z: 4.5, links: [2] },
  ] });
  assert(route.feasibleForBudget(1.1), 'height-feasible route');
  const c = actorAt(route.nodes[0]);
  startTravel(c, route, false);
  drive(window, c, 40);
  assert.equal(c._cliffWall, null, 'cycle terminates instead of looping');
  assert.equal(c._cliffClimb, null, 'climbed back down and exited');
  assert(window.CreatureCliffClimb.wallExcluded(c, route), 'route excluded after cycle cap');
  assert(Number.isFinite(c.x) && Number.isFinite(c.y));
  approx(c.x, route.nodes[0].x * TILE, 'abandoned climb returns to the foot');
  assert(c._cliffClimbCooldownT > 0, 'retry cooldown after abandoning');
}

// --- Prone / death / capture fall or hold, never foot-drop -------------------
{
  const window = loadWindow(); const footing = setup(window);
  const route = makeRoute(window);
  const prone = actorAt(route.nodes[0]);
  startTravel(prone, route, false);
  drive(window, prone, 0.8);
  const proneY = prone._cliffClimb.surfaceY;
  prone.prone = true;
  window.CreatureCliffClimb.update(prone, 1 / 60, null);
  assert.equal(prone._cliffClimb?.phase, 'fall', 'prone on wall falls, record not cleared');
  assert(prone._cliffClimb.surfaceY <= proneY && prone._cliffClimb.surfaceY > 0,
    'fall starts from wall height, no foot-drop');
  drive(window, prone, 2);
  assert.equal(prone._cliffClimb, null);
  approx(prone.x, route.nodes[0].x * TILE, 'prone fall lands at foot');

  const dead = actorAt(route.nodes[0]);
  startTravel(dead, route, false);
  drive(window, dead, 0.8);
  dead.health = 0;
  window.CreatureCliffClimb.update(dead, 1 / 60, null);
  assert.equal(dead._cliffClimb?.phase, 'fall', 'death on wall falls');
  const footingBefore = footing.length;
  drive(window, dead, 2);
  assert.equal(dead._cliffClimb, null, 'corpse fall lands');
  assert.equal(footing.length, footingBefore, 'corpse fall charges no impact');
  approx(dead.x, route.nodes[0].x * TILE, 'corpse lands at foot');

  const captured = actorAt(route.nodes[0]);
  startTravel(captured, route, false);
  drive(window, captured, 0.8);
  const heldY = captured._cliffClimb.surfaceY, heldX = captured.x;
  captured.tzatzulCapturedBy = 'bird-1';
  assert.equal(window.CreatureCliffClimb.update(captured, 1 / 60, null), true);
  assert.equal(captured._cliffClimb?.capturedHold, true, 'capture holds the fall record');
  approx(captured._cliffClimb.surfaceY, heldY, 'capture preserves height, no foot-drop');
  window.CreatureCliffClimb.update(captured, 1 / 60, null);
  approx(captured.x, heldX, 'held record does not fight the carrier');
  captured.tzatzulCapturedBy = null; // Carrier release owns placement from here.
  assert.equal(window.CreatureCliffClimb.update(captured, 1 / 60, null), false);
  assert.equal(captured._cliffClimb, null, 'release clears the hold');
  approx(captured.x, heldX, 'release does not drag the actor');
}

// --- Infeasible route: no legacy hop fallback --------------------------------
{
  const window = loadWindow(); setup(window);
  const route = makeRoute(window, { id: 13, nodes: [
    { id: 0, x: 4.5, y: 0, z: 4.5, links: [1] },
    { id: 1, x: 5.5, y: 1.4, z: 4.5, links: [0, 2] },
    { id: 2, x: 6.5, y: 2.8, z: 4.5, links: [1] },
    { id: 3, x: 5.0, y: 0.7, z: 5.4, links: [0] }, // Side hold must not mask the gap.
  ], upperNode: 2 });
  assert(!route.feasibleForBudget(1.1), 'main-chain gap infeasible');
  const c = actorAt(route.nodes[0]);
  startTravel(c, route, false);
  assert.equal(window.CreatureCliffClimb.update(c, 1 / 60, null), false,
    'infeasible route does not hop node to node');
  assert(!c._cliffWall && !c._cliffClimb && !c._cliffRouteTravel, 'travel aborted');
  assert(window.CreatureCliffClimb.wallExcluded(c, route), 'route excluded, no replan loop');
  approx(c.x, route.nodes[0].x * TILE, 'actor did not move');
}

// --- Legacy authored-wall hops respect the per-hop budget --------------------
{
  const window = loadWindow({ withRoutes: false });
  const grid = [[
    { type: 'grass', elevTier: 0 },
    { type: 'grass', elevTier: 0, incline: true },
    { type: 'grass', elevTier: 1 },
  ]];
  setup(window, {
    getActiveGrid: () => grid, getActiveCols: () => 3, getActiveRows: () => 1,
    tileSurfaceYInArea: tile => (tile.elevTier || 0) * 5, // 5-high face, 2 hops: 2.5/hop.
  });
  const c = { id: 'legacy', x: TILE * 0.8, y: TILE * 0.5, health: 10,
    areaId: 'zone', state: 'chase' };
  const target = { x: TILE * 2.5, y: TILE * 0.5, health: 10 };
  assert.equal(window.CreatureCliffClimb.update(c, 1 / 60, target), false,
    'legacy hop chain over budget is refused');
  assert(!c._cliffClimb, 'no unrestricted legacy climb started');
}

console.log('cliff wall integration ok');
