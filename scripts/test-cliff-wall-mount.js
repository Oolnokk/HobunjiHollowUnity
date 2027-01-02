#!/usr/bin/env node
'use strict';
// Behavioral mount cliff-wall travel: drive-into-face entry (input and
// cruise), no XZ snap, real height authority for body/rider/camera focus,
// camera-relative wall input, mid-wall gates, lifecycle cleanup, throttled
// spatial entry probe, and companion-recovery session discard. Runs the
// real mount-system.js + cliff-wall-travel.js in a VM.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const T = 64;

// Face east of the base node: normal points west (outward), into-face is +x.
function makeRoute(id = 1, ox = 0, oz = 0) {
  return {
    id, normal: { x: -1, z: 0 }, tangent: { x: 0, z: 1 }, upperNode: 4,
    nodes: [0, 0.48, 0.96, 1.44, 1.92].map((y, i) => ({
      id: i, x: 4.5 + ox + (i === 4 ? 1 : 0), y, z: 4.5 + oz, links: [],
    })),
  };
}

function setup(opts = {}) {
  const route = makeRoute();
  const routes = opts.routes || [route];
  let feasibleCalls = 0;
  const win = {
    CliffWallTravel: require('../docs/js/cliff-wall-travel.js'),
    CliffRouteNetwork: {
      forArea: () => ({ routes }),
      feasibleForBudget: () => { feasibleCalls++; return true; },
    },
    AudioSystem: { footstepAdvance: () => false, resetCreatureGait() {} },
    GroundObstacleAvoidance: { reset() {}, steer: () => null },
    WorldActionInputClaims: { setClaims() {}, clearClaims() {} },
    Combat: { input: { abortAllPresses() {} } },
    __farmLog() {},
  };
  const ctx = vm.createContext({ window: win, performance, console });
  const source = read('docs/js/mount-system.js').replace('  window.Mounts = {',
    '  window.__attach = (d, state, entity, o = {}) => { deps = d; mountRideState = state; mountRideEntity = entity;'
    + ' mountAngle = o.angle ?? 0; mountCruiseHeading = mountAngle; mountCruiseEnabled = !!o.cruise;'
    + ' mountCurrentSpeedPxS = o.speed ?? 0; wheatRemaining = o.wheat ?? WHEAT_MAX; wallProbe.net = null; wallProbe.index = null; wallProbe.cooldownS = 0; };\n  window.Mounts = {');
  vm.runInContext(source, ctx);

  const groupPos = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
  const player = { x: 4.0 * T, y: 4.8 * T, vx: 0, vy: 0, health: 50, angle: 0, physicalFeetY: 0 };
  const mount = {
    x: 4.0 * T, y: 4.8 * T, vx: 0, vy: 0, health: 50, facing: 0, areaId: 'wild',
    groundLift: 0.5, halfHeight: 0.5, scaleY: 1, def: {},
    avatarRef: { group: { position: groupPos } },
    groundShadow: { position: { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } } },
  };
  const input = { x: 0, y: 0 };
  const state = {
    area: 'wild', tileY: 0, shoulder: false, cameraBearing: 0, facing: 0,
    despawned: [], toasts: [], animFrames: 0,
  };
  const grid = Array.from({ length: 16 }, () => Array.from({ length: 16 }, () => ({})));
  const deps = {
    player, input, TILE: T, PLAYER_RADIUS: 11, FACING_LERP: 8, MOVE_SPEED: 238,
    ACCEL: 900, DECEL: 900, MOUSE_IDLE_MS: 2000, isDesktop: true,
    scene: { remove() {}, add() {} },
    companionObjects: new Set([mount]),
    clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
    angleDiff: (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b)),
    rnd: () => 0.5,
    canPlayerOccupy: () => true,
    getKeyboardVector: () => ({ active: false, x: 0, y: 0 }),
    getCurrentArea: () => state.area,
    _isZoneArea: area => String(area).startsWith('wild'),
    getActiveGrid: () => grid, getActiveCols: () => 16, getActiveRows: () => 16,
    getActiveScene: () => ({ add() {}, remove() {} }),
    tileSurfaceYInArea: () => state.tileY,
    characterGroundShadowSurfaceOffset: () => 0.01,
    // Native mesh stand-in: tile-height body, no wall knowledge. The mount
    // module must still pin the carrier to the session surface.
    updateCreatureMesh: m => { groupPos.set(m.x / T, state.tileY + 0.5, m.y / T); },
    updateCreatureAnimFrame: () => { state.animFrames++; },
    moveCreatureToward: (m, x, y) => { m.x = x; m.y = y; return true; },
    despawnCreature: m => state.despawned.push(m),
    showToast: msg => state.toasts.push(msg),
    isShoulderSurfMode: () => state.shoulder,
    cameraFacingAngleRad: () => state.cameraBearing,
    getFacingAngle: () => state.facing,
    setFacingAngle: v => { state.facing = v; },
    getMouseLookActive: () => false, setMouseLookActive() {},
    getControllerLookActive: () => false, getControllerLookAngle: () => 0,
    getLastMouseMoveTime: () => 0, getMouseLookAngle: () => 0,
    btnCallMount: { classList: { toggle() {}, remove() {} } },
  };
  win.__attach(deps, 'mounted', mount, opts.attach);
  return { api: win.Mounts, win, player, mount, input, state, groupPos, route,
    feasibleCalls: () => feasibleCalls,
    step(dt = 0.05) { win.Mounts.updateMountedMovement(dt); } };
}
function enterWall(w) {
  w.input.x = 1; w.input.y = 0; // World-axis reins east, into the face.
  w.step();
  assert(w.mount._cliffWall, 'entered wall session');
  w.input.x = 0;
}

// --- Entry capture rules -------------------------------------------------
{
  const w = setup();
  w.step(); // Proximity with no intent, no cruise.
  assert(!w.mount._cliffWall, 'proximity alone does not capture');
  w.input.x = -1; w.step(); // Intent away from the face.
  assert(!w.mount._cliffWall, 'input away from face does not capture');
}
{
  const w = setup({ attach: { angle: Math.PI } }); // Heading west, away.
  w.input.x = 1; w.step();
  assert(!w.mount._cliffWall, 'heading away from face does not capture');
}
{
  const w = setup();
  w.mount.x = 5.0 * T; w.player.x = 5.0 * T; // Behind the face plane at base height.
  w.input.x = 1; w.step();
  assert(!w.mount._cliffWall, 'wrong side of face does not capture');
}
{
  const w = setup();
  w.state.tileY = 1.92; // Plateau elevation beside the base entry.
  w.input.x = 1; w.step();
  assert(!w.mount._cliffWall, 'wrong entry elevation does not capture');
}
{
  const w = setup({ attach: { cruise: true, speed: 240 } });
  w.step(); // Released reins, latched cruise carries it into the face.
  assert(w.mount._cliffWall, 'cruise into face enters');
  assert(w.mount._cliffWallSurfaceY >= 0, 'cruise entry starts climbing');
}

// --- No snap, height authority, climb to exit ----------------------------
{
  const w = setup();
  const startX = w.mount.x, startY = w.mount.y;
  enterWall(w);
  assert(Math.abs(w.mount.x - startX) < 0.1 * T, 'entry eases toward plane, no XZ snap (was 0.26T)');
  assert(Math.abs(w.mount.y - startY) < 0.05 * T, 'entry starts at current lateral');
  assert(Math.abs(w.api.wallSession.lateral - 0.3) < 0.01, 'session lateral is current lateral');
  assert.equal(w.mount._cliffClimb.surfaceY, w.mount._cliffWallSurfaceY, '_cliffClimb height authority set');
  assert.equal(w.player.physicalFeetY, w.mount._cliffWallSurfaceY, 'rider feet Y follows wall');
  assert.equal(w.api.cameraFocusY, w.mount._cliffWallSurfaceY, 'camera focus Y exposed');

  w.input.x = 1;
  let prevY = w.mount._cliffWallSurfaceY;
  for (let i = 0; i < 12; i++) {
    w.step(0.1);
    w.api.updateMountRide(0.016); // Mesh sync: carrier pinned flush, not tile height.
    assert(Math.abs(w.groupPos.y - (w.mount._cliffWallSurfaceY + 0.5)) < 1e-9,
      'carrier mesh rises flush with session surface');
    assert.equal(w.player.physicalFeetY, w.mount._cliffWallSurfaceY, 'rider rises with carrier');
    assert(w.mount._cliffWallSurfaceY > prevY, 'climbing gains height');
    prevY = w.mount._cliffWallSurfaceY;
  }
  // Rider pin follows the risen carrier.
  const riderPos = { x: 0, y: 0, z: 0, set(x, y, z) { this.x = x; this.y = y; this.z = z; } };
  assert(w.api.pinMountedRiderMesh({ position: riderPos }, 1.0));
  assert(riderPos.y > 1, 'rider mesh pinned at wall height, not ground');
  assert.equal(w.player.physicalFeetY, w.mount._cliffWallSurfaceY);

  for (let i = 0; i < 60 && w.mount._cliffWall; i++) w.step(0.1);
  assert(!w.mount._cliffWall, 'exits at top');
  assert(!w.mount._cliffClimb, 'climb record cleared at exit');
  assert.equal(w.mount._cliffWallSurfaceY, null);
  assert.equal(w.player.physicalFeetY, 1.92, 'feet Y settles at top node');
  assert(Math.abs(w.mount.x - 5.5 * T) < 0.05 * T, 'exit lands on top line');
  assert(Math.abs(w.mount.y - 4.8 * T) < 0.05 * T, 'exit keeps current lateral, no node snap');
  assert.equal(w.api.wallSession, null);
}

// Personal cargo reduces voluntary climbing speed but leaves the wall's real timing intact.
{
  const measure = ratio => {
    const w = setup();
    w.win.Shattercasks = { tradeCargoSpeedMultiplier: () => ratio };
    enterWall(w); w.input.x = 1;
    const start = w.api.wallSession.s;
    w.step(0.1);
    return w.api.wallSession.s - start;
  };
  const full = measure(1);
  assert(full > 0);
  assert(Math.abs(measure(0.5) - full*0.5) < 1e-8);
  assert(Math.abs(measure(0.25) - full*0.25) < 1e-8);
}

// --- Descend from the top --------------------------------------------------
{
  const w = setup({ attach: { angle: Math.PI } });
  w.mount.x = 5.8 * T; w.mount.y = 4.5 * T;
  w.player.x = w.mount.x; w.player.y = w.mount.y;
  w.state.tileY = 1.92; w.player.physicalFeetY = 1.92;
  w.input.x = -1; // West, over the lip.
  w.step();
  assert(w.mount._cliffWall, 'top entry enters');
  assert(Math.abs(w.mount._cliffWallSurfaceY - 1.92) < 0.1, 'starts at top height');
  const y0 = w.mount._cliffWallSurfaceY;
  for (let i = 0; i < 8; i++) w.step(0.1);
  assert(w.mount._cliffWallSurfaceY < y0 - 0.3, 'pushing outward descends');
}

// --- Camera-relative wall input (shoulder reins) ---------------------------
{
  const w = setup();
  w.state.shoulder = true; w.state.cameraBearing = 0; // Camera faces east, into face.
  w.input.y = -1; // W = camera forward.
  w.step();
  assert(w.mount._cliffWall, 'shoulder W drives into face');
  for (let i = 0; i < 8; i++) w.step(0.1); // Gain height before traverse/descend checks.
  const s0 = w.api.wallSession.s, lat0 = w.api.wallSession.lateral;
  w.input.y = 0; w.input.x = 1; // D = camera right = south = +tangent.
  for (let i = 0; i < 6; i++) w.step(0.1);
  assert(w.api.wallSession.lateral > lat0 + 0.2, 'shoulder D traverses camera-right');
  w.input.x = 0; w.input.y = 1; // S = away from face: descend.
  const s1 = w.api.wallSession.s;
  for (let i = 0; i < 6; i++) w.step(0.1);
  assert(w.api.wallSession.s < s1, 'shoulder S descends');
  assert(s0 >= 0);
}
{
  const w = setup();
  enterWall(w);
  w.state.shoulder = true; w.state.cameraBearing = -Math.PI / 2; // Camera faces north.
  w.input.y = -1; w.input.x = 0; // W = north = -tangent traverse, no climb.
  const lat0 = w.api.wallSession.lateral, s0 = w.api.wallSession.s;
  for (let i = 0; i < 6; i++) w.step(0.1);
  assert(w.api.wallSession.lateral < lat0 - 0.2, 'camera-relative traverse follows bearing');
  assert(Math.abs(w.api.wallSession.s - s0) < 0.05, 'no climb from sideways camera input');
}

// --- Mid-wall gates ----------------------------------------------------------
{
  const w = setup();
  enterWall(w);
  const wheat = w.api.ridingDebug.wheatRemaining;
  assert.equal(w.api.accelerateMount(), false, 'dodge surge blocked mid-wall');
  assert.equal(w.api.jumpMount(), false, 'jump vault blocked mid-wall');
  assert.equal(w.api.ridingDebug.wheatRemaining, wheat, 'no wheat spent mid-wall');
  assert.equal(w.mount._mountHop, undefined, 'no hop created mid-wall');
  w.api.toggleMount();
  assert.equal(w.api.rideState, 'mounted', 'dismount blocked mid-wall');
  assert(w.mount._cliffWall, 'wall session intact after blocked gates');
  assert(w.state.toasts.length > 0, 'blocked dismount explained');
}

// An interrupted climb still advances the independent ground boost and charge clocks.
{
  const w = setup();
  assert(w.api.accelerateMount());
  enterWall(w);
  const beforeFall = w.api.ridingDebug.boostSeconds;
  w.mount._cliffWall = null; // Same state split as CreatureCliffClimb.knockOff.
  w.mount._cliffClimb = { mountWall: true, surfaceY: 1, surfaceEndY: 0 };
  w.win.CreatureCliffClimb = { update() {} }; // Hold the falling owner active to isolate the resource clocks.
  for(let i=0;i<35;i++) w.step(.1);
  assert(Math.abs(w.api.ridingDebug.boostSeconds-(beforeFall-3.5))<1e-6, 'wall fall advances boost decay');
  assert.equal(w.api.ridingDebug.wheatRemaining, 6, 'wall fall advances charge recovery');
  assert.equal(w.api.cameraFollowManualSteering, false, 'wall fall never supplies a manual camera turn');
}

// --- Lifecycle cleanup -------------------------------------------------------
{
  const w = setup();
  enterWall(w);
  w.input.x = 1; for (let i = 0; i < 6; i++) w.step(0.1);
  assert(w.player.physicalFeetY > 0.2, 'mid-wall height before grab');
  w.player.tzatzulCapturedBy = {}; // Grab: rush-out clears wall + stale feet Y.
  w.api.updateMountRide(0.016);
  assert(!w.mount._cliffWall, 'grab clears wall');
  assert(!w.mount._cliffClimb, 'grab clears climb record');
  assert.equal(w.player.physicalFeetY, null, 'grab clears stale feet Y');
  assert.equal(w.api.rideState, 'rushingOut', 'grab rushes mount out');
  assert.equal(w.mount._mountVaultPitch, 0, 'grab clears flush pitch');
}
{
  const w = setup();
  enterWall(w);
  w.mount.prone = true;
  w.step();
  assert(!w.mount._cliffWall, 'prone clears wall');
  assert(!w.mount._cliffClimb);
  assert.equal(w.player.physicalFeetY, 0, 'prone settles feet Y at wall base');
  assert.equal(w.api.rideState, 'none', 'prone releases pair');
  assert.equal(w.state.despawned.length, 1, 'prone despawns carrier');
}
{
  const w = setup();
  enterWall(w);
  w.input.x = 1; for (let i = 0; i < 6; i++) w.step(0.1);
  w.state.area = 'wild2'; w.state.tileY = 0.7; // Area change mid-wall.
  w.api.updateMountRide(0.016);
  assert(!w.mount._cliffWall, 'area change clears wall');
  assert(!w.mount._cliffClimb);
  assert.equal(w.player.physicalFeetY, 0.7, 'area change settles feet Y at new surface');
  assert.equal(w.mount.areaId, 'wild2');
}
{
  const w = setup();
  enterWall(w);
  w.state.area = 'house'; // Indoor boundary despawn.
  w.step();
  assert(!w.mount._cliffWall, 'despawn clears wall');
  assert.equal(w.player.physicalFeetY, null, 'despawn clears stale feet Y');
  assert.equal(w.api.rideState, 'none');
}
{
  const w = setup();
  enterWall(w);
  // Companion recovery: external teleport + _cliffClimb cleared elsewhere.
  w.mount.x = 12 * T; w.mount.y = 12 * T; w.mount._cliffClimb = null;
  w.input.x = 0;
  w.step();
  assert(!w.mount._cliffWall, 'recovery relocation discards wall session');
  assert.equal(w.mount.x, 12 * T, 'mount not snapped back to face');
}

// --- Entry probe: spatial + throttled ---------------------------------------
{
  const routes = [makeRoute(1)];
  for (let i = 0; i < 200; i++) routes.push(makeRoute(100 + i, 40 + i * 3, 40));
  const w = setup({ routes });
  w.mount.x = 20 * T; w.mount.y = 20 * T; w.player.x = w.mount.x; w.player.y = w.mount.y;
  w.input.x = 1;
  for (let i = 0; i < 10; i++) w.step(0.016); // Barely moving: one probe, nearby entries only.
  assert.equal(w.feasibleCalls(), 0, 'far routes never feasibility-checked per frame');
  assert(!w.mount._cliffWall);
  // Near the real face, repeated failed probes are throttled too.
  const w2 = setup({ routes, attach: { angle: Math.PI } }); // Heading away: probe runs, rejects.
  w2.input.x = 1;
  for (let i = 0; i < 10; i++) w2.step(0.016);
  assert(w2.feasibleCalls() <= 2, 'entry probe throttled while stationary, got ' + w2.feasibleCalls());
}

console.log('cliff wall mount ok');
