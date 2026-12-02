'use strict';
const assert = require('node:assert/strict'); // Executes production camera tracking, proximity lag, and manual priority.
const fs = require('node:fs'); // Reads the existing camera/attack owners.
const vm = require('node:vm'); // Supplies deterministic camera-local target coordinates and frame fixtures.
const game = fs.readFileSync('docs/game.js','utf8');
class Vector {
  set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}
  applyMatrix4(matrix){return this.set(...matrix.localTarget(this));}
} // Projection seam: production camera errors use real angular geometry below.
function tracker(distance=5) {
  const context={THREE:{Vector3:Vector},TILE:10,currentArea:'farm',controllerLookActive:false,cameraDragPointerId:null,cameraJoystickX:0,cameraJoystickY:0,performance:{now:()=>context.clock},clock:1000,manualAutoTarget:null,hostileObjects:[],mobileAutoTargetEnabled:()=>true,cameraDragAllowed:()=>true,meleeWeaponOut:()=>true,autoTargetRange:()=>100,autoTargetRetentionRange:()=>150,autoTargetCandidateValid:c=>c.health>0&&c.areaId==='farm',invalidateAutoTargetCache(){},player:{x:0,y:0},mobileArchCombatAim:null,meleeAttackFacingCommit:null,meleeAttackCurrentlyActive:()=>false,_screenCenterNDC:{x:0,y:0},findAutoTarget:()=>context.target,autoTargetVisible:c=>!c.blocked,isDesktop:false,desktopLockOnActive:false,releaseLockOn:()=>false,autoTargetPlatformAllowed:()=>!context.isDesktop||context.desktopLockOnActive,menuOpen:false,dialogueOpen:false,sitInteraction:null,farmEditMode:false,characterViewMode:{enabled:false},cameraAzimuthOffsetDeg:0,cameraAngleOffsetDeg:0,desiredYaw:0.6,desiredPitch:0.2,camera:{updateMatrixWorld(){}},wrapAzimuthDeg:value=>((value+540)%360)-180,clampCameraPitchOffsetDeg:value=>Math.max(-80,Math.min(80,value)),window:{},activeSurfaceYAtWorld:()=>0,_cachedPerspectiveTargetAt:1,target:{x:distance*10,y:0}}; // Deterministic geometry isolates the tracker from camera collision/layout.
  context.camera.matrixWorldInverse={localTarget(){const yaw=context.desiredYaw+context.cameraAzimuthOffsetDeg*Math.PI/180,pitch=context.desiredPitch+context.cameraAngleOffsetDeg*Math.PI/180;return [Math.sin(yaw)*Math.cos(pitch),Math.sin(pitch),-Math.cos(yaw)*Math.cos(pitch)];}};
  vm.createContext(context);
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
const behind=tracker();behind.desiredYaw=2.5;behind.updateMobileAutoTargetCamera(1/60);
assert(behind.cameraAzimuthOffsetDeg<0&&Math.abs(behind.cameraAzimuthOffsetDeg)<10,'behind-camera lock turns gradually without flipping');

// Execute the actual look-release selector with deterministic projected screen coordinates.
const swap=tracker();
const old={id:'old',x:20,y:0,health:10,areaId:'farm',screen:[0.28,0,-1]};
const nearer={id:'nearer',x:40,y:0,health:10,areaId:'farm',screen:[0.06,0.02,-1]};
const blockedCandidate={id:'blocked',x:30,y:0,health:10,areaId:'farm',blocked:true,screen:[0,0,-1]};
const behindCandidate={id:'behind',x:50,y:0,health:10,areaId:'farm',screen:[0,0,1]};
const farScreen={id:'outside',x:60,y:0,health:10,areaId:'farm',screen:[0.9,0,-1]};
const clipped={id:'clipped',x:70,y:0,health:10,areaId:'farm',screen:[0,0,-2]};
swap.hostileObjects=new Set([old,nearer,blockedCandidate,behindCandidate,farScreen,clipped]);
swap.manualAutoTarget=old;
swap.findAutoTarget=()=>swap.manualAutoTarget;
swap.camera.aspect=1;
swap.camera.matrixWorldInverse={localTarget:p=>swap.hostileObjectsArray.find(c=>c.x===p.x*10).screen};
swap.camera.projectionMatrix={localTarget:p=>[p.x,p.y,p.z]};
swap.hostileObjectsArray=[...swap.hostileObjects];
let invalidations=0;
swap.invalidateAutoTargetCache=()=>invalidations++;
swap.controllerLookActive=true;
swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.cameraAzimuthOffsetDeg,0,'manual turn never receives automatic correction');
assert.equal(swap.manualAutoTarget,old,'manual turn never swaps mid-motion');
swap.controllerLookActive=false;
swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,nearer,'release selects the nearest visible reticle center, not an obstructed or behind-camera actor');
assert.equal(invalidations,1,'release invalidates once');
swap.updateMobileAutoTargetCamera(1/60);
assert.equal(invalidations,1,'neutral frames do not rescan');
swap.cameraDragPointerId=7;swap.cameraJoystickX=0.5;
swap.updateMobileAutoTargetCamera(1/60);
old.screen=[0.01,0,-1];nearer.screen=[0.2,0,-1];
swap.cameraJoystickX=0;
swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,old,'touch stick returning to center captures a new target');
vm.runInContext('autoTargetMouseLookAt = 1000',swap);
swap.updateMobileAutoTargetCamera(1/60);
old.screen=[0.9,0,-1];nearer.screen=[0.8,0,-1];
swap.clock=1101;swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,old,'mouse release outside every aura retains the existing lazy lock');
vm.runInContext('autoTargetMouseLookAt = 1101',swap);
swap.updateMobileAutoTargetCamera(1/60);
nearer.screen=[0.01,0,-1];
swap.menuOpen=true;swap.updateMobileAutoTargetCamera(1/60);
swap.menuOpen=false;swap.clock=1300;swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,old,'menu opening cancels pending capture');
vm.runInContext('autoTargetMouseLookAt=1300; autoTargetManualLookArea=currentArea;',swap);
swap.clock=1401;swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,nearer,'mouse input between slow frames captures exactly once');
vm.runInContext('autoTargetMouseLookAt=1401; autoTargetManualLookArea=currentArea;',swap);
swap.window.CinematicCameraRuntime={isActive:()=>true};swap.updateMobileAutoTargetCamera(1/60);
swap.window.CinematicCameraRuntime.isActive=()=>false;swap.clock=1502;old.screen=[0,0,-1];
swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,nearer,'cinematic takeover cancels the capture');
vm.runInContext('autoTargetMouseLookAt=1502; autoTargetManualLookArea=currentArea;',swap);
swap.currentArea='other';swap.clock=1603;swap.updateMobileAutoTargetCamera(1/60);
assert.equal(swap.manualAutoTarget,nearer,'map transitions cannot capture from an old gesture');

const orbit=tracker(5); // Model the existing player-centered camera boom rather than an in-place camera rotation.
orbit.camera.matrixWorldInverse.localTarget=(point)=>{
  const a=orbit.cameraAzimuthOffsetDeg*Math.PI/180,t=(32.73+orbit.cameraAngleOffsetDeg)*Math.PI/180,d=14;
  const x=point.x-Math.sin(a)*Math.cos(t)*d,y=point.y-(0.55+Math.sin(t)*d),z=point.z-Math.cos(a)*Math.cos(t)*d;
  return [x*Math.cos(a)-z*Math.sin(a),-x*Math.sin(a)*Math.sin(t)+y*Math.cos(t)-z*Math.cos(a)*Math.sin(t),x*Math.sin(a)*Math.cos(t)+y*Math.sin(t)+z*Math.cos(a)*Math.cos(t)];
};
for(let i=0;i<240;i++)orbit.updateMobileAutoTargetCamera(1/60);
const local=orbit.camera.matrixWorldInverse.localTarget({x:5,y:0.4,z:0}); // Reticle center must actually converge on the prey with the real orbit geometry.
assert(Math.abs(Math.atan2(local[0],-local[2]))<0.01&&Math.abs(Math.atan2(local[1],Math.hypot(local[0],local[2])))<0.01,'camera orbit centers prey horizontally and vertically');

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
