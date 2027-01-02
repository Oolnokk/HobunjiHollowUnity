#!/usr/bin/env node
'use strict';

// Run the real riding and animal-vocalization modules without a browser.
// This verifies that whistle audio, independent exertion pools, wheat charges,
// autonomous cruise, intentional braking and physical small-rock crossings share the existing owners.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = p => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

const voices = JSON.parse(read('docs/config/dialogue/ambient-dialogue.json')).animalVocalizations;
const utteranceIndex = JSON.parse(read('docs/assets/audio/sfx/utterances/index.json'));
const voiceWindow = {};
const voiceCtx = vm.createContext({ window: voiceWindow, Math, Date, console });
vm.runInContext(read('docs/js/animal-vocalizations.js'), voiceCtx);
const scheduled = []; // One record per genuine utterance given to the existing AudioSystem renderer.
voiceWindow.AnimalVocalizations.init({
  hasVoice: () => true, random: () => 0.5,
  renderUtterance: (_animal, opts) => { scheduled.push(opts); opts.onStarted?.(); return true; },
});
voiceWindow.AnimalVocalizations.setAuthoredProfiles(voices);
for (const [species, config] of Object.entries(voices)) {
  if (species === 'default') continue;
  const expected = config.growl?.allowedClips || utteranceIndex.legacySpeciesDefaults?.[species] || [];
  assert.deepEqual(config.exertion?.allowedClips, expected, species + ' exertion is initially copied from the aggression voice');
  assert.equal(config.exertion?.utterances?.length, 1, species + ' exertion is a singular sound');
  const creature = { creatureKey: species, health: 10, state: 'idle', genotype: { sizeClass: 'medium' } };
  const previous = scheduled.length;
  assert.equal(voiceWindow.AnimalVocalizations.mountExertion(creature), true, species + ' exertion is dispatched through the real vocal coordinator');
  assert.equal(scheduled.length, previous + 1, 'one exertion request emits exactly one recording slot');
  assert.deepEqual(Array.from(scheduled[previous].allowedClips || []), expected, species + ' uses its own independent pool');
  assert.equal(scheduled[previous].meaning, 'exertion', 'the utterance does not pose as an aggression growl');
}

// Older imported animal profiles may have no exertion authoring yet: copy only
// the aggression recording pool, never the whole aggressive multi-utterance sequence.
voiceWindow.AnimalVocalizations.setAuthoredProfiles({
  default: {},
  drenkirra: { growl: { allowedClips: ['sfx_rattle-caw.ogg'], utterances: [
    { tempo: 1, pitchSemitones: 0 }, { tempo: 1.3, pitchSemitones: 1 }, { tempo: 0.8, pitchSemitones: -1 },
  ] } },
});
const beforeLegacy = scheduled.length;
assert.equal(voiceWindow.AnimalVocalizations.mountExertion({ creatureKey: 'drenkirra', health: 10 }), true);
assert.equal(scheduled.length, beforeLegacy + 1, 'legacy growls seed only one single exertion sound');
assert.deepEqual(Array.from(scheduled[beforeLegacy].allowedClips || []), ['sfx_rattle-caw.ogg']);
voiceWindow.AnimalVocalizations.setAuthoredProfiles({
  default: {}, drenkirra: { exertion: { allowedClips: ['sfx_rattle-caw.ogg'], utterances: [
    { tempo: 1, pitchSemitones: 0 }, { tempo: 1.3, pitchSemitones: 1 }, { tempo: 0.8, pitchSemitones: -1 },
  ] } },
});
const beforeOverspecified = scheduled.length;
assert.equal(voiceWindow.AnimalVocalizations.mountExertion({ creatureKey: 'drenkirra', health: 10 }), true);
assert.equal(scheduled.length, beforeOverspecified + 1, 'even imported multi-slot exertion responses play exactly one sound');
voiceWindow.AnimalVocalizations.setAuthoredProfiles(voices);

const T = 64;
const grid = Array.from({ length: 16 }, () => Array.from({ length: 80 }, () => ({ type: 'grass' }))); // Wide enough to observe breathing and wheat recovery during uninterrupted travel.
grid[6][6] = { type: 'rock', projectileCoverHeightTiles: .75 }; // A low contiguous rock patch uses the same surface as barbarian travel.
grid[6][7] = { type: 'rock', projectileCoverHeightTiles: .75 };
grid[6][8] = { type: 'rock', projectileCoverHeightTiles: .75 }; // Proves a three-tile cluster is crossable as a single supported crossing.
const rockCells = new Set(['6,6', '7,6', '8,6']);
const desktopListeners = new Map(); // Captures the actual mounted keyboard capture handler without browser APIs.
const pointerListeners = new Map(); // Captures mounted touch down/click listeners for press deduplication checks.
let menuOpen = false; // Simulates the real menu's gameplay-input exclusion gate.
let controllerCallback = null; // One subscriber to the shared ControllerInput frame, never a new gamepad loop.
const mountHudClasses = new Set(); // Observes the wheat visibility override when all player vitals rows are intentionally hidden.
function fakeHudNode() {
  const node = { style: {}, children: [], attrs: {}, id: '' }; // Minimal DOM surface for mount HUD creation and class toggling.
  node.classList = {
    toggle(name, enabled) { if (enabled) mountHudClasses.add(name); else mountHudClasses.delete(name); },
    contains: name => mountHudClasses.has(name),
  };
  node.appendChild = child => { node.children.push(child); return child; };
  node.setAttribute = (name, value) => { node.attrs[name] = value; };
  return node;
}
const vitalHud = fakeHudNode(); // The resource-bar container can be hidden while wheat remains visible above it.
const fakeBody = fakeHudNode(); // Actual DOM installation is tested instead of disabling the mount HUD.
const document = {
  addEventListener: (type, fn) => { pointerListeners.set(type, fn); },
  createElement: () => fakeHudNode(),
  body: fakeBody, head: fakeHudNode(),
  getElementById: id => id === 'menuPanel'
    ? { classList: { contains: name => name === 'open' && menuOpen } }
    : id === 'vitalsBar' ? vitalHud : null,
};
function canOccupy(x, y) {
  if (x < T || y < T || x > 79 * T || y > 15 * T) return false;
  const radius = 11;
  return [[-radius, -radius], [radius, radius], [-radius, radius], [radius, -radius]]
    .every(([dx, dy]) => !rockCells.has(Math.floor((x + dx) / T) + ',' + Math.floor((y + dy) / T)));
}
const sfx = []; // Exact recorded whistle filenames passed through the game-owned object SFX mixer.
const player = { x: 3.5 * T, y: 6.5 * T, angle: 0, vx: 0, vy: 0 };
const claims = {}; // The same action ownership API used for remappable Dodge/Jump actions.
let breaths = 0;
const win = {
  __farmLog() {},
  addEventListener: (type, fn) => { desktopListeners.set(type, fn); },
  InputBindings: { getCurrentBindings: () => ({ desktop: { dodge: 'KeyX' }, controller: { dodge: 'Button1', interact: 'Button0' } }) },
  ControllerInput: { subscribe: (_id, callback) => { controllerCallback = callback; } },
  AudioSystem: {
    resetCreatureGait() {}, footstepAdvance: () => false,
    playObjectSfx: entry => sfx.push(entry.url),
  },
  ProjectileTileCover: { coverTop: tile => Number(tile.projectileCoverHeightTiles) },
  AnimalVocalizations: { mountExertion: () => { breaths++; return true; } },
  WorldActionInputClaims: {
    setClaims: (owner, entries) => { claims[owner] = entries; },
    clearClaims: owner => { delete claims[owner]; },
  },
  GroundObstacleAvoidance: {
    steer: () => null, reset() {},
  },
  ResourceRings: null,
};
let now = 1000;
const ctx = vm.createContext({ window: win, Math, console, performance: { now: () => now }, document });
win.RopeCore = new Function('module', read('docs/js/rope-core.js') + '\nreturn module.exports;')({ exports: {} }); // Exercise the actual shared release math.
vm.runInContext(read('docs/js/world-action-input-claims.js'),ctx);
const inputRouter=win.GameplayInputRouter; // Real router; retain raw claim records only for preexisting motion assertions.
win.WorldActionInputClaims={
  ...inputRouter,
  setClaims(owner,entries){claims[owner]=entries;return inputRouter.setClaims(owner,entries);},
  clearClaims(owner){delete claims[owner];return inputRouter.clearClaims(owner);},
};
win.PlayerAirMotionConfig = require('../docs/js/player-air-motion-config.js'); // Exercise the same gravity source as ordinary player jumping.
// Test-only seam: full charges and no inherited speed, so repeated vaults launch identically.
vm.runInContext(read('docs/js/mount-system.js').replace('  window.Mounts = {',
  '  window.__resetRiding = () => { resetMountRidingResource(); mountCurrentSpeedPxS = 0; };\n  window.Mounts = {'), ctx);
const input = { x: 0, y: 0 };
const deps = {
  player, input, scene: {}, companionObjects: new Set(),
  getStable: () => [{ id: 'one', kind: 'horse' }],
  CREATURE_DB: { horse: { mountSpeed: 340 } },
  btnCallMount: { classList: { toggle() {}, add() {}, remove() {} } },
  TILE: T, PLAYER_RADIUS: 11, FACING_LERP: 8, MOVE_SPEED: 238,
  ACCEL: 900, DECEL: 900, MOUSE_IDLE_MS: 2000, isDesktop: true, rnd: () => 0.5,
  clamp: (n, a, b) => Math.max(a, Math.min(b, n)),
  angleDiff: (a, b) => Math.atan2(Math.sin(a - b), Math.cos(a - b)),
  canPlayerOccupy: canOccupy,
  getAlchemySpeedMul: () => 1, getDevGlobalSpeedMul: () => 1,
  getKeyboardVector: () => ({ active: false, x: 0, y: 0 }),
  makeCreatureEntity: (kind, x, y, opts) => ({
    kind, x, y, vx: 0, vy: 0, health: 100, facing: 0, areaId: 'wild',
    def: { mountSpeed: 340 }, ...opts,
  }),
  despawnCreature() {},
  moveCreatureToward: (m, x, y) => { m.x = x; m.y = y; return true; },
  updateCreatureMesh() {}, updateCreatureAnimFrame() {},
  tileSurfaceYInArea: () => 0, characterGroundShadowSurfaceOffset: () => 0,
  getActiveScene: () => ({ add() {} }), getActiveGrid: () => grid,
  getActiveCols: () => 80, getActiveRows: () => 16,
  _isZoneArea: () => true, _isCavernBuildingArea: () => false,
  showToast() {}, getCurrentArea: () => 'wild', getActiveMountId: () => 'one',
  getFacingAngle: () => player.angle, setFacingAngle: angle => { player.angle = angle; },
  getMouseLookActive: () => false, setMouseLookActive() {},
  getControllerLookActive: () => false, getControllerLookAngle: () => 0,
  getLastMouseMoveTime: () => 0, getMouseLookAngle: () => 0,
  isShoulderSurfMode: () => false, cameraFacingAngleRad: () => 0,
};
win.Mounts.init(deps);
// Use the real player collision sampler and shared NPC/mount crossing planner
// for the automatic rock regression. The isolated manual-vault cases below
// restore their original fixtures rather than changing manual vault semantics.
vm.runInContext(read('docs/js/player-jump.js'),ctx);
vm.runInContext(read('docs/js/creature-cliff-climb.js'),ctx);
win.PlayerJump.init({...deps,isSolid:type=>type==='rock',canPlayerOccupyAtHeight:(x,y,feetY)=>{
  const r=11;
  return [[-r,-r],[r,r],[-r,r],[r,-r]].every(([dx,dy])=>{
    const tile=grid[Math.floor((y+dy)/T)]?.[Math.floor((x+dx)/T)];
    return tile && (tile.type!=='rock'||feetY>=Number(tile.projectileCoverHeightTiles)-.045);
  });
}});
win.CreatureCliffClimb.init({TILE:T,isSolid:type=>type==='rock',tileSurfaceYInArea:()=>0,isZoneArea:()=>true,
  getCurrentArea:deps.getCurrentArea,getActiveGrid:()=>grid,getActiveCols:()=>80,getActiveRows:()=>16,
  creatureCanEnterTile:(_def,x,y)=>canOccupy(x,y)});
win.ClimbSystem = { jumpAction: () => win.Mounts.jumpMount() }; // The in-game Jump/Climb owner delegates a normal mounted hop.
win.Mounts.toggleMount();
assert(sfx.includes('assets/audio/sfx/sfx_whistle2.m4a'), 'summoning plays the distinct whistle2 cue');
win.Mounts.updateMountRide(.1);
win.Mounts.updateMountRide(1);
win.Mounts.updateMountRide(0);
assert.equal(win.Mounts.rideState, 'mounted');
assert(mountHudClasses.has('with-mounted-wheat'), 'wheat remains visible even when player vitals rows are hidden');
assert.equal(vitalHud.children.length, 1, 'wheat HUD is anchored to the player vitals container');
assert.equal(vitalHud.children[0].style.display, 'flex', 'all six wheat charges are displayed while riding');
assert.equal(vitalHud.children[0].children.length, 6, 'mounted display preserves all six charge icons');
assert.deepEqual(Array.from(claims['mount-riding'].map(x => x.actionId)), ['dodge', 'jump']);
const mount = win.Mounts.rideEntity;
mount.x = player.x; mount.y = player.y;
// Boarding remains stationary; explicit forward and back reins start and stop cruise.
const idleX = mount.x;
for (let i = 0; i < 12; i++) win.Mounts.updateMountedMovement(1 / 60);
assert.equal(win.Mounts.ridingDebug.cruise, false, 'boarding does not engage hands-free propulsion');
assert.equal(win.Mounts.ridingDebug.speedPxS, 0);
assert.equal(mount.x, idleX, 'neutral reins after boarding do not advance the mount');
input.y = 1;
for (let i = 0; i < 60; i++) win.Mounts.updateMountedMovement(1 / 60);
input.y = 0;
mount.x = player.x = idleX;
const stoppedX0 = mount.x, stoppedY0 = mount.y;
for (let i = 0; i < 60; i++) win.Mounts.updateMountedMovement(1 / 60);
assert.equal(win.Mounts.ridingDebug.speedPxS, 0);
assert.equal(mount.x, stoppedX0); assert.equal(mount.y, stoppedY0);
input.x = 1; // Explicitly ask the mount to advance across the rock cluster.
let autoHopSeen = false;
let lifted = false, topFrames = 0; // Stable rock support should persist over the contiguous patch.
for (let frame = 0; frame < 1200; frame++) {
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
  if (mount._mountHop) autoHopSeen = true;
  if ((mount._banditLungeHopCurrent || 0) > 0.1) lifted = true;
  if (mount._mountHop?.legs?.[mount._mountHop.legIndex]?.surface) {
    topFrames++;
    assert(Math.abs(player.physicalFeetY-.75)<1e-6,'contiguous rock top has one absolute support height');
  }
  assert.equal(player.x, mount.x, 'rider stays pinned to the true mount X');
  assert.equal(player.y, mount.y, 'rider stays pinned to the true mount Y');
  if (!mount._mountHop) assert(canOccupy(mount.x, mount.y), 'a grounded mount never occupies a rock');
  if (mount.x > 9.5 * T) break;
}
assert(autoHopSeen && lifted, 'autonomous mount hops across the low rock patch with visible vertical travel');
assert(mount.x > 9.5 * T, 'three-rock patch does not permanently obstruct forward riding');
assert.equal(win.Mounts.ridingDebug.autoRockJumps, 1, 'rock cluster is crossed with one shared plan');
assert(topFrames>5,'mount spends time on the continuous top rather than hopping between rocks');
assert.equal(player.physicalFeetY,0,'exit restores actual ordinary ground height');
const automaticRockJump = win.PlayerJump; // Restore for the tall-rock rejection fixture below.
delete win.PlayerJump; // Preserve the manual-vault fixture's pre-existing ground/air API setup.


assert.match(read('docs/js/pixel-probe.js'), /coasting=\$\{!!mountedRide\.coasting\}/, 'mobile Pixel Probe renders real coasting state without requiring a console');

// Manual jumps commit a ballistic velocity impulse to camera yaw and pitch.
// Shared automatic rock crossing is separate from manual camera-directed vault controls.
mount.x = 12 * T; mount.y = 6.5 * T;
input.x = 1; input.y = 0; // Hold forward throughout this jump, matching the reported input combination.
const levelStartX = mount.x; // Compare the airborne displacement with the species' normal forward cruise.
let manualPeak = 0; // Confirm the horizontal movement fix does not remove the vertical jump animation.
let upPitch = 0, downPitch = 0; // Signed body alignment follows the actual vault tangent.
assert.equal(win.Mounts.jumpMount(), true, 'forward riding still accepts a manual jump');
const ordinaryRelease = {...win.Mounts.ridingDebug.lastVault}; // Compare actual swing-release momentum with gallop.
const baseDuration = win.Mounts.ridingDebug.lastVault.duration; // Full flat-ground ballistic flight.
assert.equal(ordinaryRelease.gravityTilesS2, win.PlayerAirMotionConfig.BASE.jumpGravity, 'manual vault uses the ordinary player jump gravity');
assert(Math.abs(baseDuration - Math.sqrt(8 * ordinaryRelease.peakArc / win.PlayerAirMotionConfig.BASE.jumpGravity)) < 1e-9, 'level vault has the shared low-gravity ballistic airtime');
assert.equal(ordinaryRelease.speedMultiplier, 1, 'vault flight is no longer time-compressed');
let vaultFrames = 0, apexFrame = 0; // Count frames before and after the apex.
let fallStartX = null, fallStartHeight = null;
for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) {
  vaultFrames++;
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
  if (win.Mounts.ridingDebug.lastVault.phase === 'fall' && fallStartX === null) {
    apexFrame = vaultFrames;
    fallStartX = mount.x; fallStartHeight = player.physicalFeetY;
  }
  manualPeak = Math.max(manualPeak, mount._banditLungeHopCurrent || 0);
  upPitch = Math.max(upPitch, win.Mounts.ridingDebug.vaultBodyPitchDeg);
  downPitch = Math.min(downPitch, win.Mounts.ridingDebug.vaultBodyPitchDeg);
  assert.equal(player.x, mount.x, 'rider remains attached while moving forward during jump');
}
assert(Math.abs(apexFrame - baseDuration*30) <= 2, 'apex occurs halfway through flat-ground flight');
assert(vaultFrames > apexFrame && fallStartHeight > 0.3 && mount.x > fallStartX, 'mount travels forward on both sides of the apex');
assert.equal(player.physicalFeetY, 0, 'gravity resolves a real flat-ground touchdown');
const airborneTravel = mount.x - levelStartX; // Unboosted vault length, used for comparison against earned gallop speed.
assert(airborneTravel > 3 * T && airborneTravel < 7 * T, 'a vault adds its wheat speed on top of the running momentum');
assert(ordinaryRelease.releaseForwardTilesS * T > ordinaryRelease.takeoffSpeedPxS * 1.3, 'vaulting adds substantial speed');
assert.equal(win.Mounts.ridingDebug.wheatRemaining, 5, 'a manual vault costs one wheat');
assert(ordinaryRelease.releaseForwardTilesS*T >= ordinaryRelease.takeoffSpeedPxS - 1e-8, 'level launch preserves running momentum');
assert(manualPeak > 0.3, 'manual jump retains a visible airborne elevation arc');
assert.equal(win.Mounts.ridingDebug.jumping, false, 'jump finishes without leaving stale airborne state');
assert(upPitch > 10 && downPitch < -10, 'body follows ascending and descending travel instead of original aim pitch');

const steerStartY = mount.y; // Reins and camera changes after takeoff cannot rotate the committed trajectory.
input.x = 0; input.y = 1;
assert.equal(win.Mounts.jumpMount(), true, 'a second manual jump can start after landing');
deps.cameraFacingAngleRad = () => Math.PI / 2;
for (let i = 0; i < 18 && win.Mounts.ridingDebug.jumping; i++) {
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
}
assert(Math.abs(mount.y - steerStartY) < 1e-6, 'midair rein/camera changes do not redirect a committed vault');
deps.cameraFacingAngleRad = () => 0;
for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) {
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
}
input.x = 1; input.y = 0; // Restore the original forward bearing for the later tall-boulder regression.
for (let i = 0; i < 24; i++) {
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
}
input.x = 0; input.y = 0;
function refillWheat() { // Cruise until every charge regrows and the earned surge has coasted off.
  for (let i = 0; i < 2040; i++) { now += 1000 / 60; mount.x = player.x = 12 * T; win.Mounts.updateMountedMovement(1 / 60); }
  assert.equal(win.Mounts.ridingDebug.wheatRemaining, 6);
}
refillWheat();

const boost = claims['mount-riding'].find(x => x.actionId === 'dodge');
const jump = claims['mount-riding'].find(x => x.actionId === 'jump');
assert(boost && jump, 'mounted movement registers both claims');
const mountedEdge = (action, phase) => inputRouter.routeClaimInput(action, phase, {source:'mounted-test:'+action});
mountedEdge('dodge','press');
assert.equal(win.Mounts.ridingDebug.wheatRemaining, 5, 'dodge consumes one wheat charge');
assert.equal(win.Mounts.ridingDebug.boosts, 1, 'dodge triggers exactly one surge');
assert(sfx.includes('assets/audio/sfx/sfx_whistle1.mp3'), 'acceleration plays whistle1, not whistle2');
mountedEdge('dodge','press'); // A repeated physical press must not eat another charge.
assert.equal(win.Mounts.ridingDebug.wheatRemaining, 5, 'duplicate press is debounced');
mountedEdge('dodge','release');
for(let i=0;i<3;i++){ now+=300; mountedEdge('dodge','press'); mountedEdge('dodge','release'); }
assert.equal(win.Mounts.ridingDebug.wheatRemaining, 2, 'each genuine additional press uses exactly one charge');
assert(Math.abs(win.Mounts.ridingDebug.speedPxS - win.Mounts.mountedWheatPeakSpeedPxS()) < 1e-6, 'four quick wheat presses reach the common ceiling');
for (let i = 0; i < 6; i++) win.Mounts.updateMountedMovement(1 / 60);
assert(win.Mounts.cameraFovKickDeg > 2, 'the surge visibly widens the camera');
assert(win.Mounts.ridingDebug.gaitRateMul > 1.2, 'the legs quicken with the surge');
for (let i = 0; i < 55; i++) win.Mounts.updateMountedMovement(1 / 60);
assert(win.Mounts.ridingDebug.speedPxS > win.Mounts.mountedTopSpeedPxS() * 1.25, 'wheat reaches a sustained gallop before the jump');
const beforeBindingJump = win.Mounts.ridingDebug.manualJumps; // A bound press must add one hop regardless of earlier regression jumps.
const boostedStartX = mount.x, boostedStartY = mount.y; // Verify a boosted jump keeps the wheat-boosted forward cruise.
mountedEdge('jump','press'); mountedEdge('jump','release');
assert.equal(win.Mounts.ridingDebug.manualJumps, beforeBindingJump + 1, 'jump binding initiates a manual mounted hop');
assert.equal(win.Mounts.ridingDebug.lastVault.duration, baseDuration, 'wheat changes reach and launch momentum, not level airtime');
let boostedFrames = 0;
let boostedApexFrame = 0;
for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) {
  boostedFrames++; now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60);
  if (!boostedApexFrame && win.Mounts.ridingDebug.lastVault.phase === 'fall') boostedApexFrame = boostedFrames;
}
assert.equal(boostedApexFrame, apexFrame, 'boosted and ordinary level jumps reach their apex on the same frame');
assert(boostedFrames > boostedApexFrame, 'boosted mount keeps traveling after the apex');
assert(win.Mounts.ridingDebug.lastVault.releaseForwardTilesS > ordinaryRelease.releaseForwardTilesS, 'earned range increases forward release momentum');
assert.equal(win.Mounts.ridingDebug.lastVault.releaseUpTilesS, ordinaryRelease.releaseUpTilesS, 'wheat increases horizontal velocity without changing level jump height');
assert(Math.hypot(mount.x - boostedStartX, mount.y - boostedStartY) > airborneTravel,
  'earned wheat speed makes the vault visibly longer and faster than the unboosted one');
for (let i = boostedFrames; i < 480; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert(breaths > 0, 'partially spent wheat produces periodic species exertion calls');
assert.equal(win.Mounts.ridingDebug.jumping, false, 'manual hop finishes and clears its visual arc');
assert(win.Mounts.ridingDebug.wheatRemaining > 1, 'wheat charges regenerate while the surge is active');

// Mounted input must be consumed by the shared input owner, not an extra device observer.
assert.equal(desktopListeners.has('keydown'),false,'mount owns no parallel keyboard dispatcher');
assert.equal(pointerListeners.has('pointerdown'),false,'mount owns no parallel touch dispatcher');
assert.equal(controllerCallback,null,'mount owns no parallel controller subscriber');
refillWheat();
const beforeKeyboard=win.Mounts.ridingDebug.wheatRemaining;
assert.equal(inputRouter.routeClaimInput('dodge','press',{source:'keyboard:KeyX'}),true);
assert.equal(inputRouter.routeClaimInput('dodge','press',{source:'keyboard:KeyX'}),true,'duplicate key repeat is consumed');
assert.equal(win.Mounts.ridingDebug.wheatRemaining,beforeKeyboard-1);
inputRouter.routeClaimInput(null,'release',{source:'keyboard:KeyX'});
now+=200;
const beforeController=win.Mounts.ridingDebug.wheatRemaining;
inputRouter.routeClaimInput('dodge','press',{source:'controller:Button1'});
inputRouter.routeClaimInput(null,'release',{source:'controller:Button1'});
assert.equal(win.Mounts.ridingDebug.wheatRemaining,beforeController-1);
now+=200;
const beforePointer=win.Mounts.ridingDebug.wheatRemaining;
inputRouter.routeClaimInput('dodge','press',{source:'touch-dodge:7'});
inputRouter.routeClaimInput(null,'release',{source:'touch-dodge:7'});
assert.equal(inputRouter.routeClaimInput(null,'release',{source:'touch-dodge:7'}),false,'duplicate pointer release cannot consume wheat');
assert.equal(win.Mounts.ridingDebug.wheatRemaining,beforePointer-1);
now+=200;
const beforeJump=win.Mounts.ridingDebug.manualJumps;
inputRouter.routeClaimInput('jump','press',{source:'keyboard:Space'});
inputRouter.routeClaimInput(null,'release',{source:'keyboard:Space'});
assert.equal(win.Mounts.ridingDebug.manualJumps,beforeJump+1);
for(let i=0;i<100&&win.Mounts.ridingDebug.jumping;i++)win.Mounts.updateMountedMovement(1/60);
assert.equal(win.Mounts.ridingDebug.jumping,false);

// Deliberately tall, tagged wilderness boulders remain fully solid: never teleport across them.
grid[6][20] = { type: 'rock', rockKind: 'undiggableBoulder', boulderId: 'tall', projectileCoverHeightTiles: 1.8 };
rockCells.add('20,6');
mount.x = 18.5 * T; mount.y = 6.5 * T;
input.x = 1; input.y = 0; // Collision must be exercised under real throttle, not obsolete automatic cruise.
win.PlayerJump = automaticRockJump; // Non-vacuous tall-rock rejection with the shared planner enabled.
const beforeTallRock = win.Mounts.ridingDebug.autoRockJumps;
for (let i = 0; i < 180; i++) {
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
  assert(canOccupy(mount.x, mount.y), 'a tall boulder remains impassable to grounded riding');
}
assert.equal(win.Mounts.ridingDebug.autoRockJumps, beforeTallRock, 'tall boulders are not eligible for automatic jumps');
assert(mount.x < 20 * T, 'the horse stops at the boulder instead of passing through it');
delete win.PlayerJump; // Original manual fixture remains separate.

// A manual jump must not defeat the solid-boulder collision check.
assert.equal(win.Mounts.jumpMount(), true, 'jump is available even while facing an impassable boulder');
for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) { // Release momentum can extend airtime; keep checking every frame until contact.
  now += 1000 / 60;
  win.Mounts.updateMountedMovement(1 / 60);
  assert(canOccupy(mount.x, mount.y), 'jumping against a tall boulder does not phase through it');
  assert.equal(player.x, mount.x, 'rider remains seated against the airborne collision boundary');
}
assert(mount.x < 20 * T, 'a manual hop cannot leap through the tall boulder');
assert.equal(win.Mounts.ridingDebug.jumping, false, 'collision-limited jump still lands cleanly');
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,0,'a blocked vault cancels the shared horizontal momentum');

// Mounted melee uses measured carrier velocity rather than target speed or a player lunge.
// Move once on the ground after the collision-limited vault so the fixture below tests actual gallop velocity rather than the touchdown frame.
input.x = 0; win.Mounts.updateMountedMovement(1/60);
const normalMountedSpeed = win.Mounts.mountedTopSpeedPxS(); // Current player-run × 1.1 baseline; used throughout combat and coasting assertions instead of obsolete species mountSpeed.
assert(Math.abs(normalMountedSpeed - deps.MOVE_SPEED * 1.1) < 1e-9, 'unperked mount baseline comes from current player running speed, not species mountSpeed');
mount.vx = 0; mount.vy = 0;
assert.equal(win.Mounts.mountedMeleeDamageMultiplier(), 1, 'a stopped mount has no artificial momentum damage');
mount.vx = normalMountedSpeed; mount.vy = 0;
assert(Math.abs(win.Mounts.mountedMeleeDamageMultiplier() - 1.65) < 1e-8,
  'normal gallop increases melee impact based on actual carrier speed');
mount.vx = 0; mount.vy = 0;
const beforeCombatWheat = win.Mounts.ridingDebug.wheatRemaining; // Combat bursts must never spend OoT-style acceleration charges.
assert.equal(win.Mounts.beginMountedCombatBurst(3, 2.2), true, 'heavy melee grants a timed speed multiplier while seated');
assert.equal(win.Mounts.ridingDebug.combatBoostMultiplier, 3, 'mounted attack boost retains its requested speed factor');
assert.equal(win.Mounts.ridingDebug.wheatRemaining, beforeCombatWheat, 'combat burst does not consume dodge wheat');
mount.x = 24 * T; mount.y = 9 * T;
input.x = 1; input.y = 0;
for (let i = 0; i < 60; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert(win.Mounts.ridingDebug.speedPxS > normalMountedSpeed * 1.5, 'attack speed multiplies the actual carrier speed, not just the rendering');
assert(win.Mounts.ridingDebug.combatBoostSeconds > 0, 'charged gallop persists beyond its first frame');
for (let i = 0; i < 100; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert.equal(win.Mounts.ridingDebug.combatBoostSeconds, 0, 'legacy timed combat burst still ends and restores ordinary speed settings');

// A funded windup changes actual movement's desired speed, never the post-strike
// boost timer, and does not spend any of the six wheat acceleration charges.
const wheatBeforeWindup = win.Mounts.ridingDebug.wheatRemaining; // Snapshot AFTER earlier riding/recovery tests, immediately before the windup grant.
assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedCharge', 3.2, 0), true);
assert.equal(win.Mounts.ridingDebug.windupMultiplier, 0, 'zero paid stamina means zero acceleration');
assert.equal(win.Mounts.ridingDebug.wheatRemaining, wheatBeforeWindup, 'windup spends no wheat');
assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedCharge', 3.2, 0.4), true);
const partialWindup = win.Mounts.ridingDebug.windupMultiplier; // Recorded target of an intermediate payment.
assert(partialWindup > 1 && partialWindup < 3.2, 'partial payment yields a partial speed multiplier');
assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedCharge', 3.2, 1), true);
assert(win.Mounts.ridingDebug.windupMultiplier > partialWindup, 'more stamina payment gives more acceleration');
assert.equal(win.Mounts.clearMountedCombatWindupBoost('mountedQuickAttack'), false, 'unrelated attack cannot cancel the active charge');
assert.equal(win.Mounts.clearMountedCombatWindupBoost('mountedCharge'), true);
assert.equal(win.Mounts.ridingDebug.windupMultiplier, 0, 'release supplies no more additional speed');
assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedQuickAttack', 1.95, 0.5), true);
assert(win.Mounts.ridingDebug.windupMultiplier > 1, 'quick attack ramps the same mount movement');
assert.equal(win.Mounts.clearMountedCombatWindupBoost('mountedQuickAttack'), true);
assert.equal(win.Mounts.ridingDebug.windupOwner, null, 'quick impact clears the speed owner');
mount.x = 24 * T; mount.y = 9 * T; // Collision-free corridor for a real acceleration-and-impact transition.
input.x = 1; input.y = 0;
win.Mounts.setMountedCombatWindupBoost('mountedQuickAttack', 2.5, 1);
for (let i = 0; i < 24; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
const windupActualSpeed = win.Mounts.ridingDebug.speedPxS; // Physical velocity reached after a mounted quick windup.
assert(windupActualSpeed > normalMountedSpeed * 0.85, 'accelerating through the windup changes real carrier velocity');
win.Mounts.clearMountedCombatWindupBoost('mountedQuickAttack');
now += 1000 / 60;
win.Mounts.updateMountedMovement(1 / 60);
assert(win.Mounts.ridingDebug.speedPxS > normalMountedSpeed * 0.85, 'after boost stops, strike-frame inertia remains instead of being discarded');
assert.equal(win.Mounts.ridingDebug.windupMultiplier, 0, 'strike cannot continue to accelerate the mount');
const speedAtRelease = win.Mounts.ridingDebug.speedPxS; // Compare the real carrier across the first half-second after the attack's speed grant ends.
for (let i = 0; i < 30; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
const speedAfterCoast = win.Mounts.ridingDebug.speedPxS; // Passive momentum should decay smoothly rather than shedding ~225 px/s immediately.
assert(speedAfterCoast < speedAtRelease, 'released combat acceleration cannot keep increasing the carrier speed');
assert(speedAtRelease - speedAfterCoast < 140, 'mounted windup release coasts gently for half a second instead of sharply decelerating');
assert.equal(win.Mounts.ridingDebug.coasting, true, 'mobile diagnostics distinguish unpowered coasting from active windup boost');
input.x = -1; input.y = 0; // Opposite reins deliberately override coasting with the existing strong brake.
for (let i = 0; i < 12; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert(win.Mounts.ridingDebug.speedPxS < speedAfterCoast - 150, 'deliberate reverse-rein braking is still substantially stronger than passive drag');
assert.equal(win.Mounts.ridingDebug.coasting, false, 'actively braking must not be reported as coasting');
input.x = 1; input.y = 0;


function runCoastAtFrameRate(fps) {
  // Reset on clear ground at ordinary cruise before replaying the same 0.5 s
  // charged acceleration and 0.5 s unpowered coasting at different frame rates.
  win.__resetRiding();
  mount.x = 22 * T; mount.y = 9 * T;
  input.x = 1; input.y = 0;
  for (let i = 0; i < 240; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS - win.Mounts.mountedMinimumSpeedPxS()) < 0.01, 'frame-rate fixture returns to precision cruise');
  assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedCharge', 2.5, 1), true);
  for (let i = 0; i < fps / 2; i++) { now += 1000 / fps; win.Mounts.updateMountedMovement(1 / fps); }
  const accelerated = win.Mounts.ridingDebug.speedPxS; // Same funded 0.5 s charge, independent of simulation frequency.
  assert.equal(win.Mounts.clearMountedCombatWindupBoost('mountedCharge'), true);
  mount.x = 15 * T; // Plenty of space for coasting; do not accidentally test boundary collision.
  for (let i = 0; i < fps / 2; i++) { now += 1000 / fps; win.Mounts.updateMountedMovement(1 / fps); }
  return { accelerated, coasted: win.Mounts.ridingDebug.speedPxS };
}
const coast30fps = runCoastAtFrameRate(30); // Low-FPS mobile regression: movement uses elapsed seconds, not a fixed per-frame bleed.
const coast60fps = runCoastAtFrameRate(60); // Gameplay reference for the half-second transition.
const coast120fps = runCoastAtFrameRate(120); // High-FPS check: no accidental multiplicative slowing each update.
for (const sample of [coast30fps, coast120fps]) {
  assert(Math.abs(sample.accelerated - coast60fps.accelerated) < 12, 'charge acceleration is consistent across frame rates');
  assert(Math.abs(sample.coasted - coast60fps.coasted) < 12, 'passive coasting is consistent across frame rates');
  assert(sample.coasted < sample.accelerated, 'unpowered mount coasting never adds speed');
}

// Ground and vault presses feed a single scalar momentum pool.
win.__resetRiding();
mount.x = 22*T; mount.y = 9*T;
const crawlSpeed = win.Mounts.mountedMinimumSpeedPxS();
const wheatPeak = win.Mounts.mountedWheatPeakSpeedPxS();
const groundGain = win.Mounts.mountedTopSpeedPxS()*0.95; // Full ground increment before the ceiling.
const wheatFrame = (fps = 60) => {
  mount.x = 22*T; mount.y = 9*T; now += 1000/fps;
  win.Mounts.updateMountedMovement(1/fps);
};
for (let i = 1; i <= 6; i++) {
  assert(win.Mounts.accelerateMount());
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS - Math.min(wheatPeak,crawlSpeed+groundGain*i)) < 1e-6);
}
assert.equal(win.Mounts.ridingDebug.wheatRemaining,0);
assert.equal(win.Mounts.accelerateMount(),false);
for(let i=0;i<120;i++) wheatFrame();
assert(Math.abs(win.Mounts.ridingDebug.speedPxS-wheatPeak)<1e-6,'speed held after press');
for(let i=0;i<84;i++) wheatFrame();
assert.equal(win.Mounts.ridingDebug.wheatRemaining,1,'wheat recovers during global decay');
assert(win.Mounts.ridingDebug.wheatBoostStrength<1,'global decay starts during recharge');
assert(win.Mounts.accelerateMount(),'recovered wheat replenishes the pool');
assert.equal(win.Mounts.ridingDebug.wheatBoostHoldSeconds,3);
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,1);
for(let i=0;i<120;i++) wheatFrame();
assert(Math.abs(win.Mounts.ridingDebug.speedPxS-wheatPeak)<1e-6,'new press pauses all decay');
for(let i=0;i<1920;i++) wheatFrame();
assert.equal(win.Mounts.ridingDebug.boostSeconds,0);
assert.equal(win.Mounts.ridingDebug.wheatRemaining,6);
assert(Math.abs(win.Mounts.ridingDebug.speedPxS-crawlSpeed)<1e-6);
const previousTraining = win.StableAnimalProgression;
win.StableAnimalProgression = {mountRidingModifiers:()=>({baseSpeed:1.2,vaultForwardSpeed:1.5})};
assert.equal(win.Mounts.mountedMinimumSpeedPxS(),crawlSpeed);
assert(Math.abs(win.Mounts.mountedWheatPeakSpeedPxS()-wheatPeak*1.2)<1e-6);
win.__resetRiding();
assert(win.Mounts.accelerateMount());
const trainedGroundSpeed = win.Mounts.ridingDebug.wheatTargetPxS;
win.__resetRiding();
assert(win.Mounts.jumpMount());
const trainedVaultSpeed = win.Mounts.ridingDebug.wheatTargetPxS;
assert(trainedVaultSpeed<trainedGroundSpeed,'a fully trained vault sacrifices acceleration');
assert.equal(win.Mounts.ridingDebug.wheatBoostHoldSeconds,3);
for(let i=0;i<180 && win.Mounts.ridingDebug.jumping;i++) wheatFrame();
assert(!win.Mounts.ridingDebug.jumping);
assert(Math.abs(win.Mounts.ridingDebug.speedPxS-trainedVaultSpeed)<1e-6,'vault shares grace through landing');
win.StableAnimalProgression = previousTraining;
win.__resetRiding();
for(let i=0;i<4;i++) assert(win.Mounts.accelerateMount());
assert(win.Mounts.jumpMount());
assert(Math.abs(win.Mounts.ridingDebug.lastVault.releaseForwardTilesS*T-wheatPeak)<1e-6,'vault cannot exceed the shared cap');
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,1);
for(let i=0;i<180 && win.Mounts.ridingDebug.jumping;i++) wheatFrame();
assert(!win.Mounts.ridingDebug.jumping);
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,1);

// Mixed presses below the ceiling must add to the same existing speed, not a fresh vault-only target.
win.__resetRiding();
const originalSpeedService = win.CompanionMovementSpeed; // Temporarily simulate complete immobility.
win.CompanionMovementSpeed = {playerRunningSpeed:()=>0};
assert.equal(win.Mounts.accelerateMount(),false,'immobility cannot waste a charge on zero acceleration');
assert.equal(win.Mounts.ridingDebug.wheatRemaining,6);
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,0);
if (originalSpeedService) win.CompanionMovementSpeed = originalSpeedService;
else delete win.CompanionMovementSpeed;
assert(win.Mounts.accelerateMount());
const onePressLifetime = 3+30*groundGain/(wheatPeak-crawlSpeed); // Global decay speed, not an independent full-duration buff.
assert(Math.abs(win.Mounts.ridingDebug.boostSeconds-onePressLifetime)<1e-6);
for(let i=0;i<240;i++) wheatFrame();
const fadedGroundTarget = win.Mounts.ridingDebug.wheatTargetPxS; // A vault replenishes an already-decaying pool.
assert(fadedGroundTarget<crawlSpeed+groundGain);
const expectedMixedTarget = fadedGroundTarget+win.Mounts.mountedTopSpeedPxS()*0.6;
assert(win.Mounts.jumpMount());
assert(Math.abs(win.Mounts.ridingDebug.wheatTargetPxS-expectedMixedTarget)<1e-6);
assert(Math.abs(win.Mounts.ridingDebug.lastVault.releaseForwardTilesS*T-expectedMixedTarget)<1e-6);
assert.equal(win.Mounts.ridingDebug.wheatBoostHoldSeconds,3);
const airborneCharges = win.Mounts.ridingDebug.wheatRemaining;
assert.equal(win.Mounts.jumpMount(),false,'repeat vaults cannot grant speed during an existing flight');
assert.equal(win.Mounts.ridingDebug.wheatRemaining,airborneCharges);
for(let i=0;i<180 && win.Mounts.ridingDebug.jumping;i++) wheatFrame();
assert(!win.Mounts.ridingDebug.jumping);
assert(win.Mounts.accelerateMount());
assert(Math.abs(win.Mounts.ridingDebug.wheatTargetPxS-(expectedMixedTarget+groundGain))<1e-6,'ground press adds to the earned vault momentum');
assert.equal(win.Mounts.ridingDebug.wheatBoostHoldSeconds,3);
input.x=0; input.y=1;
wheatFrame();
assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,0,'brake cancels mixed momentum');
assert.equal(win.Mounts.ridingDebug.wheatBoostHoldSeconds,0,'brake cancels grace too');
input.y=0;input.x=1;

// Standalone previews preserve the same cargo ratios, including existing momentum.
{
  win.__resetRiding();
  let cargoMultiplier = 1;
  win.Shattercasks = { tradeCargoSpeedMultiplier: () => cargoMultiplier };
  for (let i = 0; i < 4; i++) assert(win.Mounts.accelerateMount());
  const unladen = win.Mounts.ridingDebug.speedPxS;
  for (const ratio of [0.5, 0.25]) {
    cargoMultiplier = ratio;
    wheatFrame();
    assert(Math.abs(win.Mounts.ridingDebug.speedPxS - unladen * ratio) < 1e-6);
    assert(Math.abs(win.Mounts.mountedWheatPeakSpeedPxS() - wheatPeak * ratio) < 1e-6);
    assert(Math.abs(win.Mounts.mountedMinimumSpeedPxS() - crawlSpeed * ratio) < 1e-6);
    wheatFrame(); // The load must not compound again each frame.
    assert(Math.abs(win.Mounts.ridingDebug.speedPxS - unladen * ratio) < 1e-6);
  }
  assert(win.Mounts.jumpMount());
  assert(Math.abs(win.Mounts.ridingDebug.lastVault.releaseForwardTilesS*T - wheatPeak*0.25) < 1e-6);
  for(let i=0;i<180 && win.Mounts.ridingDebug.jumping;i++) wheatFrame();
  assert(!win.Mounts.ridingDebug.jumping);
  delete win.Shattercasks;
}

// Combat bursts may carry into a committed flight but must not be banked as long-lived wheat speed.
win.__resetRiding();
assert(win.Mounts.accelerateMount());
assert(win.Mounts.setMountedCombatWindupBoost('momentumTest',3.5,1));
for(let i=0;i<90;i++) wheatFrame();
const combatSpeed = win.Mounts.ridingDebug.speedPxS;
const preVaultTarget = win.Mounts.ridingDebug.wheatTargetPxS;
assert(combatSpeed>preVaultTarget+win.Mounts.mountedTopSpeedPxS()*0.6);
assert(win.Mounts.jumpMount());
assert(Math.abs(win.Mounts.ridingDebug.lastVault.releaseForwardTilesS*T-combatSpeed)<1e-6,'vault preserves but cannot amplify higher combat momentum');
assert(Math.abs(win.Mounts.ridingDebug.wheatTargetPxS-(preVaultTarget+win.Mounts.mountedTopSpeedPxS()*0.6))<1e-6,'combat speed is not banked into wheat momentum');
assert(win.Mounts.clearMountedCombatWindupBoost('momentumTest'));
for(let i=0;i<180 && win.Mounts.ridingDebug.jumping;i++) wheatFrame();
assert(!win.Mounts.ridingDebug.jumping);

// Global decay is rate-independent, even with recovered wheat unused.
for(const fps of [30,60,120]) {
  win.__resetRiding();
  for(let i=0;i<4;i++) assert(win.Mounts.accelerateMount());
  for(let i=0;i<3*fps;i++) wheatFrame(fps);
  assert(Math.abs(win.Mounts.ridingDebug.wheatBoostStrength-1)<1e-6);
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS-wheatPeak)<1e-6);
  let lastSpeed = wheatPeak;
  for(let i=0;i<10*fps;i++) {
    wheatFrame(fps);
    const speed = win.Mounts.ridingDebug.speedPxS;
    assert(speed<=lastSpeed+1e-6,'decay cannot reaccelerate on clear ground');
    lastSpeed = speed;
  }
  assert(Math.abs(win.Mounts.ridingDebug.wheatBoostStrength-2/3)<1e-6);
  assert(Math.abs(lastSpeed-(crawlSpeed+(wheatPeak-crawlSpeed)*2/3))<3);
  for(let i=0;i<21*fps;i++) wheatFrame(fps);
  assert.equal(win.Mounts.ridingDebug.wheatBoostStrength,0);
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS-crawlSpeed)<1e-6);
  assert(win.Mounts.ridingDebug.gaitRateMul<0.5);
}

mount.x = 18.5 * T; mount.y = 6.5 * T; // Same collision-tested tall boulder as the earlier riding regression.
assert.equal(win.Mounts.setMountedCombatWindupBoost('mountedCharge', 3.5, 1), true);
for (let i = 0; i < 50; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert(mount.x < 20 * T, 'charged coasting does not phase through a tall collision barrier');
assert(win.Mounts.ridingDebug.speedPxS < 60, 'collision drag remains powerful even when the rider is charging');
assert.equal(win.Mounts.ridingDebug.coasting, false, 'collision that stops the mount cannot report continued coasting');
assert.equal(win.Mounts.clearMountedCombatWindupBoost('mountedCharge'), true);

// Mobile auto-target must change the mount's path into a circle, not alter
// projectile aiming or override explicit manual reins.
const orbitEnemy = { id: 'orbited-enemy', health: 100, areaId: 'wild', x: 32 * T, y: 9 * T };
win.Combat = {
  input: { isAutoTargetEnabled: () => true },
  deps: { getActiveTool: () => 'ranged', getHeldMode: () => 'tool' },
};
win.RangedWeapons = {
  equippedRangedKey: () => 'bow',
  playerAimSolution: () => ({ reticleTarget: orbitEnemy }),
  playerLockRangePx: () => 7 * T,
};
mount.x = 28 * T; mount.y = 9 * T;
input.x = 1; input.y = 0;
for (let i = 0; i < 24; i++) win.Mounts.updateMountedMovement(1 / 60); // Earn momentum before releasing into optional ranged orbit.
mount.x = 28 * T; mount.y = 9 * T;
input.x = 0; input.y = 0;
const orbitStartY = mount.y;
const orbitStartDistance = Math.hypot(mount.x - orbitEnemy.x, mount.y - orbitEnemy.y);
for (let i = 0; i < 45; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert.equal(win.Mounts.ridingDebug.orbitTarget, 'orbited-enemy', 'orbit only follows the ranged system\'s selected auto-target');
assert(Math.abs(mount.y - orbitStartY) > T * 0.25, 'ranged auto-target bends travel into a real encircling path');
assert(Math.hypot(mount.x - orbitEnemy.x, mount.y - orbitEnemy.y) < orbitStartDistance + T * 0.5,
  'orbit does not drift substantially farther from the chosen enemy than its acquired distance');
win.Combat.deps.getActiveTool = () => 'weapon';
mount.x = 28 * T; mount.y = 9 * T;
for (let i = 0; i < 12; i++) { now += 1000 / 60; win.Mounts.updateMountedMovement(1 / 60); }
assert.equal(win.Mounts.ridingDebug.orbitActive, false, 'switching from a ranged weapon to melee cancels mount auto-orbit');
win.Combat.input.isAutoTargetEnabled = () => false;
input.x = 0; input.y = 0;


{
  // Use the actual shared compositor, not a stubbed multiplication.
  vm.runInContext(read('docs/js/combat/resource-system.js'), ctx);
  const rs = win.ResourceSystem;
  for (const actor of [player, mount]) {
    Object.assign(actor, { maxHealth: 100, stamina: 100, maxStamina: 100, footing: 100, maxFooting: 100 });
    rs.initEntity(actor);
  }
  mount.x = player.x = 30*T; mount.y = player.y = 8*T; // Open ground, far from the scripted rock hop.
  const baseTop = win.Mounts.mountedTopSpeedPxS();
  rs.addAffliction(player, 'weightlessStamina', 25);
  rs.addAffliction(mount, 'leadboundStamina', 40);
  assert(Math.abs(win.Mounts.mountedTopSpeedPxS() - baseTop*1.5*.7) < 1e-6, 'rider and mount mobility applied once each');
  rs.removeAffliction(player, 'weightlessStamina', 100);
  rs.removeAffliction(mount, 'leadboundStamina', 100);
  win.GameRandom.random = () => 0;
  rs.addAffliction(player, 'windblownStamina', 100);
  win.GameRandom.random = () => .25;
  rs.addAffliction(mount, 'windblownStamina', 100);
  const compose = rs.composeMountedMovement;
  let composed = null, composeArgs = null; // Capture the native phase and verify the real shared output against the ground calculation.
  rs.composeMountedMovement = (...args) => { composeArgs = args; composed = compose(...args); return composed; };
  input.x = 0; input.y = 0;
  const x = mount.x, y = mount.y;
  win.Mounts.updateMountedMovement(.05);
  assert(composed, 'coasting mount uses the shared mounted compositor');
  assert.equal(composeArgs[4].airborne, false, 'ground travel never uses airborne wind');
  assert(Math.abs(mount.x-x-composed.x)<1e-6 && Math.abs(mount.y-y-composed.y)<1e-6, 'one actual mounted sweep contains both winds');
  assert.equal(player.x,mount.x); assert.equal(player.y,mount.y);
  assert.equal(player.footing,100); assert.equal(mount.footing,100);
  win.FeyIllusions = { movementRotationRad: actor => actor === player ? Math.PI/2 : 0 };
  refillWheat();
  input.x=1; input.y=0;
  mount.x = player.x = 30*T;
  assert(win.Mounts.jumpMount());
  composed = null;
  win.Mounts.updateMountedMovement(.05);
  assert(Math.abs(player.inputX)<1e-6 && Math.abs(player.inputY-1)<1e-6, 'Demented rotates mounted reins once');
  assert(composed && win.Mounts.ridingDebug.jumping, 'ordinary mounted jump retains the shared wind sweep');
  assert.equal(composeArgs[4].airborne, true, 'both mounted actors share the real hop phase');
  const [rider, carrier, dx, dy, opts] = composeArgs;
  const groundMotion = compose(rider, carrier, dx, dy, { ...opts, airborne: false });
  assert(Math.abs(composed.x-dx-(groundMotion.x-dx)*1.5)<1e-6 && Math.abs(composed.y-dy-(groundMotion.y-dy)*1.5)<1e-6, 'mounted jump amplifies both wind vectors, not the underlying travel');
  assert.equal(player.x,mount.x); assert.equal(player.y,mount.y);
  rs.removeAffliction(player,'windblownStamina',100); rs.removeAffliction(mount,'windblownStamina',100);
  rs.composeMountedMovement=compose; delete win.FeyIllusions;
  for(let i=0;i<40 && win.Mounts.ridingDebug.jumping;i++) win.Mounts.updateMountedMovement(1/60);
  input.x=0;input.y=0;
}

refillWheat();

// Real world-Y vault planning: use the same ground/air API that PlayerJump exports.
{
  const floor = (x, z) => x >= 42 ? 1.15 : 0; // A low plateau east of the launch.
  win.PlayerJump = {
    groundSupportYAt: (x, z, maxY) => floor(x, z) <= maxY ? floor(x, z) : null,
    canOccupyAir: (x, z, feetY) => x >= 1 && x < 79 && z >= 1 && z < 15 && feetY >= floor(x, z) - 0.001,
  };
  const priorCombat = win.Combat;
  win.Combat = { deps: { getPlayerMeleeAimDirection: () => ({x: Math.cos(Math.PI/3), y: Math.sin(Math.PI/3), z: 0}) } };
  mount.x = player.x = 41.55*T; mount.y = player.y = 8*T;
  assert(win.Mounts.jumpMount(), 'upward pitched vault starts from the low terrain');
  const uphill = win.Mounts.ridingDebug.lastVault;
  assert(uphill.pitchDeg > 55, 'vault uses the attack camera pitch, not rein input');
  let peak = 0;
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) {
    win.Mounts.updateMountedMovement(1/60);
    peak = Math.max(peak, player.physicalFeetY);
    assert.equal(player.x, mount.x);
  }
  assert(peak > 0.65, 'upward camera aim produces real vertical travel');
  assert.equal(win.Mounts.ridingDebug.jumping, false);
  assert.equal(player.physicalFeetY, floor(mount.x/T, mount.y/T), 'landing uses destination floor');
  // A sufficiently close, reachable plateau must be crossed rather than merely hopped against.
  assert(mount.x >= 42*T && player.physicalFeetY === 1.15, 'pitched jump lands on the higher plateau');
  win.Combat = { deps: { getPlayerMeleeAimDirection: () => ({x: -1, y: -0.15, z: 0}) } };
  mount.x = player.x = 42.5*T; // A faster vault carries far past the lip; return to it for the descent.
  assert(win.Mounts.jumpMount(), 'downward aim launches toward the lower plateau');
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) win.Mounts.updateMountedMovement(1/60);
  assert(mount.x < 42*T && player.physicalFeetY === 0, 'downward vault lands at the lower real elevation');
  win.Combat = priorCombat;
  delete win.PlayerJump;
}

// Exercise the real shared player-speed service against the actual mounted controller.
{
  const priorCombat = win.Combat; // Keep the existing mounted auto-target fixture independent.
  let cooking = 1, alchemy = 1, rested = 1; // Independently mutable player-only speed effects.
  win.CookingSystem = { getSpeedMultiplier: () => cooking };
  win.AlchemySystem = { getSpeedMul: () => alchemy };
  win.Combat = { ...priorCombat, getMovementSpeedMul: () => rested * win.ResourceSystem.movementMultiplier(player, 'walk') };
  vm.runInContext(read('docs/js/companion-movement-speed.js'), ctx);
  win.CompanionMovementSpeed.init({ ...deps, getPlayerTerrainSpeedMul: () => 1 });
  player.footing = player.maxFooting; // Isolate speed buffs from the earlier real windblown Footing damage.
  input.x = 1; input.y = 0;
  const advance = (frames) => {
    for (let i = 0; i < frames; i++) {
      // Recenter a long clear corridor without perturbing the carrier's earned speed.
      if (mount.x > 68*T) mount.x = player.x = 32*T;
      win.Mounts.updateMountedMovement(1/60);
    }
  };
  mount.x = player.x = 32*T; mount.y = player.y = 10*T;
  advance(480);
  const ordinaryCap = win.Mounts.mountedTopSpeedPxS();
  assert(Math.abs(ordinaryCap - deps.MOVE_SPEED*1.1) < 1e-6);
  assert(Math.abs(win.Mounts.mountedWheatPeakSpeedPxS() - ordinaryCap*3.5) < 1e-6);
  win.__resetRiding();
  for(let i=0;i<5;i++) assert(win.Mounts.accelerateMount()); // Leave one wheat for the vault.
  advance(120);
  const unbuffedPeak = win.Mounts.ridingDebug.speedPxS;
  assert(Math.abs(unbuffedPeak - win.Mounts.mountedWheatPeakSpeedPxS()) < 1e-6, 'actual unbuffed wheat speed reaches its live target');
  mount.x = player.x = 32*T; mount.y = player.y = 10*T;
  assert(win.Mounts.jumpMount());
  const unbuffedVault = win.Mounts.ridingDebug.lastVault;
  for (let i=0;i<150 && win.Mounts.ridingDebug.jumping;i++) advance(1);
  assert.equal(win.Mounts.ridingDebug.jumping,false,'unbuffed gallop vault lands');
  advance(480);
  refillWheat();
  cooking = 1.2; alchemy = 1.15; rested = 1.08;
  const playerBuff = cooking*alchemy*rested; // The same multiplicative player-run pipeline, not an additional mounted-only copy.
  advance(120);
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS - deps.MOVE_SPEED*0.25*playerBuff) < 1e-6, 'food, potion and rest raise real precision cruise exactly once');
  for(let i=0;i<5;i++) assert(win.Mounts.accelerateMount());
  advance(120);
  const buffedPeak = win.Mounts.ridingDebug.speedPxS;
  assert(Math.abs(buffedPeak - unbuffedPeak*playerBuff) < 1e-6, 'player buffs also raise the actual reached wheat peak exactly once');
  assert(Math.abs(win.Mounts.ridingDebug.wheatTargetPxS - buffedPeak) < 1e-6, 'mobile diagnostics report the same buffed peak');
  mount.x = player.x = 32*T; mount.y = player.y = 10*T;
  assert(win.Mounts.jumpMount());
  const buffedVault = win.Mounts.ridingDebug.lastVault;
  assert(buffedVault.distanceTiles > unbuffedVault.distanceTiles && buffedVault.takeoffSpeedPxS > unbuffedVault.takeoffSpeedPxS,
    'a buffed gallop produces a farther and faster vault rather than normalizing away player speed');
  assert.equal(buffedVault.duration, unbuffedVault.duration, 'player speed buffs change reach, not level airtime');
  assert(buffedVault.distanceTiles / buffedVault.duration > unbuffedVault.distanceTiles / unbuffedVault.duration, 'buffed vault has greater average travel speed');
  cooking = alchemy = rested = 1; // A potion expiring midair must not change the committed flight or instantaneously remove momentum.
  for (let i=0;i<150 && win.Mounts.ridingDebug.jumping;i++) advance(1);
  assert.equal(win.Mounts.ridingDebug.jumping,false,'buffed gallop vault lands');
  assert.equal(win.Mounts.ridingDebug.lastVault.distanceTiles, buffedVault.distanceTiles);
  cooking=1.2; alchemy=1.15; rested=1.08;
  // Exercise the actual PlayerJump height-aware collision and the native melee projection against a full three-unit plateau with a one-tile cliff face.
  const plateau = Array.from({length:16}, () => Array.from({length:80}, (_, col) => ({type:'grass', incline: col === 41, surfaceY: col >= 42 ? 3 : 0})));
  const mesaHeight = (x) => Math.max(0, Math.min(3, (x-41)*3));
  win.ZonePlateauMesa = { hasTerrain: () => true, surfaceYAt: (_area,x) => mesaHeight(x) };
  vm.runInContext(read('docs/js/player-jump.js'), ctx);
  win.PlayerJump.init({ ...deps, getActiveGrid: () => plateau, isSolid: type => type === 'rock',
    worldSurfaceY: x => mesaHeight(x/T), tileSurfaceYInArea: tile => tile.surfaceY, canPlayerOccupyAtHeight: () => true });
  const core = read('docs/js/combat/combat-core.js');
  const profileSource = core.slice(core.indexOf('  function meleeLungeProfile('), core.indexOf('  // Shared held-windup curve.'));
  const profile = new Function('THREE','deps','MAX_MELEE_AIM_PITCH_RAD','MELEE_LEAP_START_PITCH_RAD',profileSource+'; return meleeLungeProfile;')(
    {MathUtils:{clamp:deps.clamp,lerp:(a,b,t)=>a+(b-a)*t}},deps,Math.PI/2,Math.PI/15);
  win.Combat.meleeLungeProfile = profile;
  win.Combat.deps = {...win.Combat.deps, getPlayerMeleeAimDirection: () => ({x:Math.cos(Math.PI/4),y:Math.sin(Math.PI/4),z:0})};
  win.__resetRiding();
  for(let i=0;i<4;i++) assert(win.Mounts.accelerateMount()); // Reserve two charges for the plateau traversal.
  mount.x = player.x = 40*T; mount.y = player.y = 10*T;
  assert(win.Mounts.jumpMount(), 'accelerated upward vault can start at a real cliff approach');
  assert.equal(win.Mounts.ridingDebug.lastVault.endY,3,'native PlayerJump and melee profile accept the full plateau tier');
  for(let i=0;i<120 && win.Mounts.ridingDebug.jumping;i++) {
    advance(1);
    assert(win.PlayerJump.canOccupyAir(mount.x/T,mount.y/T,player.physicalFeetY),'every actual vault frame passes native terrain collision');
  }
  assert.equal(win.Mounts.ridingDebug.jumping,false,'full-tier vault lands');
  assert.equal(player.physicalFeetY,3,'full-tier vault actually reaches upper surface');
  assert(mount.x>=42*T,'full-tier vault crosses the cliff face');
  win.Combat.deps.getPlayerMeleeAimDirection = () => ({x:-1,y:-.18,z:0});
  mount.x = player.x = 42.5*T;
  assert(win.Mounts.jumpMount(),'downhill vault starts from the upper tier');
  for(let i=0;i<150 && win.Mounts.ridingDebug.jumping;i++) advance(1);
  assert.equal(win.Mounts.ridingDebug.jumping,false,'downhill vault lands');
  assert.equal(player.physicalFeetY,0,'downhill vault reaches lower terrain');
  assert(mount.x<41*T,'downhill vault traverses the cliff face');
  delete win.PlayerJump; delete win.ZonePlateauMesa;
  delete win.Combat.meleeLungeProfile; delete win.Combat.deps.getPlayerMeleeAimDirection;
  input.x=1; input.y=0;
  advance(100);
  cooking=alchemy=rested=1;
  advance(2040);
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS - win.Mounts.mountedMinimumSpeedPxS()) < 1e-6, 'expiry restores precision cap after coasting');
  // Check the production speed service and physical motion together, not just target arithmetic.
  let cargoMultiplier = 1;
  win.Shattercasks = { tradeCargoSpeedMultiplier: () => cargoMultiplier };
  win.__resetRiding();
  for(let i=0;i<4;i++) assert(win.Mounts.accelerateMount());
  const fullSpeed = win.Mounts.ridingDebug.speedPxS;
  for(const factor of [0.5, 0.25]) {
    cargoMultiplier = factor;
    advance(1);
    assert(Math.abs(win.Mounts.ridingDebug.speedPxS - fullSpeed*factor) < 1e-6);
    assert(Math.abs(win.Mounts.ridingDebug.wheatTargetPxS - fullSpeed*factor) < 1e-6);
  }
  delete win.Shattercasks;
  win.__resetRiding();
  win.CompanionMovementSpeed.dispose();
  delete win.CompanionMovementSpeed; delete win.CookingSystem; delete win.AlchemySystem;
  win.Combat = priorCombat;
}

// Explicit reins, first wheat from rest, long neutral falloff, and pitch recovery.
{
  mount.x = player.x = 20*T; mount.y = player.y = 10*T;
  input.x = 0; input.y = 1; // Raw back on the controller/touch stick, regardless of world heading.
  const headingBeforeBrake = win.Mounts.heading;
  for (let i = 0; i < 90; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0, 'holding back brakes fully');
  assert.equal(win.Mounts.heading, headingBeforeBrake, 'dedicated back brake never turns the animal around');
  input.y = 0;
  const stoppedX = mount.x, stoppedY = mount.y;
  for (let i = 0; i < 60; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(mount.x, stoppedX); assert.equal(mount.y, stoppedY);
  assert(win.Mounts.accelerateMount(), 'the first wheat can be used from a complete stop');
  for (let i = 0; i < 12; i++) win.Mounts.updateMountedMovement(1/60);
  assert(win.Mounts.ridingDebug.speedPxS > 0, 'wheat itself accelerates without any direction held');
  const priorKeyboard = deps.getKeyboardVector;
  deps.getKeyboardVector = () => ({ active: true, x: 0, y: 1 }); // Keyboard S takes the identical raw-back path.
  for (let i = 0; i < 90; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0);
  assert.equal(win.Mounts.ridingDebug.boostSeconds, 0, 'braking cancels active wheat propulsion');
  deps.getKeyboardVector = priorKeyboard;
  for (let i = 0; i < 30; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0, 'releasing brake cannot restart a stopped mount');
  input.x = 1; input.y = 0;
  for (let i = 0; i < 90; i++) win.Mounts.updateMountedMovement(1/60);
  const coastStart = win.Mounts.ridingDebug.speedPxS;
  assert(Math.abs(coastStart-win.Mounts.mountedMinimumSpeedPxS())<1e-6);
  input.x = 0;
  mount.x = player.x = 20*T; mount.y = player.y = 10*T;
  const cruiseHeading = win.Mounts.ridingDebug.cruiseHeadingDeg; // Detours never overwrite this requested bearing.
  win.Mounts.updateMountedMovement(1/60); // The held-to-released switch clears avoidance state once.
  const originalSteer = win.GroundObstacleAvoidance.steer, originalReset = win.GroundObstacleAvoidance.reset;
  let neutralSteerCalls = 0, neutralResetCalls = 0;
  win.GroundObstacleAvoidance.steer = () => { neutralSteerCalls++; return { x: 1, y: -0.35 }; };
  win.GroundObstacleAvoidance.reset = () => { neutralResetCalls++; };
  for (let i = 0; i < 12; i++) win.Mounts.updateMountedMovement(1/60);
  assert(neutralSteerCalls > 0, 'released reins still invoke autonomous obstacle steering');
  assert.equal(neutralResetCalls, 0, 'releasing reins preserves the existing detour');
  assert.equal(win.Mounts.ridingDebug.cruiseHeadingDeg, cruiseHeading, 'avoidance does not overwrite requested heading');
  assert.equal(win.Mounts.ridingDebug.steeringOwner, 'autonomous');
  win.GroundObstacleAvoidance.steer = originalSteer;
  win.GroundObstacleAvoidance.reset = originalReset;
  for (let i = 0; i < 60; i++) win.Mounts.updateMountedMovement(1/60);
  assert(Math.abs(deps.angleDiff(win.Mounts.heading, cruiseHeading*Math.PI/180)) < .01, 'mount resumes the intended bearing when the path clears');
  assert(Math.abs(win.Mounts.ridingDebug.speedPxS - coastStart) < 1e-6, 'neutral reins sustain cruise');
  // A committed vault cannot be redirected, but braking in the air must drain
  // stored momentum so releasing before touchdown does not resume the gallop.
  input.x = 1; input.y = 0;
  for (let i = 0; i < 45; i++) win.Mounts.updateMountedMovement(1/60);
  mount.x = player.x = 20*T; mount.y = player.y = 10*T;
  assert(win.Mounts.jumpMount(), 'running vault begins before air braking');
  const plannedX = mount.x + win.Mounts.ridingDebug.lastVault.distanceTiles*T;
  input.x = 0; input.y = 1;
  const takeoffSpeed = win.Mounts.ridingDebug.speedPxS;
  for (let i = 0; i < 4; i++) win.Mounts.updateMountedMovement(1/60);
  assert(win.Mounts.ridingDebug.jumping, 'air brake does not cancel the committed vault');
  assert(win.Mounts.ridingDebug.speedPxS < takeoffSpeed, 'air brake drains stored ground momentum even in the shorter flight');
  input.y = 0; // Release while still airborne; the latched stop must keep draining ground momentum.
  const speedAfterAirBrake = win.Mounts.ridingDebug.speedPxS;
  win.Mounts.updateMountedMovement(1/60);
  assert(win.Mounts.ridingDebug.speedPxS < speedAfterAirBrake, 'released air brake keeps draining stored momentum');
  assert.equal(win.Mounts.ridingDebug.cruiseEnabled, false);
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) win.Mounts.updateMountedMovement(1/60);
  assert(Math.abs(mount.x - plannedX) < 0.1, 'air brake preserves the committed flight range');
  for (let i = 0; i < 30; i++) win.Mounts.updateMountedMovement(1/60);
  const landedX = mount.x;
  input.y = 0;
  for (let i = 0; i < 30; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(mount.x, landedX, 'releasing a fully applied brake cannot restart propulsion');
  // Exercise the actual render wrapper as well as its logical pitch. Minimal group
  // records the world-axis rotation and fails if it is applied twice cumulatively.
  const vec = (x=0,y=0,z=0) => ({x,y,z,set(a,b,c){this.x=a;this.y=b;this.z=c;return this;},clone(){return vec(this.x,this.y,this.z);}});
  const quat = (angle=0) => ({angle,copy(q){this.angle=q.angle;return this;},clone(){return quat(this.angle);}});
  const group = { position: vec(mount.x/T, 1, mount.y/T), quaternion: quat(), rotateOnWorldAxis(axis, angle){this.axis=axis.clone();this.quaternion.angle+=angle;} };
  mount.avatarRef = {group};
  mount.groundShadow = {position: vec()};
  mount._ringHud = {position: vec()};
  const normalRenderer = deps.updateCreatureMesh; // Check that native dependent frames see the exact transform.
  let nativeX, nativeYaw;
  deps.updateCreatureMesh = actor => { nativeX = actor.avatarRef.group.position.x; nativeYaw = actor.groupRot; };
  mount.groupRot = -Math.PI/2; // Previously rendered heading faces away from the launch.
  assert(win.Mounts.jumpMount(), 'standing vault still works');
  win.Mounts.updateMountedMovement(1/60);
  win.Mounts.updateMountRide(1/60);
  assert(Math.abs(nativeX-mount.x/T)<1e-9 && Math.abs(nativeYaw-Math.PI/2)<1e-9, 'native rig sees vault XZ and yaw before its own update');
  assert(Math.abs(win.Mounts.mountedMeleeDamageMultiplier() - (1 + (0.6+win.Mounts.mountedMinimumSpeedPxS()/win.Mounts.mountedTopSpeedPxS()) * 0.65)) < 1e-6, 'a standing vault carries exactly the momentum its wheat paid for');
  assert.equal(mount.groundShadow.position.y, 0, 'airborne mount shadow stays on support');
  assert.equal(mount._ringHud.position.y, 0, 'airborne mount resource rings stay on support');
  assert(group.quaternion.angle > 0, 'animal root is actually pitched upward');
  assert(Math.abs(group.position.x-mount.x/T)<1e-9 && Math.abs(group.position.y-player.physicalFeetY)<1e-9, 'fast vault bypasses ordinary mesh lag');
  const renderedPitch = group.quaternion.angle;
  win.Mounts.updateMountRide(1/60);
  assert.equal(group.quaternion.angle, renderedPitch, 'rendering the same physics frame cannot accumulate tilt');
  assert(Math.abs(Math.hypot(group.axis.x, group.axis.z)-1)<1e-9 && group.axis.y===0, 'world rotation axis is horizontal and unit length');
  const riderMesh = {position: vec()};
  assert(win.Mounts.pinMountedRiderMesh(riderMesh, 1));
  assert(Math.hypot(riderMesh.position.x-group.position.x,riderMesh.position.z-group.position.z)>0, 'rider follows the tilted seat instead of floating above the old center');
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) { win.Mounts.updateMountedMovement(1/60); win.Mounts.updateMountRide(1/60); }
  assert(Math.abs(group.position.x-mount.x/T)<1e-9 && Math.abs(group.position.y-player.physicalFeetY)<1e-9, 'render reaches endpoint on touchdown rather than trailing');
  assert(win.Mounts.ridingDebug.speedPxS >= win.Mounts.mountedTopSpeedPxS() * 0.6 - 1e-6, 'the earned speed carries through touchdown');
  const landedRenderY = group.position.y;
  win.Mounts.updateMountRide(1/60);
  assert.equal(group.position.y, landedRenderY, 'repeated render cannot lose exact landing height');
  deps.updateCreatureMesh = normalRenderer;
  for (let i = 0; i < 24; i++) { win.Mounts.updateMountedMovement(1/60); win.Mounts.updateMountRide(1/60); }
  assert.equal(win.Mounts.ridingDebug.vaultBodyPitchDeg, 0, 'grounded pose settles to exactly normal quickly');
  assert.equal(group.quaternion.angle, 0, 'rendered group returns to its unmodified rotation');
  // A stalled frame advances the ballistic arc without teleporting across a rock.
  const oldJump = win.PlayerJump; // Restore the normal support fixture afterwards.
  const launchX = 20*T, launchY = 10*T;
  mount.x = player.x = launchX; mount.y = player.y = launchY;
  let highestChecked = 0;
  win.PlayerJump = {
    groundSupportYAt: () => 0,
    canOccupyAir: (x, z, y) => {
      highestChecked = Math.max(highestChecked, y);
      return !(x > 20.35 && x < 20.85 && y < 0.25);
    },
  };
  assert(win.Mounts.jumpMount(), 'vault planner accepts an arched path over low cover');
  const vault = win.Mounts.ridingDebug.lastVault;
  const expectedX = launchX + vault.distanceTiles*T;
  assert(expectedX > 21*T, 'fixture requires crossing the low cover');
  highestChecked = 0;
  win.Mounts.updateMountedMovement(0.12);
  win.Mounts.updateMountRide(0.12);
  assert.equal(win.Mounts.ridingDebug.jumping, true, 'slow frame advances only part of the flight');
  assert.equal(win.Mounts.ridingDebug.lastVault.phase, 'rise');
  assert(player.physicalFeetY > 0.3, 'visible upward arc');
  assert(Math.abs(mount.x-launchX-vault.releaseForwardTilesS*T*0.12)<1e-6 && mount.x<expectedX, 'impulse does not teleport to endpoint');
  assert(Math.abs(group.position.x-mount.x/T)<1e-9, 'render tracks actual airborne position');
  const previousX = mount.x, previousHeight = player.physicalFeetY;
  const verticalSpeed = vault.releaseUpTilesS-vault.gravityTilesS2*0.12;
  win.Mounts.updateMountedMovement(1/60);
  assert(Math.abs(player.physicalFeetY-previousHeight-verticalSpeed/60+0.5*vault.gravityTilesS2/3600)<1e-8, 'low-gravity vault still integrates the smooth quadratic vertical arc continuously');
  assert(Math.abs(mount.x-previousX-vault.releaseForwardTilesS*T/60)<1e-8, 'constant forward momentum');
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.jumping, false);
  assert(Math.abs(mount.x-expectedX)<1e-6, 'full flight reaches the planned landing');
  win.PlayerJump = oldJump;
  // Wind composition stays active throughout airborne travel.
  const resourceSystem = win.ResourceSystem;
  let windDt = 0, windReference = 0;
  win.ResourceSystem = {
    ...resourceSystem,
    hasWindblown: () => true,
    composeMountedMovement: (_rider, _mount, dx, dy, options) => {
      windDt = options.dt; windReference = options.reference;
      return {x: dx, y: dy}; // Neutral displacement isolates timing.
    },
    commitMountedMovement: () => {},
  };
  mount.x = player.x = launchX; mount.y = player.y = launchY;
  assert(win.Mounts.jumpMount());
  win.Mounts.updateMountedMovement(0.1);
  assert(win.Mounts.ridingDebug.jumping);
  win.Mounts.updateMountedMovement(0.05);
  assert(Math.abs(windDt-0.05)<1e-9 && windReference>0, 'wind remains active during flight');
  assert.equal(win.Mounts.ridingDebug.jumping, true);
  assert.equal(win.Mounts.ridingDebug.lastVault.phase, 'rise');
  const heightSamples = []; // Record the actual height from the apex through touchdown at shared player gravity.
  for (let i = 0; i < 120 && win.Mounts.ridingDebug.jumping; i++) {
    win.Mounts.updateMountedMovement(1/60);
    if (win.Mounts.ridingDebug.lastVault.phase !== 'rise') heightSamples.push(player.physicalFeetY);
  }
  assert.equal(win.Mounts.ridingDebug.jumping, false);
  assert(heightSamples.length >= 8, 'fall remains visible across multiple frames');
  assert.equal(heightSamples[heightSamples.length - 1], 0, 'descent resolves to real support');
  for (let i = 1; i < heightSamples.length; i++) {
    assert(heightSamples[i] <= heightSamples[i-1] + 1e-8, 'descent continuously approaches support');
    if (i > 1 && i < heightSamples.length - 1) {
      assert(heightSamples[i-1]-heightSamples[i] >= heightSamples[i-2]-heightSamples[i-1]-1e-8, 'fall accelerates smoothly before touchdown');
    }
  }
  win.ResourceSystem = resourceSystem;
  // Fixed timing and endpoint at common frame rates, with a raised landing floor.
  const terrain = win.PlayerJump, terrainLift = win.HobunjiAnimalSubtleElevation;
  win.PlayerJump = {
    groundSupportYAt: () => 0.3,
    canOccupyAir: (_x, _z, y) => y >= 0.3 - 1e-8,
  };
  win.HobunjiAnimalSubtleElevation = {totalLiftAt: () => 0.3};
  const landings = []; // Compare the gravity phase independently of the launch clock.
  for (const fps of [30,60,120]) {
    mount.x = player.x = launchX; mount.y = player.y = launchY;
    win.__resetRiding();
    assert(win.Mounts.jumpMount());
    const vault = win.Mounts.ridingDebug.lastVault;
    let elapsed = 0;
    while (elapsed < vault.duration * 0.5 - 1e-9) {
      const step = Math.min(1/fps, vault.duration * 0.5 - elapsed);
      win.Mounts.updateMountedMovement(step); elapsed += step;
      win.Mounts.updateMountRide(step);
    }
    assert.equal(win.Mounts.ridingDebug.jumping, true, 'mount remains airborne at apex at '+fps+' FPS');
    assert(Math.abs(mount.x-launchX-vault.distanceTiles*T*0.5)<1e-6, 'half range at apex at '+fps+' FPS');
    let frames = 0;
    while (win.Mounts.ridingDebug.jumping && frames++ < 2*fps) {
      win.Mounts.updateMountedMovement(1/fps);
      win.Mounts.updateMountRide(1/fps);
    }
    assert.equal(win.Mounts.ridingDebug.jumping, false, 'gravity lands at '+fps+' FPS');
    assert(Math.abs(mount.x-launchX-vault.distanceTiles*T)<1e-6, 'exact landing range at '+fps+' FPS');
    landings.push({x: mount.x, seconds: win.Mounts.ridingDebug.lastVault.descentSeconds});
    assert(Math.abs(group.position.y)<1e-9, 'late terrain lift counted once on touchdown');
    player.physicalFeetY = -1; // Simulate native player mesh resampling before pin.
    assert(win.Mounts.pinMountedRiderMesh(riderMesh,1));
    assert.equal(player.physicalFeetY, 0.3, 'touchdown pin preserves exact physical support');
  }
  for (const landing of landings.slice(1)) {
    assert(Math.abs(landing.x-landings[0].x) < 0.1, 'descent distance is stable across frame rates');
    assert(Math.abs(landing.seconds-landings[0].seconds) < 0.005, 'descent time is stable across frame rates');
  }
  // Wind displacement and Footing cost remain independent of frame size.
  const windResults = [];
  for (const fps of [30,60,120,0]) {
    mount.x = player.x = launchX; mount.y = player.y = launchY;
    win.__resetRiding();
    let chargedSeconds = 0; // Observe the real mounted commit's accepted duration, not requested frame time.
    win.ResourceSystem = {
      ...resourceSystem,
      hasWindblown: () => true,
      composeMountedMovement: (_rider, _mount, dx, dy, options) => ({
        x: dx, y: dy + options.reference * 0.25, seconds: options.dt,
      }),
      commitMountedMovement: (_rider, _mount, motion, acceptedFraction) => {
        chargedSeconds += motion.seconds * acceptedFraction;
      },
    };
    assert(win.Mounts.jumpMount());
    if (!fps) win.Mounts.updateMountedMovement(0.25); // Stalled frame covers a substantial part of ascent.
    const step = 1 / (fps || 60);
    for (let i = 0; i < 240 && win.Mounts.ridingDebug.jumping; i++) win.Mounts.updateMountedMovement(step);
    assert.equal(win.Mounts.ridingDebug.jumping, false);
    const vault = win.Mounts.ridingDebug.lastVault;
    assert(mount.y > launchY, 'wind continues to displace the carrier while airborne');
    assert(Math.abs(chargedSeconds-vault.flightSeconds)<1e-7, 'wind Footing cost ends at the actual contact time');
    windResults.push({x:mount.x,y:mount.y,chargedSeconds});
  }
  win.ResourceSystem = resourceSystem;
  for (const result of windResults.slice(1)) {
    assert(Math.hypot(result.x-windResults[0].x,result.y-windResults[0].y)<0.15, 'wind displacement is frame independent');
    assert(Math.abs(result.chargedSeconds-windResults[0].chargedSeconds)<0.005, 'airborne wind duration is frame independent');
  }
  win.HobunjiAnimalSubtleElevation = terrainLift;

  // Descent must stop at a void, or at a ledge that is higher than the
  // current airborne feet even when the native air tolerance allows overlap.
  for (const ledgeY of [null,1.2]) {
    let edgeX = Infinity;
    mount.x = player.x = launchX; mount.y = player.y = launchY;
    const support = x => x >= edgeX ? ledgeY : 0;
    win.PlayerJump = {
      groundSupportYAt: (x,z,maxY) => {
        const y = support(x);
        return y !== null && y <= maxY ? y : null;
      },
      canOccupyAir: (x,z,feetY) => support(x) === null || feetY >= support(x)-0.045,
    };
    assert(win.Mounts.jumpMount());
    edgeX = launchX/T + win.Mounts.ridingDebug.lastVault.distanceTiles * 0.8;
    win.Mounts.updateMountedMovement(win.Mounts.ridingDebug.lastVault.duration * 0.55);
    assert.equal(win.Mounts.ridingDebug.lastVault.phase,'fall');
    const descentX = mount.x;
    for(let i=0;i<120 && win.Mounts.ridingDebug.jumping;i++) {
      win.Mounts.updateMountedMovement(1/60);
      assert(mount.x/T<edgeX, 'descent does not enter unsupported or rising terrain');
      assert.equal(player.x,mount.x);
    }
    assert.equal(win.Mounts.ridingDebug.jumping,false);
    assert.equal(player.physicalFeetY,0);
    assert(win.Mounts.ridingDebug.lastVault.blocked);
    assert(mount.x>=descentX,'descent obstruction does not reset the launch');
  }
  // A newly introduced obstacle must stop horizontal flight even if launch clearance passed.
  let blocked = false;
  win.PlayerJump = {
    groundSupportYAt: x => blocked && x >= 20.45 ? null : 0,
    canOccupyAir: x => !blocked || x < 20.45,
  };
  mount.x = player.x = launchX; mount.y = player.y = launchY;
  assert(win.Mounts.jumpMount());
  blocked = true;
  win.Mounts.updateMountedMovement(0.12);
  for(let i=0;i<120 && win.Mounts.ridingDebug.jumping;i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.jumping,false,'dynamic obstacle settles instead of trapping the mount');
  assert(win.Mounts.ridingDebug.lastVault.blocked && mount.x/T<20.45, 'runtime obstacle stops flight before barrier');
  assert(win.Mounts.ridingDebug.lastVault.descentSeconds > 0, 'blocked launch still resolves through gravity rather than teleporting');
  assert.equal(player.x,mount.x);
  assert.equal(player.physicalFeetY,0);
  // A ceiling appearing after takeoff should stop upward motion, not snap to the floor.
  mount.x = player.x = launchX; mount.y = player.y = launchY;
  let ceiling = Infinity;
  win.PlayerJump = {groundSupportYAt: () => 0, canOccupyAir: (_x,_z,y) => y <= ceiling};
  assert(win.Mounts.jumpMount());
  win.Mounts.updateMountedMovement(0.08);
  ceiling = player.physicalFeetY + 0.01;
  win.Mounts.updateMountedMovement(1/60);
  const beforeCeilingDrop = player.physicalFeetY;
  win.Mounts.updateMountedMovement(1/60);
  assert(win.Mounts.ridingDebug.jumping && player.physicalFeetY > beforeCeilingDrop - 0.03, 'ceiling collision falls naturally, without snapping to floor');
  for(let i=0;i<120 && win.Mounts.ridingDebug.jumping;i++) win.Mounts.updateMountedMovement(1/60);
  assert.equal(win.Mounts.ridingDebug.jumping,false);
  assert.equal(player.physicalFeetY,0);
  win.PlayerJump = terrain;
  // Check sustained neutral cruise at several update rates.
  function neutralCruise(fps) {
    input.x = 1; input.y = 0;
    mount.x = player.x = 20*T; mount.y = player.y = 10*T;
    for (let i = 0; i < 120; i++) win.Mounts.updateMountedMovement(1/60);
    const start = win.Mounts.ridingDebug.speedPxS;
    input.x = 0;
    for (let i = 0; i < 6*fps; i++) {
      if (mount.x > 65*T) mount.x = player.x = 20*T;
      win.Mounts.updateMountedMovement(1/fps);
    }
    assert(Math.abs(win.Mounts.ridingDebug.speedPxS-start)<1e-6, 'neutral cruise sustains speed at '+fps+' FPS');
    return start;
  }
  const cruise60 = neutralCruise(60);
  for (const fps of [30, 120]) assert(Math.abs(neutralCruise(fps)-cruise60)<1e-6);
}

// Shoulder-camera reins: left/right rotate the INTENDED heading ("where the mount is trying to go"); the body follows it
// through the same pathing as hands-free travel; straight forward alone aligns to the camera.
{
  const oldShoulder = deps.isShoulderSurfMode, oldCamera = deps.cameraFacingAngleRad;
  let cameraReads = 0, camAim = 0;
  deps.isShoulderSurfMode = () => true;
  deps.cameraFacingAngleRad = () => { cameraReads++; return camAim; }; // Forward steering and camera-aimed vaults may ask.
  const intent = () => win.Mounts.intendedHeading, body = () => win.Mounts.heading;
  const frame = () => {
    const x = mount.x, y = mount.y;
    win.Mounts.updateMountedMovement(1/60);
    const dx = mount.x - x, dy = mount.y - y;
    if (Math.hypot(dx, dy) > 1e-6) assert(Math.abs(deps.angleDiff(Math.atan2(dy, dx), body())) < 1e-8, 'travel always follows the body heading (no strafe)');
    if (mount.x < 15*T || mount.x > 65*T || mount.y < 5*T || mount.y > 11*T) { mount.x = player.x = 40*T; mount.y = player.y = 8*T; } // Stay in open ground: a wall would drain speed and change the turn rate.
  };
  const step = n => { for (let i = 0; i < n; i++) { camAim += 0.05; frame(); } }; // The camera sweeps constantly in every step.
  mount.x = player.x = 30*T; mount.y = player.y = 8*T;
  input.x = 0; input.y = 1; step(120); // Back reins stop it and reset the intent to the stopped body's bearing.
  input.x = 1; input.y = 0; step(15);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0, 'pure sideways reins cannot start stationary travel');
  input.x = .707; input.y = -.707; step(15);
  assert(win.Mounts.ridingDebug.speedPxS > 0, 'forward-diagonal reins start precision travel from rest');
  input.x = 0; input.y = 1; step(60);
  input.x = 0; input.y = -1; step(60);
  assert(win.Mounts.ridingDebug.speedPxS > 0, 'forward reins propel');
  assert(Math.abs(deps.angleDiff(intent(), camAim)) < 1e-8, 'held forward tracks the sweeping camera bearing');
  for (let i = 0; i < 180; i++) frame(); // Hold camera still while the speed-limited body catches up.
  assert(Math.abs(deps.angleDiff(body(), intent())) < 1e-8, 'body settles onto the camera bearing');
  for (const x of [-0.707, 0.707]) {
    const from = intent();
    input.x = x; input.y = -0.707; step(20);
    assert(deps.angleDiff(intent(), from) * x > 0, 'NW/NE steer toward that side');
    assert.equal(win.Mounts.ridingDebug.reinsHeld, true, 'and keep mount pathing out of it');
    assert.equal(win.Mounts.ridingDebug.followingPath, false);
    assert.equal(win.Mounts.ridingDebug.cameraAlignForward, false, 'only straight north aligns to the camera');
  }
  input.x = 0; input.y = 0; step(90);
  const h0 = intent();

  input.x = 1; input.y = 0; step(15); // Right rein.
  const turnedRight = deps.angleDiff(intent(), h0);
  assert(turnedRight > 0.5, 'a right rein rotates the intended heading to the right (' + turnedRight.toFixed(2) + ' rad)');
  assert(Math.abs(deps.angleDiff(intent(), body())) < 0.2, 'the body follows the intent, a frame or two behind');
  assert.equal(win.Mounts.ridingDebug.steeringOwner, 'reins');

  input.x = 0; input.y = 0; step(5);
  const held = intent();
  step(90);
  assert(Math.abs(deps.angleDiff(intent(), held)) < 1e-12, 'letting go keeps the intended heading exactly, while the camera sweeps');
  assert(Math.abs(deps.angleDiff(body(), held)) < 1e-3, 'and the body settles onto it');
  assert(win.Mounts.ridingDebug.speedPxS > 0, 'hands-free cruise continues on that heading');

  input.x = -1; step(15); // Left rein turns it back.
  assert(deps.angleDiff(intent(), held) < -0.5, 'a left rein rotates the intended heading to the left (delta ' + deps.angleDiff(intent(), held).toFixed(3) + ', speed ' + win.Mounts.ridingDebug.speedPxS.toFixed(0) + ', owner ' + win.Mounts.ridingDebug.steeringOwner + ')');

  // Analog throw scales the turn; the rest of the thumb's wobble is a deadzone.
  const turnAt = x => { input.x = 0; input.y = 0; step(5); const from = intent(); input.x = x; step(20); const delta = deps.angleDiff(intent(), from); input.x = 0; return delta; };
  const full = turnAt(1), half = turnAt(0.6), rest = turnAt(0.15);
  assert(Math.abs(rest) < 1e-12, 'a thumb resting inside the deadzone turns nothing');
  assert(half > 0.35 * full && half < 0.65 * full, 'a partial throw turns proportionally less (' + (half / full).toFixed(2) + ' of full)');
  input.x = 0.08; input.y = -0.9; step(30); // Small sideways thumb drift still counts as north.
  assert(Math.abs(deps.angleDiff(intent(), camAim)) < 1e-8, 'north octant aligns despite thumb drift');
  const oldKeyboard = deps.getKeyboardVector;
  deps.getKeyboardVector = () => ({ active: true, x: 0, y: -1 });
  input.x = 0; input.y = 0; step(30);
  assert(Math.abs(deps.angleDiff(intent(), camAim)) < 1e-8, 'keyboard W uses the same camera bearing');
  deps.getKeyboardVector = oldKeyboard;

  input.x = 0; input.y = 1; step(120);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0, 'back reins stop the mount');
  // A non-shoulder camera still owns the straight-forward command, even at a low analog throw.
  deps.isShoulderSurfMode = () => false;
  input.x = 0; input.y = -.1; step(1);
  assert(Math.abs(deps.angleDiff(intent(), camAim)) < 1e-8, 'low north input must not fall back to world-axis steering');
  assert.equal(win.Mounts.ridingDebug.cameraAlignForward, true);
  assert(Math.abs(player.inputX - Math.cos(camAim)) < 1e-8 && Math.abs(player.inputY - Math.sin(camAim)) < 1e-8, 'publish the actual world-space camera bearing');
  input.x = 0; input.y = 1; step(120);
  assert.equal(win.Mounts.ridingDebug.speedPxS, 0, 'back braking remains unchanged in other camera modes');
  input.x = 0; input.y = 0;
  deps.isShoulderSurfMode = oldShoulder; deps.cameraFacingAngleRad = oldCamera;
  mount.x = player.x = 30*T; mount.y = player.y = 8*T;
}

// The shoulder camera follows the INTENDED heading (js/mounted-camera-follow.js): a turn shifts the view, free-look stays an
// offset from the heading, and nothing the body does on its own can swing it. Real mount and real follower together.
{
  const followCtx = vm.createContext({ window: win, Math, console });
  vm.runInContext(read('docs/js/mounted-camera-follow.js'), followCtx);
  let azimuthOffsetDeg = 0, gameplayCamera = true, perspectiveResets = 0;
  const wrap = d => { let r = d % 360; if (r > 180) r -= 360; if (r <= -180) r += 360; return r; };
  win.MountedCameraFollow.init({
    isGameplayCamera: () => gameplayCamera,
    getAzimuthOffsetDeg: () => azimuthOffsetDeg, setAzimuthOffsetDeg: d => { azimuthOffsetDeg = d; },
    wrapAzimuthDeg: wrap, angleDiff: deps.angleDiff, invalidatePerspective: () => { perspectiveResets++; },
  });
  const cameraYawDeg = () => -azimuthOffsetDeg - 90; // Same convention as cameraFacingAngleRad(): facing = -azimuth - 90deg.
  const lookOffsetDeg = () => wrap(cameraYawDeg() - win.Mounts.intendedHeading * 180 / Math.PI); // The camera relative to the heading.
  const oldShoulder = deps.isShoulderSurfMode, oldCamera = deps.cameraFacingAngleRad;
  deps.isShoulderSurfMode = () => true;
  deps.cameraFacingAngleRad = () => cameraYawDeg() * Math.PI / 180;
  const step = (n, dt = 1/60) => { for (let i = 0; i < n; i++) { win.Mounts.updateMountedMovement(dt); win.MountedCameraFollow.sync(dt); } };
  mount.x = player.x = 30*T; mount.y = player.y = 8*T;
  input.x = 0; input.y = -1; step(40); // Baseline ride and cruise.
  azimuthOffsetDeg = 25; // Manual free-look, off to one side.
  win.MountedCameraFollow.sync(1/60);
  const lookBefore = lookOffsetDeg();
  assert(Math.abs(wrap(azimuthOffsetDeg - 25)) < 1e-6, 'the follower never recenters on its own');

  input.x = 1; input.y = 0; step(60); // Turn right for a second.
  input.x = 0; input.y = 0; step(40); // Let the eased follow settle.
  assert(Math.abs(wrap(lookOffsetDeg() - lookBefore)) < 0.6, 'a turn shifts the view with it and keeps the free-look offset');
  assert(perspectiveResets > 0, 'camera perspective cache is invalidated while following');

  input.x = -1; step(60); input.x = 0; step(40); // Left, through the +-PI seam too.
  assert(Math.abs(wrap(lookOffsetDeg() - lookBefore)) < 0.6, 'the follow survives the angle seam and left turns');

  // Free inspection: the player looks around with the mount holding course; the follower adds nothing.
  const heldIntent = win.Mounts.intendedHeading;
  azimuthOffsetDeg = wrap(azimuthOffsetDeg + 90); win.MountedCameraFollow.sync(1/60);
  const inspected = azimuthOffsetDeg;
  step(60);
  assert(Math.abs(wrap(azimuthOffsetDeg - inspected)) < 0.02, 'looking around while the mount holds course is never undone (drifted ' + wrap(azimuthOffsetDeg - inspected).toExponential(2) + 'deg)'); // Only the eased follower's settled remainder (~1e-6 rad) may move it.
  assert(Math.abs(deps.angleDiff(win.Mounts.intendedHeading, heldIntent)) < 1e-12, 'and never steers it');
  input.x = 0; input.y = -1; step(20);
  assert(Math.abs(lookOffsetDeg()) < 1e-6, 'forward aligns the intended heading to the actual camera');
  assert(Math.abs(wrap(azimuthOffsetDeg - inspected)) < 0.02, 'forward alignment must not rotate the camera back');
  assert.equal(win.MountedCameraFollow.debug().active, true, 'alignment is active gameplay follow');
  assert.equal(win.MountedCameraFollow.debug().pendingDeg, 0, 'no delayed camera turn remains after alignment');
  input.y = 0;

  // A camera-aimed vault snaps the intent onto the camera bearing: that must not swing the view.
  deps.cameraFacingAngleRad = () => win.Mounts.heading + 0.7;
  const yawBeforeVault = azimuthOffsetDeg;
  assert(win.Mounts.jumpMount(), 'a camera-aimed vault begins');
  win.MountedCameraFollow.sync(1/60);
  assert(Math.abs(wrap(azimuthOffsetDeg - yawBeforeVault)) < 1e-6, 'committed vault heading snap does not turn the view');
  for (let i = 0; i < 240 && win.Mounts.ridingDebug.jumping; i++) { win.Mounts.updateMountedMovement(1/60); win.MountedCameraFollow.sync(1/60); }

  // Actual mount path following can rewrite its intended heading without moving the camera.
  input.x = 0; input.y = 0; step(60);
  const priorPathFollow = win.PathFollow;
  const autoTurn = win.Mounts.intendedHeading + Math.PI/2;
  const beforeAutoYaw = azimuthOffsetDeg;
  win.PathFollow = {reset(){}, isPathTile:()=>true, course:()=>autoTurn};
  step(60);
  assert.equal(win.Mounts.ridingDebug.steeringOwner, 'path');
  assert(Math.abs(deps.angleDiff(win.Mounts.intendedHeading, autoTurn)) < 1e-6,'route turns the mount');
  assert(Math.abs(wrap(azimuthOffsetDeg - beforeAutoYaw)) < 0.02,'autonomous route bend never turns the view');
  win.PathFollow = priorPathFollow;
  step(30);
  assert(Math.abs(wrap(azimuthOffsetDeg - beforeAutoYaw)) < 0.02,'no delayed camera catch-up after the route ends');

  // Scripted/menu camera owners keep their own yaw; returning does not catch up.
  gameplayCamera = false;
  const scripted = azimuthOffsetDeg;
  input.x = 0; input.y = -1; step(1); // Rebase is consumed even when the camera has another owner.
  assert.equal(win.Mounts.consumeHeadingRebase(), false, 'a non-gameplay camera cannot leave a stale alignment signal');
  input.x = 1; input.y = 0; step(30);
  assert.equal(azimuthOffsetDeg, scripted, 'a scripted camera owner is never rotated');
  gameplayCamera = true; input.x = 0; step(10);
  assert.equal(azimuthOffsetDeg, scripted, 'returning from a scripted camera rebases without a catch-up turn');
  const dbg = win.MountedCameraFollow.debug();
  assert(dbg.rebases >= 1 && typeof dbg.appliedDeg === 'number');
  deps.isShoulderSurfMode = oldShoulder; deps.cameraFacingAngleRad = oldCamera;
  input.x = 0; input.y = 0;
  mount.x = player.x = 30*T; mount.y = player.y = 8*T;
  assert(/MountedCameraFollow\?\.sync\(dt\)/.test(read('docs/game.js')), 'game.js drives the follower after movement');
  assert(read('docs/js/pixel-probe.js').includes('cameraAlign=${!!mountedRide.cameraAlignForward} reinsHeld=${!!mountedRide.reinsHeld}'), 'copyable Pixel Probe exposes both new steering decisions');
  assert(/mounted-camera-follow\.js\?v=[A-Za-z0-9_-]+/.test(read('docs/js/bootstrap/classic-groups/pre-game-services.js')), 'the follower is loaded');
}

// Dismounting mid-jump releases visual hop state immediately, without losing the rider/mount transition.
assert.equal(win.Mounts.jumpMount(), true, 'manual hop begins before dismount');
assert.equal(win.Mounts.ridingDebug.jumping, true);
win.Mounts.toggleMount();
assert.equal(win.Mounts.rideState, 'dismountingDown');
assert.equal(win.Mounts.ridingDebug.coasting, false, 'dismount never exposes stale mount coasting diagnostics');
win.Mounts.updateMountRide(0);
assert.equal(mountHudClasses.has('with-mounted-wheat'), false, 'dismount removes the wheat-only player-vitals visibility override');
assert.equal(mount._mountHop, null, 'dismount cancels an in-progress rock hop');
assert.equal(mount._banditLungeHopCurrent, 0, 'dismount clears airborne visual offset');
assert.equal(mount._mountVaultPitch, 0, 'dismount clears pitch immediately');

console.log('mounted wheat, whistles, rock and boulder collision, device input, dismount and animal exertion checks passed');
