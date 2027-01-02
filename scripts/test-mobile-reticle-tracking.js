'use strict';
const assert = require('node:assert/strict'); // Executes production camera tracking, proximity lag, and manual priority.
const fs = require('node:fs'); // Reads the existing camera/attack owners.
const vm = require('node:vm'); // Supplies deterministic camera-local target coordinates and frame fixtures.
const game = fs.readFileSync('docs/game.js','utf8');
const core = fs.readFileSync('docs/js/combat/combat-core.js','utf8'); // Actual shared tracker.
class Vector {
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  applyMatrix4(matrix){return this.set(...matrix.localTarget(this));}
  lerp(v,f){return this.set(this.x+(v.x-this.x)*f,this.y+(v.y-this.y)*f,this.z+(v.z-this.z)*f);}
} // Projection seam: production camera errors use real angular geometry below.
function tracker(distance=5) {
  const context={THREE:{Vector3:Vector},TILE:10,player:{x:0,y:0},mobileArchCombatAim:null,meleeAttackFacingCommit:null,meleeAttackCurrentlyActive:()=>false,_screenCenterNDC:{x:0,y:0},findAutoTarget:()=>context.target,autoTargetVisible:()=>!context.target.blocked,isDesktop:false,desktopLockOnActive:false,releaseLockOn:()=>false,autoTargetPlatformAllowed:()=>!context.isDesktop||context.desktopLockOnActive,menuOpen:false,dialogueOpen:false,sitInteraction:null,farmEditMode:false,characterViewMode:{enabled:false},cameraAzimuthOffsetDeg:0,cameraAngleOffsetDeg:0,desiredYaw:0.6,desiredPitch:0.2,camera:{updateMatrixWorld(){}},wrapAzimuthDeg:value=>((value+540)%360)-180,clampCameraPitchOffsetDeg:value=>Math.max(-80,Math.min(80,value)),window:{},activeSurfaceYAtWorld:()=>0,_cachedPerspectiveTargetAt:1,target:{x:distance*10,y:0}}; // Deterministic geometry isolates the tracker from camera collision/layout.
  context.cameraModeConfig=()=>({angleFromGroundDeg:32.73});
  context.activeCameraMode='default';
  context.activeCameraAzimuthRad=()=>context.cameraAzimuthOffsetDeg*Math.PI/180;
  context.angleDiff=(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b));
  context.gameFrameSerial=0;
  context._lastCameraLookPoint=new Vector().set(0,0.55,0);
  context.camera.lookAt=(x,y,z)=>{context.lookedAt={x,y,z};};
  context.manualAutoTarget=context.target;context.invalidateAutoTargetCache=()=>{};
  context.cutscenePreviewActive=false;
  context.autoTargetSightCache=new WeakMap();
  context.camera.matrixWorldInverse={localTarget(){const yaw=context.desiredYaw+context.cameraAzimuthOffsetDeg*Math.PI/180,pitch=context.desiredPitch+context.cameraAngleOffsetDeg*Math.PI/180;return [Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];}};
  context.THREE.MathUtils={degToRad:d=>d*Math.PI/180,clamp:(v,a,b)=>Math.max(a,Math.min(b,v)),lerp:(a,b,t)=>a+(b-a)*t};
  context.performance={now:()=>0};
  context.hostileObjects=[];context.LOCK_ON_ACQUIRE_TILES=10;context.autoTargetCandidateValid=()=>true;
  context.camera.fov=50;context.camera.aspect=16/9;
  vm.createContext(context);
  vm.runInContext(core,context);
  vm.runInContext(fs.readFileSync('docs/js/auto-target-cycle.js','utf8'),context);
  const helpers=game.indexOf('      const softTargetView');
  vm.runInContext(game.slice(helpers,game.indexOf('      function invalidateAutoTargetCache()',helpers)),context);
  const start=game.indexOf('      const mobileAutoTargetView');
  vm.runInContext(game.slice(start,game.indexOf('      function autoTargetCandidateValid(',start)),context);
  return context;
}
const close=tracker(0.5),far=tracker(8); // Distance is the only difference between initial tracking cases.
close.updateMobileAutoTargetCamera(1/60);far.updateMobileAutoTargetCamera(1/60);
assert(far.cameraAzimuthOffsetDeg<close.cameraAzimuthOffsetDeg&&close.cameraAzimuthOffsetDeg<0,'close targets turn the camera more slowly');
assert(Math.abs(far.cameraAzimuthOffsetDeg)<0.6*180/Math.PI,'camera cannot snap to target');
assert(far.cameraAngleOffsetDeg<0,'target above center lowers downward pitch');
assert.deepEqual({...far.currentCombatReticleNDC()},{x:0,y:0},'reticle always stays at screen center');
const sixty=tracker(),thirty=tracker(); // Equal elapsed time must produce equivalent camera tracking across mobile frame rates.
for(let i=0;i<60;i++)sixty.updateMobileAutoTargetCamera(1/60);
for(let i=0;i<30;i++)thirty.updateMobileAutoTargetCamera(1/30);
assert(Math.abs(sixty.cameraAzimuthOffsetDeg-thirty.cameraAzimuthOffsetDeg)<1e-9);
const before=sixty.cameraAzimuthOffsetDeg; // Target movement leaves a real angular error instead of instantaneous alignment.
sixty.desiredYaw=-0.6;sixty.updateMobileAutoTargetCamera(1/60);
assert(sixty.cameraAzimuthOffsetDeg>before&&sixty.cameraAzimuthOffsetDeg<0.6*180/Math.PI,'sidestep is tracked gradually');
sixty.target.blocked=true;
const blocked=sixty.cameraAzimuthOffsetDeg; // Obstruction retains selection but pauses camera steering.
sixty.updateMobileAutoTargetCamera(1/60);assert.equal(sixty.cameraAzimuthOffsetDeg,blocked);
sixty.target.blocked=false;sixty.mobileArchCombatAim={angle:1};
sixty.updateMobileAutoTargetCamera(1/60);assert.equal(sixty.cameraAzimuthOffsetDeg,blocked,'heavy/ranged manual stick owns the camera');
sixty.mobileArchCombatAim=null;sixty.meleeAttackFacingCommit={angle:1};sixty.meleeAttackCurrentlyActive=()=>true;
sixty.updateMobileAutoTargetCamera(1/60);assert.equal(sixty.cameraAzimuthOffsetDeg,blocked,'released heavy strike keeps manual authority');
sixty.meleeAttackFacingCommit=null;sixty.window.__mapEditorOrbitActive=true;
sixty.updateMobileAutoTargetCamera(1/60);assert.equal(sixty.cameraAzimuthOffsetDeg,blocked,'map editor camera is not overridden');
sixty.window.__mapEditorOrbitActive=false;sixty.target=null;
sixty.updateMobileAutoTargetCamera(1/60);assert.equal(sixty.cameraAzimuthOffsetDeg,blocked,'no target leaves the camera unchanged');
const lunge=tracker(); // A lunge freezes camera tracking until it finishes or is cancelled.
lunge.updateMobileAutoTargetCamera(1/60);
const heldYaw=lunge.cameraAzimuthOffsetDeg,heldPitch=lunge.cameraAngleOffsetDeg;
lunge.player.lunging=true;lunge.desiredYaw=-1;
lunge.updateMobileAutoTargetCamera(1/60);
assert.deepEqual([lunge.cameraAzimuthOffsetDeg,lunge.cameraAngleOffsetDeg],[heldYaw,heldPitch],'no turning mid-lunge');
lunge.player.lunging=false;lunge.updateMobileAutoTargetCamera(1/60);
assert.notEqual(lunge.cameraAzimuthOffsetDeg,heldYaw,'tracking resumes after the lunge');
const behind=tracker();behind.desiredYaw=2.5;behind.updateMobileAutoTargetCamera(1/60);
assert(behind.cameraAzimuthOffsetDeg<0&&Math.abs(behind.cameraAzimuthOffsetDeg)<=35.000001,'1.75x camera-only peak still bounds a behind-camera turn');
const beforeFast = tracker(8); // Compare the camera turn with the unscaled production integrator.
const rawStep = beforeFast.window.Combat.alignmentTurnStep;
beforeFast.window.Combat.alignmentTurnStep = (error,dt,dist,multiplier) => rawStep(error,dt,dist,multiplier/(1.75-0.25/(1+dist)));
beforeFast.updateMobileAutoTargetCamera(1/60);
assert(Math.abs(far.cameraAzimuthOffsetDeg)>Math.abs(beforeFast.cameraAzimuthOffsetDeg),'camera tracking actually accelerates');

const orbit=tracker(5); // Model the existing player-centered camera boom rather than an in-place camera rotation.
orbit.camera.matrixWorldInverse.localTarget=(point)=>{
  const a=orbit.cameraAzimuthOffsetDeg*Math.PI/180,t=(32.73+orbit.cameraAngleOffsetDeg)*Math.PI/180,d=14;
  const x=point.x-Math.sin(a)*Math.cos(t)*d,y=point.y-(0.55+Math.sin(t)*d),z=point.z-Math.cos(a)*Math.cos(t)*d;
  return [x*Math.cos(a)-z*Math.sin(a),-x*Math.sin(a)*Math.sin(t)+y*Math.cos(t)-z*Math.cos(a)*Math.sin(t),x*Math.sin(a)*Math.cos(t)+y*Math.sin(t)+z*Math.cos(a)*Math.cos(t)];
};
for(let i=0;i<240;i++)orbit.updateMobileAutoTargetCamera(1/60);
const local=orbit.camera.matrixWorldInverse.localTarget({x:5,y:0.4,z:0}); // Reticle center must actually converge on the prey with the real orbit geometry.
const deg=Math.PI/180; // Soft assist stops at its dead zone instead of centering.
assert(Math.abs(Math.atan2(local[0],-local[2]))<=10*deg+0.01&&Math.abs(Math.atan2(local[1],Math.hypot(local[0],local[2])))<=6*deg+0.01,'camera orbit brings prey inside the assist dead zone');

// An elevated creature follows its actual collider, rather than the ground tile.
const elevated=tracker(0); // Directly above the player has no stable azimuth.
elevated.window.RangedWeapons={actorHitbox: actor=>({center: actor===elevated.player?{x:0,y:0.55,z:0}:{x:0,y:4,z:0}})};
elevated.cameraAzimuthOffsetDeg=37;
for(let i=0;i<120;i++){
  elevated.gameFrameSerial++;
  elevated.updateMobileAutoTargetCamera(1/60);
  assert(elevated.applyElevatedAutoTargetLook({x:0,y:1,z:0,lookAtX:0,lookAtZ:0},0.55,37*Math.PI/180));
}
assert.equal(elevated.cameraAzimuthOffsetDeg,37,'directly overhead keeps the existing yaw');
assert(elevated.lookedAt.y>3.95,'elevated look converges on the live body rather than terrain');
assert(Math.hypot(elevated.lookedAt.x,elevated.lookedAt.z)>0.2,'vertical look retains a finite horizontal bearing');
assert(Math.abs(32.73+elevated.cameraAngleOffsetDeg)<80,'lock-on cannot pin the orbit at a vertical pole');
const safePose={x:0,y:1,z:0,lookAtX:0,lookAtZ:0};
elevated.gameFrameSerial++;
assert.equal(elevated.applyElevatedAutoTargetLook(safePose,0.55,0),false,'a stale tracking frame cannot own camera pose');
elevated.updateMobileAutoTargetCamera(1/60);
elevated.manualAutoTarget=null;
assert.equal(elevated.applyElevatedAutoTargetLook(safePose,0.55,0),false,'released target cannot write a second pose in the same frame');
elevated.manualAutoTarget=elevated.target;
const depthStart=game.indexOf('      function _computePlayerPerspectiveTarget()');
const depthEnd=game.indexOf('      function currentPlayerPerspectiveDirection(',depthStart);
elevated.currentPlayerAimRay=()=>({origin:{x:0,y:1,z:0},direction:{x:0.1,y:1,z:0}});
elevated.playerPerspectiveOriginWorld=()=>({x:0,y:0.55,z:0});
elevated.targetingConfig=()=>({perspectivePointDistanceTiles:160});
vm.runInContext(game.slice(depthStart,depthEnd),elevated);
const converged=elevated._computePlayerPerspectiveTarget();
assert(Math.abs(converged.rayDistance-3/Math.sqrt(1.01))<1e-9,'elevated convergence uses projected live target depth, not 160 tiles');
assert(Math.abs(converged.point.x-(converged.point.y-1)*0.1)<1e-9,'point remains on the actual reticle ray, not magnetized to the target');
elevated.mobileArchCombatAim={angle:0};
assert.equal(elevated._computePlayerPerspectiveTarget().rayDistance,converged.rayDistance,'aiming an attack under an elevated lock keeps the target depth');
vm.runInContext('mobileAutoElevatedTarget=null',elevated);
assert(elevated._computePlayerPerspectiveTarget().rayDistance>150,'manual attack on a ground target returns to horizon depth');
vm.runInContext('mobileAutoElevatedTarget=manualAutoTarget',elevated);
elevated.mobileArchCombatAim=null;
// Lock-on just swapped to another enemy and the camera is still turning: the aim point must never land
// behind or beside the player, or the next lunge is launched backwards.
{
  const aim=vm.runInContext('mobileAutoAimWorld',elevated),saved=[aim.x,aim.y,aim.z],savedRay=elevated.currentPlayerAimRay;
  elevated.currentPlayerAimRay=()=>({origin:{x:-4,y:0.55,z:0},direction:{x:1,y:0,z:0}}); // Camera four tiles behind the player.
  const depthFor=(x,z)=>{aim.x=x;aim.y=0.55;aim.z=z;return elevated._computePlayerPerspectiveTarget().rayDistance;};
  assert(depthFor(-2,1)>150,'a new target between the camera and the player keeps the forward horizon');
  assert(depthFor(0.2,3)>150,'a new target off to the side keeps the forward horizon');
  assert.equal(depthFor(2,0.1),6,'a target the camera has turned onto still sets the convergence depth');
  [aim.x,aim.y,aim.z]=saved;elevated.currentPlayerAimRay=savedRay;
}
elevated.target.blocked=true;
for(let i=0;i<90;i++)elevated.updateMobileAutoTargetCamera(1/60);
assert.equal(vm.runInContext('mobileAutoElevatedTarget',elevated),null,'persistent obstruction clears the elevated lock view');
elevated.target.blocked=false;
elevated.manualAutoTarget=elevated.target;
elevated.target.y=20;
elevated.window.RangedWeapons.actorHitbox=actor=>({center: actor===elevated.player?{x:0,y:0.55,z:0}:{x:0.2,y:-3,z:2}});
elevated.updateMobileAutoTargetCamera(1/60);
assert.equal(vm.runInContext('mobileAutoElevation',elevated),-3.55,'lower targets use actual negative elevation');
const offsetPoint=elevated.resolveAutoTargetAimPoint(elevated.target,new Vector());
assert.deepEqual([offsetPoint.x,offsetPoint.y,offsetPoint.z],[0.2,-3,2],'animal aim uses the complete world collider center');
const groundNext={x:50,y:0};
elevated.target=elevated.manualAutoTarget=groundNext;
elevated.window.RangedWeapons.actorHitbox=actor=>({center:actor===elevated.player?{x:0,y:0.55,z:0}:{x:5,y:0.55,z:0}});
elevated.updateMobileAutoTargetCamera(1/60);
assert.equal(vm.runInContext('mobileAutoElevatedTarget',elevated),groundNext,'cycling to ground does not feed independent camera rotation into orbit tracker');
elevated.cutscenePreviewActive=true;
elevated.updateMobileAutoTargetCamera(1/60);
assert.equal(elevated.applyElevatedAutoTargetLook(safePose,0.55,0),false,'cutscene owner overrides elevated lock');
delete elevated.window.RangedWeapons.actorHitbox;
assert.equal(elevated.resolveAutoTargetAimPoint({x:0,y:0,onBranch:{},branchSurfaceY:7},new Vector()).y,7.4,'missing avatar falls back to actual branch support');

// Exercise the actual cached sight probe when a branch hides the center of a perched body.
{
  class SightVector extends Vector {
    sub(v){return this.set(this.x-v.x,this.y-v.y,this.z-v.z);}
    length(){return Math.hypot(this.x,this.y,this.z);}
    normalize(){const l=this.length();return this.set(this.x/l,this.y/l,this.z/l);}
  }
  const sight=tracker();
  const perched={x:20,y:0,onBranch:{},branchSurfaceY:3};
  let casts=0, fullyBlocked=false, now=0, hiddenParent=false, obstacleArea='farm';
  const obstruction={name:'branch',visible:true,parent:{visible:true}};
  Object.assign(sight,{currentArea:'farm',autoTargetSightFrame:-1,autoTargetSightArea:null,autoTargetSightBlocker:null,autoTargetSightOffsetY:0,autoTargetSightObstacles:[],autoTargetSightHits:[],
    autoTargetSightOrigin:new SightVector(),autoTargetSightDirection:new SightVector(),
    currentAreaOcclusionMeshes:()=>{obstacleArea=sight.currentArea;return [obstruction];},
    performance:{now:()=>now},
    autoTargetSightRay:{set(origin,direction){this.direction=direction;},intersectObjects(meshes,recursive,out){casts++;obstruction.parent.visible=!hiddenParent;if(fullyBlocked||this.direction.y<0.80)out.push({object:obstruction});}}
  });
  sight.window.RangedWeapons={actorHitbox:actor=>actor===sight.player?{center:{x:0,y:0.55,z:0}}:{center:{x:2,y:3,z:0},height:1}};
  const begin=game.indexOf('      const AUTO_TARGET_SIGHT_REUSE_MS');
  // The tracker already supplies the cache. Load the real sight functions against it.
  vm.runInContext(game.slice(begin,game.indexOf('      // Ranged reticle friction',begin)).replace(/      const autoTargetSightCache = new WeakMap\(\);[^\n]*\n/,''),sight);
  assert.equal(sight.autoTargetVisible(perched),true,'exposed upper body makes a partially obscured perched target visible');
  assert.equal(casts,2,'one failed center and one exposed sample, not a per-frame fan of rays');
  assert.equal(sight.autoTargetSightCache.get(perched).offsetY,0.35);
  assert.equal(sight.autoTargetVisible(perched),true);
  assert.equal(casts,2,'cached sight result prevents repeat raycasts');
  now=110;fullyBlocked=true;
  assert.equal(sight.autoTargetVisible(perched),false,'solid obstruction still blocks the creature');
  assert.equal(sight.autoTargetSightCache.get(perched).blocker,'branch');
  now=220;hiddenParent=true;
  assert.equal(sight.autoTargetVisible(perched),true,'hidden parent geometry does not occlude');
  sight.currentArea='cave';
  assert.equal(sight.autoTargetVisible(perched),true);
  assert.equal(obstacleArea,'cave','same-frame area change refreshes obstacle list');
}

const rayFixture=tracker(); // Actual attacks must keep using the existing fixed-center camera ray.
rayFixture.updateMobileAutoTargetCamera(1/60);
rayFixture.activeCameraMode='orbit';rayFixture.SHOULDER_SURF_MODE='shoulder';rayFixture.heldMode='tool';rayFixture.activeTool='weapon';rayFixture.equipmentSlots={weapon:'sword'};
rayFixture.window.FormatUtils={clamp:(v,a,b)=>Math.max(a,Math.min(b,v))};
let usedNDC=null; // Captures production raycaster input.
rayFixture._shoulderSurfReticleRaycaster={setFromCamera(ndc){usedNDC={x:ndc.x,y:ndc.y};},ray:{origin:{x:1,y:2,z:3},direction:{x:0.1,y:0.2,z:-0.9}}};
const rayStart=game.indexOf('      function currentPlayerAimRay()');
vm.runInContext(game.slice(rayStart,game.indexOf('      function currentPlayerInteractionRay()',rayStart)),rayFixture);
assert.equal(rayFixture.currentPlayerAimRay().direction.x,0.1,'existing camera ray remains attack authority');
assert.deepEqual(usedNDC,{x:0,y:0});
rayFixture.mobileArchCombatAim={angle:Math.PI/2};
assert.equal(rayFixture.currentPlayerAimRay().direction.x,0.1,'manual arch turns the camera rather than overriding the camera ray');
assert.equal(rayFixture.currentPlayerAimRay().direction.y,0.2,'manual arch preserves the camera elevation used by controller attacks');
console.log('mobile centered reticle, camera lag/proximity, frame-rate consistency, and manual attack priority passed');

 // Execute real alpha-mask and anchor helpers on deliberately asymmetric artwork.
const png = fs.readFileSync('docs/js/png-plane-avatar.js','utf8');
const centroidStart = png.indexOf('  const combatAimAnchors = new WeakMap()');
const centroidEnd = png.indexOf('  // Finds the neck pivot pixel', centroidStart);
const aimContext = { portraitsFlipped: false };
vm.createContext(aimContext);
vm.runInContext(png.slice(centroidStart, centroidEnd), aimContext);
const alpha = new Uint8ClampedArray(8 * 8 * 4); // Opaque pixels below and left of the square center.
alpha[(5*8+1)*4+3]=255; alpha[(6*8+1)*4+3]=255;
let reads=0;
const canvas={width:8,height:8,getContext:()=>({getImageData:()=>{reads++;return {data:alpha};}})};
const mask=aimContext.scanOpaquePixelMask(canvas,8);
const scene={isScene:true};
const root={parent:scene};
const frame={parent:root,position:{clone:()=>new Vector()},localToWorld(p){return p.set(10+p.x*2,20+p.y*3,30+p.z);}};
assert(aimContext.registerCombatAimAnchor(root,frame,mask,2,2,0.2));
const actor={avatarGroup:root};
const point=aimContext.actorCombatAimPoint(actor);
assert(Math.abs(point.x-8.75)<1e-9 && Math.abs(point.y-18.5)<1e-9 && Math.abs(point.z-30.2)<1e-9,'painted pixel centers respect padding, scale and elevation');
aimContext.portraitsFlipped=true;
assert.equal(aimContext.actorCombatAimPoint(actor).x,11.25,'portrait mirroring flips the asymmetric centroid');
const hostileRoot={parent:scene};
const hostileFrame={parent:hostileRoot,position:{clone:()=>new Vector()},localToWorld(p){return p.set(4+p.z,6+p.y,8-p.x);}};
assert(aimContext.transferCombatAimAnchor(root,hostileRoot,hostileFrame));
const hostile={avatarRef:{group:hostileRoot},avatarGroup:root};
const shared=aimContext.actorCombatAimPoint(hostile);
assert.deepEqual([shared.x,shared.y,shared.z],[4,5.5,7.375],'converted hostile uses the live rotated pivot rather than the discarded portrait root');
assert.equal(reads,1,'tracking never rereads alpha pixels');
assert.equal(aimContext.actorCombatAimPoint({avatarRef:{group:{}}}),null,'unregistered animals retain the legacy target path');
const aimTracker=tracker();
aimTracker.window.PNGPlaneAvatar={actorCombatAimPoint:aimContext.actorCombatAimPoint};
const aimOut=new Vector();
assert.equal(aimTracker.resolveAutoTargetAimPoint(hostile,aimOut),aimOut);
assert.deepEqual([aimOut.x,aimOut.y,aimOut.z],[shared.x,shared.y,shared.z],'camera uses all three painted centroid axes');
const legacy=aimTracker.resolveAutoTargetAimPoint({x:50,y:20},new Vector());
assert.deepEqual([legacy.x,legacy.y,legacy.z],[5,0.4,2],'animal fallback is unchanged');
const mountRoot={parent:scene,userData:{proceduralBodyRoot:root}};
root.parent=mountRoot;
assert.equal(aimContext.actorCombatAimPoint({avatarGroup:mountRoot}).x,11.25,'compound NPC targets the rider body');
assert.equal(aimContext.actorCombatAimPoint({avatarRef:{group:mountRoot,riderMount:{upper:root}}}).x,11.25,'compound hostile targets the rider body');
root.parent=scene;
alpha.fill(0); alpha[(2*8+6)*4+3]=255;
assert(aimContext.refreshCombatAimAnchor(root,canvas,8),'appearance rebake refreshes the shared centroid');
assert.equal(reads,2,'refresh performs a single new alpha read');
assert.equal(aimContext.actorCombatAimPoint(actor).x,8.75);
assert.equal(aimContext.actorCombatAimPoint(hostile).z,8.625,'extracted hostile pivot shares the refreshed body shape');
hostileRoot.parent=null;
assert.equal(aimContext.actorCombatAimPoint(hostile),null,'detached hierarchy cannot remain a valid aim anchor');
hostileRoot.parent=scene;
hostileFrame.parent=null;
assert.equal(aimContext.actorCombatAimPoint(hostile),null,'detached pivot cannot remain a valid aim anchor');
alpha.fill(0);
assert.equal(aimContext.refreshCombatAimAnchor(root,canvas,8),false,'empty artwork invalidates its old centroid');
assert.equal(aimContext.actorCombatAimPoint(actor),null);
