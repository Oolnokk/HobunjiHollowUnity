#!/usr/bin/env node
'use strict';

// Regression for the Stage 5 RAF-ownership migration: QuickAttackBonusIndicator
// was the scheduler's sole documented temporary-order-exception (its
// historical RAF had to run before gameLoop, via independent
// requestAnimationFrame registration order). Now that
// scripts/test-runtime-frame-scheduler-ordering.js proves the scheduler's
// pre-game/post-game phase contract, it registers as a 'pre-game' phase
// subscriber instead of owning a private RAF — this is the first real
// dependent of that contract, not just a relabeling.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/combat/quick-attack-bonus-indicator.js', 'utf8');
assert(!source.includes('requestAnimationFrame('), 'Quick Attack must no longer own a direct requestAnimationFrame( call site');
// Registration ID, phase, owner and the complete cue update are exercised below.

const offscreenX = new Set(); // Anchor x positions the stub frustum reports as outside the camera view.
let proceduralStrokes = 0; // Counts fallback canvas stroke/upload requests across all readiness frames.

function buildContext() {
  const registered = new Map();
  const clock = { now: 1000 }; // Controls hit and animation timestamps for impact lifecycle checks.
  const context = {
    console, Math, Number, String, Object, Array, Set, WeakMap, JSON, URLSearchParams,
    window: null,
    document: {
      createElement() {
        return {
          style: {},
          getContext: () => ({
            clearRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, stroke() { proceduralStrokes++; },
          }),
        };
      },
      body: null,
    },
    performance: { now: () => clock.now },
    location: { search: '' },
    THREE: {
      Vector3: class Vector3 { set() { return this; } copy(v) { this.x = v?.x; return this; } applyQuaternion() { return this; } addScaledVector() { return this; } },
      Matrix4: class Matrix4 { multiplyMatrices() { return this; } },
      Frustum: class Frustum { setFromProjectionMatrix() { return this; } intersectsSphere(sphere) { return !offscreenX.has(sphere.center.x); } }, // Test camera: anchors at a listed x are outside the view.
      Sphere: class Sphere { constructor() { this.center = new context.THREE.Vector3(); this.radius = 0; } },
      Sprite: class Sprite {
        constructor(material) {
          this.material = material;
          this.scale = { set(x, y) { this.x = x; this.y = y; } };
          this.position = { copy() {}, lerp() {} };
          this.userData = {};
          this.parent = null;
        }
      },
      SpriteMaterial: class SpriteMaterial { constructor(opts) { Object.assign(this, opts); this.color = { setRGB(...rgb) { this.rgb = rgb; }, setHex(hex) { this.hex = hex; } }; } },
      CanvasTexture: class CanvasTexture {},
      TextureLoader: class TextureLoader { load() {} },
      LinearFilter: 1,
      NormalBlending: 1,
      AdditiveBlending: 2,
      SRGBColorSpace: 1,
    },
  };
  context.window = context;
  context.RuntimeFrameScheduler = {
    register(id, fn, options) { registered.set(id, { fn, options }); },
  };
  context.Combat = {
    loadout: { getSlot: () => 'tap2' },
    quickAttackData: { TECHNIQUES: { tap2: { condKey: 'behind', label: 'Test Quick Attack' } },
      getReachProfile: deps => ({ reachPx: deps.TILE * 6 }) }, // Pure combat-geometry seam: a six-tile forward semicircle.
    getQuickAttackConditions: (deps, target) => {
      context.Combat.quickAttackData.lastConditionCheck = { targetId: target.id }; // The gameplay evaluator's mobile diagnostic.
      return { behind: true };
    },
    deps: {
      currentWeaponKey: () => null,
      camera: null,
    },
  };
  context.WorldPopupText = { avatarCentroidWorld: () => ({ x: 0, y: 1, z: 0 }) };

  vm.createContext(context);
  vm.runInContext(fs.readFileSync('docs/js/combat/combat-attack-events.js', 'utf8'), context);
  vm.runInContext(source, context, { filename: 'quick-attack-bonus-indicator.js' });
  return { context, registered, clock };
}

const { context, registered, clock } = buildContext();

const entry = registered.get('quick-attack-bonus-indicator');
assert(entry, 'registers with the scheduler under a stable id');
assert.equal(entry.options.phase, 'pre-game');
assert.equal(entry.options.owner, 'QuickAttackBonusIndicator');

// The scheduled callback still drives the full readiness/reticle pipeline.
const scheduledFrame = entry.fn;
const deps = context.Combat.deps; // Mutated dependency fixture.
const scene = { isScene: true, children: new Set(), add(sprite) { this.children.add(sprite); sprite.parent = this; }, remove(sprite) { this.children.delete(sprite); sprite.parent = null; } }; // Track attached layers through pooling and pop cleanup.
function hostile(id, x, extra = {}) {
  return {
    id, x, y: 0, health: 10, areaId: 'test',
    avatarRef: { group: { id, parent: scene, visible: true, updateWorldMatrix() {} } },
    ...extra,
  };
}
const near = hostile('near', 32);
const forward = hostile('forward', 32 * 3); // Additional candidate within the forward half-moon.
const far = hostile('far', 32 * 40); // Far outside any Quick Attack reach.
const behindPlayer = hostile('behind-player', -32 * 4); // Within radial range but behind the aim direction.
deps.player = { x: 0, y: 0, angle: 0 };
deps.TILE = 32;
deps.getCurrentArea = () => 'test';
deps.getHeldMode = () => 'tool';
deps.getActiveTool = () => 'weapon';
deps.camera = { projectionMatrix: {}, matrixWorldInverse: {}, quaternion: null };
deps.hostileObjects = [far, near, behindPlayer, forward];
let meleeHitCalls = 0;
let avatarProbes = 0; // Counts real world-centroid work to prove the lazy readiness filter skips it.
context.Combat.meleeHit = () => { meleeHitCalls++; return false; }; // Half-moon uses a cheap dot test, never the expensive melee collider.
context.WorldPopupText.avatarCentroidWorld = root => { avatarProbes++; return { x: root.id === 'offscreen' ? 999 : 0, y: 1, z: 0 }; };

assert.doesNotThrow(() => scheduledFrame({ timestamp: 1016 }), 'the scheduled callback runs the readiness/reticle logic');
let snap = context.QuickAttackBonusIndicator.snapshot();
assert.equal(snap.visible, true, 'a met condition shows the reticle when driven by the scheduler');
assert.equal(snap.visibleCount, 2, 'only nearby hostiles in the forward-facing half-moon get a reticle');
assert.deepEqual([...snap.visibleTargetIds], ['near', 'forward'], 'far and rear hostiles are excluded before expensive work');
assert.equal(snap.reachPx, 192, 'snapshot reports the maximum modified lunge + cone reach');
assert.equal(snap.checkedConditions, 2, 'only qualifying nearby targets have their conditions evaluated');
assert.equal(snap.visualProbes, 2, 'only bonus-ready nearby targets have their avatars transformed');
assert.equal(snap.halfMoonCandidates, 2, 'remote and rear targets are excluded in the cheap broadphase');
assert.equal(context.Combat.quickAttackData.lastConditionCheck.targetId, 'near', 'nearest hostile retains diagnostic focus despite nearest-first condition checks');
assert.equal(meleeHitCalls, 0, 'the opportunity cue uses simple spatial culling instead of melee collider tests');
const oldEvaluator = context.Combat.getQuickAttackConditions; // Restore existing scheduler fixture after the dual-condition check.
context.CombatProgression = { getSecondaryCondition: () => 'exhausted' };
const quickCombat = { abilities: { register() {} } }; // Use the production attack's condition rule, not a duplicate of the implementation.
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-quickattacks.js', 'utf8'), { window: { Combat: quickCombat }, performance: context.performance });
context.Combat.quickAttackData.conditionalEffectScale = quickCombat.quickAttackData.conditionalEffectScale;
context.Combat.getQuickAttackConditions = (d, target) => ({ ...oldEvaluator(d, target), exhausted: target === near });
// The shared humanoid anchor must replace the legacy popup center only for registered humanoids.
context.PNGPlaneAvatar = { actorCombatAimPoint: target => target === near ? { x: 0.25, y: 0.4, z: -0.1 } : null };
const dualState = context.QuickAttackBonusIndicator.getReadyState(1016);
const humanoidCue = dualState.readyTargets.find(entry => entry.target === near);
assert.equal(humanoidCue.paintedBodyAnchor, true);
assert.deepEqual(humanoidCue.anchor, { x: 0.25, y: 0.4, z: -0.1 });
assert.equal(dualState.readyTargets.find(entry => entry.target === forward).paintedBodyAnchor, false);
delete context.PNGPlaneAvatar;
assert.equal(dualState.readyTargets.find(entry => entry.target === near).conditionScale, 2);
assert.equal(dualState.readyTargets.find(entry => entry.target === forward).conditionScale, 0.5);
scheduledFrame({ timestamp: 1016.1 });
const mainSprites = [...scene.children].filter(sprite => sprite.name === 'quick_attack_bonus_reticle');
assert.equal(mainSprites.length, 2);
const initialRotations = mainSprites.map(sprite => sprite.material.rotation);
scheduledFrame({ timestamp: 1016.8 });
const rotationDelta = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b))); // Handles wrapping through one full turn.
const deltas = mainSprites.map((sprite, i) => rotationDelta(sprite.material.rotation, initialRotations[i])).sort((a, b) => a - b);
assert(deltas[0] < 0.0005, 'primary-only reticle retains its small wobble');
assert(Math.abs(deltas[1] - 0.0007 * Math.PI * 1.5) < 1e-8, 'only the dual-ready reticle spins at 270 degrees per second');
const originalReach = context.Combat.quickAttackData.getReachProfile; // Temporarily exercise the production two-component reach contract.
const originalWeaponKey = deps.currentWeaponKey;
deps.currentWeaponKey = () => 'gray-range-test'; // Invalidate the short reach cache without changing frame time.
context.Combat.quickAttackData.getReachProfile = () => ({ reachPx: 160, horizontalLungePx: 32, horizontalRangePx: 128 });
forward.x = 97; // Just beyond the 96px white-face threshold, but still inside full reach.
let rangeState = context.QuickAttackBonusIndicator.getReadyState(1016.85);
assert.equal(rangeState.closeReachPx, 96);
assert.equal(rangeState.readyTargets.find(entry => entry.target === near).beyondCloseReach, false);
assert.equal(rangeState.readyTargets.find(entry => entry.target === forward).beyondCloseReach, true);
scheduledFrame({ timestamp: 1016.85 });
assert.equal(mainSprites.filter(sprite => sprite.material.color.hex === 0x888888).length, 1, 'primary-only target beyond the half-cone threshold turns gray');
context.Combat.getQuickAttackConditions = (d, target) => ({ ...oldEvaluator(d, target), exhausted: target === forward });
scheduledFrame({ timestamp: 1016.9 });
assert.equal(mainSprites.filter(sprite => sprite.material.color.hex === 0x888888).length, 1, 'dual-condition spin also keeps the distance warning');
forward.x = 96;
scheduledFrame({ timestamp: 1016.95 });
assert.equal(mainSprites.filter(sprite => sprite.material.color.hex === 0x888888).length, 0, 'exact threshold is white, not gray');
context.Combat.quickAttackData.getReachProfile = originalReach;
deps.currentWeaponKey = originalWeaponKey;
delete context.CombatProgression;
delete context.Combat.quickAttackData.conditionalEffectScale;
context.Combat.getQuickAttackConditions = oldEvaluator;


// The half-moon rotates with the player's current facing and never locks onto
// a rear enemy just because its bonus condition is satisfied.
deps.hostileObjects = [near, behindPlayer];
deps.player.angle = Math.PI;
scheduledFrame({ timestamp: 1017 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['behind-player'], 'turning around rotates the half-moon');
deps.player.angle = 0;
deps.getPlayerMeleeAimDirection = () => ({ x: -1, y: 0, z: 0 }); // Camera aim wins over the actor's lagging facing.
scheduledFrame({ timestamp: 1017.5 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['behind-player'], 'camera-authored melee aim determines the half-moon');
deps.getPlayerMeleeAimDirection = () => ({ x: 0, y: 1, z: 0 }); // Vertical aim falls back to the player's horizontal angle.
scheduledFrame({ timestamp: 1017.7 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['near'], 'vertical camera aim uses the player-facing fallback');
delete deps.getPlayerMeleeAimDirection;
deps.hostileObjects = [far, near, behindPlayer, forward];
assert.equal(context.QuickAttackBonusIndicator.getReadyState().target, near, 'diagnostics focus the nearest cued hostile');

// A second script load must not replace the owner of already-attached cues.
const originalIndicator = context.QuickAttackBonusIndicator; // Retain the owner whose sights are currently in the scene.
vm.runInContext(source, context, { filename: 'quick-attack-bonus-indicator-reload.js' });
assert.equal(context.QuickAttackBonusIndicator, originalIndicator, 'repeated loads retain the existing cue owner');
assert.equal(registered.get('quick-attack-bonus-indicator').fn, scheduledFrame, 'repeated loads retain the existing cleanup callback');
near.health = 0;
scheduledFrame({ timestamp: 1018 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['forward'], 'one death removes only that NPC cue and preserves surviving nearby targets');
assert.equal(scene.children.size, 5, 'one death detaches all five of its layers');
for (const target of [near, far, behindPlayer, forward]) target.health = 0;
registered.get('quick-attack-bonus-indicator').fn({ timestamp: 1020 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visibleCount, 0, 'ordinary deaths clear every readiness cue');
assert.equal(scene.children.size, 0, 'ordinary deaths detach the main sprite and every glow, including after a repeated load');
for (const target of [near, far, behindPlayer, forward]) target.health = 10;
scheduledFrame({ timestamp: 1024 });
assert.equal(scene.children.size, 10, 'pooled nearby cues return with five layers each');
deps.hostileObjects = [far, behindPlayer, forward];
scheduledFrame({ timestamp: 1026 });
assert.equal(scene.children.size, 5, 'removing a living nearby target detaches only its own cue layers');
assert.equal(context.QuickAttackBonusIndicator.snapshot().visibleTargetIds.includes('near'), false, 'removed targets are no longer retained by the indicator');
deps.hostileObjects = [near, far, behindPlayer, forward];
scheduledFrame({ timestamp: 1028 });
assert.equal(scene.children.size, 10, 'returning targets reuse pooled layers without leaving duplicates');
assert.doesNotMatch(fs.readFileSync('docs/js/input-settings-panel.js', 'utf8'), /['"]js\/combat\/quick-attack-bonus-indicator\.js(?:\?[^'"]*)?['"]/, 'Settings must not reload the parser-owned indicator');

// Per-target conditions: only hostiles whose own condition is met are cued.
context.Combat.getQuickAttackConditions = (_, target) => ({ behind: target !== near });
scheduledFrame({ timestamp: 1032 });
snap = context.QuickAttackBonusIndicator.snapshot();
assert.deepEqual([...snap.visibleTargetIds], ['forward'], 'a nearby hostile whose condition ends loses only its own reticle');
context.Combat.getQuickAttackConditions = () => ({ behind: true });

// Field of view: an anchor outside the camera frustum is not cued.
const offscreen = hostile('offscreen', 64);
offscreen.avatarRef.group.id = 'offscreen';
offscreenX.add(999);
deps.hostileObjects = [near, offscreen];
scheduledFrame({ timestamp: 1048 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['near'], 'hostiles outside the camera view get no reticle');

// Elevation: only hostiles at the player's terrain level are cued; a ledge above or a shelf below is not.
const ledge = hostile('ledge', 96);
ledge.avatarRef.group.id = 'ledge';
const rampFoot = hostile('ramp-foot', 128);
rampFoot.avatarRef.group.id = 'ramp-foot';
let playerSurfaceChecks = 0; // Detects repeated player-height sampling per candidate.
deps.worldSurfaceY = (x) => { if (x === 0) playerSurfaceChecks++; return x === 96 ? 2.5 : (x === 128 ? 0.6 : 0); }; // One plateau tier up for the ledge; a gentle ramp rise for the other.
deps.hostileObjects = [near, ledge, rampFoot];
scheduledFrame({ timestamp: 1052 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds], ['near', 'ramp-foot'], 'a hostile a full tier above gets no reticle, but one on the same slope still does');
assert.equal(playerSurfaceChecks, 1, 'the player elevation is sampled only once for all ready candidates');
delete deps.worldSurfaceY;
deps.hostileObjects = [near];

// Hidden avatars (or hidden ancestors) are not in view.
near.avatarRef.group.visible = false;
scheduledFrame({ timestamp: 1064 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, false, 'a hidden avatar shows no reticle');
near.avatarRef.group.visible = true;
deps.hostileObjects = [near];

for (const flag of ['_denHidden', '_grehlrBurrowProtected', 'isCompanion']) {
  near[flag] = true;
  assert.equal(context.QuickAttackBonusIndicator.getReadyState().ready, false, flag + ' targets are ineligible');
  delete near[flag];
}
near.areaId = 'elsewhere';
assert.equal(context.QuickAttackBonusIndicator.getReadyState().ready, false, 'unloaded-area targets cannot show an opening');
near.areaId = 'test';
near.health = 0;
assert.equal(context.QuickAttackBonusIndicator.getReadyState().ready, false, 'dead targets cannot show an opening');
near.health = 10;

// Many cued hostiles: enlarged modified reach still caps active sprites and
// condition tests at twelve, even with twenty hostiles in the forward semicircle.
context.Combat.quickAttackData.getReachProfile = deps => ({ reachPx: deps.TILE * 30 });
deps.hostileObjects = Array.from({ length: 20 }, (_, i) => hostile('crowd' + i, 32 * (i + 1)));
scheduledFrame({ timestamp: 1080 });
snap = context.QuickAttackBonusIndicator.snapshot();
assert.equal(snap.visibleCount, 12, 'reticles are capped');
assert.equal(snap.checkedConditions, 12, 'the ready-target cap also bounds expensive condition evaluations');
assert.equal(snap.visualProbes, 12, 'crowds stop world-matrix work after finding twelve eligible cues');
assert.equal(snap.halfMoonCandidates, 20, 'all nearby candidates remain eligible for nearest-first selection');
assert.ok(snap.visibleTargetIds.includes('crowd0') && !snap.visibleTargetIds.includes('crowd19'), 'the cap keeps the nearest hostiles');
// Even when twelve sights are active, affliction effects must resolve once,
// not once per sight. The production reach profile already returns these effects,
// so its normal path needs no extra progression query at all.
let extraProgressionLookups = 0; // Detects redundant per-sight CombatProgression scans.
context.CombatProgression = { getEffects: () => { extraProgressionLookups++; return { quickBonusAfflictions: { bleeding: 1 } }; } };
deps.currentWeaponKey = () => 'instrumented-weapon';
scheduledFrame({ timestamp: 1081 });
assert.equal(extraProgressionLookups, 1, 'affliction glow shares one effect lookup across twelve reticles');
context.Combat.quickAttackData.getReachProfile = deps => ({ reachPx: deps.TILE * 6, effects: { quickBonusAfflictions: { bleeding: 1 } } });
scheduledFrame({ timestamp: 1135 }); // Beyond the 50ms cache expiry, to simulate the production reach profile.
assert.equal(extraProgressionLookups, 1, 'the live reach profile shares its mastery snapshot with the glow renderer');
context.Combat.quickAttackData.getReachProfile = deps => ({ reachPx: deps.TILE * 6 }); // Restore a fresh progression lookup for the later multi-affliction impact test.
delete context.CombatProgression;
deps.currentWeaponKey = () => null;
deps.hostileObjects = [near];

const neighbour = hostile('neighbour', 64);
deps.hostileObjects = [near, neighbour];
// Use the real cooldown clock with an authored duration rather than a guessed denominator.
const Q = quickCombat.quickAttackData;
context.Combat.quickAttackData.bonusEffectCooldownRemaining = Q.bonusEffectCooldownRemaining;
context.Combat.quickAttackData.bonusEffectCooldownProgress = Q.bonusEffectCooldownProgress;
deps.currentWeaponKey = () => 'cooldown-range-test';
context.Combat.quickAttackData.getReachProfile = () => ({ reachPx: 128, horizontalLungePx: 32, horizontalRangePx: 96 });
Q.beginBonusEffectCooldown(near, { bonusEffectCooldownS: 5 }, 1090);
scheduledFrame({ timestamp: 1090 });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().visibleTargetIds].sort(), ['near', 'neighbour'], 'cooling and ready cues coexist');
assert.equal(context.QuickAttackBonusIndicator.getReadyState(1090).readyTargets.length, 1, 'cooling cue is not bonus-ready');
assert.equal(scene.children.size, 6, 'cooling enemy uses one face while the ready enemy has all five layers');
deps.hostileObjects = [near];
scheduledFrame({ timestamp: 1096 });
const timerFace = [...scene.children].find(sprite => sprite.name === 'quick_attack_bonus_reticle');
const startingSize = timerFace.scale.x; // Fixed cooling size used to verify there is no recovery interpolation.
assert.ok(Math.abs(startingSize - 1.38 * 0.15) < 1e-9, 'cooldown starts at exactly 15% of full size');
assert.equal(timerFace.material.color.hex, 0x888888);
assert.equal(scene.children.size, 1, 'cooldown hides and detaches all glow layers');
assert.equal(context.QuickAttackBonusIndicator.snapshot().coolingTargets[0].progress, 0.0012);
assert.equal(context.QuickAttackBonusIndicator.getReadyState(1096).ready, false);
context.CombatProgression = { getSecondaryCondition: () => 'exhausted' };
context.Combat.quickAttackData.conditionalEffectScale = Q.conditionalEffectScale;
context.Combat.getQuickAttackConditions = () => ({ behind: false, exhausted: true });
near.x = 81; // Beyond white threshold of 80px, within full reach.
scheduledFrame({ timestamp: 3590 });
assert.equal(timerFace.material.color.hex, 0x444444, 'cooldown and distance warnings combine');
assert.equal(timerFace.scale.x, startingSize, 'halfway through cooldown the face remains at its initial small size');
assert.equal(scene.children.size, 1, 'timer remains without glow even when its condition changes');
near.x = 32;
scheduledFrame({ timestamp: 4590 });
assert.equal(timerFace.material.color.hex, 0x888888, 'returning to close range removes only the distance penalty');
near.x = 81;
context.Combat.getQuickAttackConditions = () => ({ behind: true, exhausted: true });
scheduledFrame({ timestamp: 6089 });
assert.equal(timerFace.scale.x, startingSize, 'the face remains small even one millisecond before expiry');
assert.equal(timerFace.material.color.hex, 0x444444, 'both darkness penalties persist until expiry');
assert.equal(scene.children.size, 1, 'glow stays detached until expiry');
scheduledFrame({ timestamp: 6090 });
assert.ok(Math.abs(timerFace.scale.x / 1.38 - 1) <= 0.05 + 1e-9, 'expiry snaps immediately to full size, including the ordinary ready-state pulse');
assert.equal(timerFace.material.color.hex, 0x888888, 'expiry removes only cooldown darkness while still far');
assert.equal(scene.children.size, 5, 'all glow layers return on expiry');
assert.equal(context.QuickAttackBonusIndicator.snapshot().coolingTargets.length, 0);
near.x = 32;
scheduledFrame({ timestamp: 6100 });
assert.equal(timerFace.material.color.hex, 0xffffff, 'ready and close returns to white');
Q.beginBonusEffectCooldown(near, { bonusEffectCooldownS: 1 }, 6110);
context.Combat.getQuickAttackConditions = () => ({ behind: false });
scheduledFrame({ timestamp: 6110 });
assert.equal(scene.children.size, 1);
scheduledFrame({ timestamp: 7110 });
assert.equal(scene.children.size, 0, 'on expiry an unmatched condition hides the cue');
delete context.CombatProgression;
delete context.Combat.quickAttackData.conditionalEffectScale;
context.Combat.quickAttackData.getReachProfile = originalReach;
deps.currentWeaponKey = originalWeaponKey;
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 0;
context.Combat.getQuickAttackConditions = () => ({ behind: true });
scheduledFrame({ timestamp: 7112 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, true, 'ready cue returns when the condition becomes true');
context.Combat.getQuickAttackConditions = () => ({ behind: false });
const probesBeforeMiss = avatarProbes; // Used to verify an in-range target without a bonus does not update its matrix.
scheduledFrame({ timestamp: 7128 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, false, 'condition ending immediately hides every reticle layer');
assert.equal(context.QuickAttackBonusIndicator.snapshot().visualProbes, 0, 'non-qualifying targets skip world-matrix/frustum work');
assert.equal(avatarProbes, probesBeforeMiss, 'non-qualifying targets never call avatarCentroidWorld');
context.Combat.getQuickAttackConditions = () => ({ behind: true });
for (const tool of ['ranged', 'pick']) {
  deps.getActiveTool = () => tool;
  assert.equal(context.QuickAttackBonusIndicator.getReadyState().ready, false, 'cue is hidden with ' + tool + ' drawn');
}
deps.getActiveTool = () => 'weapon';
deps.isDialogueOpen = () => true;
assert.equal(context.QuickAttackBonusIndicator.getReadyState().ready, false, 'dialogue suppresses combat opportunities');
deps.isDialogueOpen = () => false;
scheduledFrame({ timestamp: 7144 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, true, 'cue recovers after suppression ends');

// Use the real event bus: only an authoritative bonus proc can pop a cue.
context.ResourceRings = { AFFLICTION_COLORS: { bleeding: 0xe02030, venom: 0x40cc20 } }; // Matches the runtime's packed-hex palette.
context.CombatProgression = { getEffects: () => ({ quickBonusAfflictions: { bleeding: 1, venom: 1 } }) };
deps.currentWeaponKey = () => 'test-weapon';
clock.now = 8000;
scheduledFrame({ timestamp: clock.now });
const glowLayers = [...scene.children].filter(sprite => sprite.name.includes('_glow_')); // Inspect actual material colors and animation rather than source text.
assert.equal(glowLayers[0].material.color.hex, 0xe02030, 'first readiness glow uses the canonical affliction color');
assert.equal(glowLayers[1].material.color.hex, 0x40cc20, 'second readiness glow uses the next applied affliction color');
assert.ok(glowLayers[0].material.opacity > 0.5, 'readiness glow is visibly brighter');
const event = { attackCategory: 'quickAttack', target: near, quickConditionalBonus: true, quickBonusEffectProc: false, afflictionBonuses: { venom: 1 } }; // A condition alone is insufficient during cooldown.
context.CombatAttackEvents.hit(event);
assert.equal(context.QuickAttackBonusIndicator.snapshot().poppingTargetIds.length, 0, 'condition without a proc never bursts');
context.CombatAttackEvents.hit({ ...event, attackCategory: 'combo', quickBonusEffectProc: true });
assert.equal(context.QuickAttackBonusIndicator.snapshot().poppingTargetIds.length, 0, 'other attack categories never burst');
context.CombatAttackEvents.hit({ ...event, quickBonusEffectProc: true });
assert.deepEqual([...context.QuickAttackBonusIndicator.snapshot().poppingTargetIds], ['near'], 'confirmed quick bonus starts its impact');
assert.equal(glowLayers[0].material.color.hex, 0x40cc20, 'impact layers use the actual hit afflictions');
assert.equal(glowLayers[0].material.opacity, 1, 'impact flashes brightly on the hit frame');
const initialPopSize = glowLayers[0].scale.x; // Later frames must expand beyond the initial inward snap.
near.health = 0;
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 2;
clock.now += 120;
scheduledFrame({ timestamp: clock.now });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, true, 'killing blow and cooldown preserve the burst');
assert.ok(glowLayers[0].scale.x > initialPopSize * 2, 'impact expands dramatically');
assert.ok(glowLayers[0].material.opacity < 1, 'impact fades as it expands');
vm.runInContext(source, context, { filename: 'quick-attack-bonus-indicator-impact-reload.js' });
assert.equal(context.QuickAttackBonusIndicator, originalIndicator, 'reloading during a killing-blow burst retains its cleanup owner');
assert.equal(registered.get('quick-attack-bonus-indicator').fn, scheduledFrame, 'reloading during a burst cannot replace its animation callback');
assert.equal(scene.children.size, 5, 'a killing-blow burst retains only its original five layers');
clock.now += 400;
scheduledFrame({ timestamp: clock.now });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, false, 'expired burst releases all layers');
assert.equal(scene.children.size, 0, 'expired layers detach from the scene');
near.health = 10;
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 0;
scheduledFrame({ timestamp: ++clock.now });
assert.equal(context.QuickAttackBonusIndicator.snapshot().poppingTargetIds.length, 0, 'pooled sights reset impact state');
context.CombatAttackEvents.hit({ ...event, quickBonusEffectProc: true });
deps.isDialogueOpen = () => true;
scheduledFrame({ timestamp: ++clock.now });
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, false, 'dialogue immediately suppresses an active impact');
deps.isDialogueOpen = () => false;

// Cooling cues are visually bounded, but only the nearest cooling candidate
// needs condition inspection when debugging is off.
const neighbourCooling = hostile('neighbour-cooling', 64); // Additional cooling target in the half-moon.
deps.hostileObjects = [near, neighbourCooling, forward];
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 2;
scheduledFrame({ timestamp: 9000 });
snap = context.QuickAttackBonusIndicator.snapshot();
assert.equal(snap.checkedConditions, 1, 'cooldown short-circuits condition evaluation for all but the nearest diagnostic target');
assert.equal(snap.visualProbes, 3, 'visible cooling enemies need their avatar anchors');
assert.equal(snap.visibleCount, 3, 'all nearby cooling enemies show a timer');
assert.equal(scene.children.size, 3, 'no cooling timer attaches its four additive glow layers');
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 0;

// The range cache reduces mastery/loadout work without limiting the cadence
// of real bonus-condition checks, and invalidates instantly on gear changes.
let reachCalculations = 0; // Counts the actual expensive reach-profile calculations.
let activeWeapon = 'cached-weapon'; // Changing equipped weapon must invalidate reach within the same 50ms window.
let activeQuick = 'tap2'; // Changing assigned Quick Attack must also invalidate immediately.
deps.currentWeaponKey = () => activeWeapon;
context.Combat.loadout.getSlot = () => activeQuick;
context.Combat.quickAttackData.TECHNIQUES.otherQuick = { condKey: 'behind', label: 'Other Quick Attack' };
context.Combat.quickAttackData.getReachProfile = () => {
  reachCalculations++;
  return { reachPx: deps.TILE * 6, effects: { quickBonusAfflictions: { bleeding: 1 } } };
};
deps.hostileObjects = [near];
scheduledFrame({ timestamp: 10000 });
const strokesAfterRefresh = proceduralStrokes; // Base count after a scheduled procedural canvas draw.
scheduledFrame({ timestamp: 10016 });
assert.equal(reachCalculations, 1, 'same equipped weapon and attack reuse the reach snapshot within 50ms');
assert.equal(proceduralStrokes, strokesAfterRefresh, 'fallback canvas redraws are throttled without hiding the live cue');
activeWeapon = 'swapped-weapon';
scheduledFrame({ timestamp: 10020 });
assert.equal(reachCalculations, 2, 'weapon swap invalidates cached reach immediately');
activeQuick = 'otherQuick';
scheduledFrame({ timestamp: 10024 });
assert.equal(reachCalculations, 3, 'Quick Attack swap invalidates cached reach immediately');
scheduledFrame({ timestamp: 10075 });
assert.equal(reachCalculations, 4, 'reach snapshot refreshes automatically after 50ms');
assert.ok(proceduralStrokes > strokesAfterRefresh, 'fallback canvas still updates at its capped rate');
clock.now = 10080;
context.QuickAttackBonusIndicator.refresh();
assert.equal(reachCalculations, 5, 'explicit refresh bypasses the range cache');

// Rear donors share the forward broadphase and preserve skipped cooldown conditions.
activeQuick = 'tap2';
context.Combat.quickAttackData.rearCandidateEligible = Q.rearCandidateEligible;
context.Combat.quickAttackData.rearLungeReach = Q.rearLungeReach;
context.Combat.quickAttackData.conditionalEffectScale = Q.conditionalEffectScale;
context.Combat.quickAttackData.getReachProfile = () => ({ reachPx: 192, lungePx: 144, horizontalLungePx: 144, horizontalRangePx: 48 });
context.CombatProgression = { getSecondaryCondition: () => 'rearEnemy' };
context.Combat.getQuickAttackConditions = () => ({ behind: true });
let scans = 0, rearProbes = 0;
deps.canTargetRearQuickAttack = () => { rearProbes++; return true; };
deps.hostileObjects = { *[Symbol.iterator]() { scans++; yield near; yield neighbourCooling; yield behindPlayer; } };
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 0;
let rearState = context.QuickAttackBonusIndicator.getReadyState(11000);
assert.equal(scans, 1, 'rear donor and forward cues scan hostiles once');
assert.equal(rearProbes, 1, 'only a rear candidate requires an exact threat check');
assert.equal(rearState.readyTargets.length, 2);
assert.equal(rearState.readyTargets[0].conditionScale, 2);
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 2;
rearState = context.QuickAttackBonusIndicator.getReadyState(11016);
assert.equal(rearState.checkedConditions, 1);
assert.equal(rearState.cueTargets.length, 2);
context.Combat.quickAttackData.bonusEffectCooldownRemaining = () => 0;
activeQuick = 'reversalStrike';
context.Combat.quickAttackData.TECHNIQUES.reversalStrike = {condKey:'rearEnemy',label:'Reversal Strike'};
context.CombatProgression = { getSecondaryCondition: () => null };
rearState = context.QuickAttackBonusIndicator.getReadyState(11032);
assert.equal(rearState.readyTargets.length, 1);
assert.equal(rearState.readyTargets[0].target, behindPlayer);
assert.equal(rearState.readyTargets[0].conditionScale, 1);
activeQuick = 'tap2';
deps.hostileObjects = [near];
delete deps.canTargetRearQuickAttack;
context.CombatProgression = { getSecondaryCondition: () => null };

// A throwing readiness/render pass must still detach the reticle and record
// its own error snapshot, exactly like the old try/catch inside frame().
context.Combat.getQuickAttackConditions = () => { throw new Error('boom'); };
scheduledFrame({ timestamp: 14132 });
assert.equal(context.QuickAttackBonusIndicator.snapshot().lastFrameError, 'boom', 'a thrown readiness error is captured for the mobile debug snapshot');
assert.equal(context.QuickAttackBonusIndicator.snapshot().visible, false, 'the reticle is detached rather than left frozen after an error');

console.log('quick attack bonus indicator pre-game scheduler migration passed');
