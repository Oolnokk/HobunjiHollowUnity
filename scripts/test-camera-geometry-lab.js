'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const sandbox={window:{}};
vm.runInNewContext(fs.readFileSync('docs/tools/clothing-species-fit/camera-geometry-lab.js','utf8'),sandbox);
const {weights,blend,shoulderDepth}=sandbox.window.HobunjiCameraGeometryLab;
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
console.log('Camera geometry blend weights, yaw seam, deadzones and shoulder transition: PASS');
