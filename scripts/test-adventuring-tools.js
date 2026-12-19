// Run with node scripts/test-adventuring-tools.js
// Covers state, save migration, fire gating and the cross-system wiring without a browser.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.resolve(__dirname, '..');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');

class Vector3 {
  constructor(x=0,y=0,z=0){Object.assign(this,{x,y,z});}
  copy(other) { return Object.assign(this, other); }
  distanceToSquared(other){return (this.x-other.x)**2+(this.y-other.y)**2+(this.z-other.z)**2;}
}
class Box3 {
  setFromObject(object) { this.object = object; return this; }
  copy(other) { this.object = other.object; return this; }
  min = { set: (...v) => { this.minimum = v; } };
  max = { set: (...v) => { this.maximum = v; } };
  applyMatrix4(matrix) { this.object = matrix.object; return this; }
  isEmpty() { return false; }
  clampPoint(origin,out){const b=this.object.bounds;return out.copy({x:Math.max(b[0],Math.min(b[3],origin.x)),y:Math.max(b[1],Math.min(b[4],origin.y)),z:Math.max(b[2],Math.min(b[5],origin.z))});}
}

let activeTool = 'adventuring', heldMode = 'tool', area = 'farm';
let fireContacts = 0, tentContacts = 0, ruinContacts = 0, throws = 0, persisted = [];
let covered = false, raining = false, staggered = false;
let cameraAim = { x: 1, y: 0, z: 0 }; // Can change during windup to expose accidental impact-time camera resampling.
const swingSounds = []; // Standard combat swing cue must play once per accepted strike, including misses.
let throwBeginCount = 0, throwCancelCount = 0, throwReleasePose = null; // Track press/release/cancel against the shared held pose.
let heldTorchVisible = true; // Test the hatchet's hide-at-strike and restore-at-recovery ownership.
let heldTorchMeshAvailable = true; // Exercises the throw recovery path before a torch PNG has loaded.
let lastThrowOptions = null; // Confirms that a real release provides its tool-plane sample to the projectile owner.
const torchVisual = { textureSource: {key:'torch-png'}, sourceTransform: {position:{x:1,y:2,z:3},quaternion:{},planeWidth:.5,planeHeight:1} }; // Test-only held torch visual passed through unchanged.
const player = { x: 0, y: 0 };
const scene = { children: [] };
const campProps = { children: [], parent: scene };
const campfire = { name: 'bandit campfire', userData: { fireHazard: true }, parent: campProps, inCone: true };
campProps.children.push(campfire);
const brazier = { name: 'ruin brazier', parent: scene, inCone: true };
const nearEnemy = { health: 8, areaId: 'farm', inCone: true };
const sideEnemy = { health: 8, areaId: 'farm', inCone: true };
const farEnemy = { health: 8, areaId: 'farm', inCone: false };
const hits = [];
const forehandStep = { anim: 'sweep', dirSign: 1, windupS: .345, strikeS: .07, holdS: .43,
  rangeMul: 1, halfConeDeg: 26, damageMul: 1, knockbackMul: .45 };
const world = {
  Combat: {
    deps: {
      player, TILE: 64, hostileObjects: [nearEnemy, sideEnemy, farEnemy],
      weaponAbility: () => ({ rangePx: 128, damage: 6, knockbackPxS: 360 }),
      damageCreature: target => { hits.push(target); },
      playWeaponSlashSfx: (...args) => swingSounds.push(args),
    },
    comboData: { swingCombo: [forehandStep], RANGE_SCALE: .6 },
    comboStepPose: () => world.AttackPoseTemplates.poseFor('hatchet_swing'),
    isStaggered: () => staggered,
    meleeHit(attacker, target, options) {
      assert.equal(attacker, player);
      const object = target || options.targetBox.object;
      // The production interaction aim bridge overrides angle-only requests; an explicit direction must survive it.
      assert.ok(options.direction, 'every torch contact supplies its committed 3D direction');
      return object.inCone && (!object.requiresUpwardAim || options.direction.y > 0.5) && (!options.acceptPoint || options.acceptPoint({}, {}));
    },
  },
  NearbyVolumeCollision: {
    segmentHit: () => { throw Error('projectile cover wrapper is not a sight query'); },
    segmentSightHit: () => covered ? { t: .25, object: {} } : null,
  },
  WeatherFX: { isRaining: () => raining },
  DungeonFire: { contactMelee() { fireContacts++; } },
  BanditCamps: { igniteTorchMelee() { if (area === 'farm') tentContacts++; } },
  DevRandomRuinHitPuzzles: {
    touchesIgnitionSource(matches) { return area === 'ruin' && matches(brazier); },
    contactTorchMelee() { if (area === 'ruin') ruinContacts++; },
  },
  RangedWeapons: { throwAdventuringTorch(visual) { lastThrowOptions=visual; throws++; return { itemKey:'torch' }; } },
  HeldActionAnimations: { weaponThrowSpin: { durationS: 1.04, windupFrac: .49, strikeFrac: .57, holdFrac: .82, poses: { neutral:{}, windup:{}, strike:{} } } },
  CharacterMetaSave: { update(callback) { const ch = {}; callback(ch); persisted = ch.adventuringToolUnlocks; } },
};
const context = vm.createContext({ window: world, performance: { now: () => 1000 } });
for (const script of ['docs/js/combat/attack-pose-templates.js', 'docs/js/combat/weapon-shape-stats.js', 'docs/js/adventuring-tools.js']) {
  vm.runInContext(read(script), context);
}
const torch = world.AdventuringTools;
const deps = {
  THREE: { Vector3, Box3 },
  getActiveTool: () => activeTool, getHeldMode: () => heldMode,
  getEquippedTool: () => 'torch', getUnlocked: () => [], getCurrentArea: () => area,
  getActiveScene: () => scene, getMeleeAimDirection: () => cameraAim,
  refreshActionBar() {}, selectTorch() { activeTool = 'adventuring'; },
  beginThrowVisual(duration, opts) { throwBeginCount++; assert.equal(duration, 1.04); assert.equal(opts.held, true); return true; },
  getThrowPoseProgress: () => 0.65,
  getTorchProjectileVisual: () => torchVisual, // Mirrors the game-owned visual snapshot at actual release.
  releaseThrowVisual(opts) { throwReleasePose = opts.poseProgress; },
  cancelThrowVisual() { throwCancelCount++; },
  setHeldTorchVisible(visible) { if (!heldTorchMeshAvailable) return false; heldTorchVisible=visible;return true; }, // Same runtime toolMeshMap visibility toggle; absent sprite is a supported fallback.
};
torch.init(deps);
const forehand = world.AttackPoseTemplates.poseFor('hatchet_swing');
const visual = torch.forehandSwingVisual();
assert.equal(visual.options.toolSlot, 'adventuring');
assert.equal(visual.options.anim, 'sweep');
assert.equal(visual.durationS, (.345 + .07) / 1.05, 'torch uses longsword forehand speed');
assert.equal(visual.options.strikeFrac, 1);
assert.deepEqual(visual.options.pose, forehand, 'the shared stance hook receives the same pose as weapon Forehand');
assert.equal(visual.options.lungeMul, undefined, 'torch does not inherit the combat lunge');
assert.equal(visual.options.coneRangePx, 128 * .6 * 1.2);
const cone = { rangePx: visual.options.coneRangePx, halfConeRad: visual.options.coneHalfConeRad,
  angle: visual.options.coneAngle, pitch: visual.options.conePitch };
assert.deepEqual(Array.from(torch.entries(), entry => entry.id), ['torch']);
assert.equal(torch.isLit(), false);
assert.equal(torch.canThrow(), false);
assert.equal(torch.swingAtAim(cone).ok, true);
assert.equal(torch.isLit(), false);
assert.deepEqual(hits, [nearEnemy, sideEnemy], 'a single impact can hit multiple hostiles within the melee cone');
scene.children.push(campProps);
campfire.inCone = false;
torch.swingAtAim(cone);
assert.equal(torch.isLit(), false, 'a fire hazard outside melee reach cannot light the torch');
campfire.inCone = true;
covered = true;
torch.swingAtAim(cone);
assert.equal(torch.isLit(), false, 'cover blocks contact with a fire hazard');
covered = false;
campProps.visible = false;
torch.swingAtAim(cone);
assert.equal(torch.isLit(), false, 'hidden camps are not ignition sources');
campProps.visible = true;
assert.equal(torch.swingAtAim(cone).ok, true);
assert.equal(torch.isLit(), true, 'a tagged wilderness fire lights the torch even with no interaction object');
assert.equal(fireContacts, 1);
assert.equal(tentContacts, 1);
assert.equal(torch.canThrow(), true);
assert.equal(torch.beginThrow('test-action2'), true, 'press starts the held throw windup');
assert.equal(torch.debug.throwCharging, true);
assert.equal(torch.isThrowAiming(), true, 'held input owns the torch reticle');
assert.equal(torch.getThrowAimOrigin(), torchVisual.sourceTransform.position, 'aim preview samples the held torch muzzle');
assert.equal(torch.beginThrow('test-duplicate'), false, 'duplicate press cannot create an extra charge');
assert.equal(throws, 0, 'no projectile launches during the hold');
assert.equal(torch.isLit(), true, 'the flame stays lit while charging');
assert.equal(torch.releaseThrow('test-release').ok, true, 'input release enters the strike without immediately launching');
assert.equal(throwBeginCount, 1);
assert.equal(throwReleasePose, 0.65, 'strike begins at the actual authored held pose amplitude');
assert.equal(torch.debug.throwCharging, false);
assert.equal(torch.isThrowAiming(), false, 'reticle disappears on release before projectile launch');
assert.equal(torch.debug.throwPending, true);
assert.equal(torch.releaseThrow('duplicate').ok, false, 'duplicate input release is ignored');
assert.equal(throws, 0, 'a torch must never spawn before the authored Strike pose');
assert.equal(torch.isLit(), true, 'the held torch remains lit through its visible strike');
torch.updateThrow({active:true,progress:.55,strikeFrac:.57});
assert.equal(throws, 0, 'sweeping through windup cannot launch early');
torch.updateThrow({active:true,progress:.57,strikeFrac:.57});
assert.equal(throws, 1, 'the real Strike boundary launches exactly one projectile');
assert.equal(lastThrowOptions, torchVisual, 'the strike forwards the exact held-plane sprite and world transform');
assert.equal(torch.debug.throwLaunchOrigin, 'held-plane', 'mobile diagnostics identify the release-frame transform');
const lastProjectile = { aimSource: 'camera-reticle', targetPoint: {x:1,y:2,z:3}, visualScale:.68 }; // Mocked ranged launch report follows the real runtime getter shape.
world.RangedWeapons.lastTorchThrow = lastProjectile;
assert.equal(torch.debug.lastProjectile, lastProjectile, 'Pixel Probe Adventuring Tools diagnostics expose the ranged throw direction and target');
assert.equal(torch.debug.throwRecovering, true);
assert.equal(heldTorchVisible, false, 'spent held torch is hidden while the thrown copy exists');
assert.equal(torch.isLit(), false);
torch.updateThrow({active:true,progress:.74,strikeFrac:.57});
assert.equal(throws, 1, 'subsequent strike frames do not duplicate the throw');
torch.updateThrow({active:true,progress:1,strikeFrac:.57});
assert.equal(heldTorchVisible,true,'the unlit replacement reappears after returning to neutral');
assert.equal(torch.isThrowSequenceActive(),false);
assert.equal(torch.throwLit().ok, false);
area = 'ruin';
scene.children.length = 0;
brazier.inCone = false;
torch.swingAtAim(cone);
assert.equal(torch.isLit(), false, 'ruin source must intersect the melee volume');
brazier.inCone = true;
torch.swingAtAim(cone);
assert.equal(torch.isLit(), true);
assert.equal(ruinContacts, 1, 'lit melee contact reaches the ruin puzzle owner');
assert.equal(torch.beginThrow('test-cancel'), true);
torch.stow();
assert.equal(throwCancelCount, 1, 'stowing cancels a charged throw');
assert.equal(torch.releaseThrow('stowed').ok, false);
assert.equal(throws, 1, 'canceling a held throw does not launch a projectile');
assert.equal(torch.isLit(), true, 'a charged throw cancels on stow but the flame survives on the belt');
assert.equal(torch.light(), false, 'stowing does not allow a duplicate relight or reset the clock');
assert.equal(torch.beginThrow('test-cancel-pending'), true);
assert.equal(torch.releaseThrow('test-pending-release').ok, true);
assert.equal(torch.debug.throwPending, true);
torch.stow();
torch.updateThrow({active:true,progress:.7,strikeFrac:.57});
assert.equal(throws, 1, 'stowing after input release but before strike cancels the deferred projectile');
assert.equal(torch.isThrowSequenceActive(), false);
assert.equal(heldTorchVisible,true);
heldTorchMeshAvailable=false;
torch.light();
assert.equal(torch.beginThrow('test-no-held-sprite'),true);
assert.equal(torch.releaseThrow('test-sprite-release').ok,true);
torch.updateThrow({active:true,progress:.57,strikeFrac:.57});
assert.equal(throws,2,'projectile still launches without a loaded held torch mesh');
assert.equal(torch.debug.throwRecovering,true,'an unavailable sprite must not prematurely end the throw sequence');
assert.equal(torch.debug.throwHeldHidden,false,'the missing sprite is not marked as hidden');
torch.updateThrow({active:true,progress:1,strikeFrac:.57});
assert.equal(torch.debug.throwRecovering,false);
heldTorchMeshAvailable=true;
// A contextual lock, changed area, or lost animation must cancel a held press without firing.
torch.light();
for (const reason of ['lock','area','animation']) {
  assert.equal(torch.beginThrow('test-interrupt-'+reason),true);
  if(reason==='lock') world.GameplayInputRouter={isAttackBlocked:()=>true};
  if(reason==='area') area='farm';
  if(reason!=='animation') assert.equal(torch.isThrowAiming(),false,'interrupted hold hides its sight immediately');
  torch.updateThrow({active:reason!=='animation',progress:.3,strikeFrac:.57});
  assert.equal(torch.isThrowSequenceActive(),false,reason+' clears the held pose');
  assert.equal(torch.releaseThrow('late-release').ok,false);
  assert.equal(throws,2,'interruption cannot launch a torch');
  delete world.GameplayInputRouter; area='ruin';
}
assert.equal(torch.register({ id:'lantern',label:'Lantern',onSelect() {} }), true);
assert.equal(torch.entries().length, 1); // Registered is not synonymous with unlocked.
assert.equal(torch.unlock('lantern'), true);
assert.deepEqual(Array.from(persisted), ['lantern']); // Normalize VM-origin arrays before asserting.
assert.equal(torch.entries().length, 2);
torch.init({ ...deps, getUnlocked: () => ['lantern'] });
assert.equal(torch.entries().length, 2);
assert.equal(torch.isLit(), false);
heldMode = 'item';
assert.equal(torch.canThrow(), false);

// Reusable cave flames must use the same contact gate as existing fire furniture.
heldMode='tool'; area='cave'; scene.children.length=0;
const flame={name:'sconce-flame-cave',parent:scene,visible:false,children:[],inCone:true,
  userData:{torchIgnitionBounds:[-.32,-.28,-.32,.32,.52,.32]}}; // Matches the composer-owned lit/hidden flame, without a helper mesh.
flame.matrixWorld={object:flame}; scene.children.push(flame);
torch.init(deps);
torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'an unlit sconce cannot light the torch');
flame.visible=true;
covered=true;
torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'cover still blocks a lit sconce');
covered=false;
torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'a visible sconce flame lights the held torch');
assert.equal(torch.debug.lastStrike.source,'sconce-flame-cave');
torch.init(deps);
scene.children.length=0;
const tileAnchor={parent:scene,inCone:true}; // Ground contact supplies its own fixed world box.
world.PersistentGroundFire={touchesIgnitionSource(map,matches){
  return map==='cave'&&!!matches(tileAnchor,{object:tileAnchor});
}};
covered=true; torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'cover still blocks ground fire');
covered=false; tileAnchor.inCone=false; torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'out-of-cone ground fire cannot ignite the torch');
tileAnchor.inCone=true; torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'unlit torch strikes can draw fire from a burning tile');
assert.equal(torch.debug.lastStrike.source,'ground fire');
delete world.PersistentGroundFire;
scene.children.length=0;
// Fixed source metadata is independent of render particles and knockback hazard flags.
const anchor={name:'wing flame',parent:scene,visible:false,inCone:true,userData:{torchIgnitionBounds:[-.4,-.08,-.4,.4,.85,.4]}};
anchor.matrixWorld={object:anchor}; scene.children.push(anchor);
torch.init(deps);
const previousSoundCount=swingSounds.length;
torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'unlit goal flame cannot ignite a torch');
assert.equal(swingSounds.length,previousSoundCount+1,'unlit miss plays a standard weapon swing');
assert.equal(swingSounds.at(-1)[2],player,'swing originates from the player');
anchor.visible=true;
covered=true;torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'fixed flame source honors cover');
covered=false;torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'completed wing flame ignites without particle geometry');
const litSoundCount=swingSounds.length;
torch.swingAtAim(cone);
assert.equal(swingSounds.length,litSoundCount+1,'lit swings use the same cue once');
staggered=true;torch.swingAtAim(cone);staggered=false;
heldMode='item';torch.swingAtAim(cone);heldMode='tool';
torch.swingAtAim(null);
assert.equal(swingSounds.length,litSoundCount+1,'blocked, unequipped or invalid strikes are silent');
torch.init(deps);scene.children.length=0;
const wallTorch={name:'wall torch',parent:scene,userData:{},children:[]};
const tip={parent:wallTorch,inCone:true};tip.matrixWorld={object:tip};
wallTorch.userData.wallTorchFireAnchor=tip;wallTorch.children.push(tip);scene.children.push(wallTorch);
torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'wall torch uses its real tip rather than the bracket');
// Raised wall fire must use the same committed pitch as the forehand, not a later camera bearing.
torch.init(deps);
tip.requiresUpwardAim = true;
torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'a level swing cannot retrieve elevated flame outside its volume');
cameraAim = { x: 1, y: 1, z: 0 }; // Non-unit aim is accepted and normalized by the visual owner.
const raised = torch.forehandSwingVisual().options;
assert.ok(Math.abs(raised.conePitch - Math.PI / 4) < 1e-10);
const raisedCone = {rangePx: raised.coneRangePx, halfConeRad: raised.coneHalfConeRad, angle: raised.coneAngle, pitch: raised.conePitch};
cameraAim = { x: 1, y: -1, z: 0 }; // Look down after starting the upward swing.
covered = true;
torch.swingAtAim(raisedCone);
assert.equal(torch.isLit(),false,'even a correctly aimed raised swing cannot light through cover');
covered = false;
torch.swingAtAim(raisedCone);
assert.equal(torch.isLit(),true,'raised flame receives the committed upward volume despite later camera movement');
assert.ok(Math.abs(torch.debug.lastStrike.pitchDeg - 45) < 1e-10);
assert.equal(torch.debug.lastStrike.collider,'pie-prism');
cameraAim = { x: 0, y: 0, z: 0 };
assert.equal(torch.forehandSwingVisual(),null,'invalid camera direction cannot start a swing');
cameraAim = { x: 1, y: 0, z: 0 };
torch.init(deps);scene.children.length=0;
const cluster={name:'candle cluster',parent:scene,inCone:true,userData:{festivalWeatherFire:true,hobunjiAmbientFurnitureVfxKey:'candleCluster',
  authoredFurnitureData:{parts:[{id:'wick',transform:{x:0,y:.3,z:0,sy:.1}}],particleEmitters:[{type:'fire',attachedPartId:'wick'}]}}};
cluster.matrixWorld={object:cluster};scene.children.push(cluster);
raining=true;torch.swingAtAim(cone);
assert.equal(torch.isLit(),false,'rain-suppressed festival candles are not sources');
raining=false;torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'dry candle cluster supplies flame at authored wick height');
// Ordinary animals are forwarded to the existing burning-body source authority, not simulated by the torch.
torch.init(deps);scene.children.length=0;
const animal={name:'burning livestock',avatarRef:{group:{parent:scene,inCone:true}}};
world.Combat.deps.animalObjects=new Set([animal]);
world.BurningEntityHazards={findTorchSource(matches,registry){
  assert.equal(registry.animalObjects,world.Combat.deps.animalObjects);
  return matches(animal.avatarRef.group)?animal:null;
}};
torch.swingAtAim(cone);
assert.equal(torch.isLit(),true,'ordinary burning animals are eligible sources');
assert.equal(torch.debug.lastStrike.source,'burning burning livestock');
delete world.BurningEntityHazards;


const game = read('docs/game.js');
const rangedCode = read('docs/js/combat/ranged-weapons.js'); // Static integration checks accompany the independent state-machine mock.
const damageStart = game.indexOf('      function damageCreature('); // Execute the real ingress checks before constructing the unrelated damage dependencies.
const damageGateEnd = game.indexOf('        const damageSource =', damageStart);
assert(damageStart >= 0 && damageGateEnd > damageStart);
const damageGate = vm.createContext({
  window: { RangedWeapons: { meleeReachCheck: (attacker, target) => ({
    reachable: target.verticalGap <= 0.4, verticalGap: target.verticalGap, allowance: 0.4,
  }) } },
  performance: { now: () => 100 }, player, TILE: 64, heldMode: 'tool',
  activeTool: 'adventuring', lastMeleeHeightBlock: null,
});
vm.runInContext(game.slice(damageStart, damageGateEnd) + 'return true; } return true; }', damageGate);
const torchHit = { abilityId: 'torch_swing' };
assert.equal(damageGate.damageCreature({ health: 10, verticalGap: 0.8 }, 6, 0, 0, 0, torchHit), false,
  'torch contact honors the same final vertical reach gate as a melee weapon');
assert.equal(damageGate.lastMeleeHeightBlock.verticalGap, 0.8);
assert.equal(damageGate.damageCreature({ health: 10, verticalGap: 0.4 }, 6, 0, 0, 0, torchHit), true,
  'a height gap at the weapon reach tolerance still allows a torch hit');
assert.equal(damageGate.damageCreature({ health: 10, verticalGap: 0.8 }, 6, 0, 0, 0, { ranged: true }), true,
  'the held torch cannot impose melee reach on a projectile hit');
assert.equal(damageGate.damageCreature({ health: 10, verticalGap: 0.8 }, 6, 0, 0, 0, { ...torchHit, meleeContactVerified: true }), true,
  'a verified pitched hit must not be rejected by the legacy flat height gate');
assert.equal(damageGate.damageCreature({ health: 0, verticalGap: 0 }, 6, 0, 0, 0, torchHit), false, 'retired actors reject the hit before height checks');
const torchActionStart = game.indexOf("const torchVisual = activeTool === 'adventuring'"); // The central action dispatch must start the forehand before queuing the physical contact.
const torchActionQueued = game.indexOf('pendingAction = { col: reticle.col, row: reticle.row, action: activeAction, tool: activeTool };', torchActionStart);
assert(torchActionStart >= 0 && torchActionQueued > torchActionStart, 'torch action queues contact after selecting its visual');
const torchDispatch = game.slice(torchActionStart, torchActionQueued);
assert(torchDispatch.includes('synchronizedSwing.call(window.Combat.deps, torchVisual.durationS, torchVisual.options)'), 'torch uses the shared hand-grip/visual clock when available');
assert(torchDispatch.includes('else triggerWeaponSwingVisual(torchVisual.durationS, torchVisual.options)'), 'fallback is present before combat hooks initialize');
assert(game.includes("authoredToolActionActive = activeTool !== 'weapon' && toolSwingT > 0"), 'all tool strokes, including torch, suppress idle stance while active');
assert(game.includes("opts.toolSlot === 'adventuring'"), 'visual trigger only permits explicitly tagged adventuring poses');
const arc = read('docs/js/action-arc-ui.js');
const ranged = read('docs/js/combat/ranged-weapons.js');
const bandits = read('docs/js/bandit-camps.js');
const assets = read('docs/config/weapon-sprite-assemblies.js');
const effects = read('docs/js/weapon-layer-effects.js');
const stances = read('docs/js/weapon-tool-stances.js');
const editor = read('docs/tools/attack-animation-editor/index.html');
const index = read('docs/index.html');
const grip = read('docs/js/hand-tool-grips.js');
const neutral = JSON.parse(read('docs/config/combat/weapon-idle-stances.json'));
assert.match(game, /adventuring: \['torch_swing', 'torch_throw'\]/);
assert.match(game, /getTorchProjectileVisual: \(\) =>/, 'game supplies the actual held torch texture and world transform');
assert.match(rangedCode, /projectileSprite:'assets\/toolsprites\/torch\.png', projectileVisualStyle:'spinningWeapon'/,
  'torch uses the thrown hatchet end-over-end spin');
assert.match(rangedCode, /textureSource, sourceTransform, visualScale: authoredScale, preserveSourceOrientation: false, dungeonFire: true/,
  'torch keeps its burning projectile payload while using bounded idle scale and direction-aligned artwork');
assert.match(rangedCode, /const sourceTransform = heldTransform\?\.position \? \{ position: heldTransform\.position \} : null/,
  'torch uses the held release point without copying the oversized held orientation or geometry');
assert.match(rangedCode, /heldSpin:true,heldSpinRevolutions:2\.5/, 'torch now shares the thrown hatchet in-hand spin');
assert.match(rangedCode, /itemKey === 'torch' \? normalizedAimRay\(deps\.getPlayerInteractionRay\?\.\(\)\)/,
  'the adventuring torch reads the live centered camera ray instead of the ranged-slot reticle wrapper');
assert.doesNotMatch(rangedCode, /invalidateAimTarget\?\.\('torch-strike-release', true\)/,
  'a torch throw no longer forces an unrelated ranged-slot focus scan');
assert.match(game, /AdventuringTools\.updateThrow\(\{/, "torch projectile commits only from the active pose's strike frame");
assert.match(game, /holdTorchAim/, 'touch keeps its throw aim after input release through the actual strike');
assert.match(game, /torchThrowActionPresses\.delete\(actionId\)/, 'controller and keyboard release preserve throw input ownership');
assert.match(game, /_torchThrowPress = act === 'torch_throw'/, 'touch pointer starts a held throw');
assert.match(game, /AdventuringTools\?\.releaseThrow\?\.\('touch-arch-release'\)/, 'mobile releases commit');
assert.match(game, /AdventuringTools\?\.cancelThrow\?\.\('touch-pointer-cancel'\)/, 'touch cancellation never fires');
assert.match(game, /beginThrowVisual: \(durationS, options\)/, 'torch reuses the common held visual timeline');
assert.match(game, /window\.AdventuringTools\?\.swingAtAim\(combatSwingCone\)/);
assert.match(game, /equipmentSlots\.adventuring = 'torch'/);
assert.match(game, /adventuringToolActionButtons\(\)/);
// Tool-slot order, including the optional back-carried Burden, is exercised against ActionArcUI in test-tool-arch-back-burden-order.js.
assert.match(arc, /_openAdventuringArc\(\)/);
assert.match(ranged, /function throwAdventuringTorch\(visual = null\)/, 'torch accepts the held sprite snapshot for the hatchet launch path');
assert.match(ranged, /projectileSprite:'assets\/toolsprites\/torch\.png', projectileVisualStyle:'spinningWeapon'/, 'torch uses the hatchet projectile tumble');
assert.match(ranged, /dungeonFire:\s*true/, 'torch remains a permanent burning projectile independent of its aim/visual transform');
assert.match(ranged, /DevRandomRuinHitPuzzles\?\.contactAdventuringTorchSegment/);
assert.match(bandits, /igniteTorchSegment\(/);
assert.match(bandits, /igniteAimedTentWithTorch\(/);
assert.match(assets, /torch: \{[\s\S]*?litOnly: true/);
assert.match(effects, /fx\.config\.litOnly/);
const recipeWindow = {};
vm.runInNewContext(assets, { window: recipeWindow });
const recipes = recipeWindow.WEAPON_SPRITE_ASSEMBLY_CONFIG.weapons;
assert.equal(recipes.torch.base.targetHex, recipes.hachutuTorchStaff.base.targetHex);
const torchFire = recipes.torch.base.vfx;
const staffFire = recipes.hachutuTorchStaff.base.vfx;
assert.equal(torchFire.fixedMasteryRank, 5);
assert.equal(torchFire.masteryClusters, 1);
assert.equal(torchFire.rate, staffFire.rate / staffFire.masteryClusters);
for (const key of ['size', 'life', 'speed', 'worldRise', 'visualScale', 'masteryFocus', 'blendMode', 'opacity']) {
  assert.equal(torchFire[key], staffFire[key], `torch shares staff tip's ${key}`);
}
assert.match(read('docs/js/weapon-sprite-assemblies.js'), /if \(modularShaft && modularShaft\.fireAssembly === def\?\.shapeKey/,
  'a rigid torch without a shape or modular shaft must reach base-sprite recolor and fire setup');
assert.match(grip, /key === 'torch' \|\| key === 'harlyaolongsword'/);
assert.equal(neutral.stances.torchHold.worldUpright, true);
assert.match(stances, /ToolWorldUpright\?\.apply/);
assert.match(editor, /id="worldUpright"/);
assert.match(editor, /torch_idle/);
assert.match(index, /js\/adventuring-tools\.js/);
assert.match(index, /js\/tool-world-upright\.js/);
assert.match(read('docs/js/pixel-probe.js'), /Adventuring Tools:/);
const nativeHit = read('docs/js/dev-random-ruin-hit-puzzles.js');
assert.match(nativeHit, /source\.userData\.fireHazard = true/);
assert.match(nativeHit, /isIgnitionSourceAlongSegment/);
assert.match(nativeHit, /contactAdventuringTorchSegment/);

world.THREE={Vector3,Box3};
area='ruin';
{
  const near={parent:scene,bounds:[.5,0,0,1,1,1]},high={parent:scene,bounds:[0,4,0,1,5,1]},hidden={parent:{parent:scene,visible:false},bounds:[0,0,0,1,1,1]};
  const targets=[near,high,hidden]; // Distinct heights and visibility exercise actual area contact.
  let ignited=[];
  world.DungeonFire={contactMelee(matches,all,team){
    assert.equal(all,true);assert.equal(team,'environment');
    for(const target of targets)if(matches(target))ignited.push(target);
    return ignited.length>0;
  }};
  world.DevRandomRuinHitPuzzles={contactTorchMelee:()=>false};
  world.BanditCamps={igniteTorchMelee(){throw Error('uncredited flame cannot claim bandit arson');}};
  world.TribeCamps={igniteTorchMelee(){throw Error('uncredited flame cannot claim tribal arson');}};
  covered=false;
  assert.equal(torch.igniteArea({area:'ruin',x:0,y:.5,z:.5,radius:1,allowCamps:false}),true);
  assert.deepEqual(ignited,[near]);
  ignited=[];covered=true;
  assert.equal(torch.igniteArea({area:'ruin',x:0,y:.5,z:.5,radius:1,allowCamps:false}),false,'cover blocks flame');
  covered=false;
  assert.equal(torch.igniteArea({area:'farm',x:0,y:.5,z:.5,radius:1,allowCamps:false}),false,'wrong-area impacts cannot ignite');
}
assert.match(nativeHit, /temporaryTorchPickupsDisabled:true/);
assert.match(nativeHit, /debugPickupTorch:\(\)=>false/);
assert.doesNotMatch(nativeHit, /function (?:spawnSourceTorch|pickupDroppedTorch|forceTorchWeaponMode|beginTorchSwing|updateTorchTimers)\(/, 'obsolete temporary torch subsystem must be physically removed');
assert.doesNotMatch(nativeHit, /loadout\.getSlot\s*=/, 'V50 must not monkey-patch combat loadout for retired torch');
assert.match(game, /getCurrentArea:\s*\(\) => currentArea, \/\/ Adventuring Tools/);
assert.doesNotMatch(read('docs/js/dev-random-ruin-solvability.js'), /torch route exceeds burn duration/);
console.log('Adventuring Tools integration/state assertions passed.');
