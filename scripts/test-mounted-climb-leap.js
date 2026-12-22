#!/usr/bin/env node
'use strict';

// Runtime-drives the mount and ClimbSystem to prove that a former wall-leap
// approach now launches the physical, camera-directed vault.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const read = rel => fs.readFileSync(path.join(root, rel), 'utf8');

const TILE = 64;

const player = { x: 0, y: 0, angle: 0, vx: 0, vy: 0 };
const companionObjects = new Set();

let locks = []; // {token, participants:[{id,channels}]}
let nextToken = 1;
const CharacterActionLocks = {
  acquire(options) {
    const token = `lock-${nextToken++}`;
    const channels = options.channels || ['movement', 'tools', 'actions'];
    const record = { token, participants: (options.participants || []).map(id => ({ id, channels })) };
    locks.push(record);
    return { token, release: () => { locks = locks.filter(l => l.token !== token); } };
  },
  isLocked(participantId, channel) {
    return locks.some(l => l.participants.some(p => p.id === participantId && p.channels.includes(channel)));
  },
};

const objectSfxCalls = [];
const AudioSystem = {
  resetCreatureGait() {},
  playObjectSfx: (cfg) => objectSfxCalls.push(cfg),
  objectSfxConfig: () => ({ climbStep: { url: 'climbstep.mp3' } }),
  footstepAdvance() { return false; },
};

// 20x20 grid: elevTier 0 everywhere except a plateau (elevTier 1, rows 0-9)
// separated from the ground (rows 11-19) by a row of incline tiles (row 10)
// — mirrors mergeZoneTiles' auto-reserved incline wall between elevation
// tiers that ClimbSystem's getWallClimbTarget crosses.
const COLS = 20, ROWS = 20;
function makeGrid() {
  const grid = [];
  for (let r = 0; r < ROWS; r++) {
    const row = [];
    for (let c = 0; c < COLS; c++) {
      if (r < 10) row.push({ type: 'grass', elevTier: 1 });
      else if (r === 10) row.push({ type: 'grass', elevTier: 1, incline: true });
      else row.push({ type: 'grass', elevTier: 0 });
    }
    grid.push(row);
  }
  return grid;
}
const grid = makeGrid();
function tileSurfaceYInArea(tile) { return (tile.elevTier || 0) * 3; } // 3 world units per elevation tier, same shape as the real game's per-tier rise.

function makeCreatureEntity(kind, x, y, opts) {
  return {
    kind, x, y, vx: 0, vy: 0, health: 100, maxHealth: 100,
    facing: 0, scaleY: 1, groundLift: 0.5, halfHeight: 0.5,
    areaId: 'wilderness_test',
    avatarRef: { group: { position: { x: 0, y: 0, z: 0 } } },
    def: { mountSpeed: 340 },
    ...opts,
  };
}

const updateCreatureMeshCalls = [];
function updateCreatureMesh(c, dt, aimAngle) {
  // Mirrors game.js's own surfY ternary contract: onBranch/_climbLeap override
  // the raw tile lookup. We don't re-derive the full render pipeline here —
  // just record what a real updateCreatureMesh would need to read.
  const surfY = c.onBranch ? c.branchSurfaceY
    : c._climbLeap ? c._climbLeap.surfaceY
    : tileSurfaceYInArea(grid[Math.floor(c.y / TILE)]?.[Math.floor(c.x / TILE)] || { elevTier: 0 });
  const ty = surfY + (c.groundLift ?? c.halfHeight) * (c.scaleY ?? 1) + (c._banditLungeHopCurrent || 0);
  c.avatarRef.group.position.x = c.x / TILE;
  c.avatarRef.group.position.z = c.y / TILE;
  c.avatarRef.group.position.y = ty;
  updateCreatureMeshCalls.push({ x: c.x, y: c.y, scaleY: c.scaleY, hop: c._banditLungeHopCurrent || 0, surfY, ty });
}

let despawned = null;
const deps = {
  player, scene: {}, companionObjects,
  getStable: () => [{ id: 'stable_test_mount', kind: 'dabinggi-hound' }],
  CREATURE_DB: { 'dabinggi-hound': { mountSpeed: 340 } },
  input: { x: 0, y: 0 },
  btnCallMount: { classList: { toggle() {}, add() {}, remove() {} } },
  TILE, PLAYER_RADIUS: 12, FACING_LERP: 8, MOVE_SPEED: 238, ACCEL: 900, DECEL: 900,
  MOUSE_IDLE_MS: 2000, isDesktop: true,
  rnd: () => 0.5,
  clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  angleDiff: (a, b) => { let d = a - b; while (d > Math.PI) d -= Math.PI * 2; while (d < -Math.PI) d += Math.PI * 2; return d; },
  canPlayerOccupy: () => true,
  getAlchemySpeedMul: () => 1,
  getKeyboardVector: () => ({ active: false, x: 0, y: 0 }),
  makeCreatureEntity,
  despawnCreature: (m) => { despawned = m; },
  moveCreatureToward: (entity, tx, ty) => { entity.x = tx; entity.y = ty; return true; }, // instant-snap stand-in; only the resulting state machine progression is under test here
  updateCreatureMesh,
  updateCreatureAnimFrame: () => {},
  tileSurfaceYInArea: (tile) => tileSurfaceYInArea(tile),
  characterGroundShadowSurfaceOffset: () => 0.02,
  getActiveScene: () => ({}),
  getActiveGrid: () => grid,
  getActiveCols: () => COLS,
  getActiveRows: () => ROWS,
  isSolid: type => type === 'rock', // ClimbSystem's own target resolver distinguishes rock blockers from incline wall tiles.
  facingCardinal: () => ({ x: 0, y: -1, name: 'north' }), // The fixture faces the ascending cliff while the carrier follows its own heading.
  getMountRideState: () => context.window.Mounts.rideState,
  _isZoneArea: () => true,
  _isCavernBuildingArea: () => false,
  showToast: () => {},
  getCurrentArea: () => 'wilderness_test',
  getActiveMountId: () => 'stable_test_mount',
  getDevGlobalSpeedMul: () => 1,
  getFacingAngle: () => player.angle,
  setFacingAngle: (v) => { player.angle = v; },
  getMouseLookActive: () => false,
  setMouseLookActive: () => {},
  getControllerLookActive: () => false,
  getControllerLookAngle: () => 0,
  getLastMouseMoveTime: () => 0,
  getMouseLookAngle: () => 0,
  isShoulderSurfMode: () => false,
  cameraFacingAngleRad: () => 0,
};

const context = {
  console, Math, Number, Object, Array, JSON, Map, Set, Date,
  performance: { now: () => Date.now() },
  window: {},
};
context.window.window = context.window;
context.window.CharacterActionLocks = CharacterActionLocks;
context.window.AudioSystem = AudioSystem;
context.window.__farmLog = () => {};
context.window.ResourceRings = null;
vm.createContext(context);
vm.runInContext(read('docs/js/mount-system.js'), context, { filename: 'mount-system.js' });
vm.runInContext(read('docs/js/climb-system.js'), context, { filename: 'climb-system.js' });
context.window.Mounts.init(deps);
context.window.ClimbSystem.init(deps);

// ── Drive the mount all the way to 'mounted' ──────────────────────────
player.x = 5 * TILE; player.y = 15 * TILE; // solid ground, well below the incline row
context.window.Mounts.toggleMount(); // -> rushingIn
assert.equal(context.window.Mounts.rideState, 'rushingIn', 'summon starts the rush-in phase');
context.window.Mounts.updateMountRide(0.1); // moveCreatureToward snaps the mount to the player, closing the arrival check in one tick
assert.equal(context.window.Mounts.rideState, 'mountingUp', 'mount arrives and the rider begins lerping up');
context.window.Mounts.updateMountRide(1); // 1s comfortably clears MOUNT_TRANSITION_S (0.35s)
assert.equal(context.window.Mounts.rideState, 'mounted', 'mount settles into steady riding');
let m = context.window.Mounts.rideEntity;
assert(m, 'a rideEntity exists once mounted');

// Start next to the old cliff target; a level camera pointing along the foot
// of the wall must launch east, not snap north to a scripted landing.
m.x = player.x = 5 * TILE;
m.y = player.y = 11.5 * TILE;
let multiplier = 1;
context.window.StableAnimalProgression = {
  mountRidingModifiers: () => ({ vaultForwardSpeed: multiplier }),
};
context.window.PlayerJump = {
  groundSupportYAt: (_x, z, ceiling) => {
    const floor = z < 11 ? 3 : 0;
    return floor <= ceiling ? floor : null;
  },
  canOccupyAir: (_x, z, feet) => z >= 11 || feet >= 3,
};
assert.equal(typeof context.window.Mounts.startClimbLeap, 'undefined');
assert.equal(context.window.ClimbSystem.getClimbTarget(), null);
assert.equal(context.window.ClimbSystem.jumpAction(), true);
assert.equal(context.window.Mounts.rideState, 'mounted');
assert.equal(m._mountHop?.manual, true);
const base = { ...context.window.Mounts.ridingDebug.lastVault };
assert.equal(base.yawDeg, 0, 'camera bearing owns the launch');
assert.equal(base.vaultForwardMultiplier, 1);
assert.equal(context.window.CharacterActionLocks.isLocked('player', 'movement'), false);
assert.equal(context.window.ClimbSystem.jumpAction(), true);
assert.equal(context.window.Mounts.ridingDebug.manualJumps, 1, 'no repeated launch in flight');
// Each vault spends a wheat and leaves its speed on the mount, so re-summon
// between launches to compare the exact same initial momentum.
function remount() {
  const mounts = context.window.Mounts, { x, y } = m;
  m._mountHop = null;
  mounts.toggleMount();
  for (let i = 0; i < 20 && mounts.rideState !== 'none'; i++) mounts.updateMountRide(1);
  mounts.toggleMount();
  mounts.updateMountRide(0.1); mounts.updateMountRide(1);
  assert.equal(mounts.rideState, 'mounted');
  m = mounts.rideEntity;
  m.x = player.x = x; m.y = player.y = y;
  despawned = null; // The deliberate dismissal above is not a failure.
}
remount();
multiplier = 1.5;
assert.equal(context.window.ClimbSystem.jumpAction(), true);
const trained = context.window.Mounts.ridingDebug.lastVault;
assert.equal(trained.vaultForwardMultiplier, 1.5);
assert(trained.aimBonusForwardTilesS > 0 && Math.abs(trained.releaseForwardTilesS - base.releaseForwardTilesS - trained.aimBonusForwardTilesS) < 1e-9, 'the perk scales the added impulse');
assert.equal(trained.releaseUpTilesS, base.releaseUpTilesS);
assert.equal(trained.duration, base.duration);
assert.equal(trained.gravityTilesS2, base.gravityTilesS2);
assert.equal(trained.aimBonusUpTilesS, 0, 'level aim adds no vertical impulse');
function releaseAtPitch(pitch, training) {
  remount();
  multiplier = training;
  context.window.Combat = { deps: { getPlayerMeleeAimDirection: () => ({ x: Math.cos(pitch), y: Math.sin(pitch), z: 0 }) } };
  assert.equal(context.window.ClimbSystem.jumpAction(), true);
  return { ...context.window.Mounts.ridingDebug.lastVault };
}
for (const pitch of [Math.PI / 4, -Math.PI / 4, Math.PI / 2, -Math.PI / 2]) {
  const plain = releaseAtPitch(pitch, 1); // Identical starting position and running momentum.
  const perk = releaseAtPitch(pitch, 1.5);
  const deltaForward = perk.releaseForwardTilesS - plain.releaseForwardTilesS;
  const deltaUp = perk.releaseUpTilesS - plain.releaseUpTilesS;
  assert(Math.abs(deltaForward - perk.aimBonusForwardTilesS) < 1e-8, 'horizontal launch delta matches the projected camera impulse');
  assert(Math.abs(deltaUp - perk.aimBonusUpTilesS) < 1e-8, 'vertical launch delta matches the signed camera impulse');
  assert(deltaForward * Math.cos(pitch) >= -1e-8 && deltaUp * Math.sin(pitch) > 0, 'the bonus follows the camera aim');
  assert(pitch > 0 ? perk.peakArc > plain.peakArc : perk.peakArc < plain.peakArc, 'up/down pitch changes peak height in the intended direction');
  assert(pitch > 0 ? perk.duration > plain.duration : perk.duration < plain.duration, 'gravity resolves the new airtime');
  assert(perk.releaseUpTilesS > 0, 'downward aim still permits a finite grounded takeoff');
  assert.equal(perk.gravityTilesS2, plain.gravityTilesS2);
}
delete context.window.Combat;
multiplier = 1.5;
// A straight northward launch into a wall taller than the natural arc
// must shorten rather than use the obsolete scripted crossing.
remount();
deps.cameraFacingAngleRad = () => -Math.PI / 2;
assert.equal(context.window.ClimbSystem.jumpAction(), true);
const blocked = context.window.Mounts.ridingDebug.lastVault;
assert(blocked.distanceTiles < 0.5, 'solid cliff limits the physical vault');
assert.equal(blocked.endY, 0, 'no automatic leap to the upper plateau');
assert(blocked.previewBlocked || blocked.distanceTiles < 0.5, 'obstruction limits the preview, not the launch impulse');
assert.equal(m.y, 11.5 * TILE, 'planning never teleports the mount');
assert.equal(despawned, null);

// Check high-speed steep downward aim (whole-vector safety cap) and uphill
// contact (no endpoint-driven mutation of velocity). Use the real launch owner.
const near = (a, b, msg) => assert(Math.abs(a - b) < 1e-8, msg + ': ' + a + ' vs ' + b);
context.window.PlayerJump = { groundSupportYAt: (_x, _z, ceiling) => 0 <= ceiling ? 0 : null, canOccupyAir: (_x, _z, feet) => feet >= -1e-7 };
m._mountHop = null;
deps.getKeyboardVector = () => ({ active: true, x: 1, y: 0 });
deps.input.x = 1;
for (let i = 0; i < 90; i++) context.window.Mounts.updateMountedMovement(1/60);
m.x = player.x = 5*TILE; m.y = player.y = 11.5*TILE;
const steepBase = releaseAtPitch(-Math.PI/2, 1);
const steepTrained = releaseAtPitch(-Math.PI/2, 1.5);
near(steepTrained.releaseForwardTilesS - steepBase.releaseForwardTilesS, steepTrained.aimBonusForwardTilesS, 'steep downward forward delta is exact');
near(steepTrained.releaseUpTilesS - steepBase.releaseUpTilesS, steepTrained.aimBonusUpTilesS, 'steep downward vertical delta is exact');
assert(steepTrained.releaseUpTilesS > 0, 'steep downward liftoff is positive');
assert(steepTrained.peakArc >= 0.08 - 1e-8, 'minimum lift is physically represented by the actual impulse');
m._mountHop = null;
context.window.PlayerJump = {
  groundSupportYAt: (x, _z, ceiling) => { const floor = x >= 5.7 ? 0.45 : 0; return floor <= ceiling ? floor : null; },
  canOccupyAir: (x, _z, feet) => feet >= (x >= 5.7 ? 0.45 : 0) - 1e-7,
};
const uphillBase = releaseAtPitch(Math.PI/6, 1);
const uphillTrained = releaseAtPitch(Math.PI/6, 1.5);
near(uphillTrained.releaseForwardTilesS - uphillBase.releaseForwardTilesS, uphillTrained.aimBonusForwardTilesS, 'uphill target does not rewrite forward launch');
near(uphillTrained.releaseUpTilesS - uphillBase.releaseUpTilesS, uphillTrained.aimBonusUpTilesS, 'uphill target does not rewrite vertical launch');
assert(uphillTrained.endY === 0.45 || uphillTrained.previewBlocked, 'preview reports actual reachable support or collision');
for (let i = 0; i < 240 && m._mountHop; i++) {
  context.window.Mounts.updateMountedMovement(1/60);
  assert(context.window.PlayerJump.canOccupyAir(m.x/TILE,m.y/TILE,player.physicalFeetY), 'trained uphill flight never penetrates terrain');
}
assert.equal(m._mountHop, null, 'trained uphill flight terminates');


console.log('mounted physical cliff vault and training checks passed');
