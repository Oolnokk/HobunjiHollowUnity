'use strict';
// Node-only shared aerial orbit regression: tests the shipped geometry and its existing collision-owning integrations.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=path=>fs.readFileSync(path,'utf8');
const window={}; // The real browser helper exposes only pure geometry and does not need a render loop.
vm.runInNewContext(read('docs/js/flying-combat-orbit.js'),{window,Math});
const orbit=window.FlyingCombatOrbit;
assert(orbit?.waypoint&&orbit?.tangent,'the game exports one shared aerial evasion planner');
const target={x:0,y:0}; // A stationary foe first proves circular rather than repeated straight escape.
let bird={x:4,y:0}; // Initial safe four-tile ring used by eight consecutive 45-degree flights.
let totalTurn=0; // Accumulates orbital angle to confirm continuous encirclement without sudden reversals.
for(let i=0;i<8;i++){
  const p=orbit.waypoint(bird,target,{minRadius:3,maxRadius:5,unit:1,direction:1});
  assert(p&&Number.isFinite(p.x)&&Number.isFinite(p.y));
  const distance=Math.hypot(p.x-target.x,p.y-target.y);
  assert(Math.abs(distance-4)<1e-9,'every leg preserves a safe orbital radius');
  const before=Math.atan2(bird.y,bird.x),after=Math.atan2(p.y,p.x);
  const advance=Math.atan2(Math.sin(after-before),Math.cos(after-before));
  assert(advance>.7&&advance<.9,'each leg advances around the foe instead of fleeing in one direction');
  totalTurn+=advance;bird={x:p.x,y:p.y};
}
assert(Math.abs(totalTurn-2*Math.PI)<1e-8,'eight chords complete a full circle');
assert(Math.hypot(bird.x-4,bird.y)<1e-8,'the orbit returns to its initial ring position');
const shifted=orbit.waypoint(bird,{x:1,y:1},{unit:1,minRadius:3,maxRadius:5,direction:-1});
assert(shifted&&Math.hypot(shifted.x-1,shifted.y-1)>=3,'the next leg tracks the new live foe position');
const tangent=orbit.tangent({x:4,y:0},target,{direction:1,radius:4});
assert(Math.abs(tangent.x)<1e-10&&Math.abs(tangent.y-1)<1e-10,'dodge starts tangentially around the opponent');
const reverse=orbit.tangent({x:4,y:0},target,{direction:-1,radius:4});
assert(reverse.y<-.99,'opposite direction rotates the other way');
const tooFar=orbit.tangent({x:8,y:0},target,{direction:1,radius:4});
assert(tooFar.x<0,'radial correction pulls a drifting enemy toward its chosen combat ring');
assert.equal(orbit.waypoint({x:Infinity,y:2},target),null,'non-finite actor coordinates are rejected');
assert.equal(orbit.waypoint(bird,{x:NaN,y:0}),null,'invalid combat targets are rejected');
assert.equal(orbit.tangent(target,target),null,'coincident positions cannot generate undefined flight vectors');
const skeeri=read('docs/js/skeeri-ruins.js'),tzatzul=read('docs/js/tzatzul-flight-runtime.js');
const boss=read('docs/js/combat/combat-special-liches.js'),nest=read('docs/js/tzatzul-nest-encounter.js');
const html=read('docs/index.html');
assert(html.indexOf('js/flying-combat-orbit.js')<html.indexOf('js/skeeri-ruins.js'),
  'shared geometry loads before Skeeri and Tzatzul');
assert(skeeri.includes("flightTo(session,state,to,'orbit'")&&/lineClear\(session,start,to,\s*state\.spec\)/.test(skeeri),
  'Skeeri must still use the real ruin voxel flight collision gate');
assert(tzatzul.includes("startLeg(bird, endpoint, staging ? 'readying' : 'orbit'")
  && tzatzul.includes("clearAirPath?.(bird, endpoint)"),
  'both regular and readying Tzatzul orbits retain the elevated flight leg and cave obstacle check');
assert(nest.includes('nearestObstacle(map, start, end, half)'),'indoor boss orbit checks the existing physical cave obstacles');
assert(boss.includes('FlyingCombatOrbit?.tangent?.')&&boss.includes('deps?.sweptMove?.'),
  'Azgarlu curves its evasive dodge while keeping swept wall collision');
const mobileDebug=read('docs/js/wildlife-debug-panel.js'); // This existing in-game panel is available on mobile without DevTools.
assert(mobileDebug.includes('all orbits: ')&&mobileDebug.includes('readying legs: ')
  && mobileDebug.includes('bird.readyingActivity')&&mobileDebug.includes('Skeeri aerial combat'),
  'Tzatzul normal/readying orbit counters and Skeeri state remain visible on mobile');
assert(/wildlife-debug-panel[.]js[?]v=[A-Za-z0-9_-]+/.test(html),
  'the deployed mobile diagnostics use a properly versioned debug-panel asset');
// Exercise the actual native perch adapter and the one flight controller, not a mocked trajectory.
vm.runInNewContext(read('docs/js/perch-support.js'),{window,Math});
vm.runInNewContext(read('docs/js/flying-animal-flight.js'),{window,Math});
const flight=window.FlyingAnimalFlight;
const from={x:64,y:128,worldY:6},to={x:256,y:384,worldY:2}; // 3-4-5 horizontal run, four tiles of descent.
const expectedYaw=Math.atan2(4,3),expectedPitch=Math.atan2(-4,5);
for(const species of ['tzatzul','skeeri','pingdort']){
  const actor={health:20,facing:-2}; // All authored species must use the same beak axis.
  const opts={unit:64,speed:7,minDuration:.28,poseKey:species+'FlightPose',pitchKey:species+'DivePitchRad',dive:true};
  const leg=flight.start(actor,species,from,to,opts);
  assert(leg);
  assert(Math.abs(actor.facing-expectedYaw)<1e-12);
  assert(Math.abs(actor[opts.pitchKey]-expectedPitch)<1e-12);
  assert.equal(actor[opts.poseKey],'flap');
  assert(Math.abs(leg.duration-Math.sqrt(41)/7)<1e-12);
  assert(flight.move(actor,leg,flight.progress(leg,leg.duration/2)));
  assert.equal(actor.x,160);assert.equal(actor.y,256);assert.equal(actor.branchSurfaceY,4);
  assert.equal(actor[opts.poseKey],'glide');
  assert(flight.move(actor,leg,flight.progress(leg,10)));
  assert.equal(actor.x,to.x);assert.equal(actor.y,to.y);assert.equal(actor.branchSurfaceY,to.worldY);
  assert.equal(actor[opts.poseKey],'flap');
  const vertical=flight.start(actor,species+'-vertical',to,{...to,worldY:8},{...opts,dive:false});
  assert(vertical);assert.equal(actor.facing,expectedYaw,'pure vertical movement does not snap yaw');
  assert.equal(actor[opts.pitchKey],0,'ordinary flight stays level like Tzatzul');
  const replacement=window.PerchSupport.point(species+'-replacement',900,800,3);
  assert(window.PerchSupport.attach(actor,replacement));
  assert.equal(flight.move(actor,vertical,.5),false,'an old leg cannot move a replacement perch');
  assert.equal(actor.x,900);assert.equal(actor.y,800);assert.equal(actor.branchSurfaceY,3);
  const resumed=flight.start(actor,species+'-resume',{x:900,y:800,worldY:3},to,opts);
  assert(resumed);actor.prone=true;
  assert.equal(flight.move(actor,resumed,.5),false,'a prone bird relinquishes aerial movement');
  actor.prone=false;window.PerchSupport.forget(actor);
  assert.equal(flight.move(actor,resumed,.5),false,'lost support does not move a bird through geometry');
  assert.equal(flight.start(actor,'invalid-speed',from,to,{...opts,speed:0}),null,'invalid speed cannot attach a flight');
}
const legacy=flight.start({health:20},'tzatzul-timing',from,to,{unit:64,speed:7,minDuration:.55,maxDuration:5,horizontalTiming:true,poseKey:'tzatzulFlightPose',pitchKey:'tzatzulDivePitchRad',dive:true});
assert(Math.abs(legacy.duration-5/7)<1e-12,'Tzatzul retains its original horizontal pacing');
assert.equal(flight.progress(legacy,10,.6),.6,'indoor mother retains its committed travel limit');
for(const [path,source] of [['skeeri-ruins.js',skeeri],['tzatzul-flight-runtime.js',tzatzul],['pingdort-flocks.js',read('docs/js/pingdort-flocks.js')]]){
  assert(source.includes('FlyingAnimalFlight'),'every aerial flight owner delegates to the shared controller: '+path);
  assert(html.indexOf('js/flying-animal-flight.js')<html.indexOf('js/'+path),'shared controller loads first: '+path);
}
console.log('Flying combat orbital evasion, unified aerial flight and collision integrations PASS');
