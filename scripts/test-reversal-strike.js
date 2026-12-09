const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const abilities = new Map(); // Capture the real registration.
const player = { x: 0, y: 0, angle: 0, health: 100 };
const Combat = { abilities: { register: (id, def) => abilities.set(id, def) } };
const window = { Combat };
vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-quickattacks.js','utf8'), { window, performance: {now: () => 0}, console });
const qa = Combat.quickAttackData;
const front = {x: 5,y: 0,health: 100,areaId:'farm'};
const rear = {x:-5,y:0,health:100,areaId:'farm'};
const far = {x:-11,y:0,health:100,areaId:'farm'};
const side = {x:0,y:5,health:100,areaId:'farm'};
const hidden = {...rear,_denHidden:true};
const distantArea = {...rear,areaId:'town'};
const deps = {player,hostileObjects:[front,far,side,hidden,distantArea,rear],getCurrentArea:()=> 'farm'};
assert.equal(qa.rearEnemyInRange(player,rear,5),true);
for (const target of [front,far,side,hidden]) assert.equal(qa.rearEnemyInRange(player,target,10),false);
const snapshot = qa.rearOpportunity(deps,10);
assert.equal(snapshot.nearest,rear);
assert.equal(snapshot.targets.size,1);
player.angle = Math.PI;
assert.equal(snapshot.targets.has(rear),true,'turning does not erase the activation snapshot');
assert.equal(qa.rearEnemyInRange(player,rear,10),false);
assert.equal(qa.conditionalEffectScale('exhausted','rearEnemy',{exhausted:true,rearEnemy:true}),2);
assert.equal(qa.conditionalEffectScale('exhausted','rearEnemy',{exhausted:false,rearEnemy:true}),0);
assert(abilities.has('reversalStrike'));
assert.equal(qa.TECHNIQUES.reversalStrike.condKey,'rearEnemy');
console.log('Reversal Strike geometry, activation snapshot, registration and mastery condition passed');

// Activation bypasses cached sight, and only rear geometry survivors need expensive probes.
player.angle = 0;
let probes = [];
deps.canTargetRearQuickAttack = (candidate, reach, fresh) => { probes.push({candidate, reach, fresh}); return candidate !== rear; };
assert.equal(qa.rearOpportunity(deps, 10).nearest, null);
assert.equal(probes.length, 1);
assert.equal(probes[0].fresh, true);
assert.equal(qa.rearCandidateEligible(deps, rear, 10), false);
assert.equal(probes.at(-1).fresh, false);
deps.canTargetRearQuickAttack = () => true;
const close = {...rear, x:-2};
deps.hostileObjects = [rear, close];
assert.equal(qa.rearOpportunity(deps, 10).nearest, close);
window.ResourceSystem = { movementMultiplier: () => .5 };
assert.equal(qa.rearLungeReach(deps, 'reversalStrike', {lungePx: 100, horizontalLungePx: 10}), 50);
player.lunging = true;
assert.equal(qa.rearLungeReach(deps, 'reversalStrike', {lungePx: 100}), 0);
player.lunging = false;
window.Mounts = {rideState:'mounted'};
assert.equal(qa.rearLungeReach(deps, 'reversalStrike', {lungePx: 100}), 0);
window.Mounts = null;
window.Combat.loadout = {getSlot: () => 'reversalStrike'};
deps.TILE = 32;
assert.equal(qa.additionalConditions(deps, close).rearEnemy, true, 'unfiltered condition calls support training');
console.log('Rear opportunity fresh sight, nearest selection, mobility, mounted gating and unfiltered training passed');


// Exercise native eligibility against controlled height, hostility and sight inputs.
const gameSource = fs.readFileSync('docs/game.js','utf8');
const nativeStart = gameSource.indexOf('function canStartRearQuickAttack()');
const nativeEnd = gameSource.indexOf('function snapRearQuickAttackAim(', nativeStart);
assert(nativeStart >= 0 && nativeEnd > nativeStart);
const nativePlayer = {x:0,y:0,lungeHeightUnits:1};
let sightFresh = null;
const nativeContext = {
  player:nativePlayer, TILE:32, playerMesh:{position:{y:0}}, _playerGroundY:()=>0,
  rearQuickAimScratch:{}, autoTargetCandidateValid:(target, reach)=>target.health>0 && Math.hypot(target.x,target.y)<=reach,
  autoTargetVisible:(_target,fresh)=>{sightFresh=fresh;return true;},
  resolveAutoTargetAimPoint:target=>({x:target.x/32,y:target.height??0.55,z:target.y/32}),
  menuOpen:false,dialogueOpen:false,sitInteraction:false,farmEditMode:false,characterViewMode:{enabled:false},
  window:{RangedWeapons:{actorHitbox:()=>({center:{x:0,y:.55,z:0}})},Combat:{
    meleeLungeProfile(reach,pitch){return {distancePx:pitch>=0 ? reach*(1-pitch/Math.PI)*Math.cos(pitch) : reach*(1-Math.abs(pitch)/(Math.PI/2))};}
  }},
};
vm.createContext(nativeContext);
vm.runInContext(gameSource.slice(nativeStart,nativeEnd),nativeContext);
const enemy = {x:-90,y:0,health:100,state:'chase',targetPlayer:nativePlayer};
assert.equal(nativeContext.canTargetRearQuickAttack(enemy,100,true),true);
assert.equal(sightFresh,true);
assert.equal(nativeContext.canTargetRearQuickAttack({...enemy,height:4},100),false,'upward projection excludes unreachable elevated enemies');
assert.equal(nativeContext.canTargetRearQuickAttack({...enemy,height:-3},100),false,'downward projection excludes unreachable lower enemies');
assert.equal(nativeContext.canTargetRearQuickAttack({...enemy,state:'idle'},100),false,'passive wildlife cannot trigger a reversal');
assert.equal(nativeContext.canTargetRearQuickAttack({...enemy,targetPlayer:{}},100),false,'enemy pursuing another player is not a rear threat');
assert.equal(nativeContext.canStartRearQuickAttack(),true);
nativeContext.window.DevInspectTools={ownsCamera:()=>true};
assert.equal(nativeContext.canStartRearQuickAttack(),false,'developer camera ownership prevents activation');
console.log('Native rear-target eligibility and camera ownership passed');
