#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/combat/ranged-camera-focus.js', 'utf8');
const loader = fs.readFileSync('docs/js/combat/combat-config-loader.js', 'utf8');
const directionFixture = {}; // Load the real bridge's pure direction solver without wrapping the focus test's fake Combat.
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-camera-alignment-bridge.js','utf8'), {window:directionFixture,console});


assert.match(loader, /ranged-camera-focus\.js\?v=[A-Za-z0-9_.-]+[\s\S]*HobunjiRangedCameraFocus\?\.version\) >= (?:1[5-9]|[2-9]\d)/, 'loader requires camera-focus surface targeting API');
assert.doesNotMatch(loader, /attack-camera-player-root/, 'obsolete player-root camera hook stays removed');
assert.match(source, /change-driven-persistent-cache/, 'combat aim advertises persistent change-driven caching');
assert.match(source, /intersectSurfaceCandidates\(root, ignoredRoots, localHits\)/, 'scene roots remain isolated so one bad root cannot abort the frame');
assert.match(source, /invalidateAimTarget/, 'aim cache has explicit event-driven invalidation');
assert.doesNotMatch(source, /SURFACE_RAY_CACHE_MS/, 'time-based per-frame surface-cache expiry is gone');
assert.match(source, /Deliberately do not resolve\/raycast the combat target here/, 'per-frame focus update explicitly does not resolve the 3D target');
assert.match(source, /interactionTargetMeleeHit/, 'actual player melee collision receives shared interaction-target direction');
assert.doesNotMatch(source, /PerspectiveCamera/, 'combat aim never hooks the camera class');
assert.doesNotMatch(source, /prototype\.lookAt/, 'combat aim never replaces camera lookAt');
assert.doesNotMatch(source, /this\.position\.set/, 'combat aim never writes camera position');
assert.doesNotMatch(source, /mode\.distanceTiles\s*=\s*next/, 'ranged focus never dollies the shoulder camera, avoiding reticle parallax');
assert.match(source, /mode\.fovDeg\s*=\s*next/, 'ranged focus zooms optically through the native shoulder FOV');
assert.match(source, /camera\.fov\s*=\s*next[\s\S]*camera\.updateProjectionMatrix/, 'ranged focus applies each eased FOV sample directly to the live camera projection');
assert.doesNotMatch(source, /settingRangedFocusShoulderOffsetH/, 'ranged focus no longer invents a second horizontal shoulder preset');
assert.doesNotMatch(source, /dispatchHorizontal|slider\.dispatchEvent/, 'ranged focus cannot quantize camera motion through the 0.05-step Settings slider');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.x = x; this.y = y; this.z = z; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  addScaledVector(v, s) { this.x += v.x * s; this.y += v.y * s; this.z += v.z * s; return this; }
  sub(v) { this.x -= v.x; this.y -= v.y; this.z -= v.z; return this; }
  lengthSq() { return this.x * this.x + this.y * this.y + this.z * this.z; }
  normalize() {
    const length = Math.sqrt(this.lengthSq()) || 1;
    this.x /= length; this.y /= length; this.z /= length;
    return this;
  }
}

function isDescendant(object, root) {
  let node = object;
  while (node) {
    if (node === root) return true;
    node = node.parent || null;
  }
  return false;
}

let rootRaycasts = 0;
let sceneHits = [];
class Raycaster {
  constructor() { this.ray = { origin: new Vector3(), direction: new Vector3() }; this.near = 0; this.far = Infinity; }
  set(origin, direction) { this.ray.origin = origin.clone(); this.ray.direction = direction.clone(); return this; }
  intersectObject(root, recursive, target = []) {
    rootRaycasts++;
    if (root?.throwRaycast) throw new Error('synthetic malformed raycast root');
    for (const hit of sceneHits) {
      if ((hit.object === root || (recursive && isDescendant(hit.object, root))) && hit.distance >= this.near && hit.distance <= this.far) target.push(hit);
    }
    return target;
  }
}

let now = 1000;
let heldMode = 'tool';
let activeTool = 'ranged';
let equipped = 'crossbow';
let loaded = true;
let thrownCharge = null;
let horizontalSliderValue = 0.60;
let verticalSliderValue = -0.20;
let sliderDispatches = 0;
let projectionUpdates = 0;
const activeCamera = { fov: 55, updateProjectionMatrix() { projectionUpdates++; } };
let injectedRangedDeps = null;
let lastRangedVisual = null;
let lastMeleeHitOptions = null;
let effectiveMeleeTarget = null; // Mutable context-aware bridge snapshot used to prove focus consumes staged/lunge ownership without guessing from hit-test numbers.
let interactionOrigin = { x: 0, y: 1, z: 3 };
let interactionDirection = { x: 1, y: 0, z: 0 };
const player = { x: 128, y: 192, angle: 0 };
const targetActor = { x: 400, y: 192, id: 'dummy' };

const avatarRoot = { name: 'player-avatar', parent: null, visible: true, userData: { handAttachY: 0.45 } };
const playerMesh = { isMesh: true, name: 'player-body', parent: avatarRoot, visible: true, material: { visible: true, opacity: 1 } };
const debugMesh = { isMesh: true, name: 'debug-helper-plane', parent: null, visible: true, material: { visible: true, opacity: 1 } };
const badRoot = { isMesh: true, name: 'broken-root', parent: null, visible: true, throwRaycast: true };
const wallMesh = { isMesh: true, name: 'farm-wall', parent: null, visible: true, material: { visible: true, opacity: 1 } };
const scene = { children: [debugMesh, avatarRoot, badRoot, wallMesh] };
sceneHits = [
  { object: debugMesh, distance: 4, point: new Vector3(4, 2.4, 3) },
  { object: playerMesh, distance: 5, point: new Vector3(5, 2.7, 3) },
  { object: wallMesh, distance: 6, point: new Vector3(6, 3, 3) },
];

function makeSlider(readValue, writeValue) {
  const listeners = new Map(); // Used only by this harness to detect any forbidden synthetic shoulder-setting writes.
  return {
    get value() { return String(readValue()); },
    set value(value) { writeValue(Number(value)); },
    addEventListener(type, fn) { listeners.set(type, fn); },
    dispatchEvent(event) {
      sliderDispatches++;
      listeners.get(event.type)?.(event);
      return true;
    },
  };
}
const horizontalSlider = makeSlider(() => horizontalSliderValue, value => { horizontalSliderValue = value; });
const verticalSlider = makeSlider(() => verticalSliderValue, value => { verticalSliderValue = value; });

const windowListeners = new Map();
function addWindowListener(type, fn) {
  if (!windowListeners.has(type)) windowListeners.set(type, []);
  windowListeners.get(type).push(fn);
}
function dispatchWindow(type, detail = null) {
  for (const fn of windowListeners.get(type) || []) fn({ type, detail });
}

const logs = [];
let combatDeps = null;
const Combat = {
  deps: null,
  loadout: { getSlot: () => 'swingCombo' },
  comboData: {
    swingCombo: [{ rangeMul: 1 }, { rangeMul: 1.05 }, { rangeMul: 1.15 }],
    RANGE_SCALE: 0.6,
  },
  init(deps) { this.deps = deps; combatDeps = deps; return true; },
  meleeHit(attacker, target, options) { lastMeleeHitOptions = options; return true; },
};

const windowStub = {
  THREE: { Vector3, Raycaster },
  addEventListener: addWindowListener,
  SCRATCHBONES_CONFIG: { game: { camera: { modes: { shoulderSurf: { distanceTiles: 2.6, fovDeg: 55 } } } } },
  GridTileAccessors: { getActiveScene: () => scene },
  Combat,
  HobunjiCombatCameraAlignment: {
    meleeHitTarget: () => effectiveMeleeTarget,
    resolveCommittedDirection: directionFixture.HobunjiCombatCameraAlignment.resolveCommittedDirection,
  },
  CombatProgression: { getEffects: () => ({ stats: {} }) },
  RangedWeapons: {
    config: {
      torch: { rangedType: 'thrown', rangeTiles: 7 },
      crossbow: { rangedType: 'crossbow', rangeTiles: 9 },
      scatterbow: { rangedType: 'scatterbow', rangeTiles: 6.5 },
      blowgun: { rangedType: 'blowgun', rangeTiles: 8 },
      kylie: { rangedType: 'thrown', rangeTiles: 7 },
    },
    init(deps) { injectedRangedDeps = deps; },
    equippedRangedKey: () => equipped,
    isLoaded: () => loaded,
    playerIdlePose: () => ({ x: 0.23, y: 0.08, z: 0.14, pitch: 16, yaw: 65, bodyYaw: -52, roll: 11, scale: 1.77 }),
    actorHitbox: actor => ({ center: actor === player ? new Vector3(player.x / 64, 0.5, player.y / 64) : new Vector3(6, 0.5, 3) }),
    update() {},
  },
  HobunjiRangedWeaponArchetypes: {
    debugSnapshot: () => ({ thrownCharge }),
    activeThrownChargeItemKey: () => thrownCharge?.itemKey || null,
  },
  __farmLog: message => logs.push(message),
};

const context = {
  window: windowStub,
  document: {
    readyState: 'complete',
    getElementById: id => id === 'settingShoulderSurfOffsetH' ? horizontalSlider : id === 'settingShoulderSurfOffsetV' ? verticalSlider : null,
    addEventListener() {},
    createElement: undefined,
  },
  Event: class Event { constructor(type, opts = {}) { this.type = type; Object.assign(this, opts); } },
  Math,
  Date,
  performance: { now: () => now },
  console,
};
vm.runInNewContext(source, context, { filename: 'ranged-camera-focus.js' });

const deps = {
  TILE: 64,
  player,
  getHeldMode: () => heldMode,
  getActiveTool: () => activeTool,
  getActorWorldY: () => 0,
  worldSurfaceY: () => 0,
  getActiveScene: () => scene,
  getPlayerInteractionRay: () => ({ origin: interactionOrigin, direction: interactionDirection }),
  getPlayerAimRay: () => ({ origin: interactionOrigin, direction: interactionDirection }),
  getPlayerAimPitch: () => 0,
  getActiveCamera: () => activeCamera,
  getHeldRangedWorldTransform: () => ({ position: { x: player.x / 64 + 0.35, y: 0.9, z: player.y / 64 - 0.2 } }),
  getPlayerMeleeAimDirection: () => ({ x: 0, y: 0, z: 1 }),
  getPlayerMeleeAimPitch: () => 0,
  currentWeaponKey: () => 'hatchet',
  currentComboAbilityId: () => 'swingCombo',
  weaponAbility: () => ({ rangePx: 64 * 1.05 }),
  toolHolder: () => null,
  triggerWeaponSwingVisual() {},
  triggerWeaponHoldVisual() {},
  beginCombatLunge() {},
};

// Combat.init is the event boundary for the melee wrappers; no per-frame retry is needed.
windowStub.Combat.init(deps);
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().combatInitBridgeInstalled, true, 'Combat.init bridge is installed before game setup');

windowStub.RangedWeapons.init({
  ...deps,
  getPlayerAvatarGroup: () => avatarRoot,
  getEquippedRangedKey: () => equipped,
  triggerRangedWeaponVisual: (durationS, options) => { lastRangedVisual = { durationS, options }; },
});
assert(injectedRangedDeps, 'wrapped ranged init still reaches the original initializer');

// First resolution performs one scene scan and still isolates malformed roots.
let rangedTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(rangedTarget.source, 'interaction-first-surface');
assert.equal(rangedTarget.surfaceName, 'farm-wall');
assert.equal(rangedTarget.point.x, 6);
assert(logs.some(line => line.includes('[combat-aim] surface-ray-root skipped broken-root')), 'bad root is reported without escaping into game loop');
let perf = windowStub.HobunjiRangedCameraFocus.aimPerformance();
assert.equal(perf.surfaceRaycasts, 1, 'first target performs one expensive scene scan');
assert.equal(perf.targetResolves, 1, 'first target is resolved once');
const rootCallsAfterFirstResolve = rootRaycasts;

// Repeated requests and hundreds of ordinary update frames must not reraycast a stationary aim.
for (let i = 0; i < 20; i++) windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
for (let i = 0; i < 240; i++) {
  now += 1000 / 60;
  windowStub.RangedWeapons.update(1 / 60);
}
assert.equal(rootRaycasts, rootCallsAfterFirstResolve, 'stationary aim performs zero additional scene-root raycasts across 240 update frames');
perf = windowStub.HobunjiRangedCameraFocus.aimPerformance();
assert.equal(perf.surfaceRaycasts, 1, 'surface raycast count stays flat while inputs are unchanged');
assert(perf.targetCacheHits >= 20, 'repeated target consumers are served from persistent target cache');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().aimUpdateMode, 'change-driven-persistent-cache');

// Tiny camera jitter under the authored quantum stays cached.
interactionDirection = { x: 1, y: 0.0003, z: 0 };
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, 1, 'sub-threshold camera jitter does not reraycast');

// Material camera movement invalidates the ray signature and performs exactly one fresh scan.
interactionDirection = { x: 0.98, y: 0.20, z: 0 };
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, 2, 'material camera aim change refreshes the scene ray once');
const scansAfterCameraMove = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansAfterCameraMove, 'new camera aim remains cached after refresh');

// Player movement rebuilds convergence from the new muzzle without rescanning unchanged scene/ray geometry.
interactionDirection = { x: 1, y: 0, z: 0 };
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
const scansBeforePlayerMove = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
const resolvesBeforePlayerMove = windowStub.HobunjiRangedCameraFocus.aimPerformance().targetResolves;
player.x += 2; // 2 px = 0.03125 world tiles, above the 0.02 material-motion threshold.
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
perf = windowStub.HobunjiRangedCameraFocus.aimPerformance();
assert.equal(perf.surfaceRaycasts, scansBeforePlayerMove, 'player movement reuses unchanged camera-ray surface hits');
assert.equal(perf.targetResolves, resolvesBeforePlayerMove + 1, 'player movement rebuilds only muzzle-to-target convergence');

// A ray that keeps moving right after a scan reuses that scan until the
// rescan interval passes, instead of a full scene scan every frame.
{
  now += 1000;
  const scansBefore = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
  interactionDirection = { x: 0.97, y: 0.24, z: 0 };
  windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBefore + 1, 'moved ray scans once');
  interactionDirection = { x: 0.96, y: 0.28, z: 0 };
  now += 1000 / 60;
  windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  let p = windowStub.HobunjiRangedCameraFocus.aimPerformance();
  assert.equal(p.surfaceRaycasts, scansBefore + 1, 'ray moving again within the rescan interval reuses the last scan');
  assert(p.surfaceRescansDeferred >= 1, 'deferred rescans are visible in aimPerformance');
  now += windowStub.HobunjiRangedCameraFocus.tuning.surfaceRescanMinIntervalMs;
  windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBefore + 2, 'moved ray rescans once the interval has passed');
  interactionDirection = { x: 0.95, y: 0.31, z: 0 };
  dispatchWindow('hobunji-world-object-change');
  windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBefore + 3, 'explicit invalidation bypasses the rescan interval');
  interactionDirection = { x: 1, y: 0, z: 0 };
  now += 1000;
  windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
}

// A scene-root change invalidates surface geometry once the rescan interval allows.
const scansBeforePlayerMove2 = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
now += 1000;
const extraRoot = { name: 'new-world-root', parent: null, visible: true };
scene.children.push(extraRoot);
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBeforePlayerMove2 + 1, 'scene root-count change performs one new scene scan');

// Explicit world mutation invalidation is also event-driven and forces one surface refresh.
const scansBeforeWorldEvent = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
dispatchWindow('hobunji-world-object-change');
windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBeforeWorldEvent + 1, 'world-object event forces one fresh surface scan');
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().lastInvalidation, 'hobunji-world-object-change');

// The ranged ray converges from the exact held projectile origin onto the first surface under the reticle.
const sharedRay = injectedRangedDeps.getPlayerAimRay();
assert(Math.abs(sharedRay.origin.x - (player.x / 64 + 0.35)) < 1e-9, 'ranged ray starts at the live held projectile origin');
assert(Math.abs(sharedRay.origin.y - 0.9) < 1e-9, 'ranged ray preserves held-projectile launch height');
assert(Math.abs(sharedRay.origin.z - (player.y / 64 - 0.2)) < 1e-9, 'ranged ray preserves held-projectile shoulder offset');
assert(sharedRay.direction.x > 0.7, 'ranged shot still points toward the reticle surface point');

function settle(frames = 120) {
  for (let i = 0; i < frames; i++) {
    now += 1000 / 60;
    windowStub.RangedWeapons.update(1 / 60);
  }
}

// Ready zoom remains continuous while the native melee/Combat H+V framing is left untouched.
horizontalSliderValue = 0.60;
verticalSliderValue = -0.20;
windowStub.RangedWeapons.update(1 / 60);
windowStub.RangedWeapons.update(1 / 60);
assert.equal(windowStub.SCRATCHBONES_CONFIG.game.camera.modes.shoulderSurf.distanceTiles, 2.6, 'loaded crossbow must not dolly the shoulder camera toward the player');
assert(windowStub.SCRATCHBONES_CONFIG.game.camera.modes.shoulderSurf.fovDeg < 55, 'loaded crossbow optically zooms around the already-centered reticle ray');
assert.equal(activeCamera.fov, windowStub.SCRATCHBONES_CONFIG.game.camera.modes.shoulderSurf.fovDeg, 'live camera receives the exact continuous FOV sample');
assert(projectionUpdates > 0, 'smooth focus refreshes the live projection as eased FOV changes');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().cameraMutation, 'native-shoulder-fov-optical-zoom+native-combat-offsets', 'ranged focus reports optical zoom plus untouched native Combat framing');
assert.equal(horizontalSliderValue, 0.60, 'ranged focus preserves the melee Combat horizontal offset exactly');
assert.equal(verticalSliderValue, -0.20, 'ranged focus preserves the melee Combat vertical offset exactly');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().combatOffsets.horizontal, 0.60, 'debug snapshot reports native Combat horizontal framing');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().combatOffsets.vertical, -0.20, 'debug snapshot reports native Combat vertical framing');
settle(120);
const dispatchesAtSettledFocus = sliderDispatches;
const scansAtSettledFocus = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
settle(240);
assert.equal(sliderDispatches, dispatchesAtSettledFocus, 'settled focus emits zero synthetic shoulder-slider input events');
assert.equal(sliderDispatches, 0, 'ranged focus never writes either shoulder offset slider');
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansAtSettledFocus, 'settled focus emits zero continuing scene raycasts');

// Camera focus now owns aim convergence/FOV only; game.js owns all ranged pose orbit rotation.
const scansBeforePose = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
const authoredPose = windowStub.RangedWeapons.playerIdlePose('crossbow');
assert.equal(authoredPose.pitch, 16, 'camera focus must leave the authored crossbow pose untouched for game.js to orient exactly once');
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBeforePose, 'reading the authored ranged pose performs no extra target scan');
const authoredFirePose = {
  neutral: { y: 0.08, z: 0.14, pitch: 16 },
  windup: { y: 0.14, z: 0.11, pitch: -9 },
  strike: { y: 0.11, z: 0.12, pitch: -9 },
};
injectedRangedDeps.triggerRangedWeaponVisual(1, { pose: authoredFirePose });
assert.equal(lastRangedVisual?.options?.pose, authoredFirePose, 'camera focus forwards ranged fire poses without mutating animation positions or rotations');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().animationPitchOwner, 'game.js species-scale-then-camera-orbit');

// Melee range changes invalidate only target convergence; unchanged camera ray keeps the surface scan cached.
activeTool = 'weapon';
interactionDirection = { x: 1, y: 0, z: 0 };
windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('test-melee-reset', true);
let meleeTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(meleeTarget.mode, 'melee');
assert.equal(meleeTarget.source, 'interaction-range-fallback', 'idle short combo cannot select wall outside reach');
const scansBeforeWindup = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
const resolvesBeforeWindup = windowStub.HobunjiRangedCameraFocus.aimPerformance().targetResolves;
combatDeps.triggerWeaponSwingVisual(0.5, { coneRangePx: 64 * 4.5, coneAngle: player.angle });
meleeTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
perf = windowStub.HobunjiRangedCameraFocus.aimPerformance();
assert.equal(meleeTarget.source, 'interaction-first-surface', 'windup immediately switches to its real attack reach');
assert.equal(perf.surfaceRaycasts, scansBeforeWindup, 'attack-range change does not rescan unchanged scene/ray');
assert.equal(perf.targetResolves, resolvesBeforeWindup + 1, 'attack-range change rebuilds target convergence once');
windowStub.Combat.meleeHit(player, targetActor, { rangePx: 64 * 4.5, halfConeRad: 0.4, yaw: Math.PI / 2, pitch: 0 });
assert(lastMeleeHitOptions.direction.x > 0.7, 'actual melee collision still receives shared 3D target direction');

// Once a lunge commits an exact reticle point, strike collision must keep using
// that frozen endpoint from the player's new origin rather than recomputing the horizon.
effectiveMeleeTarget = {
  point: { x: 4, y: 1, z: 2 },
  source: 'screen-reticle-box3',
  targetId: 'dummy',
  rayDistance: 4,
};
const committedTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(committedTarget.source, 'screen-reticle-box3', 'melee aim reports the frozen reticle endpoint while the attack is active');
assert.equal(committedTarget.point.x, 4);
windowStub.Combat.meleeHit(player, targetActor, { rangePx: 64 * 4.5, halfConeRad: 0.4, yaw: Math.PI / 2, pitch: 0 });
const committedDx = 4 - player.x / 64;
const committedDy = 1 - 0.5;
const committedDz = 2 - player.y / 64;
const committedLength = Math.hypot(committedDx, committedDy, committedDz);
assert(Math.abs(lastMeleeHitOptions.direction.x - committedDx / committedLength) < 1e-9, 'strike X direction re-roots toward the frozen point');
assert(Math.abs(lastMeleeHitOptions.direction.y - committedDy / committedLength) < 1e-9, 'strike pitch re-roots toward the frozen point');
assert(Math.abs(lastMeleeHitOptions.direction.z - committedDz / committedLength) < 1e-9, 'strike Z direction re-roots toward the frozen point');

// A strike that overruns its exact reticle point must not look behind itself.
effectiveMeleeTarget.forwardDirection={x:1,y:0,z:0};
const preOvershootX=player.x; // Restore the position for the later live HUD probe.
player.x=5*64;
windowStub.Combat.meleeHit(player,targetActor,{rangePx:64*4.5,halfConeRad:.4,yaw:Math.PI/2,pitch:0});
assert.equal(lastMeleeHitOptions.direction.x,1,'actual committed melee strike remains forward after overshooting');
assert.equal(lastMeleeHitOptions.direction.y,0);
assert.equal(lastMeleeHitOptions.direction.z,0);
player.x=preOvershootX;


// Read-only HUD/reach probes supply their own live direction and debug:false.
// They must not be redirected toward the frozen attack endpoint.
const probeDirection = { x: 0, y: 0, z: 1 };
windowStub.Combat.meleeHit(player, targetActor, {
  rangePx: 64 * 4.5,
  halfConeRad: 0.4,
  direction: probeDirection,
  debug: false,
});
assert.equal(lastMeleeHitOptions.direction.x, 0, 'explicit melee probe X remains live instead of inheriting attack commit');
assert.equal(lastMeleeHitOptions.direction.y, 0, 'explicit melee probe Y remains live instead of inheriting attack commit');
assert.equal(lastMeleeHitOptions.direction.z, 1, 'explicit melee probe Z remains live instead of inheriting attack commit');
effectiveMeleeTarget = null;

// Other ranged archetypes retain readiness behavior.
activeTool = 'ranged';
for (const itemKey of ['scatterbow', 'blowgun']) {
  equipped = itemKey;
  loaded = true;
  windowStub.RangedWeapons.update(1 / 60);
  const state = windowStub.HobunjiRangedCameraFocus.snapshot();
  assert.equal(state.active, true, `${itemKey} focuses while loaded`);
  assert.equal(state.reason, 'loaded', `${itemKey} reports loaded focus reason`);
}

equipped = 'crossbow';
loaded = false;
settle();
assert.equal(windowStub.SCRATCHBONES_CONFIG.game.camera.modes.shoulderSurf.distanceTiles, 2.6, 'camera distance remains untouched after shot');
assert(Math.abs(windowStub.SCRATCHBONES_CONFIG.game.camera.modes.shoulderSurf.fovDeg - 55) < 0.01, 'authored FOV restores after shot');
assert.equal(horizontalSliderValue, 0.60, 'ordinary Combat horizontal offset never changed during the shot');
assert.equal(verticalSliderValue, -0.20, 'ordinary Combat vertical offset never changed during the shot');
assert(Math.abs(activeCamera.fov - 55) < 0.01, 'live camera FOV restores smoothly after shot');

equipped = 'kylie';
thrownCharge = { itemKey: 'kylie', startedAt: 10 };
windowStub.RangedWeapons.update(1 / 60);
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().reason, 'thrown-windup');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().active, true);
thrownCharge = null;
windowStub.RangedWeapons.update(1 / 60);
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().active, false, 'releasing thrown weapon ends tight focus');

// Real focus module must resolve a torch against the same surface with a different combat slot equipped.
{
  let torchHeld = true; // Controls the input owner independently of ranged equipment.
  const muzzle = {x:2.5,y:1.5,z:3};
  activeTool='adventuring'; equipped='crossbow'; loaded=true;
  interactionDirection={x:1,y:0,z:0};
  windowStub.AdventuringTools={isThrowAiming:()=>torchHeld,isHoldingTorch:()=>true,getThrowAimOrigin:()=>muzzle};
  windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('torch-test',true);
  const scans=windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
  windowStub.RangedWeapons.update(1/60);
  const focus=windowStub.HobunjiRangedCameraFocus.snapshot();
  assert.equal(focus.itemKey,'torch'); assert.equal(focus.reason,'thrown-windup'); assert.equal(focus.active,true);
  assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts,scans,'focus tick itself does not raycast');
  const target=windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  assert.equal(target.itemKey,'torch'); assert.equal(target.surfaceName,'farm-wall'); assert.equal(target.attackOrigin.x,muzzle.x);
  torchHeld=false; windowStub.RangedWeapons.update(1/60);
  assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().active,false,'release ignores loaded stowed crossbow');
  assert.equal(windowStub.HobunjiRangedCameraFocus.interactionAimTarget(),null);
  const releaseTarget=windowStub.HobunjiRangedCameraFocus.rangedInteractionAimTarget('torch',muzzle);
  assert.equal(releaseTarget.surfaceName,'farm-wall','actual strike resolves even after held input ends');
  delete windowStub.AdventuringTools;
}

// The shoulder game also supplies a far perspective point for stable body/head/melee
// facing. Ranged fire must deliberately ignore that horizon point when a real
// camera-ray surface exists, while melee continues to use the shared point.
activeTool = 'ranged';
equipped = 'crossbow';
loaded = true;
interactionDirection = { x: 1, y: 0, z: 0 };
const perspectivePoint = { x: 18, y: 4.25, z: -2 }; // Horizon endpoint retained for non-ranged consumers.
const scansBeforePerspectivePoint = windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts;
windowStub.RangedWeapons.init({
  ...deps,
  getPlayerAvatarGroup: () => avatarRoot,
  getEquippedRangedKey: () => equipped,
  getPlayerPerspectiveTarget: () => ({
    point: perspectivePoint,
    cameraRay: { origin: interactionOrigin, direction: interactionDirection },
    rayDistance: 24,
  }),
  triggerRangedWeaponVisual: (durationS, options) => { lastRangedVisual = { durationS, options }; },
});
const perspectiveTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(perspectiveTarget.source, 'interaction-first-surface', 'ranged aim prefers the real reticle surface over the horizon point');
assert.equal(perspectiveTarget.surfaceName, 'farm-wall');
assert.equal(perspectiveTarget.point.x, 6);
assert.equal(windowStub.HobunjiRangedCameraFocus.aimPerformance().surfaceRaycasts, scansBeforePerspectivePoint + 1,
  'ranged re-init invalidates and resolves the reticle surface exactly once');
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().aimAlignment, 'ranged-reticle-first-surface+melee-frozen-reticle-then-perspective');

// Ranged convergence starts at the offset held weapon, so the chosen surface
// must be something a shot can meaningfully converge on: cosmetic billboards
// (grass/rain/popups) never count, and nothing closer than the minimum
// convergence distance may swing the shot sideways.
{
  const grassMesh = { isMesh: true, name: '', parent: null, visible: true, userData: { isBillboard: true }, material: { visible: true, opacity: 1 } };
  const petMesh = { isMesh: true, name: 'dabinggi-hound_front_plane', parent: null, visible: true, material: { visible: true, opacity: 1 } };
  const savedHits = sceneHits;
  scene.children.push(grassMesh, petMesh);
  sceneHits = [
    { object: petMesh, distance: 3.2, point: new Vector3(3.2, 1, 3) }, // ~0.9 tiles past the held origin
    { object: grassMesh, distance: 5, point: new Vector3(5, 1, 3) }, // far enough, but a grass billboard
    { object: wallMesh, distance: 6, point: new Vector3(6, 3, 3) },
  ];
  windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('test-ranged-convergence', true);
  const convergeTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  assert.equal(convergeTarget.surfaceName, 'farm-wall', 'ranged aim skips near-muzzle surfaces and cosmetic billboards');
  scene.children.splice(scene.children.indexOf(grassMesh), 2);
  sceneHits = savedHits;
  windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('test-ranged-convergence-restore', true);
}

// The surface walk prunes subtrees validSurfaceHit would reject anyway, so
// hidden groups, billboards and non-mesh sprites are never raycast at all.
{
  const raycastObjects = [];
  const hiddenChild = { isMesh: true, name: 'hidden-wall', visible: true, material: { visible: true, opacity: 1 } };
  const hiddenGroup = { name: 'cached-other-area', parent: null, visible: false, children: [hiddenChild] };
  hiddenChild.parent = hiddenGroup;
  const billboardChild = { isMesh: true, name: 'weed', visible: true, material: { visible: true, opacity: 1 } };
  const billboardGroup = { name: 'grass-field', parent: null, visible: true, userData: { isBillboard: true }, children: [billboardChild] };
  billboardChild.parent = billboardGroup;
  const sprite = { isSprite: true, name: 'lantern-glow', visible: true, material: { visible: true, opacity: 1 } };
  const nestedWall = { isMesh: true, name: 'nested-wall', visible: true, material: { visible: true, opacity: 1 } };
  const propGroup = { name: 'prop-group', parent: null, visible: true, children: [sprite, nestedWall] };
  sprite.parent = propGroup; nestedWall.parent = propGroup;
  const savedHits = sceneHits;
  scene.children.push(hiddenGroup, billboardGroup, propGroup);
  sceneHits = [
    { object: hiddenChild, distance: 3, point: new Vector3(3, 1, 3) },
    { object: billboardChild, distance: 3.5, point: new Vector3(3.5, 1, 3) },
    { object: sprite, distance: 4, point: new Vector3(4, 1, 3) },
    { object: nestedWall, distance: 5.5, point: new Vector3(5.5, 1, 3) },
    { object: wallMesh, distance: 6, point: new Vector3(6, 3, 3) },
  ];
  const originalIntersect = Raycaster.prototype.intersectObject;
  Raycaster.prototype.intersectObject = function (object, recursive, target) {
    raycastObjects.push(object);
    assert.equal(recursive, false, 'surface walk owns recursion');
    return originalIntersect.call(this, object, recursive, target);
  };
  windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('test-prune', true);
  const pruned = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
  Raycaster.prototype.intersectObject = originalIntersect;
  assert.equal(pruned.surfaceName, 'nested-wall', 'visible meshes inside groups are still found');
  assert(!raycastObjects.includes(hiddenChild), 'hidden subtrees are not raycast');
  assert(!raycastObjects.includes(billboardChild), 'billboard subtrees are not raycast');
  assert(!raycastObjects.includes(sprite), 'non-mesh sprites are not raycast (r128 Sprite.raycast needs a camera)');
  assert(!raycastObjects.includes(playerMesh), 'player avatar is not raycast');
  scene.children.splice(scene.children.indexOf(hiddenGroup), 3);
  sceneHits = savedHits;
  windowStub.HobunjiRangedCameraFocus.invalidateAimTarget('test-prune-restore', true);
}

// A changed reticle must not receive a surface from the previous ray, even inside the ranged throttle.
{
  const savedHits=sceneHits;
  const api=windowStub.HobunjiRangedCameraFocus;
  const origin={x:2,y:1,z:3};
  sceneHits=[{object:wallMesh,distance:6,point:new Vector3(6,1,3)}];
  api.invalidateAimTarget('test-throw-surface',true);
  assert.equal(api.firstSurfacePoint({origin:{x:0,y:1,z:3},direction:{x:1,y:0,z:0}},origin,14).y,1);
  sceneHits=[{object:wallMesh,distance:7,point:new Vector3(6,5,3)}];
  assert.equal(api.firstSurfacePoint({origin:{x:0,y:1,z:3},direction:{x:6,y:4,z:0}},origin,14).y,5);
  sceneHits=[{object:wallMesh,distance:7,point:new Vector3(6,6,3)}];
  assert.equal(api.firstSurfacePoint({origin:{x:0,y:1,z:3},direction:{x:6,y:4,z:0}},origin,14,true).y,6,'confirmation refreshes moving geometry');
  assert.equal(api.firstSurfacePoint({origin:{x:0,y:1,z:3},direction:{x:6,y:4,z:0}},origin,2,true),null);
  sceneHits=savedHits;api.invalidateAimTarget('test-throw-surface-restore',true);
}
activeTool = 'weapon';
const meleePerspectiveTarget = windowStub.HobunjiRangedCameraFocus.interactionAimTarget();
assert.equal(meleePerspectiveTarget.source, 'shared-perspective-point', 'melee keeps the stable shared horizon endpoint');
assert.equal(meleePerspectiveTarget.point.x, perspectivePoint.x);
assert.equal(meleePerspectiveTarget.point.y, perspectivePoint.y);
assert.equal(meleePerspectiveTarget.point.z, perspectivePoint.z);
equipped = 'crossbow';
loaded = true;
windowStub.RangedWeapons.update(1 / 60);
assert.equal(windowStub.HobunjiRangedCameraFocus.snapshot().active, false, 'loaded ranged slot does not focus while melee is out');

assert(logs.some(line => line.includes('focus ON')), 'focus transitions remain visible in in-game log');
assert.equal(windowStub.HobunjiRangedCameraFocus.tuning.tightFovDeg, 34);
assert.equal('transformCrossbowPose' in windowStub.HobunjiRangedCameraFocus, false, 'camera-focus module no longer rewrites ranged animation poses');
assert.equal('setFocusHorizontalOffset' in windowStub.HobunjiRangedCameraFocus, false, 'obsolete ranged-only shoulder offset API is gone');
console.log('Change-driven shared interaction-target combat checks passed.');
