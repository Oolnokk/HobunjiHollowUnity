'use strict';

// Run the real torch contact owner with the shipped Three.js and melee collider,
// rather than teaching a mocked meleeHit that looking upward should work.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const read = file => fs.readFileSync(file, 'utf8');
const world = {}; // Isolated production runtime, with no browser renderer needed.
const runtime = vm.createContext({window: world, console, performance: {now: () => 1000}});
vm.runInContext(read('docs/vendor/three/three.global.min.js'), runtime);
const THREE = runtime.THREE = world.THREE;
for (const file of ['docs/js/combat/combat-core.js', 'docs/js/combat/weapon-shape-stats.js', 'docs/js/adventuring-tools.js']) {
  vm.runInContext(read(file), runtime, {filename: file});
}
const player = {x: 0, y: 0, angle: 0}; // Actor coordinates in pixels, box in world tiles.
const bodyBox = new THREE.Box3(new THREE.Vector3(-.25,.1,-.25),new THREE.Vector3(.25,.9,.25));
const bodyHitbox = {box: bodyBox, center: bodyBox.getCenter(new THREE.Vector3())};
world.RangedWeapons = {actorHitbox: actor => actor === player ? bodyHitbox : null};
const combat = world.Combat;
combat.init({player,TILE:64,hostileObjects:[],weaponAbility:()=>({rangePx:128,damage:6,knockbackPxS:360})});
combat.comboData = {swingCombo:[{anim:'sweep',dirSign:1,windupS:.345,strikeS:.07,holdS:.43,rangeMul:1,halfConeDeg:26,damageMul:1,knockbackMul:.45}],RANGE_SCALE:.6};
combat.comboStepPose = () => ({}); // Pose data is irrelevant to the contact; actual range and angle come from the weapon shape.
const scene = new THREE.Scene();
const mount = new THREE.Group();
const tip = new THREE.Group(); // Same flame-anchor metadata and actual world transform as an authored wall torch.
mount.name = 'raised wall torch';
mount.userData.wallTorchFireAnchor = tip;
scene.add(mount);
mount.add(tip);
let cameraAim = {x:1,y:0,z:0}; // Mutable live aim must not override the strike's saved cone.
let cover = null; // Sight-owner stub records unrelated geometry vs. the fixture's own bracket.
world.NearbyVolumeCollision = {segmentSightHit:()=>cover};
const torch = world.AdventuringTools;
const deps = {THREE,getActiveTool:()=> 'adventuring',getHeldMode:()=> 'tool',
  getEquippedTool:()=> 'torch',getCurrentArea:()=> 'cave',getActiveScene:()=>scene,
  getMeleeAimDirection:()=>cameraAim};
function capture(aim) {
  cameraAim = aim;
  const visual = torch.forehandSwingVisual().options;
  return {rangePx:visual.coneRangePx,halfConeRad:visual.coneHalfConeRad,angle:visual.coneAngle,pitch:visual.conePitch};
}
function strike(cone, expected, label) {
  torch.init(deps); // Fresh unlit torch for each independent physical contact.
  assert.equal(torch.swingAtAim(cone).ok,true,label);
  assert.equal(torch.isLit(),expected,label);
}
torch.init(deps);
const level = capture({x:1,y:0,z:0});
const upward = capture({x:1,y:1,z:0});
const downward = capture({x:1,y:-1,z:0});
mount.position.set(.75,1.35,0);
strike(level,false,'level attack misses a raised flame');
strike(upward,true,'upward swing reaches the actual transformed flame box even after camera looks down');
assert.equal(torch.debug.lastStrike.source,'raised wall torch');
cover = {t:.25,object:new THREE.Group()};
strike(upward,false,'unrelated cover blocks every sampled flame contact');
cover = {t:.25,object:mount};
strike(upward,true,'the fixture itself does not obstruct its own flame');
cover = null;
tip.visible = false;
strike(upward,false,'hidden flame is not a source');
tip.visible = true;
mount.position.set(.75,3,0);
strike(upward,false,'flame above maximum reach cannot be retrieved');
mount.position.set(.75,1.35,1.2);
strike(upward,false,'flame outside the cone azimuth cannot be retrieved');
mount.position.set(.75,-.45,0);
strike(downward,true,'a downward swing also reaches a lower source');

// Native cave/shaft sconces use fixed local flame bounds rather than the wall-torch tip field.
scene.remove(mount);
const sconce = new THREE.Group(); // Transform and local bound tested independently of particle geometry.
sconce.name = 'cave sconce';
sconce.position.set(.85,1.55,0);
sconce.userData.torchIgnitionBounds = [-.32,-.28,-.32,.32,.52,.32];
scene.add(sconce);
strike(level,false,'level swing misses the elevated cave flame');
strike(upward,true,'pitched swing reaches the cave sconce local bounds');
sconce.visible = false;
strike(upward,false,'unlit cave sconce cannot supply fire');

// Evaluate the actual pose-path condition from game.js for the relevant equipment states.
const game = read('docs/game.js');
const condition = game.match(/const meleeOrbit = ([^;]+);/);
assert.ok(condition,'shared melee orbit policy is present');
const orbit = vm.runInNewContext('(s_meleeReticleOrbit, activeTool, equipmentSlots, combatSwingAnim, combatSwingCone) => ' + condition[1]);
assert.equal(orbit(true,'weapon',{},'sweep',{}),true);
assert.equal(orbit(true,'adventuring',{adventuring:'torch'},'sweep',{}),true);
assert.equal(orbit(false,'adventuring',{adventuring:'torch'},'sweep',{}),false);
assert.equal(orbit(true,'adventuring',{adventuring:'torch'},'ranged',null),false);
assert.equal(orbit(true,'adventuring',{adventuring:'jug'},'sweep',{}),false);
console.log('Torch camera aim: real 3D wall/cave flame contacts, cover, elevation, and pose routing passed.');
