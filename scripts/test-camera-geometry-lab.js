'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const sandbox={window:{}};
vm.runInNewContext(fs.readFileSync('docs/tools/clothing-species-fit/camera-geometry-lab.js','utf8'),sandbox);
const {weights,blend,shoulderDepth,boundedShoulderDepth,farWingDistance,farWingWeight}=sandbox.window.HobunjiCameraGeometryLab;
const close=(a,b)=>assert(Math.abs(a-b)<1e-6,a+' != '+b);
const f={4:[1,2,3,0,0,0,1],5:[3,4,5,0,0,0,2],7:[5,0,0,0,0,0,1]};
close(blend(f,0,0,8,5)[0],1);
close(blend(f,7,0,8,5)[0],1);
close(blend(f,45,0,8,5)[0],2);
close(blend(f,353,0,8,5)[0],1);
close(blend(f,315,0,8,5)[0],3);
close(blend(f,360,0,8,5)[0],1);
close(blend(f,0,30,8,5)[0],.5);
close(blend({},0,0,8,5)[6],1);
for(let y=-720;y<=720;y+=11)for(let p=-90;p<=90;p+=7){
  const w=weights(y,p,40,26);close(w.reduce((a,b)=>a+b[1],0),1);assert(w.every(([k,v])=>k>=0&&k<12&&v>=0&&v<=1));
}
close(shoulderDepth(.02,0,1,.04,15),-.04);
close(shoulderDepth(.02,0,-1,.04,15),.04);
close(shoulderDepth(.02,0,0,.04,15),.02);
assert(Math.abs(shoulderDepth(.02,0,.00001,.04,15)-.02)<1e-6);
assert(Math.abs(shoulderDepth(.02,0,-.00001,.04,15)-.02)<1e-6);
close(boundedShoulderDepth(.20,0,1,.012,15,.035),.165);
close(boundedShoulderDepth(-.20,0,-1,.012,15,.035),-.165);
close(boundedShoulderDepth(0,0,1,.012,15,.035),-.012);
close(boundedShoulderDepth(.20,0,1,.012,15,0),.20);
close(boundedShoulderDepth(.02,0,0,.012,15,.035),.02);
// Far wing: fully weighted vertices never end on the camera side of the portrait.
for(let f=-1;f<=1.0001;f+=.05)for(let d=-.3;d<=.3;d+=.01){
  const out=farWingDistance(d,f,.006,12,1);
  assert(Math.abs(f)<1e-9?Math.abs(out)<1e-9:Math.sign(f)*out<=1e-12,'far wing in front of portrait at facing '+f+' d '+d);
}
close(farWingDistance(.1,1,.006,12,1),-.006);
close(farWingDistance(-.1,1,.006,12,1),-.1);
close(farWingDistance(-.1,-1,.006,12,1),.006);
close(farWingDistance(.1,-1,.006,12,1),.1);
close(farWingDistance(.1,1,.006,12,0),.1);
assert(Math.abs(farWingDistance(.1,1e-6,.006,12,1)-farWingDistance(.1,-1e-6,.006,12,1))<1e-6,'edge-on flatten must be continuous');
close(farWingWeight(.5,.8,1.2),0);close(farWingWeight(1.3,.8,1.2),1);close(farWingWeight(1,.8,1.2),.5);close(farWingWeight(.9,.8,.8),1);
// The lab orbit uses the game's facing deadzone (camera on +Z, perps at ±90°).
{
  const perpSandbox={window:{},THREE:{MathUtils:{degToRad:d=>d*Math.PI/180}},performance:{now:()=>0}};
  perpSandbox.window.THREE=perpSandbox.THREE;
  vm.runInNewContext(fs.readFileSync('docs/js/perp-rotation.js','utf8'),perpSandbox);
  const perp=perpSandbox.window.PerpRotation;perp.init({angleDiff:(a,b)=>Math.atan2(Math.sin(a-b),Math.cos(a-b))});
  const deg=Math.PI/180,state={localPerpsOnly:true},perps=[Math.PI/2,-Math.PI/2];
  close(perp.perpClamp(state,30*deg,perps).effectiveTarget/deg,30);
  close(perp.perpClamp(state,80*deg,perps).effectiveTarget/deg,50);
  close(perp.perpClamp(state,120*deg,perps).effectiveTarget/deg,130);
}
const labSource=fs.readFileSync('docs/tools/clothing-species-fit/camera-geometry-lab.js','utf8');
assert(!/\.useIdlePose\s*\(/.test(labSource),'camera experiment must never reset the existing rig pose');
assert(/socket\.quaternion\.premultiply\(tilt\)/.test(labSource),'relative rotation must preserve the wrist pivot');
assert(!/socket\.position\s*\.(?:set|add|sub|copy)\s*\(/.test(labSource),'camera experiment must never translate wrists');
console.log('Camera geometry blend weights, yaw seam, deadzones and bounded wrist-preserving shoulder transition, far wing behind portrait: PASS');
