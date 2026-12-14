#!/usr/bin/env node
'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const w={};vm.runInNewContext(fs.readFileSync('docs/js/combat/combat-hip-grip-pose.js','utf8'),{window:w});
const P=w.HipGripPose,rgba=new Uint8Array(8*6*4);
const paint=(x,y)=>rgba[(y*8+x)*4+3]=255;
paint(0,0);paint(2,2);paint(2,4);paint(3,3);paint(5,1);
const point=P.farthestPixel(rgba,8,6,{x:.25,y:1/6,width:.5,height:5/6});
assert.equal(point.u,2.5/8);assert.equal(point.v,2.5/6,'select a real opaque pixel, not the transparent midpoint');
const attr=values=>({count:values.length,getX:i=>values[i][0],getY:i=>values[i][1]});
const geo={attributes:{uv:attr([[0,0],[1,0],[0,1],[1,1]])},index:{count:6,getX:i=>[0,1,2,2,1,3][i]}};
const tri=P.triangleAt(geo,.25,.75);
assert.equal(tri.indices[0],0);assert.equal(tri.weights[0],.5);
assert.equal(tri.weights[1],.25);assert.equal(tri.weights[2],.25);
assert.equal(P.triangleAt(geo,2,.5),null);
assert.equal(P.farthestPixel(new Uint8Array(8*6*4),8,6,{x:0,y:0,width:1,height:1}),null);
console.log('PASS opaque chathead extremity and indexed UV surface interpolation');
