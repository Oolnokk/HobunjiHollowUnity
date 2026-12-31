#!/usr/bin/env node
'use strict';

// Continuous cliff wall travel: budget ceiling above the last anchor,
// handhold-node resets without creep, grace, slide arrest, exits, boundary
// refusal, and route reset-gap feasibility. Executes the real modules.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const Travel = require('../docs/js/cliff-wall-travel.js');
const Routes = require('../docs/js/cliff-route-network.js');

const approx = (a, b, msg) => assert(Math.abs(a - b) < 1e-9, `${msg}: ${a} != ${b}`);
const types = events => events.map(e => e.type);
// Drive a session for `seconds` of fine steps, aggregating events.
function drive(session, input, seconds, nodes, dt = 1 / 60) {
  const events = [];
  for (let t = 0; t < seconds - 1e-9; t += dt) events.push(...Travel.step(session, input, Math.min(dt, seconds - t), nodes));
  return events;
}

function makeFace(over = {}) {
  return Travel.deriveFace({
    normal: { x: -1, z: 0 }, origin: { x: 4, y: 0, z: 4.5 },
    baseY: 0, topY: 5, lateralMin: -2, lateralMax: 2, ...over,
  });
}
function makeSession(faceOver = {}, opts = {}) {
  const session = Travel.createSession(makeFace(faceOver), opts);
  assert(session, 'session created');
  return session;
}
// Drive a session sitting at its ceiling into a slide.
function toSlide(session, nodes) {
  Travel.step(session, { forward: 1 }, 0.01, nodes);
  assert.equal(session.phase, 'grace', 'at ceiling enters grace');
  const events = Travel.step(session, {}, session.graceTime, nodes);
  assert.equal(session.phase, 'slide', 'grace expiry starts slide');
  assert(types(events).includes('slideStart'));
}

// --- Face derivation, defaults, entry -------------------------------------
{
  const face = makeFace();
  assert.deepEqual(face.plane.normal, { x: -1, y: 0, z: 0 });
  assert.deepEqual(face.plane.tangent, { x: 0, y: 0, z: 1 }, 'tangent follows route convention');
  const s = makeSession({}, { lateral: 0.5, wallOffset: 0.24 });
  assert.equal(s.budget, 1.1); assert.equal(s.B, 1.1);
  assert.equal(s.catchRadius, 0.45); assert.equal(s.climbSpeed, 1.1);
  assert.equal(s.graceTime, 0.35); assert.equal(s.slideCap, 2.5);
  assert.equal(s.phase, 'enter'); assert.equal(s.anchorY, 0);
  assert.equal(Travel.ceilingY(s), 1.1);
  assert.deepEqual(Travel.position(s), { x: 3.76, y: 0, z: 5 });
  const events = Travel.step(s, {}, 0.25, []);
  assert.deepEqual(events, [], 'idling at the base does not exit');
  assert.equal(s.pitchBlend, 1); assert.equal(s.phase, 'climb'); assert.equal(s.s, 0);
  assert(Travel.isActive(s));
}

// --- Ceiling, grace lateral movement, node reset ---------------------------
{
  const nodes = [{ lateral: 0.8, y: 1.0 }];
  const s = makeSession();
  let events = drive(s, { forward: 1 }, 1, nodes); // Rise exactly to budget.
  approx(s.s, 1.1, 'clamped at ceiling');
  assert.equal(s.phase, 'grace');
  assert(types(events).includes('ceiling'));
  assert.equal(s.anchorY, 0, 'node 0.8 lateral away was not caught on the way up');
  events = Travel.step(s, { lateral: 1 }, 0.5, nodes); // Traverse at the ceiling.
  assert(types(events).includes('reset'), 'lateral pass within catch radius resets');
  assert.equal(s.anchorY, 1.0, 'anchor is the node height');
  assert.equal(Travel.ceilingY(s), 2.1);
  assert.equal(s.phase, 'climb', 'reset ends grace');
  approx(s.lateral, 0.55, 'lateral movement allowed during grace');
}

// --- No creep: anchor is the node, never the climber -----------------------
{
  const nodes = [{ lateral: 0, y: 0.9 }];
  const s = makeSession();
  drive(s, { forward: 1 }, 1, nodes);
  approx(s.s, 1.1, 'climber above the node');
  assert.equal(s.anchorY, 0.9, 'anchor pinned to node, not current height');
  approx(Travel.ceilingY(s), 2.0, 'ceiling from node height');
  // Wiggle down onto the node and back up: anchor must not ratchet.
  Travel.step(s, { back: 1 }, 0.2, nodes);
  Travel.step(s, { forward: 1 }, 0.2, nodes);
  Travel.step(s, { lateral: 1 }, 0.2, nodes);
  Travel.step(s, { lateral: -1 }, 0.2, nodes);
  assert.equal(s.anchorY, 0.9, 're-passing the same node does not creep');
}
{
  // A node above the ceiling is out of reach even inside the catch radius.
  const s = makeSession();
  const events = drive(s, { forward: 1 }, 1.1, [{ lateral: 0, y: 1.4 }]);
  assert(!types(events).includes('reset'));
  assert.equal(s.anchorY, 0);
  approx(s.s, 1.1, 'still clamped at budget ceiling');
  assert.equal(s.phase, 'grace');
}
{
  // Lateral pass tolerance is exactly the catch radius.
  const near = makeSession();
  drive(near, { forward: 1 }, 1, [{ lateral: 0.4, y: 0.9 }]);
  assert.equal(near.anchorY, 0.9, 'pass at 0.4 lateral catches');
  const far = makeSession();
  drive(far, { forward: 1 }, 1, [{ lateral: 0.5, y: 0.9 }]);
  assert.equal(far.anchorY, 0, 'pass at 0.5 lateral misses');
  // World-space nodes convert through the plane.
  const world = makeSession();
  drive(world, { forward: 1 }, 1, [{ x: 4, y: 0.9, z: 4.9 }]);
  assert.equal(world.anchorY, 0.9, 'world node projected to wall-local');
}

// --- Grace expiry, slide steering/cap, arrest, bottom exit -----------------
{
  const nodes = [{ lateral: 0.3, y: 0.6 }];
  const s = makeSession({}, { startS: 1.1 });
  toSlide(s, nodes);
  let caught = null;
  for (let i = 0; i < 240 && !caught; i++) {
    const events = Travel.step(s, { lateral: 1 }, 1 / 60, nodes);
    caught = events.find(e => e.type === 'catch') || null;
  }
  assert(caught, 'swept downward node arrests the slide');
  assert.equal(s.anchorY, 0.6, 'catch resets anchor to the node');
  approx(s.s, 0.6, 'arrested at node height');
  assert.equal(s.slideVel, 0); assert.equal(s.phase, 'climb');
}
{
  const s = makeSession({}, { startS: 1.1 });
  toSlide(s, []);
  const before = s.lateral;
  Travel.step(s, { lateral: 1 }, 0.1, []);
  approx(s.lateral - before, 1.1 * 0.35 * 0.1, 'slide steering is reduced');
}
{
  const s = makeSession({ topY: 30 }, { startS: 10, anchorY: 8.9 });
  toSlide(s, []);
  for (let i = 0; i < 120; i++) Travel.step(s, {}, 1 / 60, []);
  assert.equal(s.slideVel, 2.5, 'slide velocity capped');
  assert.equal(s.phase, 'slide');
}
{
  const s = makeSession({}, { startS: 1.1 });
  toSlide(s, []);
  let exited = false;
  for (let i = 0; i < 600 && !exited; i++)
    exited = types(Travel.step(s, {}, 1 / 60, [])).includes('exitBase');
  assert(exited, 'slide reaches the base exit');
  assert.equal(s.s, 0); assert.equal(s.phase, 'exitBase');
  assert(!Travel.isActive(s));
}

// --- Lateral clamp ----------------------------------------------------------
{
  const s = makeSession({ lateralMax: 0.5 });
  let events = drive(s, { lateral: 1 }, 1, []);
  assert.equal(s.lateral, 0.5, 'clamped to face extent');
  assert.deepEqual(events.filter(e => e.type === 'lateralClamp').map(e => e.side), [1]);
  events = drive(s, { lateral: 1 }, 1, []);
  assert(!types(events).includes('lateralClamp'), 'clamp event does not spam at the edge');
  drive(s, { lateral: -1 }, 3, []);
  assert.equal(s.lateral, -2, 'clamped to the other extent');
}

// --- Top and base exits -----------------------------------------------------
{
  const s = makeSession({ topY: 1.0 }); // Whole face within one budget.
  const events = drive(s, { forward: 1 }, 1, []);
  assert(types(events).includes('exitTop'));
  assert.equal(s.s, 1.0); assert.equal(s.phase, 'exitTop');
}
{
  const nodes = [{ lateral: 0, y: 0.9 }, { lateral: 0, y: 1.8 }];
  const s = makeSession({ topY: 2.6 });
  let exited = false;
  for (let i = 0; i < 600 && !exited; i++)
    exited = types(Travel.step(s, { forward: 1 }, 1 / 60, nodes)).includes('exitTop');
  assert(exited, 'chained resets reach the top exit');
  assert.equal(s.s, 2.6);
}
{
  // Top beyond budget with no nodes: ceiling, grace, slide -- never exitTop.
  const s = makeSession({ topY: 3 });
  let sawTop = false, sawSlide = false;
  for (let i = 0; i < 600; i++) {
    const events = Travel.step(s, { forward: 1 }, 1 / 60, []);
    sawTop ||= types(events).includes('exitTop');
    sawSlide ||= types(events).includes('slideStart');
    if (s.phase === 'exitBase') break;
  }
  assert(!sawTop, 'unreachable top does not exit');
  assert(sawSlide, 'exhausted budget slides');
}
{
  const s = makeSession({}, { startS: 0.5 });
  const events = drive(s, { back: true }, 1, []);
  assert(types(events).includes('exitBase'), 'moving back down exits at base');
  assert.equal(s.s, 0);
  const top = makeSession({}, { fromTop: true });
  assert.equal(top.s, 5); assert.equal(top.anchorY, 5);
  assert.deepEqual(Travel.step(top, {}, 0.1, []), [], 'entering from top does not instantly exit');
}

// --- Boundary and invalid faces refuse --------------------------------------
{
  assert.equal(Travel.createSession(makeFace({ boundary: true })), null, 'boundary face refused');
  assert.equal(Travel.createSession({
    normal: { x: -1, z: 0 }, baseY: 0, topY: 5, mapBoundary: true,
  }), null, 'map-boundary face refused');
  assert.equal(Travel.deriveFace({ normal: { x: 0, z: 0 }, baseY: 0, topY: 5 }), null, 'degenerate normal');
  assert.equal(Travel.deriveFace({ normal: { x: -1, z: 0 }, baseY: 5, topY: 5 }), null, 'empty height');
  assert.equal(Travel.createSession(null), null);
}

// --- Route reset points and budget feasibility ------------------------------
function syntheticRoute(heights) {
  const nodes = heights.map((y, i) => ({ id: i, x: 4 + i * 0.4, y, z: 4.5, links: [] }));
  return {
    normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 },
    upperNode: nodes.length - 1, nodes,
  };
}
{
  const route = syntheticRoute([0, 0.5, 1.0, 1.5]);
  route.nodes.push({ id: 4, x: 5.15, y: 1.58, z: 4.5, transfer: true, links: [] });
  route.nodes.push({ id: 5, x: 4.4, y: 0.75, z: 5.1, links: [] }); // Side branch hold.
  const points = Routes.resetPointsForRoute(route);
  assert.deepEqual(points.map(p => p.y), [0, 0.5, 0.75, 1.0, 1.5], 'sorted, transfer excluded');
  assert.deepEqual(points.map(p => p.kind), ['ground', 'node', 'side', 'node', 'top']);
  approx(points[2].lateral, 0.6, 'reset point lateral is wall-local');
  assert.equal(Routes.maxResetGap(route), 0.5);
  assert.equal(Routes.maxResetGap(points), 0.5, 'gap helper accepts points too');
  assert(Routes.feasibleForBudget(route, 1.1));
  assert(Routes.feasibleForBudget(route), 'default budget is 1.1');
  assert(!Routes.feasibleForBudget(route, 0.49), 'gap above budget is infeasible');

  const face = Travel.fromRoute(route);
  assert.equal(face.baseY, 0); assert.equal(face.topY, 1.5);
  assert.equal(face.lateralMin, 0); assert.equal(face.lateralMax, 0, 'extent from main chain only, side hold does not widen it');
  const s = Travel.createSession(route); // Route accepted directly.
  assert(s);
  let exited = false;
  for (let i = 0; i < 600 && !exited; i++)
    exited = types(Travel.step(s, { forward: 1 }, 1 / 60)).includes('exitTop');
  assert(exited, 'session climbs a feasible route to the top on its reset points');
  assert.equal(Travel.createSession({ ...route, boundary: true }), null, 'boundary route refused');
}
{
  const route = syntheticRoute([0, 1.4, 2.8]);
  assert.equal(Routes.maxResetGap(route), 1.4);
  assert(!Routes.feasibleForBudget(route, 1.1), '1.4 gap exceeds the 1.1 budget');
}

// --- Real generated route carries reset data --------------------------------
{
  const grid = Array.from({ length: 9 }, (_, r) =>
    Array.from({ length: 9 }, (_, c) => ({
      type: 'grass', elevTier: c > 4 ? 1 : 0, incline: c === 4,
    })));
  const network = Routes.build(grid, {});
  assert.equal(network.routes.length, 1);
  const route = network.routes[0];
  assert(Array.isArray(route.resetPoints) && route.resetPoints.length >= 3);
  const ys = route.resetPoints.map(p => p.y);
  assert.deepEqual(ys, [...ys].sort((a, b) => a - b), 'per-route reset points sorted');
  assert(route.resetPoints.every(p => !p.transfer));
  assert.equal(route.resetPoints[0].kind, 'ground');
  assert(route.resetPoints.some(p => p.kind === 'top'));
  assert(route.maxResetGap <= 1.1, `generated route gap ${route.maxResetGap} within budget`);
  assert(route.feasibleForBudget(1.1), 'per-route feasibility helper');
  assert(Routes.feasibleForBudget(route, 1.1), 'exported feasibility helper');
  const face = Travel.fromRoute(route);
  assert.deepEqual(face.plane.normal, { x: -1, y: 0, z: 0 });
  assert.deepEqual(face.plane.tangent, { x: 0, y: 0, z: 1 });
  assert.equal(face.topY, route.nodes[route.upperNode].y);
  assert(Travel.createSession(face), 'session on generated route face');
}

// --- Grace is cumulative per anchor (no dip-refresh exploit) ----------------
{
  const s = makeSession({}, { startS: 1.1 });
  Travel.step(s, { forward: 1 }, 0.01, []);
  assert.equal(s.phase, 'grace');
  drive(s, {}, 0.3, []); // Spend most of the 0.35s grace.
  assert.equal(s.phase, 'grace');
  drive(s, { back: 1 }, 0.2, []); // Dip below the ceiling.
  assert.equal(s.phase, 'climb', 'dipping ends the grace phase');
  drive(s, { forward: 1 }, 0.2, []); // Return to the ceiling.
  assert.equal(s.phase, 'grace');
  drive(s, {}, 0.1, []); // Only ~0.05s of grace remained for this anchor.
  assert.equal(s.phase, 'slide', 'dip did not refresh grace');
}
{
  // A reset to a new anchor earns fresh grace.
  const nodes = [{ lateral: 0.5, y: 1.0 }];
  const s = makeSession();
  drive(s, { forward: 1 }, 1, nodes);
  drive(s, {}, 0.2, nodes);
  drive(s, { lateral: 1 }, 0.5, nodes); // Catch the node, anchor rises.
  assert.equal(s.anchorY, 1.0);
  drive(s, { forward: 1 }, 0.95, nodes); // New ceiling at 2.1.
  assert.equal(s.phase, 'grace');
  drive(s, {}, 0.2, nodes);
  assert.equal(s.phase, 'grace', 'fresh anchor had a full grace budget');
}

// --- Coarse dt is clamped and substepped ------------------------------------
{
  const coarse = makeSession();
  const fine = makeSession();
  const coarseEvents = Travel.step(coarse, { forward: 1 }, 0.6, [{ lateral: 0, y: 0.5 }]);
  const fineEvents = drive(fine, { forward: 1 }, 0.6, [{ lateral: 0, y: 0.5 }]);
  approx(coarse.s, fine.s, 'coarse dt matches fine steps');
  assert.equal(coarse.anchorY, fine.anchorY, 'coarse dt catches the same reset');
  assert.deepEqual(types(coarseEvents), types(fineEvents), 'coarse dt emits the same events');
  const clamped = makeSession({ topY: 1.0 });
  Travel.step(clamped, { forward: 1 }, 5, []); // Lag spike: excess is lost.
  approx(clamped.s, 1.1 * Travel.DEFAULTS.maxDt, 'dt clamped to maxDt');
  assert.notEqual(clamped.phase, 'exitTop', 'clamped step cannot tunnel to the top');
  const sliding = makeSession({}, { startS: 1.1 });
  toSlide(sliding, [{ lateral: 0, y: 0.6 }]);
  const events = Travel.step(sliding, {}, 0.6, [{ lateral: 0, y: 0.6 }]);
  assert(types(events).includes('catch'), 'coarse slide step still sweeps the catch node');
}

// --- Route face profile: continuous entry, top-out and descent --------------
function profileRoute() {
  const nodes = [
    { id: 0, x: 4.5, y: 0, z: 4.5, links: [1] },
    { id: 1, x: 5.16, y: 0.5, z: 4.5, links: [0, 2] },
    { id: 2, x: 5.76, y: 1.0, z: 4.5, links: [1, 3] },
    { id: 3, x: 6.36, y: 1.5, z: 4.5, links: [2, 4] },
    { id: 4, x: 6.96, y: 2.0, z: 4.5, links: [3, 5] },
    { id: 5, x: 7.5, y: 2.5, z: 4.5, links: [4] },
  ];
  const route = { id: 3, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 },
    upperNode: 5, faceProjected: true, nodes };
  route.resetPoints = Routes.resetPointsForRoute(route);
  route.maxResetGap = Routes.maxResetGap(route.resetPoints);
  route.feasibleForBudget = budget => Routes.feasibleForBudget(route, budget);
  return route;
}
{
  const route = profileRoute();
  const s = Travel.createSession(route, { wallOffset: 0.24, lateralPad: 0.6,
    entryX: 4.2, entryZ: 4.8, lateral: 0.3 });
  assert(s);
  let pos = Travel.position(s, {});
  approx(pos.x, 4.2, 'entry position is exact before the enter blend');
  approx(pos.z, 4.8, 'entry lateral position is exact');
  let prev = { ...pos }, maxJump = 0;
  for (let i = 0; i < 600 && s.phase !== 'exitTop'; i++) {
    Travel.step(s, { forward: 1 }, 1 / 60);
    pos = Travel.position(s, {});
    maxJump = Math.max(maxJump, Math.hypot(pos.x - prev.x, pos.z - prev.z));
    prev = { ...pos };
  }
  assert.equal(s.phase, 'exitTop');
  assert(maxJump < 0.08, `top-out is continuous, max step ${maxJump}`);
  approx(pos.x, 7.5, 'exit lands on the plateau line, no wall-tile teleport');
  approx(pos.z, 4.8, 'exit keeps the climber lateral line');
  approx(pos.y, 2.5, 'exit height is the plateau');
  // Mid-face the body sits wallOffset off the raw face profile.
  const mid = Travel.createSession(route, { wallOffset: 0.24, startS: 1.25 });
  const bare = Travel.createSession(route, { wallOffset: 0, startS: 1.25 });
  approx(Travel.position(bare, {}).x - Travel.position(mid, {}).x, 0.24,
    'wallOffset applied along the normal mid-face');
  const atBase = Travel.createSession(route, { wallOffset: 0.24 });
  approx(Travel.position(atBase, {}).x, 4.5, 'offset fades out at the foot');
  // Descending is the same continuous profile in reverse.
  const down = Travel.createSession(route, { wallOffset: 0.24, fromTop: true });
  pos = Travel.position(down, {}); prev = { ...pos }; maxJump = 0;
  for (let i = 0; i < 600 && down.phase !== 'exitBase'; i++) {
    Travel.step(down, { back: 1 }, 1 / 60);
    pos = Travel.position(down, {});
    maxJump = Math.max(maxJump, Math.hypot(pos.x - prev.x, pos.z - prev.z));
    prev = { ...pos };
  }
  assert.equal(down.phase, 'exitBase');
  assert(maxJump < 0.08, `descent is continuous, max step ${maxJump}`);
  approx(pos.x, 4.5, 'descent lands on the foot line');
}

// --- Entry geometry helpers ---------------------------------------------------
{
  const route = profileRoute();
  const near = Travel.entryGeometry(route, 4.4, 4.7, { radius: 0.75, budget: 1.1 });
  assert(near.eligible && near.entry === 0 && !near.fromTop, 'foot entry eligible');
  approx(near.lateral, 0.2, 'entry lateral is wall-local');
  const top = Travel.entryGeometry(route, 7.4, 4.5, { radius: 0.75, budget: 1.1 });
  assert(top.eligible && top.fromTop && top.entry === route.upperNode, 'plateau entry eligible');
  const far = Travel.entryGeometry(route, 0, 0, { radius: 0.75 });
  assert(!far.eligible && far.reason === 'too-far');
  const best = Travel.nearestEntry([route], 4.4, 4.7, { radius: 0.75 });
  assert(best && best.route === route && best.eligible, 'nearestEntry finds the route');
  assert.equal(Travel.nearestEntry([route], 0, 0, { radius: 0.75 }), null);
  const s = Travel.createSession(route, { lateral: near.lateral, entryX: near.entryX, entryZ: near.entryZ });
  assert(Travel.isOnWall(s), 'session is on the wall');
  assert(Travel.isOnWall({ _cliffWall: { session: s } }), 'actor with session is on the wall');
  assert(!Travel.isOnWall({ _cliffClimb: { wall: true, phase: 'fall' } }), 'falling is not on the wall');
  assert(!Travel.isOnWall(null) && !Travel.isOnWall({}));
}

// --- Feasibility is not masked by side/balcony holds --------------------------
{
  const route = { id: 9, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 }, upperNode: 2,
    nodes: [
      { id: 0, x: 4.5, y: 0, z: 4.5, links: [] },
      { id: 1, x: 5.5, y: 1.4, z: 4.5, links: [] },
      { id: 2, x: 6.5, y: 2.8, z: 4.5, links: [] },
      { id: 3, x: 5.0, y: 0.7, z: 5.4, links: [] }, // Side hold filling the first gap.
      { id: 4, x: 6.0, y: 2.1, z: 3.4, balconyId: 'b1', links: [] }, // Balcony filling the second.
    ] };
  const points = Routes.resetPointsForRoute(route);
  assert.deepEqual(points.map(p => p.kind), ['ground', 'side', 'node', 'balcony', 'top']);
  approx(Routes.maxResetGap(route), 1.4, 'main-chain gap is not masked');
  approx(Routes.maxResetGap(points), 1.4, 'points array keeps main-chain semantics');
  assert(!Routes.feasibleForBudget(route, 1.1), 'masked route is infeasible');
  const face = Travel.fromRoute(route, { lateralPad: 0.6 });
  assert(face.lateralMin >= -0.6 && face.lateralMax <= 0.6,
    'side/balcony laterals do not widen the face extent around a corner');
  const geometry = Travel.entryGeometry(route, 4.5, 4.5,
    { radius: 0.75, budget: 1.1 });
  assert(!geometry.eligible || geometry.reason === 'ok', 'geometry computed');
  route.maxResetGap = Routes.maxResetGap(route);
  route.feasibleForBudget = budget => Routes.feasibleForBudget(route, budget);
  assert.equal(Travel.entryGeometry(route, 4.5, 4.5, { radius: 0.75, budget: 1.1 }).reason,
    'infeasible', 'entry geometry refuses a masked-infeasible route');
}

// --- Loader wiring ------------------------------------------------------------
{
  const html = fs.readFileSync('docs/index.html', 'utf8');
  assert(/cliff-wall-travel\.js\?v=[A-Za-z0-9_-]+/.test(html), 'wall travel module is loaded');
}

console.log('test-cliff-wall-travel: ok');
