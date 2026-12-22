#!/usr/bin/env node
'use strict';
// Pins RopeCore to the original rope arithmetic from js/dev-random-ruin-simple-puzzles.js,
// except for intentional held-adjust straightening, restart from rest and the shared physical stop on empty ropes.
// The reference paths still check the same collision handling and ordinary swing math bit-for-bit.
const assert = require('assert');
const RC = require('../docs/js/rope-core.js');

// ---- original constants
const ROPE_GRAVITY = 8.2, ROPE_PUMP = .45, ROPE_MAX_ANGLE = 1.28, ROPE_MIN_LENGTH = 1.65;
assert.equal(RC.GRAVITY, ROPE_GRAVITY); assert.equal(RC.PUMP, ROPE_PUMP); assert.equal(RC.MAX_ANGLE, ROPE_MAX_ANGLE); assert.equal(RC.MIN_LENGTH, ROPE_MIN_LENGTH);
assert.equal(RC.GRAB_RADIUS, 0.8); assert.equal(RC.BODY_RADIUS, 0.045); assert.equal(RC.COLLISION_RADIUS, 0.24); assert.equal(RC.AIR_CATCH_RADIUS, 0.45); assert.equal(RC.RELEASE_KICK, 0.55);

// ---- original functions (braking branch updated to the intentional straighten behavior)
const ref = {
  ropeBobAt(rope, angle = rope.angle) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw), horizontal = Math.sin(angle) * rope.length;
    return { x: rope.anchor.x + dirX * horizontal, z: rope.anchor.z + dirZ * horizontal, y: rope.anchor.y - Math.cos(angle) * rope.length };
  },
  ropeIntent(rope, player, tile, allowVelocityFallback = false) {
    const strength = Math.max(0, Math.min(1, Number(player?.inputStrength) || 0));
    const rawX = Number(player?.inputX) || 0, rawZ = Number(player?.inputY) || 0;
    const rawLength = Math.hypot(rawX, rawZ);
    let ix = rawLength > .001 ? rawX / rawLength * strength : 0;
    let iz = rawLength > .001 ? rawZ / rawLength * strength : 0;
    if (allowVelocityFallback && strength <= .001) {
      const vx = (Number(player?.vx) || 0) / tile, vz = (Number(player?.vy) || 0) / tile;
      const speed = Math.hypot(vx, vz);
      if (speed > .001) { ix = vx / Math.max(3, speed); iz = vz / Math.max(3, speed); }
    }
    const dx = Math.cos(rope.yaw), dz = Math.sin(rope.yaw);
    const sx = -dz, sz = dx;
    return { forward: Math.max(-1, Math.min(1, ix * dx + iz * dz)), side: Math.max(-1, Math.min(1, ix * sx + iz * sz)), strength: Math.min(1, Math.hypot(ix, iz)) };
  },
  updateAttachedRope(rope, intent, dt, blocked) {
    const priorAngle = rope.angle, priorYaw = rope.yaw, priorLength = rope.length;
    if (rope.braking) {
      rope.omega = 0;
      rope.angle *= Math.exp(-9 * dt);
      if (Math.abs(rope.angle) < 0.001) rope.angle = 0;
      rope.yaw += intent.side * 1.6 * dt;
      rope.length = Math.max(ROPE_MIN_LENGTH, Math.min(rope.maxLength, rope.length - intent.forward * .9 * dt));
    } else {
      const atRest = Math.abs(rope.angle) < .001 && Math.abs(rope.omega) < .001; // Reference startup rule.
      if (intent.forward * rope.omega > 0 || (atRest && Math.abs(intent.forward) > .001)) rope.omega += intent.forward * ROPE_PUMP * dt;
      rope.omega += (-ROPE_GRAVITY / Math.max(.4, rope.length)) * Math.sin(rope.angle) * dt;
      rope.omega *= Math.exp(-.16 * dt);
      rope.angle += rope.omega * dt;
      if (Math.abs(rope.angle) > ROPE_MAX_ANGLE) { rope.angle = Math.sign(rope.angle) * ROPE_MAX_ANGLE; rope.omega *= .72; }
    }
    const candidate = ref.ropeBobAt(rope), from = rope.lastSafeBob || ref.ropeBobAt({ ...rope, angle: priorAngle, yaw: priorYaw, length: priorLength });
    if (blocked(from, candidate)) { rope.angle = priorAngle; rope.yaw = priorYaw; rope.length = priorLength; rope.omega *= -.18; rope.collisionStops++; }
    return ref.ropeBobAt(rope);
  },
  updateIdleRope(rope, dt, blocked) {
    const priorAngle = rope.angle;
    rope.omega += (-ROPE_GRAVITY / Math.max(.4, rope.length)) * Math.sin(rope.angle) * dt;
    rope.omega *= Math.exp(-.28 * dt);
    rope.angle += rope.omega * dt;
    if (Math.abs(rope.angle) > ROPE_MAX_ANGLE) { rope.angle = Math.sign(rope.angle) * ROPE_MAX_ANGLE; rope.omega *= .72; } // Empty ropes respect the same physical stop.
    const candidate = ref.ropeBobAt(rope), from = rope.lastSafeBob || ref.ropeBobAt(rope, priorAngle);
    if (blocked(from, candidate)) { rope.angle = priorAngle; rope.omega *= -.18; rope.collisionStops++; }
    return ref.ropeBobAt(rope);
  },
  releaseFlight(rope, bob) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw);
    const tangentSpeed = Math.cos(rope.angle) * rope.length * rope.omega;
    const verticalSpeed = Math.sin(rope.angle) * rope.length * rope.omega;
    return { x: bob.x, y: bob.y, z: bob.z, vx: dirX * tangentSpeed, vz: dirZ * tangentSpeed, vy: verticalSpeed + .55 };
  },
  catchRopeInFlight(rope, f) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw);
    const horizontal = (f.x - rope.anchor.x) * dirX + (f.z - rope.anchor.z) * dirZ, drop = Math.max(.05, rope.anchor.y - f.y);
    rope.length = Math.max(ROPE_MIN_LENGTH, Math.min(rope.maxLength, Math.hypot(horizontal, drop)));
    rope.angle = Math.max(-ROPE_MAX_ANGLE, Math.min(ROPE_MAX_ANGLE, Math.atan2(horizontal, drop)));
    const along = f.vx * dirX + f.vz * dirZ;
    rope.omega = (along * Math.cos(rope.angle) + f.vy * Math.sin(rope.angle)) / rope.length;
  },
  ropeReachAmplitude(rope, simulateRopeFlight, { maxAmp = 1.2, minAmp = .6 } = {}) {
    const dirX = Math.cos(rope.yaw), dirZ = Math.sin(rope.yaw), L = rope.length;
    for (let amp = minAmp; amp <= maxAmp + 1e-6; amp += .05) {
      for (let i = 0; i <= 10; i++) {
        const theta = amp * (.15 + .85 * i / 10);
        const omega = Math.sqrt(Math.max(0, 2 * (ROPE_GRAVITY / L) * (Math.cos(theta) - Math.cos(amp))));
        const tangent = Math.cos(theta) * L * omega;
        const start = { x: rope.anchor.x + dirX * Math.sin(theta) * L, z: rope.anchor.z + dirZ * Math.sin(theta) * L, y: rope.anchor.y - Math.cos(theta) * L, vx: dirX * tangent, vz: dirZ * tangent, vy: Math.sin(theta) * L * omega + .55 };
        if (simulateRopeFlight(start)) return +amp.toFixed(2);
      }
    }
    return null;
  },
};

// ---- deterministic randomness
let seed = 123456789; const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
const between = (a, b) => a + (b - a) * rnd();
function randomRope() {
  const length = between(1.65, 4.5);
  return { anchor: { x: between(-8, 8), y: between(3, 5), z: between(-8, 8) }, yaw: between(-Math.PI, Math.PI), length, maxLength: length + between(0, 1),
    angle: between(-1.2, 1.2), omega: between(-3.5, 3.5), braking: rnd() < 0.25, bob: null, lastSafeBob: rnd() < 0.5 ? { x: 0, y: 0, z: 0 } : null, collisionStops: 0 };
}
const copy = r => JSON.parse(JSON.stringify(r));
const same = (a, b, msg) => assert.deepStrictEqual(a, b, msg);
const sameState = (core, orig, msg) => { for (const k of ['angle', 'omega', 'yaw', 'length', 'collisionStops']) assert.strictEqual(core[k], orig[k], `${msg}: ${k} ${core[k]} vs ${orig[k]}`); };

// ---- bob, intent
for (let i = 0; i < 2000; i++) {
  const r = randomRope(), a = between(-1.28, 1.28);
  same(RC.bobAt(r), ref.ropeBobAt(r), 'bobAt'); same(RC.bobAt(r, a), ref.ropeBobAt(r, a), 'bobAt(angle)');
}
for (let i = 0; i < 3000; i++) {
  const r = randomRope(), tile = 32 + Math.floor(rnd() * 64);
  const player = { inputStrength: rnd() < 0.2 ? 0 : between(0, 1.4), inputX: rnd() < 0.15 ? 0 : between(-1, 1), inputY: between(-1, 1), vx: between(-300, 300), vy: between(-300, 300) };
  const fallback = rnd() < 0.5;
  same(RC.intent(r, { strength: player.inputStrength, x: player.inputX, z: player.inputY }, fallback ? { vx: player.vx / tile, vz: player.vy / tile } : null), ref.ropeIntent(r, player, tile, fallback), 'intent');
}

// ---- steps, single and long sequences, with and without collisions
const wall = threshold => (from, to) => to.x > threshold || (to.z < -threshold);
for (const blockedAt of [Infinity, 6, 3, 0.5]) {
  for (let trial = 0; trial < 400; trial++) {
    const a = randomRope(), b = copy(a); let hold = false;
    for (let step = 0; step < 120; step++) {
      const dt = [1 / 60, 1 / 30, 0.05, 0.016][step % 4];
      const move = { forward: between(-1, 1), side: between(-1, 1), strength: 1 };
      if (rnd() < 0.05) { hold = !hold; a.braking = b.braking = hold; }
      const blocked = wall(blockedAt);
      const mode = trial % 2 === 0;
      let bobCore, bobRef;
      if (mode) { bobCore = RC.stepAttached(a, move, dt, blocked).bob; bobRef = ref.updateAttachedRope(b, move, dt, blocked); }
      else { bobCore = RC.stepIdle(a, dt, blocked); bobRef = ref.updateIdleRope(b, dt, blocked); }
      sameState(a, b, `${mode ? 'attached' : 'idle'} trial ${trial} step ${step} wall ${blockedAt}`);
      same(bobCore, bobRef, 'bob after step');
      // the host-side effect: lastSafeBob tracks the bob, as both runtimes do
      a.lastSafeBob = RC.clonePoint(bobCore); b.lastSafeBob = RC.clonePoint(bobRef);
    }
  }
}

// ---- release, catch, reach
for (let i = 0; i < 2000; i++) {
  const r = randomRope(), bob = ref.ropeBobAt(r);
  same(RC.releaseFlight(r, bob), ref.releaseFlight(r, bob), 'releaseFlight');
  const f = { x: r.anchor.x + between(-3, 3), y: r.anchor.y - between(0.1, 4), z: r.anchor.z + between(-3, 3), vx: between(-6, 6), vy: between(-6, 6), vz: between(-6, 6) };
  const a = copy(r), b = copy(r); RC.catchFromFlight(a, f); ref.catchRopeInFlight(b, f);
  sameState(a, b, 'catchFromFlight');
}
for (let i = 0; i < 200; i++) {
  const r = randomRope(), threshold = between(0, 6), sim = start => Math.hypot(start.vx, start.vz) > threshold && start.y > 0;
  assert.strictEqual(RC.reachAmplitude(r, sim), ref.ropeReachAmplitude(r, sim), 'reachAmplitude');
  const opts = { maxAmp: 1.1, minAmp: 0.7 }; assert.strictEqual(RC.reachAmplitude(r, sim, opts), ref.ropeReachAmplitude(r, sim, opts));
}

// ---- behaviours the original rope is loved for, as sanity checks on the core itself
const gentle = () => false;
let rope = RC.create({ anchor: { x: 0, y: 4, z: 0 }, length: 3 }); rope.omega = 1.5;
for (let i = 0; i < 60 * 60; i++) RC.stepIdle(rope, 1 / 60, gentle);
assert(Math.abs(rope.angle) < 0.02 && Math.abs(rope.omega) < 0.05, 'an unoccupied rope settles');
rope = RC.create({ anchor: { x: 0, y: 4, z: 0 }, length: 3 }); rope.omega = 0.4; let peak = 0;
for (let i = 0; i < 60 * 25; i++) { const m = { forward: Math.sign(rope.omega) || 1, side: 0, strength: 1 }; RC.stepAttached(rope, m, 1 / 60, gentle); peak = Math.max(peak, Math.abs(rope.angle)); }
assert(peak > 0.9, 'pumping in time with the swing builds height: peak ' + peak);
assert(peak <= RC.MAX_ANGLE + 1e-9, 'and never exceeds the max swing angle');
rope = RC.create({ anchor: { x: 0, y: 4, z: 0 }, length: 3 }); rope.angle = 0.8; rope.omega = 2; rope.braking = true;
for (let i = 0; i < 90; i++) RC.stepAttached(rope, { forward: 0, side: 0 }, 1 / 60, gentle);
assert.equal(rope.omega, 0, 'holding Adjust cancels all incoming angular momentum');
assert.equal(rope.angle, 0, 'holding Adjust finishes with the rope straight down');
const smooth = RC.create({anchor:{x:0,y:4,z:0},length:3}); // A partially swung rope must ease to center, not snap.
smooth.angle = 1.12; smooth.omega = -3.2; smooth.braking = true;
RC.stepAttached(smooth, {forward:0,side:0}, 1/60, gentle);
assert.equal(smooth.omega, 0, 'momentum resets on the first held frame');
assert(smooth.angle > 0 && smooth.angle < 1.12, 'the angle moves gradually toward vertical rather than teleporting');
const firstStraighten = smooth.angle; // Checks monotonic easing across subsequent held frames.
RC.stepAttached(smooth, {forward:0,side:0}, 1/60, gentle);
assert(smooth.angle < firstStraighten, 'each held frame continues the smooth straightening');
for(let i=0;i<60;i++) RC.stepAttached(smooth,{forward:0,side:0},1/60,gentle);
assert.equal(smooth.angle,0,'a sustained hold finishes exactly straight');
smooth.braking=false;RC.stepAttached(smooth,{forward:0,side:0},1/60,gentle);
assert.equal(smooth.angle,0,'releasing after straightening cannot revive the old swing');
assert.equal(smooth.omega,0,'releasing after straightening has no latent velocity');
// Regression: fully braking must not leave the rider permanently at the equilibrium.
for (const dt of [1/30,1/60,1/120]) {
  for (const direction of [-1,1]) {
    const restart = RC.create({anchor:{x:0,y:4,z:0},length:3}); // Exercise the actual held-adjust and release sequence.
    restart.angle=.8; restart.omega=2; restart.braking=true;
    for(let i=0;i<Math.ceil(2/dt);i++) RC.stepAttached(restart,{forward:direction,side:0},dt,gentle);
    assert.equal(restart.angle,0,'held adjustment stays vertical even with movement');
    assert.equal(restart.omega,0,'held adjustment stays stopped');
    restart.braking=false;
    RC.stepAttached(restart,{forward:0,side:1},dt,gentle);
    assert.equal(restart.angle,0,'side-only movement cannot seed a swing');
    assert.equal(restart.omega,0,'neutral along the swing plane leaves it stopped');
    RC.stepAttached(restart,{forward:direction,side:0},dt,gentle);
    assert.equal(Math.sign(restart.omega),direction,'forward or backward input starts a swing');
    assert.equal(Math.sign(restart.angle),direction,'the rider moves on the first unbraked step');
    for(let i=0;i<Math.ceil(1/dt);i++) RC.stepAttached(restart,{forward:direction,side:0},dt,gentle);
    assert(Math.abs(restart.angle)>.05,'the restarted swing builds meaningful displacement');
  }
}
const apex=RC.create({anchor:{x:0,y:4,z:0},length:3,angle:.6}); // A normal apex is not a stationary vertical rope.
RC.stepAttached(apex,{forward:1,side:0},1/60,gentle);
assert(apex.omega<0,'gravity still reverses the swing at its apex');
const blockedRestart=RC.create({anchor:{x:0,y:4,z:0},length:3}); // Startup must not bypass the same sweep.
assert(RC.stepAttached(blockedRestart,{forward:1,side:0},1/60,()=>true).blocked,'startup obeys collision');
assert.equal(blockedRestart.angle,0,'blocked startup cannot move through an obstacle');
const frameThirty=RC.create({anchor:{x:0,y:4,z:0},length:3});
const frameOneTwenty=RC.create({anchor:{x:0,y:4,z:0},length:3});
for(const testRope of [frameThirty,frameOneTwenty]){testRope.angle=-1.1;testRope.omega=4;testRope.braking=true;}
for(let i=0;i<12;i++)RC.stepAttached(frameThirty,{forward:0,side:0},1/30,gentle);
for(let i=0;i<48;i++)RC.stepAttached(frameOneTwenty,{forward:0,side:0},1/120,gentle);
assert(Math.abs(frameThirty.angle-frameOneTwenty.angle)<1e-12,'straightening is independent of frame rate');
const blockedAdjust=RC.create({anchor:{x:0,y:4,z:0},length:3,maxLength:3.5});
blockedAdjust.angle=0.6;blockedAdjust.omega=2;blockedAdjust.braking=true;
const blockedBefore=RC.bobAt(blockedAdjust);
const obstruction=RC.stepAttached(blockedAdjust,{forward:1,side:1},1/60,()=>true);
assert.equal(obstruction.blocked,true,'adjustment still obeys rider collision sweeps');
assert.equal(blockedAdjust.angle,0.6,'blocked adjust restores the safe rope angle');
assert.equal(blockedAdjust.yaw,0,'blocked adjust restores the safe yaw');
assert.equal(blockedAdjust.length,3,'blocked adjust restores the safe length');
assert.equal(blockedAdjust.omega,0,'blocked adjustment never resurrects impact momentum');
assert.deepEqual(RC.bobAt(blockedAdjust),blockedBefore,'a blocked adjustment cannot penetrate geometry');
const r2 = RC.create({ anchor: { x: 0, y: 4, z: 0 }, length: 3, maxLength: 3.5 }); r2.braking = true;
RC.stepAttached(r2, { forward: -1, side: 0 }, 1, gentle); assert.equal(r2.length, 3.5, 'braking and pulling back lengthens up to maxLength');
RC.stepAttached(r2, { forward: 1, side: 0 }, 10, gentle); assert.equal(r2.length, RC.MIN_LENGTH, 'and shortens down to the minimum');
const blocked = RC.create({ anchor: { x: 0, y: 4, z: 0 }, length: 3 }); blocked.omega = 2;
RC.stepIdle(blocked, 1 / 60, () => true); assert.equal(blocked.angle, 0, 'a blocked step is undone'); assert(blocked.omega < 0, 'and bounces back'); assert.equal(blocked.collisionStops, 1);
// ----- Camera-relative steering: a bidirectional plane, gated to the apex,
// at most 30 degrees per half-swing. Unsteered parity above stays exact.
const steerBase=()=>{const r=RC.create({anchor:{x:0,y:5,z:0},length:3,angle:-.7});r.omega=1.7;return r;};
const sideInput = r => RC.intent(r,{x:0,z:1,strength:1},null,true); // A camera-relative right-angle movement request.
const steered=steerBase();
const stickZ=sideInput(steered);
assert.equal(stickZ.steerX,0);assert.equal(stickZ.steerZ,1);
RC.stepAttached(steered,stickZ,1/60,gentle);
assert.equal(steered.yaw,0,'a fast center-of-arc swing cannot turn');
assert(steered.omega>0,'steering does not stop existing motion');
let apexTurns=0; // Count actual steering frames rather than assuming a particular timestep reaches an apex.
for(let i=0;i<600;i++){
  const priorYaw=steered.yaw;
  const priorAngle=steered.angle;
  const gate= Math.sqrt(RC.GRAVITY/steered.length)*Math.abs(priorAngle)*RC.STEER_APEX_WINDOW;
  const inWindow=Math.abs(priorAngle)>=RC.MAX_ANGLE-1e-6 || Math.abs(steered.omega)<gate;
  RC.stepAttached(steered,sideInput(steered),1/60,gentle);
  if(Math.abs(steered.yaw-priorYaw)>1e-10) { assert(inWindow,'only near the top of an arc may the rope turn');apexTurns++; }
  assert(steered.steerApexUsed<=RC.STEER_APEX_LIMIT+1e-9,'accepted rotation is capped at 30 degrees on each side');
  if(i===119)assert(steered.yaw<=RC.STEER_APEX_LIMIT+1e-9,'one apex cannot redirect a rope by 90 degrees');
}
assert(apexTurns>10 && Math.abs(steered.yaw-Math.PI/2)<.08,'successive apices can gradually redirect a rope toward the camera-relative input');
const heldYaw=steered.yaw;
for(let i=0;i<40;i++)RC.stepAttached(steered,RC.intent(steered,{x:0,z:0,strength:0},null,true),1/60,gentle);
assert.equal(steered.yaw,heldYaw,'neutral stick leaves the selected swing plane in place');
assert.equal(steered.steerYawRate,0,'neutral stick generates no residual lateral release velocity');

// Reversing forward/back must pump the same line, not reverse its bearing.
for(const yaw of [0,.77,2.8,-2.4]){
  const r=RC.create({anchor:{x:0,y:5,z:0},length:3,yaw}); r.omega=.4;
  let peak=0; // Compare signed pumping and lateral drift under a rotated camera.
  for(let i=0;i<60*20;i++){
    const dir=Math.sign(r.omega)||1;
    RC.stepAttached(r,RC.intent(r,{x:dir*Math.cos(yaw),z:dir*Math.sin(yaw),strength:1},null,true),1/60,gentle);
    assert(Math.abs(r.yaw-yaw)<1e-10,'alternating forward/back never rotates the swing plane');
    assert(Math.abs(r.bob.x*Math.sin(yaw)-r.bob.z*Math.cos(yaw))<1e-9,'bob stays on the intended forward/back line');
    peak=Math.max(peak,Math.abs(r.angle));
  }
  assert(peak>.9,'signed pumping still builds amplitude');
}
const positive=steerBase(),negative=steerBase();
positive.omega=negative.omega=0; // At the same apex, exactly opposite camera movement selects the same perpendicular plane.
RC.stepAttached(positive,sideInput(positive),1/60,gentle);
RC.stepAttached(negative,RC.intent(negative,{x:0,z:-1,strength:1},null,true),1/60,gentle);
assert(positive.yaw>0&&positive.yaw<.08,'direction changes gradually at the apex');
assert.equal(negative.yaw,positive.yaw,'opposite side vectors do not choose opposite yaw directions');

const turnRelease=steerBase();turnRelease.omega=0;
RC.stepAttached(turnRelease,sideInput(turnRelease),1/60,gentle);
const released=RC.releaseFlight(turnRelease);
const forward=Math.cos(turnRelease.yaw)*Math.cos(turnRelease.angle)*turnRelease.length*turnRelease.omega;
assert(Math.abs(released.vx-forward)>1e-4,'mid-apex release includes the actual lateral tangent');
const beforeTurn=RC.bobAt(turnRelease),beforeYaw=turnRelease.yaw,beforeUsed=turnRelease.steerApexUsed;
const reject=RC.stepAttached(turnRelease,sideInput(turnRelease),1/60,()=>true);
assert(reject.blocked,'steered bobs obey the original solid sweep');
assert.equal(turnRelease.yaw,beforeYaw,'blocked steering rolls back the swing plane');
assert.equal(turnRelease.steerApexUsed,beforeUsed,'blocked steering does not consume the turn budget');
assert.equal(turnRelease.steerYawRate,0,'blocked steering cannot create phantom lateral launch momentum');
assert.deepEqual(RC.bobAt(turnRelease),beforeTurn,'blocked steering leaves the rider on the safe side');
for(const hz of [30,60,120]){
  const r=steerBase();
  for(let i=0;i<hz*4;i++)RC.stepAttached(r,sideInput(r),1/hz,gentle);
  assert(Math.abs(r.yaw-2*RC.STEER_APEX_LIMIT)<.04,'apex turn rate stays effectively frame-rate independent at '+hz+' Hz: '+r.yaw);
}
const stationary=RC.create({anchor:{x:0,y:5,z:0},length:3});
for(let i=0;i<90;i++)RC.stepAttached(stationary,sideInput(stationary),1/60,gentle);
assert(stationary.yaw>1.45,'a motionless, vertical rope can select its initial swing plane without an Adjust hold');
assert(RC.bobAt(stationary).z>.1,'side-only input seeds a swing in the requested direction');
// Payload and rider are mutually exclusive and use the same occupied
// pendulum, including its maximum angle. The only difference is input/release.
{
  const load=RC.create({anchor:{x:0,y:4,z:0},length:2.4});
  const rider=RC.create({anchor:load.anchor,length:load.length});
  load.burden={id:'test'}; rider.attached=true;
  load.omega=rider.omega=9.5/load.length;
  for(let i=0;i<180;i++){
    RC.stepIdle(load,1/60,gentle);
    RC.stepAttached(rider,{forward:0,side:0},1/60,gentle);
    sameState(load,rider,'payload follows rider without manual pump');
    assert(Math.abs(load.angle)<=RC.MAX_ANGLE);
    load.lastSafeBob=RC.clonePoint(load.bob); rider.lastSafeBob=RC.clonePoint(rider.bob);
  }
  for(const occupied of [load,rider]){
    assert.equal(RC.catchesAirborne(occupied,occupied.bob),false);
    assert.equal(RC.catchesAirborne(occupied,occupied.bob,{endOnly:true}),false);
    assert.equal(RC.catchFromFlight(occupied,{...occupied.bob,vx:2,vy:0,vz:0}),null);
  }
}
// A short cave rope previously spun past the ceiling after a max-strength
// release. Use the actual occupied/released equations, not a separate model.
for(const length of [.4,.9,1.7,2.4,3.2]){
  const r=RC.create({anchor:{x:0,y:4,z:0},length});
  r.burden={};r.omega=9.5/length;r.outSign=1;r.prevOut=r.omega;r.detachAngleRad=RC.MAX_ANGLE;
  let mode;
  for(let i=0;i<500&&!mode;i++){RC.stepBurden(r,1/60);mode=RC.burdenReleaseMode(r);}
  assert(mode,'a struck rope releases');
  r.burden=null;
  for(let i=0;i<200;i++){
    RC.stepIdle(r,1/60,gentle);
    assert(Math.abs(r.angle)<=RC.MAX_ANGLE+1e-9,'empty rope cannot spin above its authored swing limit');
    assert(r.bob.y<=r.anchor.y,'empty rope cannot swing through its ceiling');
  }
}
console.log('rope-core: ok (' + 'reference parity with the documented physical and control changes across randomized states and long sequences' + ')');
