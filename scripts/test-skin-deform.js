#!/usr/bin/env node
'use strict';
// Runs the clothing fitter's skin + deform core and autorig, and checks the shipped kasa rig matches its sprites' sizes.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
require('../docs/tools/clothing-species-fit/skin-deform.js');
const Skin=globalThis.ClothingSkinDeform;

// A square with a diagonal bone: two faces, and an unmoved pose returns the art.
const src=new Uint8ClampedArray(20*20*4);
for(let y=4;y<16;y++)for(let x=4;x<16;x++)src.set([200,x*10,y*10,255],(y*20+x)*4);
const bind={a:[5,5],b:[15,5],c:[15,15],d:[5,15]};
const rig={schema:Skin.SCHEMA,margin:3,loop:['a','b','c','d'],inner:[],bones:[['b','d']],bind};
assert.deepEqual(Skin.triangulate(rig).map(f=>[...f].sort().join('')).sort(),['abd','bcd'],'the bone is a mesh edge');
assert.deepEqual(Skin.warp(src,20,20,rig,{size:[20,20],joints:bind}),src,'identity pose is lossless');
const moved=Skin.warp(src,20,20,rig,{size:[24,20],joints:Object.fromEntries(Object.entries(bind).map(([k,[x,y]])=>[k,[x+4,y]]))});
assert.equal(moved[(10*24+14)*4+3],255,'pixels follow their joints');
assert.equal(moved[(10*24+5)*4+3],0,'and leave their old place');
assert.equal(Skin.uncovered(src,20,20,rig),0);
assert(Skin.uncovered(src,20,20,{...rig,margin:0,bind:{a:[7,7],b:[13,7],c:[13,13],d:[7,13]}})>0,'art outside the margin is reported');

// Inner joints split a face; an inner bone becomes an edge.
const inner={...rig,inner:['e'],bones:[['a','e']],bind:{...bind,e:[11,9]}};
assert.equal(Skin.triangulate(inner).length,4);
assert(Skin.triangulate(inner).some(f=>f.includes('a')&&f.includes('e')));

const kasa=JSON.parse(fs.readFileSync(path.join(__dirname,'../docs/tools/clothing-species-fit/rigs/oldhighlandskasa-rear.json'),'utf8'));
assert.equal(kasa.schema,Skin.SCHEMA);
assert(fs.existsSync(path.join(__dirname,'../docs/tools/clothing-species-fit',kasa.source)),'kasa rig source art exists');
assert.equal(Skin.triangulate(kasa).length,2,'two hat panels');
for(const [name,target] of Object.entries(kasa.targets)){
  const png=fs.readFileSync(path.join(__dirname,'../docs/assets/cosmetics/clothes/hat',name));
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],target.size,name+' size matches its rig target');
  for(const id of kasa.loop)assert(target.joints[id],name+' poses joint '+id);
}
// Autorig: an arched black stroke closed by a straight one. Low sensitivity follows the arch; high calls it one bone.
const W=120,H=90,art=new Uint8ClampedArray(W*H*4);
const stamp=(x,y)=>{for(let j=-3;j<=3;j++)for(let i=-3;i<=3;i++)art.set([0,0,0,255],((Math.round(y)+j)*W+Math.round(x)+i)*4);};
const line=(a,b,bulge)=>{for(let t=0;t<=1;t+=.005)stamp(a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t-Math.sin(Math.PI*t)*bulge);};
for(let y=42;y<70;y++)for(let x=15;x<105;x++)art.set([90,140,100,255],(y*W+x)*4);
line([15,42],[105,42],14); line([105,42],[105,70],0); line([105,70],[15,70],0); line([15,70],[15,42],0);
const fine=Skin.autorig(art,W,H,{tolerance:1}),coarse=Skin.autorig(art,W,H,{tolerance:25});
assert(fine.loop.length>coarse.loop.length,`low sensitivity builds more bones (${fine.loop.length} vs ${coarse.loop.length})`);
assert(coarse.loop.length>=3&&coarse.loop.length<=5,'high sensitivity keeps the arch as one bone: '+coarse.loop.length);
assert(Skin.triangulate(fine).length>=fine.loop.length-2,'auto rigs triangulate');
// Very high sensitivity: straight bones over an arch, with the margin widened to keep the arch.
const huge=Skin.autorig(art,W,H,{tolerance:200});
assert(Skin.uncovered(art,W,H,Skin.fitMargin(art,W,H,{...huge,margin:4}))===0,'the widened margin keeps every pixel');
console.log('Skin + deform core, autorig and kasa rig passed.');
