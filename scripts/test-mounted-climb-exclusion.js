#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const climbSource = fs.readFileSync('docs/js/climb-system.js', 'utf8'); // Exercised below with mounted and on-foot dependency states.
const mountSource = fs.readFileSync('docs/js/mount-system.js', 'utf8'); // Guards the reverse climb-to-mount exclusion.
const gameSource = fs.readFileSync('docs/game.js', 'utf8'); // Guards mobile action availability and runtime dependency wiring.
const pixelProbeSource = fs.readFileSync('docs/js/pixel-probe.js', 'utf8'); // Guards mobile-visible climb safety diagnostics.

const context = { window: {}, Date };
vm.runInNewContext(climbSource, context);

const player = { x: 32, y: 32, angle: 0, climbing: false, vx: 0, vy: 0 }; // Shared mutable player used to prove a blocked start cannot install stale climb state.
const grid = [[
  { type: 'grass', elevTier: 0 },
  { type: 'grass', elevTier: 0, incline: true },
  { type: 'grass', elevTier: 1 },
]]; // Minimal ground-wall-plateau strip used by getClimbTarget.
let mountRideState = 'mounted'; // Swapped to none below to prove normal on-foot climbing still starts.
let toast = null; // Captures mobile-visible rejection feedback.
let vaultCalls = 0;
const rideEntity = {};
context.window.Mounts = {
  get rideState() { return mountRideState; },
  get rideEntity() { return rideEntity; },
  jumpMount() { vaultCalls++; return true; },
};
context.window.ClimbSystem.init({
  _isZoneArea: () => true,
  getCurrentArea: () => 'map_northern_cliffs',
  player,
  facingCardinal: angle => Math.abs(Math.cos(angle)) >= Math.abs(Math.sin(angle))
    ? (Math.cos(angle) >= 0 ? { x: 1, y: 0, name: 'east' } : { x: -1, y: 0, name: 'west' })
    : (Math.sin(angle) >= 0 ? { x: 0, y: 1, name: 'south' } : { x: 0, y: -1, name: 'north' }),
  getActiveGrid: () => grid,
  getActiveCols: () => 3,
  getActiveRows: () => 1,
  TILE: 64,
  isSolid: () => false,
  tileSurfaceYInArea: tile => tile.elevTier || 0,
  clamp: (value, min, max) => Math.max(min, Math.min(max, value)),
  getMountRideState: () => mountRideState,
  showToast: message => { toast = message; },
  setFacingAngle() {},
  setTargetAimAngle() {},
  setLastMoveAngle() {},
});

player.angle = 0; // Face the actual cliff on foot to get a valid scripted target.
mountRideState = 'none';
const climb = context.window.ClimbSystem.getClimbTarget();
assert.equal(climb?.type, 'wall', 'on-foot cliff target remains valid');
assert.equal(context.window.ClimbSystem.debug.lastWallFacingSource, 'player');
mountRideState = 'mounted';
assert.equal(context.window.ClimbSystem.getClimbTarget(), null, 'mounts do not offer unmarked wall climb prompts');
assert.equal(context.window.ClimbSystem.startClimb(climb), false, 'direct scripted wall climb is rejected while mounted');
assert.equal(player.climbing, false);
assert.equal(toast, 'Dismount before climbing.');
assert.equal(context.window.ClimbSystem.debug.lastBlockRideState, 'mounted');
assert.equal(context.window.ClimbSystem.jumpAction(), true, 'mounted jump calls physical vault even when facing a cliff');
assert.equal(vaultCalls, 1);
let footholdCalls = 0;
const route = { nodes: [{id:0},{id:1}], upperNode: 1 };
context.window.CliffRouteNetwork = { forGrid: () => ({}), crossing: () => ({route, entry: 0}) };
context.window.Mounts.startMountedFootholds = target => { assert.equal(target.route, route); footholdCalls++; return true; };
assert.equal(context.window.ClimbSystem.getClimbTarget()?.type, 'cliffRoute');
assert.equal(context.window.ClimbSystem.jumpAction(), true, 'authored foothold route wins over vault');
assert.equal(footholdCalls, 1);
assert.equal(vaultCalls, 1);
delete context.window.CliffRouteNetwork;
rideEntity._mountHop = { manual: true };
assert.equal(context.window.ClimbSystem.jumpAction(), true, 'airborne repeat press is consumed');
assert.equal(vaultCalls, 1);
delete rideEntity._mountHop;
mountRideState = 'mountingUp';
assert.equal(context.window.ClimbSystem.jumpAction(), false, 'mount transitions do not start a foot jump');
assert.equal(context.window.ClimbSystem.getClimbTarget(), null);
mountRideState = 'mounted';
assert.equal(context.window.ClimbSystem.startClimb({ type: 'branch' }), false, 'branch climbs require dismounting');
mountRideState = 'none';
assert.equal(context.window.ClimbSystem.startClimb(climb), true, 'same cliff remains climbable after dismount');
assert.equal(player.climbing, true);
assert.doesNotMatch(mountSource, /startClimbLeap|climbLeap/, 'old scripted mount leap is removed');

assert.match(mountSource,
  /function beginSummonMount\(\) \{[\s\S]{0,300}if \(deps\.player\.climbing\)[\s\S]{0,220}Finish climbing before calling your mount\./,
  'mount summoning is rejected during an active climb');
assert.match(gameSource,
  /const climbAllowed = \(window\.Mounts\?\.rideState \?\? 'none'\) === 'none';[\s\S]{0,260}label: climbAllowed \? climbLabel : 'Dismount to Climb'[\s\S]{0,160}allowed: climbAllowed/,
  'the mobile action arch disables climbing and labels the required dismount');
assert.match(gameSource,
  /getMountRideState: \(\) => window\.Mounts\?\.rideState \?\? 'none'/,
  'ClimbSystem receives the live mount state used by its runtime safety gate');
assert.match(mountSource, /get heading\(\) \{ return mountAngle; \}/,
  'Mounts exposes its authoritative body heading for climb and dodge direction checks');
assert.match(gameSource,
  /function dodgeInputIsForward\(\)[\s\S]{0,1400}window\.Mounts\?\.rideState === 'mounted'[\s\S]{0,300}window\.Mounts\?\.heading[\s\S]{0,300}Number\.isFinite\(mountHeading\) \? mountHeading : player\.angle/,
  'forward-dodge climb gating follows mount heading instead of independent rider look while mounted');
assert.match(pixelProbeSource, /wallFacing=/,
  'Pixel Probe exposes which facing authority and cardinal the wall scan used');
assert.match(pixelProbeSource, /Climb safety: active=/,
  'Pixel Probe exposes climb/mount exclusion state on mobile');

console.log('mounted climb exclusion checks passed');
