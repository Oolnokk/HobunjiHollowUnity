#!/usr/bin/env node
'use strict';
// Exercises the real shared PlayerJump + RopeCore + HangingRopes runtime without WebGL.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const read = name => fs.readFileSync(path.join(__dirname, '..', name), 'utf8');
const jumpSource = read('docs/js/player-jump.js'); // Shared airborne state under test.
const ropeSource = read('docs/js/hanging-ropes.js'); // Outdoor rope riding and automatic catch owner.
const surfaceSource = read('docs/js/dynamic-surfaces.js'); // Actual story-pit registry used by fatal plane detection.
const ruinSource = read('docs/js/dev-random-ruin-simple-puzzles.js'); // Ruin integration must retain special hazards.
for (const [name, source] of [['player-jump',jumpSource],['hanging-ropes',ropeSource],['ruin-ropes',ruinSource]]) {
  new vm.Script(source, { filename:name });
}
assert(ruinSource.includes('catchAirborneRope, // Called by PlayerJump'), 'ruins publish auto grab to ordinary jumps');
assert(ruinSource.includes('external:true, source:\'ruin rope swing\''), 'ruin release creates shared airborne state');
assert(ruinSource.includes('PlayerJump?.airControl?.(0.6)'), 'ruin free flight allows direction while retaining the release velocity');
assert(ruinSource.includes('PlayerJump?.syncExternalFlight?.(f)'), 'ruin renderer receives the shared physical feet');

function storySurfaces(){
  const window={}; // Each test owns its pit records; no shared state between fixtures.
  vm.runInNewContext(surfaceSource,{window,console},{filename:'dynamic-surfaces.js'});
  return window.DynamicSurfaces;
}

const TILE=64; // Same unit conversion as the live game's player coordinates.
function world() {
  const grid=Array.from({length:9},()=>Array.from({length:9},()=>({type:'floor',surfaceY:0})));
  const player={x:2.5*TILE,y:3.5*TILE,health:100,climbing:false}; // Actor whose sole airborne record is tested.
  const input={x:0,y:0}; // Live movement intent, including during falls and launches.
  const window={
    RopeCore:require('../docs/js/rope-core.js'),
    MapBoundaryGuard:{isBoundaryTile:()=>false},
    GridTileAccessors:{getCurrentArea:()=> 'zone-test'},
    DynamicSurfaces:{sampleSupport:()=>null,blockerAt:()=>false},
    FallSystem:{land:()=>null},
    Combat:{deps:{player,TILE,showToast:()=>{}}},
  };
  const context={window,console,performance:{now:()=>1000}};
  vm.runInNewContext(jumpSource,context,{filename:'player-jump.js'});
  window.PlayerJump.init({
    player,TILE,getCurrentArea:()=> 'zone-test',getActiveGrid:()=>grid,getMovementInput:()=>input,
    isSolid:type=>type==='wall',_isZoneArea:()=>true,
    tileSurfaceYInArea:tile=>tile.surfaceY,worldSurfaceY:()=>0,
    getMountRideState:()=> 'none',canStartFreeJump:()=>true,
    canPlayerOccupy:()=>true,canPlayerOccupyAtHeight:()=>true,getBaseMoveSpeedTiles:()=>3.15,
  });
  vm.runInNewContext(ropeSource,context,{filename:'hanging-ropes.js'});
  const step=()=>{window.PlayerJump.tick(1/60);window.HangingRopes.tick(1/60);};
  return {window,player,input,step,grid};
}
// A falling body uses the ordinary jump control and the same physical elevation.
{
  const t=world();
  const f=t.window.PlayerJump.beginFlight({x:2.5,y:1.5,z:3.5,vx:0,vy:-0.2,vz:0},{source:'ledge fall',deliberate:false});
  assert(f && t.player._freeJump===f && f.phase==='air');
  assert(t.window.PlayerJump.start(),'falling does not permit a second jump but consumes that input');
  t.input.x=1;
  for(let i=0;i<8;i++)t.step();
  assert(t.player.x/TILE>2.65,'a falling player can move in the input direction');
  assert(t.player.physicalFeetY<1.5,'falling and jumping publish the same physical foot height');
}
// A flying body keeps release momentum when input is neutral, and may steer against it.
{
  const t=world();
  const f=t.window.PlayerJump.beginFlight({x:2.5,y:2,z:3.5,vx:3,vy:1,vz:0},{source:'rope swing'});
  for(let i=0;i<5;i++)t.step();
  assert(t.player.x/TILE>2.73,'flight does not discard rope tangent velocity without input');
  t.input.x=-1;
  for(let i=0;i<5;i++)t.step();
  assert(t.player.x/TILE>2.5,'steering is applied in addition to, not instead of, inherited momentum');
  assert(t.player._freeJump===f);
}
// An outdoor furniture rope is catchable *in the air*, not merely by walking near it.
{
  const t=world();
  const rope=t.window.HangingRopes.registerRope({
    id:'outdoor-swing',mapId:'zone-test',x:3.1,y:2.1,z:3.5,length:1.7,maxLength:2.1,yaw:0,
  });
  assert(rope && !rope.attached);
  for(let i=0;i<20;i++)t.step();
  assert(!rope.attached,'approaching a hanging rope on the ground cannot trigger an auto grab');
  t.input.x=1;
  assert(t.window.PlayerJump.start());
  for(let i=0;i<35&&t.player._freeJump?.phase!=='rope';i++)t.step();
  assert.equal(t.player._freeJump?.phase,'rope','jumping toward the rope catches it automatically');
  assert.equal(t.window.HangingRopes.debugSnapshot().activePlayerRope,'outdoor-swing');
  assert(Number.isFinite(t.player.physicalFeetY),'rope rider retains physical elevation');
  assert.equal(t.window.HangingRopes.getRidingRope(),rope);
  assert(t.window.HangingRopes.setRiderBrake(rope,true));
  assert.equal(rope.braking,true);
  t.step();assert.equal(rope.omega,0,'outdoor brake uses shared pendulum solver');
  assert(t.window.HangingRopes.setRiderBrake(rope,false));
  assert.equal(rope.braking,false);
  const before=t.player.physicalFeetY;
  const oldYaw=rope.yaw; // The same camera-resolved left-stick signal steers near the apex.
  rope.angle=.65;rope.omega=0;rope.bob=t.window.RopeCore.bobAt(rope);rope.lastSafeBob={...rope.bob}; // Place the real runtime at a swing apex.
  t.input.x=0;t.input.y=1;
  for(let i=0;i<12;i++)t.step();
  assert(rope.yaw>oldYaw+.1 && rope.yaw<=oldYaw+t.window.RopeCore.STEER_APEX_LIMIT+1e-9,'outdoor rider turns gradually at the top, capped at 30 degrees');
  assert.equal(t.player.angle,Math.PI/2,'outdoor rider faces the requested direction');
  assert.notEqual(rope.omega,0,'outdoor turning keeps the physical pendulum moving');
  t.input.x=1;t.input.y=0;
  for(let i=0;i<8;i++)t.step();
  assert(Number.isFinite(t.player.physicalFeetY)&&t.player._freeJump?.phase==='rope');
  assert(t.window.HangingRopes.releaseActiveRope(),'releasing a rope produces a normal ballistic jump');
  assert.equal(t.player._freeJump.phase,'air');
  assert.equal(t.window.HangingRopes.getRidingRope(),null);
  assert.equal(t.window.HangingRopes.setRiderBrake(rope,true),false,'old rider cannot reclaim brake after release');
  assert(Number.isFinite(t.player._freeJump.vx)&&Number.isFinite(t.player._freeJump.vy));
  assert.equal(t.player._freeJump.ropeId,'outdoor-swing','release excludes the just-dismounted rope from immediate re-catching');
  t.input.x=0;
  t.step();
  assert(t.player._freeJump?.phase!=='rope','release cannot auto-catch the same rope in the next frame');
  assert(Number.isFinite(before));
}
// A burden occupies the same exclusive slot as a player; the jump remains
// airborne and cannot mutate the payload's position or momentum.
{
  const t=world(), core=t.window.RopeCore, HR=t.window.HangingRopes;
  const scene={add(o){o.parent=this;}};
  const rope=HR.registerRope({id:'loaded-cave-rope',mapId:'zone-test',scene,x:3.1,y:2.1,z:3.5,length:1.7,yaw:0});
  const burden={id:'cask',mapId:'zone-test',group:{position:{set(x,y,z){Object.assign(this,{x,y,z});}}}};
  assert(HR.attach(rope,burden));
  const contact={...rope.bob,vx:3,vy:1,vz:0}; // Exact contact with the occupied rope, not a near miss.
  assert(t.window.PlayerJump.beginFlight(contact,{source:'test approach'}));
  assert.equal(HR.catchAirborneRope(contact),false,'loaded cave rope refuses a rider even at exact contact');
  assert.equal(t.window.PlayerJump.beginRopeRide(rope),false,'direct flight transfer is also guarded');
  assert.equal(core.catchFromFlight(rope,contact),null,'shared physics rejects occupied catches');
  assert.equal(t.player._freeJump.phase,'air');
  assert.equal(rope.omega,0,'a passing rider cannot pump the burden');
  assert.equal(rope.burden,burden);
  assert.equal(rope.length,1.7);
  assert.deepEqual([burden.group.position.x,burden.group.position.y,burden.group.position.z],[rope.bob.x,rope.bob.y,rope.bob.z]);
  t.window.Shattercasks={releaseBurdenWithVelocity(b){b.flying=true; return true;}};
  assert(HR.applyStrike(rope,1,0,9.5));
  for(let i=0;i<200 && rope.burden;i++)HR.tick(1/60);
  assert.equal(rope.burden,null,'attack momentum leads to automatic release and frees the slot');
  const nextContact={...rope.bob,vx:1,vy:0,vz:0}; // Same rope immediately after the payload has left.
  assert(t.window.PlayerJump.beginFlight(nextContact,{source:'test approach after payload release'}));
  assert(HR.catchAirborneRope(nextContact),'the unloaded rope is now catchable');
  assert.equal(t.player._freeJump.phase,'rope');
  const second={...burden,id:'second',flying:false,rope:null}; // A new burden cannot be attached while occupied by the rider.
  assert.equal(HR.attach(rope,second),false);
  assert(HR.releaseActiveRope());
  assert.equal(t.player._freeJump.phase,'air');
  assert(HR.canAttach(rope,second),'rider dismount frees the same slot');
}
{
  const RC=require('../docs/js/rope-core.js');
  const short=RC.create({anchor:{x:2,y:1.55,z:3},length:.9});
  short.bob=RC.bobAt(short);
  assert(RC.catchesAirborne(short,short.bob),'a low-ceiling rope shorter than ordinary minimum is catchable');
  RC.catchFromFlight(short,{...short.bob,vx:1,vy:0,vz:0});
  assert.equal(short.length,.9,'short ropes never extend through their authored maximum on catch');
  short.braking=true;
  RC.stepAttached(short,{forward:-1,side:0},.05,()=>false);
  assert.equal(short.length,.9,'adjust cannot extend a short cave rope past its mount');
}
// Dodge is a normal rope-release input in ruins; it must not cancel the
// resultant flight, and outdoors it should dismount instead of dropping the
// rider's physical elevation state with no landing.
{
  const t=world();
  t.window.HangingRopes.registerRope({
    id:'dodge-dismount',mapId:'zone-test',x:3.1,y:2.1,z:3.5,length:1.7,yaw:0,
  });
  t.input.x=1;
  assert(t.window.PlayerJump.start());
  for(let i=0;i<35&&t.player._freeJump?.phase!=='rope';i++)t.step();
  assert.equal(t.player._freeJump?.phase,'rope');
  t.player.dodging=true;
  t.step();
  assert.equal(t.player._freeJump?.phase,'air','Dodge must release an outdoor rider into free flight');
  t.step();
  assert.equal(t.player._freeJump?.phase,'air','Dodge input must not cancel the release flight');
  assert.equal(t.window.HangingRopes.debugSnapshot().activePlayerRope,null);
}
// A high-momentum launch can pass both sides of the grip within ONE frame.
// The swept mover must sample each substep, not just the next frame's origin.
{
  const t=world();
  t.window.HangingRopes.registerRope({
    id:'fast-catch',mapId:'zone-test',x:3.2,y:2.1,z:3.5,length:1.7,yaw:0,
  });
  t.window.PlayerJump.beginFlight({x:2.5,y:.4,z:3.5,vx:75,vy:0,vz:0},{source:'fast rope launch'});
  t.step();
  assert.equal(t.player._freeJump?.phase,'rope',
    'the horizontal sweep catches a rope crossed between two rendered frames');
  assert.equal(t.window.HangingRopes.debugSnapshot().activePlayerRope,'fast-catch');
}
// Ruin flight uses the same record but leaves integration to the special ruin collision owner.
{
  const t=world();
  const f=t.window.PlayerJump.beginFlight({x:2.5,y:2,z:3.5,vx:2,vy:1,vz:0},{external:true,source:'ruin rope swing'});
  t.player.dodging=true; // Ruin rope release uses the same Dodge input that normally cancels free jumps.
  assert.equal(t.window.PlayerJump.tick(0.1),true);
  assert.equal(t.player._freeJump,f,'Dodge must not erase a ruin-owned rope launch');
  assert.equal(f.x,2.5,'the normal mover does not double-integrate a ruin-owned flight');
  f.y=1.8;
  assert(t.window.PlayerJump.syncExternalFlight(f));
  assert.equal(t.player.physicalFeetY,1.8);
  t.window.PlayerJump.reset();
  assert.equal(t.player._freeJump,null,'leaving a ruin clears the shared record');
}
// A released ruin swing must also catch ordinary puzzle-room ropes, not only
// specially tagged rope-chain links. It must never recatch the released rope.
{
  const start=ruinSource.indexOf('  function catchAirborneRope(f, from = null) {');
  const end=ruinSource.indexOf('\n  // Lava material and world-UV lava geometry now live in js/planar-surfaces.js',start);
  assert(start>=0&&end>start,'the ruin shares one airborne catch routine');
  const rope={id:'another-ordinary-rope',attached:false,burden:null};
  let catches=0; // Confirms both owner-controlled releases and ordinary airborne approaches reach the real catch path.
  const state={activeRope:null,flight:null,ropes:[rope]};
  const catcher=new Function('state','inRuin','ropeCatchPoint','catchRopeInFlight','RopeCore',
    ruinSource.slice(start,end)+'\nreturn catchAirborneRope;')(
      state,()=>true,()=>true,()=>{catches++;return true},require('../docs/js/rope-core.js'));
  const released={x:1,y:2,z:3,ropeId:'previous-rope'};
  state.flight=released;
  assert.equal(catcher(released),true,'a released swing can catch an ordinary ruin rope');
  assert.equal(catches,1);
  assert.equal(catcher({...released}),false,'an unrelated flight cannot steal the current rope flight');
  released.ropeId=rope.id;
  assert.equal(catcher(released),false,'cannot immediately catch the same rope after releasing it');
  state.flight=null;
  released.ropeId='different-rope';
  assert.equal(catcher(released),true,'ordinary mid-jump entry may grab the same rope');
  rope.burden={id:'loaded'};
  assert.equal(catcher(released),false,'the ruin air-catch refuses loaded ropes');
  rope.burden=null; // The same rope can be caught again once its burden leaves.
  assert.equal(catcher(released),true);
  const fast={x:3.75,y:.4,z:3.5,ropeId:'previous-rope'}; // A one-frame flight spanning both sides of a grip.
  state.flight=fast;
  let caughtAt=null; // Captures the actual swept sample at which the catch occurs.
  const swept=new Function('state','inRuin','ropeCatchPoint','catchRopeInFlight','RopeCore',
    ruinSource.slice(start,end)+'\nreturn catchAirborneRope;')(
      state,()=>true,(_r,p)=>Math.abs(p.x-3.2)<=.15,
      (_r,p)=>{caughtAt=p.x;return true},require('../docs/js/rope-core.js'));
  assert.equal(swept(fast,{x:2.5,y:.4,z:3.5}),true,
    'a fast ruin rope release catches a grip even when both frame endpoints miss');
  assert(caughtAt>=3.05&&caughtAt<=3.35,'the catch happens on the swept path');
}
// Shaft ropes cannot be grabbed by Action 1, including from another floor with
// the same X/Z. A physical airborne approach catches the visible end instead.
{
  const core=require('../docs/js/rope-core.js');
  assert(!ruinSource.includes('function attachRope('),'direct grab paths must be retired');
  assert(!ruinSource.includes("label:'Grab Rope'"),'rope proximity must never claim Action 1');
  assert(ruinSource.includes('HangingRopes?.adoptRope?.(rope'),'ruin ropes support burdens on their own pendulum instance');
  const rope={...core.create({anchor:{x:0,y:13,z:0},length:4.14}),
    id:'shaft-test',shaftRopeId:'shaft-test',launchPad:{x:0,z:0,w:2,d:2,y:8}};
  rope.bob=core.bobAt(rope);
  assert.equal(core.catchesAirborne(rope,{x:0,y:0,z:0},{endOnly:true}),false,
    'a lower story cannot catch an upper shaft rope merely by matching X/Z');
  assert.equal(core.catchesAirborne(rope,{...rope.bob},{endOnly:true}),true,
    'the visible shaft brush tip remains a legal airborne catch');
  const state={flight:null,activeRope:null,ropes:[rope],controls:[],context:{singleRoomTrial:true}}; // Exercised by the real held-adjust interaction.
  const player={x:0,y:0,inputStrength:1,inputX:-1,inputY:0,vx:0,vy:0};
  let riderPoint=null,holsters=0,resets=0; // The mock records control transfer, never another rope simulator.
  const window={PlayerJump:{reset:()=>{resets++;}}};
  let cameraYaw=0,bodyYaw=null;
  const deps={player,TILE:1,showToast:()=>{},getActiveCamera:()=>({getWorldDirection:v=>Object.assign(v,{x:Math.cos(cameraYaw),z:Math.sin(cameraYaw)})}),setFacingAngle:y=>{bodyYaw=y;}};
  const grabStart=ruinSource.indexOf('  function catchRopeInFlight(rope,f) {');
  const grabEnd=ruinSource.indexOf('  // Ordinary jumps and unscripted falls',grabStart);
  assert(grabStart>=0&&grabEnd>grabStart,'the original airborne catch must transfer to pendulum state');
  const catchRopeInFlight=new Function('state','window','RopeCore','holsterRopeEquipment',
    'updateRopeVisual','clonePoint','setPlayerWorld','deps',
    ruinSource.slice(grabStart,grabEnd)+'\nreturn catchRopeInFlight;')(
      state,window,core,()=>{holsters++;},r=>(r.bob=core.bobAt(r)),p=>({...p}),
      p=>{riderPoint=p;},deps);
  const pickStart=ruinSource.indexOf('  function catchAirborneRope(f, from = null) {');
  const pickEnd=ruinSource.indexOf('\n  // Lava material and world-UV lava geometry now live in js/planar-surfaces.js',pickStart);
  const catchAirborne=new Function('state','inRuin','ropeCatchPoint','catchRopeInFlight','RopeCore',
    ruinSource.slice(pickStart,pickEnd)+'\nreturn catchAirborneRope;')(
      state,()=>true,(r,p)=>core.catchesAirborne(r,p,{endOnly:!!r.shaftRopeId}),catchRopeInFlight,core);
  assert.equal(catchAirborne({x:0,y:0,z:0,vx:2,vy:0,vz:0}),false,'wrong-floor contact never attaches');
  assert.equal(catchAirborne({...rope.bob,vx:-2,vy:1,vz:0}),true,'an airborne approach catches the brush tip');
  assert.equal(state.activeRope,rope);
  assert.equal(rope.attached,true);
  assert.equal(holsters,1);
  assert.equal(resets,1);
  assert.deepEqual(riderPoint,rope.bob);
  assert(rope.omega<0,'incoming motion starts the backswing without Action 1 momentum injection');

  const updateStart=ruinSource.indexOf('  function ropeIntent(');
  const updateEnd=ruinSource.indexOf('  function updateIdleRope(',updateStart);
  const updateAttachedRope=new Function('RopeCore','deps','updateRopeVisual','clonePoint','setPlayerWorld','sweptRopePoint','ropeDirection','window','ROPE_COLLISION_RADIUS',
    ruinSource.slice(updateStart,updateEnd)+'\nreturn updateAttachedRope;')(
    core,deps,r=>(r.bob=core.bobAt(r)),p=>({...p}),
    p=>{riderPoint=p;},()=>({blocked:false}),{},window,core.COLLISION_RADIUS);
  for(let i=0;i<20;i++)updateAttachedRope(rope,.016);
  assert(rope.angle<-.1,'the normal rope pendulum continues to pump after automatic catch');
  assert.equal(rope.yaw,0,'backward pumping on the shaft rope does not reverse its plane');
  rope.angle=-.7;rope.omega=0;rope.bob=core.bobAt(rope);rope.lastSafeBob={...rope.bob}; // Exercise a camera change at the apex itself.
  player.inputX=0;player.inputY=1;
  for(let i=0;i<12;i++)updateAttachedRope(rope,.016);
  const directedYaw=rope.yaw; // Actual ruin driver, now at the end of its swing.
  const swingBeforeBrake=Math.abs(rope.angle); // The authored shaft rider and ordinary ropes use the same held straightener.
  assert(directedYaw>.1&&directedYaw<=core.STEER_APEX_LIMIT,'shaft rope can steer at the apex without snapping');
  assert.equal(bodyYaw,Math.PI/2,'unbraked left-stick movement turns the rider toward the intended direction');
  const controlsStart=ruinSource.indexOf('  function getRidingRope() {');
  const controlsEnd=ruinSource.indexOf('  function getInteractionControls() {',controlsStart);
  assert(controlsStart>=0&&controlsEnd>controlsStart,'rope adjust exposes its real control-state owner');
  const setRiderBrake=new Function('state','inRuin','updateAttachedRope',
    ruinSource.slice(controlsStart,controlsEnd)+'\nreturn setRiderBrake;')(
      state,()=>true,updateAttachedRope);
  const holdAdjust={onHoldStart:()=>assert(setRiderBrake(rope,true)),onHoldEnd:()=>assert(setRiderBrake(rope,false))}; // Exercise the actual provider called by the canonical physical executor.
  holdAdjust.onHoldStart();
  assert.equal(rope.braking,true,'the real held-action starts straightening');
  player.inputX=0;player.inputY=1;
  updateAttachedRope(rope,.05);
  assert.equal(rope.omega,0,'shaft Adjust immediately cancels its inherited swing momentum');
  assert(Math.abs(rope.angle)<swingBeforeBrake,'shaft Adjust lerps its rope back toward straight down');
  assert.equal(rope.yaw,directedYaw,'braking leaves a shaft rope on its current steered swing plane');
  player.inputX=1;player.inputY=0;
  updateAttachedRope(rope,.05);
  assert.equal(rope.length,4.14,'braking must not shorten the authored shaft rope');
  for(let i=0;i<40;i++)updateAttachedRope(rope,.05);
  assert.equal(rope.angle,0,'holding Adjust settles a shaft rope exactly vertical');
  assert.equal(rope.omega,0,'the shaft finishes with no leftover swing velocity');
  holdAdjust.onHoldEnd();
  assert.equal(rope.braking,false,'releasing the adjust hold returns control to ordinary rope pumping');
  player.inputX=0;player.inputY=0;
  updateAttachedRope(rope,.05);
  assert.equal(rope.angle,0,'the former momentum must not restart the swing when the hold ends');
  assert.equal(rope.omega,0,'neutral input leaves the rider stationary');
  player.inputX=1;
  for(let i=0;i<16;i++)updateAttachedRope(rope,.05);
  assert(Math.abs(rope.angle)>0.01&&Math.abs(rope.omega)>0.01,'camera-relative movement after Adjust restarts the swing without a new brake');
  assert(Math.abs(rope.yaw-directedYaw)>0.1,'a stationary shaft can choose a new initial plane after rest');
  assert(rope.bob.x>0,'a direction change restarts the swing toward the commanded world-X destination');
  assert.equal(rope.length,4.14,'restarting preserves the authored shaft rope length');
  assert.deepEqual(riderPoint,rope.bob);
  rope.shaftRopeId=null;rope.angle=0;rope.omega=0;
  holdAdjust.onHoldStart();cameraYaw=Math.PI/2;player.inputX=0;player.inputY=1;
  updateAttachedRope(rope,.05);
  assert.equal(bodyYaw,Math.PI/2,'body facing owner follows camera');
  assert.equal(rope.yaw,Math.PI/2,'real adjust tick aims rope');
  assert(rope.length<4.14,'camera-forward movement shortens rope');
  cameraYaw=Math.PI;holdAdjust.onHoldEnd();
  assert.equal(rope.yaw,Math.PI,'release captures latest camera bearing without another tick');
  assert.equal(rope.braking,false);
  rope.length=4.14;rope.braking=true;
  core.stepAttached(rope,{forward:0,side:1,cameraYaw:Math.PI/2},.05,()=>false);
  assert.equal(rope.yaw,Math.PI/2,'camera bearing overrides old side-stick yaw');
  core.stepAttached(rope,{forward:1,side:0,cameraYaw:Math.PI},.05,()=>true);
  assert.equal(rope.yaw,Math.PI/2,'blocked adjustment rolls back camera yaw');
  assert.equal(rope.length,4.14,'blocked adjustment rolls back length');
}
// An adopted pendulum uses its own shaft / layered collision context even
// when a player is currently hanging or flying elsewhere.
{
  const from=ruinSource.indexOf('  function sweptRopePoint(');
  const to=ruinSource.indexOf('  function seededRng(',from);
  const state={activeRope:null,flight:{shaftRopeId:'other-route',layerRopeChain:true}};
  let shaftQueries=0;
  const window={DevRandomRuin:{shaftSegmentHit(){shaftQueries++;return {}},shaftBodyBlocksAtFeet(){return false}}};
  const sweep=new Function('state','window','ROPE_COLLISION_RADIUS','ropeBlockedAt','segmentBoxInterval',
    ruinSource.slice(from,to)+'\nreturn sweptRopePoint;')(state,window,.24,()=>false,()=>null);
  const a={x:0,y:1,z:0},b={x:.4,y:1,z:0};
  assert.equal(sweep(a,b,.24,{id:'ordinary'}).blocked,false,'an ordinary loaded rope must not inherit the player’s layered collision context');
  assert.equal(shaftQueries,0);
  assert.equal(sweep(a,b,.24,{externalRopeChain:true}).blocked,true,'a layered payload respects its own gate');
  state.flight=null;
  assert.equal(sweep(a,b,.24,{externalRopeChain:true}).blocked,true,'a layered payload still checks gates when the player is not on its route');
}
// Every generated ruin rope is also the SAME object consumed by the burden
// attachment system; registering one does not create a second pendulum.
{
  const t=world();
  const core=t.window.RopeCore;
  const sourceStart=ruinSource.indexOf('  function registerRuinRope(rope) {');
  const sourceEnd=ruinSource.indexOf('  function disposeRopeObject(rope) {',sourceStart);
  assert(sourceStart>=0&&sourceEnd>sourceStart,'the ruin shares one rope registration hook');
  const sharedScene={add(){}};
  const state={ropes:[],context:{scene:sharedScene}};
  const register=new Function('state','window','MAP_ID',
    ruinSource.slice(sourceStart,sourceEnd)+'\nreturn registerRuinRope;')(
      state,t.window,'zone-test');
  const rope={...core.create({anchor:{x:3.1,y:2.1,z:3.5},length:1.7}),
    id:'ruin-burden-hook'};
  rope.bob=core.bobAt(rope);
  assert.strictEqual(register(rope),rope);
  assert.strictEqual(state.ropes[0],rope,'the traversal runtime retains the exact registered rope');
  assert.strictEqual(t.window.HangingRopes.ropes[0],rope,'HangingRopes adopts that same rope without cloning its state');
  assert.equal(rope.external,true,'adopted ropes are stepped only once by the ruin owner');
  const burden={id:'swing-cask',mapId:'zone-test',carried:false,exploded:false,
    group:{quaternion:{identity(){}},scale:{setScalar(){}},position:{set(){}}}};
  assert(t.window.HangingRopes.attach(rope,burden),'the shared rope accepts a carried/placed burden');
  assert.strictEqual(rope.burden,burden);
  assert.strictEqual(burden.rope,rope);
  assert.equal(t.window.HangingRopes.catchAirborneRope({...rope.bob,vx:0,vy:0,vz:0}),false,
    'an adopted rope is only caught by its owning ruin runtime');
  // Drive the actual ruin update function with the real adopted rope graph;
  // visual and payload motion must be synchronized before the next combat tick.
  const nativeStart=ruinSource.indexOf('  function updateIdleRope(rope,dt) {');
  const nativeEnd=ruinSource.indexOf('  function updateFlight(',nativeStart);
  const nativeStep=new Function('window','RopeCore','ropeSweepBlocked','updateRopeVisual','clonePoint',
    ruinSource.slice(nativeStart,nativeEnd)+'\nreturn updateIdleRope;')(
      t.window,core,()=>false,r=>(r.bob=core.bobAt(r)),core.clonePoint);
  burden.group.parent=sharedScene;
  burden.group.position={set(x,y,z){Object.assign(this,{x,y,z});}};
  assert(t.window.HangingRopes.applyStrike(rope,1,0,3));
  nativeStep(rope,.05);
  assert(rope.angle>0);
  assert.deepEqual([burden.group.position.x,burden.group.position.y,burden.group.position.z],[rope.bob.x,rope.bob.y,rope.bob.z]);
  const afterNative=rope.angle;
  t.window.HangingRopes.tick(.05);
  assert.equal(rope.angle,afterNative,'the global combat tick cannot step the native adopted rope a second time');
  assert(t.window.HangingRopes.removeRope(rope));
  assert.equal(burden.rope,null,'removing a ruin rope releases the burden registry reference');
  assert.equal(t.window.HangingRopes.ropes.length,0,'a reroll cannot leave a stale burden hook');
}
// Ruin ledge falls use the same entry point when directional movement is held.
{
  const interior=read('docs/js/dev-random-ruin-interior-map.js'); // Native ruin ledge/floor owner.
  new vm.Script(interior, {filename:'dev-random-ruin-interior-map.js'});
  const start=interior.indexOf('  function beginSteerableRuinFall(x,z) {');
  const end=interior.indexOf('\n  function reconcilePlayer(now){',start);
  assert(start>=0&&end>start,'the ruin has a fall adapter beside native reconciliation');
  assert(interior.split('if(beginSteerableRuinFall(x,z))return;').length===3,
    'both lower-level landings and ordinary nonfatal pit falls use the adapter');
  let move={x:1,y:0}; // Directional input controlling whether a scripted drop becomes a steerable fall.
  let calls=0; // Counts actual shared-airborne starts, rather than relying solely on a source-text assertion.
  const actor={x:3*TILE,y:4*TILE,inputX:0,inputY:0};
  const ruin={supportY:2,lastSafePx:{x:2*TILE,y:4*TILE},falling:{},lastAcceptedPx:null};
  const deps={player:actor,TILE,getMovementInput:()=>move};
  const window={PlayerJump:{beginFlight(f,opts) {
    calls++;
    assert.equal(f.y,2);
    assert.equal(f.safeX,2,'fall keeps the last safe ground X');
    assert.equal(f.safeZ,4,'fall keeps the last safe ground Z');
    assert.equal(opts.deliberate,false,'an unintentional step-off is not an intentional jump');
    return {feetY:f.y};
  }}};
  let presentationY=null;
  const sync=y=>{presentationY=y};
  const helper=new Function('deps','ruin','window','syncRuinPresentationHeight',
    interior.slice(start,end)+'\nreturn beginSteerableRuinFall;')(deps,ruin,window,sync);
  assert.equal(helper(3,4),true);
  assert.equal(calls,1);
  assert.equal(ruin.falling,null,'new airborne physics replaces, rather than overlaps, the timed fall');
  assert.equal(presentationY,2);
  move={x:0,y:0};
  assert.equal(helper(3,4),false,'idle step-offs retain their existing native scripted fall');
  assert.equal(calls,1);
}
console.log('shared airborne rope ok');

// Fatal plane uses story-specific heights and a swept bank-edge crossing.
{
  const from=ruinSource.indexOf('  function insideRopeChain(');
  const to=ruinSource.indexOf('  function instantRopeChainDeath(',from);
  const bounds={minX:0,maxX:4,minZ:0,maxZ:4};
  const state={ropeChains:[{floorY:0,bounds},{floorY:6,bounds,external:true}]};
  const DS=storySurfaces();
  const {ropeChainPitAt,crossedRopeChainDeathPlane:cross}=new Function('state','inRuin','DS',
    ruinSource.slice(from,to)+'\nreturn {ropeChainPitAt,crossedRopeChainDeathPlane};')(state,()=>true,DS);
  assert.equal(ropeChainPitAt(2,2,6).floorY,6,'upper story is not claimed by native lower hall');
  assert.equal(ropeChainPitAt(2,2,3),null,'space between stories is not ground');
  assert.equal(cross(2,2,6,5.4),true,'upper abyss kills before lower landing');
  assert.equal(cross(2,2,5,4.8),false,'fall below unrelated upper pit is not fatal');
  assert.equal(cross(4.2,2,6,5,3.6,2),true,'crossing below pit before exiting bank is fatal');
  assert.equal(cross(4.2,2,6,5,4.1,2),false,'safe bank fall is not a pit death');
  // A physical wing pit exists before its rope-chain runtime is linked.
  DS.registerPit({id:'unlinked-wing',scope:'test',bounds,storyY:12,bottomY:9});
  assert.equal(cross(2,2,12,11.4),true,'unlinked wing pit kills before lower-story landing');
  assert.equal(cross(2,2,11,10.8),false,'unrelated elevations do not trigger the upper pit');
  assert.equal(cross(4.2,2,12,11,3.6,2),true,'swept edge crossing also works before rope linking');
  DS.clearScope('test');
  assert.equal(cross(2,2,12,11.4),false,'disposed wing pit no longer kills');
}
// Room departure resets physical and visible rope geometry, but never steals a burden.
{
  const from=ruinSource.indexOf('  function restoreRopeGeometry(');
  const to=ruinSource.indexOf('  function updateRopes(',from);
  const core=require('../docs/js/rope-core.js');
  const rope={...core.create({anchor:{x:2,y:4,z:2},length:2}),restLength:3,restYaw:0,launchAngle:.1,roomId:'r'};
  const state={ropes:[rope],ropeChains:[],context:{meta:{rooms:[{id:'r'}]}}};
  const p={x:2,y:0,z:2};
  const {restoreRopeGeometry,resetDepartedRopes}=new Function('state','deps','window','playerWorld','roomBounds','clonePoint','updateRopeVisual',
    ruinSource.slice(from,to)+'\nreturn {restoreRopeGeometry,resetDepartedRopes};')(
      state,{player:{}},{},()=>p,()=>({minX:0,maxX:4,minZ:0,maxZ:4}),core.clonePoint,r=>(r.bob=core.bobAt(r)));
  resetDepartedRopes();assert.equal(rope.length,2,'stay in room preserves adjustment');
  p.x=5;resetDepartedRopes();assert.equal(rope.length,3,'leave room restores length');
  assert.equal(rope.angle,.1,'authored rest angle restored');assert.deepEqual(rope.bob,rope.lastSafeBob);
  rope.length=2;rope.burden={};restoreRopeGeometry(rope);assert.equal(rope.length,2,'burden rope is preserved');
  rope.burden=null;restoreRopeGeometry(rope);assert.equal(rope.length,3,'death reset restores reach');
}

 // Production PlayerJump must stop before accepting the lower story and preserve the respawn's new position.
{
  const t=world(),player=t.player;
  const from=ruinSource.indexOf('  function insideRopeChain(');
  const to=ruinSource.indexOf('  function instantRopeChainDeath(',from);
  const state={ropeChains:[]}; // Deliberately unlinked: PlayerJump must honor the physical registry alone.
  const DS=storySurfaces();
  DS.registerPit({id:'flight-wing',scope:'test',bounds:{minX:2,maxX:3,minZ:3,maxZ:4},storyY:4,bottomY:2});
  const cross=new Function('state','inRuin','DS',ruinSource.slice(from,to)+'\nreturn crossedRopeChainDeathPlane;')(state,()=>true,DS);
  let deaths=0,landings=0;
  t.window.FallSystem.land=()=>{landings++;};
  t.window.DevRandomRuinSimplePuzzles={crossedRopeChainDeathPlane:cross,instantRopeChainDeath(){
    deaths++;t.window.PlayerJump.reset();player.x=TILE;player.y=TILE;player.physicalFeetY=4;return true;
  }};
  t.window.PlayerJump.beginFlight({x:2.5,y:4.2,z:3.5,vx:0,vy:-5,vz:0},{source:'rope-chain test'});
  for(let i=0;i<20&&!deaths;i++)t.step();
  assert.equal(deaths,1,'ordinary jump runs fatal crossing before landing');
  assert.equal(landings,0,'no lower-story landing impact runs');
  assert.equal(player.x,TILE,'death returns the player to checkpoint');
  assert.equal(player.physicalFeetY,4,'jump tick must not overwrite the new spawn height');
  assert.equal(player._freeJump,null,'old flight ownership is cleared');
}
 // Checkpoint support must stay on the intended story and reject abyss coordinates.
{
  const from=ruinSource.indexOf('  function safeCheckpointPoint(');
  const to=ruinSource.indexOf('  function activateCheckpoint(',from);
  const samples=[];
  const DS={sampleSupport(x,z,opts){samples.push(opts);return x>2.2?{y:6.12}:null;}};
  const safe=new Function('DS','ropeChainPitAt','ropeBlockedAt','ROPE_COLLISION_RADIUS',
    ruinSource.slice(from,to)+'\nreturn safeCheckpointPoint;')(DS,(x,z)=>x<2.3,()=>false,.24);
  assert.deepEqual(safe({x:2,y:6,z:3}),{x:2.35,y:6.12,z:3},'unsupported checkpoint moves to nearby safe support');
  assert(samples.every(o=>o.minY===5.55&&o.maxY===6.45),'never query another story during recovery');
  assert.equal(safe({x:0,y:6,z:3}),null,'no floor means canonical fallback, not false success');
}
