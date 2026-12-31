#!/usr/bin/env node
'use strict';

// Cliff climbing: fast jump-down descents, cancel-by-moving-backward drops,
// map-boundary escarpments that can't be climbed/entered/spawned on, and
// hostiles that climb after the player and get shot off the face.

const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const TILE = 64;
const context = { window: {}, Date, performance: { now: () => 0 }, queueMicrotask };
context.window.window = context.window;
vm.runInNewContext(fs.readFileSync('docs/js/map-boundary-guard.js', 'utf8'), context);
vm.runInNewContext(fs.readFileSync('docs/js/climb-system.js', 'utf8'), context);
vm.runInNewContext(fs.readFileSync('docs/js/combat/knockback-collision-impact.js', 'utf8'), context); // Owns the IMPACT!!! callout gate cliff falls report through.
vm.runInNewContext(fs.readFileSync('docs/js/creature-cliff-climb.js', 'utf8'), context);
const { ClimbSystem, CreatureCliffClimb, MapBoundaryGuard } = context.window;

// ground(0) | wall | wall | plateau(1) | plateau(1) | boundary wall | boundary top
function makeGrid() {
  return [[
    { type: 'grass', elevTier: 0 },
    { type: 'grass', elevTier: 0, incline: true },
    { type: 'grass', elevTier: 0, incline: true },
    { type: 'grass', elevTier: 1 },
    { type: 'grass', elevTier: 1 },
    { type: 'grass', elevTier: 1, incline: true, mapBoundary: true },
    { type: 'grass', elevTier: 3, mapBoundary: true },
  ]];
}
let grid = makeGrid();
let moveInput = { x: 0, y: 0 };
const player = { x: TILE * 0.5, y: TILE * 0.5, angle: 0, climbing: false, vx: 0, vy: 0, health: 10 };
const facingCardinal = angle => Math.cos(angle) >= 0 ? { x: 1, y: 0, name: 'east' } : { x: -1, y: 0, name: 'west' };
ClimbSystem.init({
  _isZoneArea: () => true,
  getCurrentArea: () => 'zone',
  player,
  facingCardinal,
  getActiveGrid: () => grid,
  getActiveCols: () => grid[0].length,
  getActiveRows: () => 1,
  TILE,
  isSolid: () => false,
  tileSurfaceYInArea: tile => (tile.elevTier || 0) * 2,
  clamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)),
  getMountRideState: () => 'none',
  showToast() {},
  setFacingAngle() {}, setTargetAimAngle() {}, setLastMoveAngle() {},
  getMovementInput: () => moveInput,
});
function runClimb(maxS = 5, step = 1 / 60) {
  for (let t = 0; t < maxS && player.climbing; t += step) ClimbSystem.updateClimb(step);
}

// --- Ascent, then cancel by moving backward -------------------------------
let target = ClimbSystem.getClimbTarget();
assert.equal(target?.type, 'wall', 'facing the plateau wall offers a climb');
assert.equal(target.descending, false, 'ground -> plateau is an ascent');
assert.equal(ClimbSystem.startClimb(target), true);
assert.equal(player.climbHopCount, 3, 'ascent keeps the staggered hop climb');
for (let i = 0; i < 20; i++) ClimbSystem.updateClimb(1 / 60);
assert(player.climbSurfaceY > 0, 'partway up the face');
moveInput = { x: -1, y: 0 }; // Away from the wall.
for (let i = 0; i < 12; i++) ClimbSystem.updateClimb(1 / 60);
assert.equal(ClimbSystem.debug.lastJumpMode, 'cancel-drop', 'holding backward lets go of the wall');
moveInput = { x: 0, y: 0 };
runClimb();
assert.equal(player.climbing, false, 'the drop finishes');
assert.equal(player.x, TILE * 0.5, 'dropped back to the start tile');
assert.equal(player.climbSurfaceY, 0, 'landed on the ground it climbed from');

// A brief backward tap (under the hold time) doesn't cancel.
target = ClimbSystem.getClimbTarget();
ClimbSystem.startClimb(target);
for (let i = 0; i < 10; i++) ClimbSystem.updateClimb(1 / 60);
moveInput = { x: -1, y: 0 };
ClimbSystem.updateClimb(1 / 60);
moveInput = { x: 0, y: 0 };
runClimb();
assert.equal(player.x, TILE * 3.5, 'a tap backward does not cancel; the climb completes onto the plateau');
assert.equal(player.climbSurfaceY, 2);

// --- Descent is a fast jump + roll ----------------------------------------
player.x = TILE * 3.5; player.angle = Math.PI; player.dodging = false;
target = ClimbSystem.getClimbTarget();
assert.equal(target?.type, 'wall');
assert.equal(target.descending, true, 'plateau -> ground is a descent');
ClimbSystem.startClimb(target);
assert.equal(player.climbHopCount, 1, 'descent is a single leap');
let elapsed = 0;
while (player.climbing && elapsed < 5) { ClimbSystem.updateClimb(1 / 60); elapsed += 1 / 60; }
assert(elapsed < 0.5, `jump-down is much faster than the hop climb (${elapsed.toFixed(2)}s)`);
assert.equal(player.dodging, true, 'landing rolls forward');
assert(player.dodgeDirX < 0, 'the roll continues in the jump direction');
moveInput = { x: 1, y: 0 };
assert.equal(player.climbing, false);
moveInput = { x: 0, y: 0 };

// --- Dodge releases a climb rather than spending a defensive sidestep ----
const deliberateFalls = []; // Captures FallSystem arrivals to verify manual releases keep deliberate landing costs.
context.window.FallSystem = {
  dropTiers: height => height / 2,
  land: (_entity, fall) => deliberateFalls.push(fall),
  resetGrip() {},
};
const handholdRoute = { // Mimics the two holds required for an exterior cliff face and its safe base.
  id: 'dodge-release-test',
  normal: { x: 1, z: 0 },
  tangent: { x: 0, z: 1 },
  upperNode: 1,
  nodes: [{ id: 0, x: 0.5, z: 0.5, y: 0 }, { id: 1, x: 1.5, z: 0.5, y: 2 }],
};
player.x = TILE * 0.5; player.y = TILE * 0.5; player.angle = 0; player.dodging = false;
assert.equal(ClimbSystem.startClimb({ type: 'cliffRoute', route: handholdRoute, entry: 1 }), true);
assert.equal(ClimbSystem.cliffDodge(), true, 'dodge is consumed as a release while hanging on a handhold');
assert.equal(player._cliffRouteSession, null, 'releasing leaves the handhold route immediately');
assert.equal(ClimbSystem.debug.lastJumpMode, 'fall-released', 'release uses the existing controlled fall');
assert.equal(player._climbFall?.deliberate, true, 'intentional release is distinct from accidentally losing grip');
assert.equal(player.dodging, false, 'release never begins a combat dodge');
runClimb();
assert.equal(player.x, TILE * 0.5, 'handhold release lands at the safe route base');
assert.equal(player.climbing, false, 'release finishes with grounded movement');
assert.equal(deliberateFalls.length, 1, 'the shared fall-landing logic receives the release');
assert.equal(deliberateFalls[0].source, 'climb released');
assert.equal(ClimbSystem.cliffDodge(), false, 'the same button is not swallowed after landing');

// Authored ruin walls use ClimbSurfaces rather than player.climbing and must also detach.
let wallReleases = 0; // Counts calls to the ClimbSurfaces release handler.
let wallFallRequested = false; // Confirms Dodge requests physical falling rather than Jump's existing detach.
context.window.ClimbSurfaces = {
  release: options => {
    if (!player.onClimbSurface) return false;
    player.onClimbSurface = null;
    wallFallRequested = options?.fall === true;
    wallReleases++;
    return true;
  },
};
player.onClimbSurface = { id: 'ruin-wall', v: 4 };
assert.equal(ClimbSystem.cliffDodge(), true, 'dodge detaches from an authored climbable ruin wall');
assert.equal(player.onClimbSurface, null, 'wall climb no longer owns movement');
assert.equal(wallReleases, 1, 'dodge uses the existing release operation exactly once');
assert.equal(wallFallRequested, true, 'dodge asks the wall climb owner for a physical fall');
assert.equal(player.dodging, false, 'detaching never starts a combat dodge');
assert.equal(ClimbSystem.cliffDodge(), false, 'normal dodge remains available after a wall release');

player.x = TILE * 0.5; player.y = TILE * 0.5; player.angle = 0;
target = ClimbSystem.getClimbTarget();
assert.equal(ClimbSystem.startClimb(target), true);
for (let i = 0; i < 20; i++) ClimbSystem.updateClimb(1 / 60);
assert.equal(ClimbSystem.cliffDodge(), true, 'dodge interrupts a scripted wall ascent');
assert.equal(ClimbSystem.debug.lastJumpMode, 'cancel-drop', 'the ascent uses the existing safe drop path');
assert.equal(player.dodging, false, 'scripted wall release does not evade');
runClimb();
assert.equal(player.x, TILE * 0.5, 'scripted release returns to the starting ground');

// --- Map boundary escarpments ---------------------------------------------
player.dodging = false; player.x = TILE * 4.5; player.angle = 0;
assert.equal(ClimbSystem.getClimbTarget(), null, 'a boundary escarpment wall is never climbable');
const mapRoot = { tiles: { '0,0': { borderEscarpment: true }, '1,0': { borderEntryGate: true, borderEscarpment: true }, '2,0': { distantBoundaryLandscape: true }, '3,0': {} } };
const merged = new Map([['0,0', { c: 0, r: 0 }], ['1,0', { c: 1, r: 0 }], ['2,0', { c: 2, r: 0 }], ['3,0', { c: 3, r: 0 }]]);
assert.equal(MapBoundaryGuard.markMergedTiles(mapRoot, merged), 2);
assert.equal(merged.get('0,0').mapBoundary, true);
assert.equal(!!merged.get('1,0').mapBoundary, false, 'the entry gate cut stays open');
assert.equal(merged.get('2,0').mapBoundary, true);
const spawn = MapBoundaryGuard.relocateOffBoundary(grid, 7, 1, TILE * 6.5, TILE * 0.5, TILE);
assert.equal(spawn?.col, 4, 'a spawn on a boundary top moves to the nearest placeable tile');
assert.equal(MapBoundaryGuard.relocateOffBoundary(grid, 7, 1, TILE * 0.5, TILE * 0.5, TILE), null, 'ordinary ground is left alone');
assert.equal(MapBoundaryGuard.blocksCreatureStep(grid, TILE, TILE * 4.5, 32, TILE * 5.2, 32), true, 'creatures cannot step onto boundary terrain');
assert.equal(MapBoundaryGuard.blocksCreatureStep(grid, TILE, TILE * 6.5, 32, TILE * 5.5, 32), false, 'one already on it may walk off');
const g2 = makeGrid();
MapBoundaryGuard.clearAround(g2, 7, 1, 6, 0, 1);
assert.equal(!!g2[0][6].mapBoundary || !!g2[0][5].mapBoundary, false, 'exits clear the boundary around them');

// --- Hostiles follow up cliffs and get shot off ---------------------------
grid = makeGrid();
CreatureCliffClimb.init({
  TILE, isSolid: () => false, tileSurfaceYInArea: tile => (tile.elevTier || 0) * 2,
  isZoneArea: () => true, getCurrentArea: () => 'zone',
  getActiveGrid: () => grid, getActiveCols: () => 7, getActiveRows: () => 1,
});
const footing = [], impactNumbers = [], impactCallouts = [];
context.window.ResourceSystem = { applyDamage(e, amt) { return amt; }, spendFooting(e, amt) { footing.push(amt); return amt; } };
context.window.WorldPopupText = { showCombatEffect(e,id,amount,credit,source) { impactNumbers.push({id,amount,credit,source}); return impactNumbers.length; }, showImpactCallout(e) { impactCallouts.push(e); } };
const hunter = { id: 'h1', x: TILE * 0.8, y: 32, state: 'chase', health: 10, areaId: 'zone' };
const prey = { x: TILE * 4.5, y: 32, health: 10 };
assert.equal(CreatureCliffClimb.update(hunter, 1 / 60, prey), true, 'a chasing hostile at the wall foot climbs after its target');
for (let i = 0; i < 15; i++) CreatureCliffClimb.update(hunter, 1 / 60, prey);
assert(hunter._cliffClimb.surfaceY > 0, 'it is on the face');
assert.equal(CreatureCliffClimb.knockOff(hunter, 'credited projectile', true), true, 'a projectile hit knocks it off');
for (let i = 0; i < 60 && hunter._cliffClimb; i++) CreatureCliffClimb.update(hunter, 1 / 60, prey);
assert.equal(hunter._cliffClimb, null);
assert.equal(hunter.x, TILE * 0.8, 'it falls back to the foot of the wall');
assert.equal(footing.length, 1, 'and lands hard');
assert.equal(impactNumbers.length, 2, 'a credited ordinary cliff landing emits actual Health and Footing');
assert(impactNumbers.every(e=>e.credit && e.source==='impact'));
assert.deepEqual(impactCallouts,[hunter],'one callout at the landing');
assert.equal(CreatureCliffClimb.update(hunter, 1 / 60, prey), false, 'retry waits for a cooldown');
for (let i = 0; i < 200; i++) CreatureCliffClimb.update(hunter, 1 / 60, prey);
for (let i = 0; i < 200 && (hunter._cliffClimb || hunter.x < TILE * 3); i++) CreatureCliffClimb.update(hunter, 1 / 60, prey);
assert.equal(hunter.x, TILE * 3.5, 'after the cooldown it climbs again and reaches the plateau');
assert.equal(CreatureCliffClimb.update({ ...hunter, x: TILE * 4.8, state: 'chase', _cliffClimbCooldownT: 0 }, 1 / 60, { x: TILE * 6.5, y: 32, health: 10 }), false, 'hostiles never climb boundary escarpments');

// --- Tribal low-obstacle traversal uses the real player jump sampler -------
// A separate context keeps the ordinary cliff mechanics above unchanged.
let hopClock = 1000;
const hopWindow = {};
const hopContext = vm.createContext({ window: hopWindow, self: hopWindow, performance: { now: () => hopClock } });
for (const name of ['player-air-motion-config','player-jump','projectile-tile-cover','creature-cliff-climb']) {
  vm.runInContext(fs.readFileSync('docs/js/' + name + '.js','utf8'),hopContext);
}
const hopGrid = Array.from({length:3},()=>Array.from({length:8},()=>({type:'grass',surfaceY:0})));
const hopTile = (x,z) => hopGrid[Math.floor(z)]?.[Math.floor(x)];
const solid = type => type === 'rock' || type === 'fence';
let blockedVolume = false, hopBudget = true;
const jumpPlayer = {physicalFeetY:0}; // NPC hops must not mutate the real player's jump state.
hopWindow.ProjectileTileCover.init({TileType:{ROCK:'rock',SHRUB:'shrub'},NORMAL_TOP:0,PLATEAU_UNIT:2,ROCK_H:.4,
  getCurrentArea:()=> 'zone',isCavernBuildingArea:()=>false,isChoppableTreeTile:()=>false});
hopWindow.PlayerJump.init({TILE,player:jumpPlayer,getCurrentArea:()=> 'zone',getActiveGrid:()=>hopGrid,_isZoneArea:()=>true,
  isSolid:solid,tileSurfaceYInArea:t=>t.surfaceY,worldSurfaceY:(x,z)=>hopTile(x/TILE,z/TILE)?.surfaceY,
  canPlayerOccupyAtHeight:(x,z)=>!blockedVolume || x/TILE<2 || x/TILE>3});
const hopApi=hopWindow.CreatureCliffClimb;
hopApi.init({TILE,isSolid:solid,tileSurfaceYInArea:t=>t.surfaceY,isZoneArea:()=>true,getCurrentArea:()=> 'zone',
  getActiveGrid:()=>hopGrid,takeGroupCreatureSearchSlot:()=>hopBudget,
  creatureCanEnterTile:(_def,x,z,fx,fz)=>hopTile(x/TILE,z/TILE)?.type==='grass'
    && (!Number.isFinite(fx)||Math.abs(hopTile(x/TILE,z/TILE).surfaceY-hopTile(fx/TILE,fz/TILE).surfaceY)<=.55)});
function hopHunter(extra={}) {
  hopClock+=1000;
  return {isTribeHunter:true,health:10,areaId:'zone',state:'return',x:1.72*TILE,y:1.5*TILE,def:{},...extra};
}
function hopRock(height,extra={}) { hopGrid[1][2]={type:'rock',surfaceY:0,projectileCoverHeightTiles:height,...extra}; }
function startHop(actor) {return hopApi.navigate(actor,5*TILE,1.5*TILE,100,1/60);}
function finishHop(actor,dt=1/60) {for(let i=0;i<250&&actor._cliffClimb;i++)hopApi.update(actor,dt,null);}
hopRock(.25);
let jumper=hopHunter();
assert.equal(startHop(jumper),true,'ordinary tribal travel hops directly over low rock');
assert.equal(jumper._cliffClimb.legs.length,1);
finishHop(jumper);
assert(jumper.x>3*TILE&&jumper._cliffClimb===null,'single hop lands on ordinary ground');
hopRock(.65);
jumper=hopHunter({mountSpecies:'nazgraku'});
assert.equal(startHop(jumper),true,'a reachable rock can serve as an intermediate support');
assert.equal(jumper._cliffClimb.legs.length,2);
const rockLandingsBefore=hopApi.debug.obstacleHops.rockLandings;
finishHop(jumper,1/40);
assert.equal(hopApi.debug.obstacleHops.rockLandings,rockLandingsBefore+1);
assert(jumper.x>3*TILE&&!jumper._cliffClimb,'two-hop crossing ends on ground at another timestep');
assert.equal(jumpPlayer._freeJump,undefined,'NPC never takes ownership of player jump');
for(const height of [.9,2]) {hopRock(height);assert.equal(startHop(hopHunter()),false,'tall cover must be routed around');}
hopRock(.25,{mapBoundary:true});assert.equal(startHop(hopHunter()),false,'boundary is never a shortcut');
hopGrid[1][2]={type:'fence',surfaceY:0};assert.equal(startHop(hopHunter()),false,'structural tiles do not qualify');
hopRock(.25);
assert.equal(startHop(hopHunter({isTribeHunter:false})),false,'ordinary wildlife retains its original behavior');
assert.equal(startHop(hopHunter({prone:true})),false,'prone hunters cannot hop');
assert.equal(startHop(hopHunter({_banditLunging:true})),false,'staged lunges keep movement ownership');
hopBudget=false;assert.equal(startHop(hopHunter()),false,'hop search respects shared search budget');hopBudget=true;
blockedVolume=true;assert.equal(startHop(hopHunter()),false,'independent volume obstruction is never bypassed');blockedVolume=false;
jumper=hopHunter();assert(startHop(jumper));hopApi.update(jumper,.3,null);
assert(hopApi.settleObstacleHop(jumper),'dormancy settles the in-flight record');
assert.equal(jumper.x,1.72*TILE,'abstract roster gets a verified ground coordinate');
assert.equal(jumper._cliffClimb,null);
jumper=hopHunter();assert(startHop(jumper));blockedVolume=true;finishHop(jumper);blockedVolume=false;
assert.equal(jumper.x,1.72*TILE,'changed collider aborts the committed hop to takeoff ground');
assert.equal(jumper._cliffClimb,null);
// Audit: a real mounted composite contributes lower-body dimensions and
// must not borrow the local player's raised-support state.
let largestRadius=0, largestHeight=0, railing=false;
hopWindow.HobunjiWalkableElevation={railBlocksBox(_x,_z,r,_y,h){largestRadius=Math.max(largestRadius,r);largestHeight=Math.max(largestHeight,h);return railing;}};
hopRock(.65);
const mounted=hopHunter({x:1.5*TILE,avatarRef:{modelWidth:.7,modelHeight:1.05,riderMount:{root:{userData:{omgurkuComposite:{builtLowerWidth:1.21,builtLowerHeight:.51}}}}}});
assert(startHop(mounted),'authored mounted width still permits a correctly approached natural hop');
assert(largestRadius>=1.21*.25&&largestHeight>=1.56,'mounted clearance includes lower rig rather than only rider');
finishHop(mounted,1/30);
assert(mounted.x>3*TILE&&!mounted._cliffClimb,'mounted body finishes on ordinary ground');
railing=true;
assert.equal(startHop(hopHunter()),false,'NPC respects a railing even while the local player is not supported');
railing=false;
hopRock(.25);
jumper=hopHunter();assert(startHop(jumper));hopApi.update(jumper,.25,null);
assert(hopApi.knockOff(jumper,'test projectile'));
assert.equal(jumper._cliffClimb,null,'interrupted short hop never runs a cliff-face fall through the rock');
assert.equal(jumper.x,1.72*TILE);
jumper=hopHunter();assert(startHop(jumper));jumper.prone=true;hopApi.update(jumper,.02,null);
assert.equal(jumper._cliffClimb,null,'prone cancels active hop ownership');
jumper=hopHunter();assert(startHop(jumper));jumper.tzatzulCapturedBy={};jumper.x=4*TILE;hopApi.update(jumper,.02,null);
assert.equal(jumper.x,4*TILE,'capture does not pull the carried creature to the takeoff');
assert.equal(jumper._cliffClimb,null);
hopRock(.65);jumper=hopHunter();assert(startHop(jumper));
hopGrid[1][2]={type:'grass',surfaceY:0};finishHop(jumper);
assert.equal(jumper.x,1.72*TILE,'removed intermediate rock cannot become a floating second takeoff');
hopRock(.25);jumper=hopHunter();assert(startHop(jumper));
hopGrid[1][1]={type:'fence',surfaceY:0};hopApi.settleObstacleHop(jumper);
assert(jumper.x>3*TILE,'blocked original takeoff recovers to the independently verified final landing');
hopGrid[1][1]={type:'grass',surfaceY:0};
const probesBefore=hopApi.debug.obstacleHops.planningProbes;
hopGrid[1][2]={type:'grass',surfaceY:0};
assert.equal(startHop(hopHunter()),false);
assert.equal(hopApi.debug.obstacleHops.planningProbes,probesBefore,'unobstructed travel spends zero trajectory probes');
hopRock(.25);
const budgetStart=hopApi.debug.obstacleHops.planningProbes;
jumper=hopHunter();assert(startHop(jumper));
assert(hopApi.debug.obstacleHops.planningProbes-budgetStart<=256,'a planned hop has a hard probe ceiling');
const afterPlan=hopApi.debug.obstacleHops.attempts;
const other={...jumper,_cliffClimb:null,_obstacleHopRetry:null};
assert.equal(startHop(other),false,'group obstacle-plan lease prevents simultaneous expensive plans');
assert.equal(hopApi.debug.obstacleHops.attempts,afterPlan);
// All three actor classes use one continuous low-rock surface, not one
// unrelated leap per rock. Ordinary wildlife keeps its prior navigation.
for(let col=2;col<=4;col++)hopGrid[1][col]={type:'rock',surfaceY:0,projectileCoverHeightTiles:.75};
hopWindow.Mounts={canOccupyRockGround:(x,z)=>hopTile(x/TILE,z/TILE)?.type==='grass'};
for(const flags of [{isTribeHunter:true},{isTribeHunter:false,isBarbarian:true},{isTribeHunter:false,stableRole:'mount'}]){
  const actor=hopHunter(flags);
  const plan=hopApi.planObstacleHop(actor,7*TILE,1.5*TILE,240);
  assert(plan,'tribe, barbarian and mount all receive the shared crossing');
  assert.equal(plan.legs.length,3,'rise, continuous support, exit');
  assert.equal(plan.legs[1].surface,true);
  assert.equal(plan.legs[1].from.y,.75);
  assert.equal(plan.legs[1].to.y,.75);
  let state='moving',topTicks=0;
  for(let i=0;i<240&&state==='moving';i++){
    state=hopApi.advanceObstacleRecord(actor,plan,1/40);
    if(state==='moving'&&plan.legs[plan.legIndex]?.surface){
      assert(Math.abs(plan.feetY-.75)<1e-9,'no repeated vertical hops on the top');
      topTicks++;
    }
  }
  assert.equal(state,'landed');
  assert(topTicks>5&&actor.x>5*TILE);
  assert.equal(plan.feetY,0);
}
const barbarian=hopHunter({isTribeHunter:false,isBarbarian:true});
assert(hopApi.navigate(barbarian,7*TILE,1.5*TILE,240,1/60),'barbarian uses shared navigation entry');
assert(barbarian._cliffClimb.legs.some(leg=>leg.surface));
finishHop(barbarian);
assert(barbarian.x>5*TILE);
hopGrid[1][3].projectileCoverHeightTiles=1.8;
assert(!hopApi.planObstacleHop(hopHunter(),7*TILE,1.5*TILE,240),'tall rock in patch blocks the full crossing');
hopGrid[1][3].projectileCoverHeightTiles=.75;
const changed=hopHunter();
const changedPlan=hopApi.planObstacleHop(changed,7*TILE,1.5*TILE,240);
assert(changedPlan);
while(!changedPlan.legs[changedPlan.legIndex].surface)assert.equal(hopApi.advanceObstacleRecord(changed,changedPlan,1/60),'moving');
hopGrid[1][3]={type:'grass',surfaceY:0};
let changedState='moving';
for(let i=0;i<200&&changedState==='moving';i++)changedState=hopApi.advanceObstacleRecord(changed,changedPlan,1/60);
assert.equal(changedState,'blocked','a removed rock cannot leave a floating continuous surface');
assert.equal(changed.x,1.72*TILE,'support loss recovers on verified ground');
hopGrid[1][3]={type:'rock',surfaceY:0,projectileCoverHeightTiles:.55};
hopGrid[1][2].projectileCoverHeightTiles=.65;
hopGrid[1][4].projectileCoverHeightTiles=.75;
const uneven=hopHunter({isTribeHunter:false,isBarbarian:true});
const unevenPlan=hopApi.planObstacleHop(uneven,7*TILE,1.5*TILE,240);
assert(unevenPlan,'modest uneven rock heights form a supported walking surface');
assert(Math.min(...unevenPlan.legs[1].heights)<Math.max(...unevenPlan.legs[1].heights));
let unevenState='moving';
for(let i=0;i<300&&unevenState==='moving';i++)unevenState=hopApi.advanceObstacleRecord(uneven,unevenPlan,1/40);
assert.equal(unevenState,'landed');
// A low-FPS frame may span several phase boundaries. It must consume the
// entire duration instead of losing the leftover time at each rock edge.
for(let col=2;col<=4;col++)hopGrid[1][col]={type:'rock',surfaceY:0,projectileCoverHeightTiles:.75};
const timingActor=hopHunter();
const timingPlan=hopApi.planObstacleHop(timingActor,7*TILE,1.5*TILE,240);
assert(timingPlan);
const initialX=timingActor.x, initialTime=timingPlan.t;
assert.equal(hopApi.advanceObstacleRecord(timingActor,timingPlan,NaN),'moving');
assert.equal(timingActor.x,initialX,'invalid dt does not poison coordinates');
assert.equal(timingPlan.t,initialTime);
const totalTime=timingPlan.legs.reduce((sum,leg)=>sum+leg.duration,0);
assert.equal(hopApi.advanceObstacleRecord(timingActor,timingPlan,totalTime+.001),'landed','stalled frame consumes every phase, preserving swept collision');
assert(timingActor.x>5*TILE);
assert.equal(timingPlan.feetY,0);
// A busy NPC group cannot indefinitely deny the player's automatic hop.
const busy=hopHunter(), npcPlan=hopApi.planObstacleHop(busy,7*TILE,1.5*TILE,240);
assert(npcPlan);
const rider={...busy,isTribeHunter:false,stableRole:'mount',_obstacleHopRetry:null};
const riderPlan=hopApi.planObstacleHop(rider,7*TILE,1.5*TILE,240);
assert(riderPlan,'player mount retains a bounded reservation while NPCs are planning');
const secondRider={...rider,_obstacleHopRetry:null};
assert(!hopApi.planObstacleHop(secondRider,7*TILE,1.5*TILE,240),'reserved lane is still globally rate limited');
const unrelated=hopHunter();
assert(!hopApi.planObstacleHop(unrelated,NaN,1.5*TILE,240),'nonfinite target cannot start a crossing');
assert(!hopApi.planObstacleHop(unrelated,7*TILE,1.5*TILE,Infinity),'nonfinite speed cannot start a crossing');
// Surface sampling should follow live support at each accepted position.
hopGrid[1][2].projectileCoverHeightTiles=.65;
hopGrid[1][3].projectileCoverHeightTiles=.55;
hopGrid[1][4].projectileCoverHeightTiles=.75;
const live=hopHunter(), livePlan=hopApi.planObstacleHop(live,7*TILE,1.5*TILE,240);
assert(livePlan);
for(let i=0;i<240;i++){
  const result=hopApi.advanceObstacleRecord(live,livePlan,1/60);
  if(result!=='moving'){assert.equal(result,'landed');break;}
  if(livePlan.legs[livePlan.legIndex]?.surface){
    const x=live.x/TILE,z=live.y/TILE,r=livePlan.body.radius;
    let support=-Infinity;
    for(let row=Math.floor(z-r);row<=Math.floor(z+r);row++)for(let col=Math.floor(x-r);col<=Math.floor(x+r);col++){
      const tile=hopGrid[row]?.[col];
      if(tile?.type==='rock')support=Math.max(support,tile.projectileCoverHeightTiles);
    }
    assert.equal(livePlan.feetY,support,'continuous travel samples real support, not a floating preview envelope');
  }
}
// --- Wiring ----------------------------------------------------------------
const game = fs.readFileSync('docs/game.js', 'utf8');
const html = fs.readFileSync('docs/index.html', 'utf8');
assert(/js\/map-boundary-guard\.js\?v=[A-Za-z0-9_-]+/.test(html) && /js\/creature-cliff-climb\.js\?v=[A-Za-z0-9_-]+/.test(html), 'both modules load');
assert(game.includes('CreatureCliffClimb?.update?.(') && game.includes('CreatureCliffClimb?.knockOff?.('), 'creature climb is driven from the hostile loop and damageCreature');
assert(game.includes('MapBoundaryGuard?.relocateOffBoundary?.('), 'creature spawns are pushed off boundary tiles');

console.log('cliff climb mechanics: ok');
