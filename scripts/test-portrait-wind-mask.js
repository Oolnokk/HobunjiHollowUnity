// Color-seeded rigidity, default material policy, and independent manual overrides.
const assert=require('node:assert/strict');
const M=require('../docs/js/portrait-wind-mask.js');
const w=15,h=17,rgba=new Uint8ClampedArray(w*h*4);
function pixel(x,y,r,g,b,a=255){rgba.set([r,g,b,a],(y*w+x)*4);}
// Native arm: colored exposed attachment ends; thick outline on both sides.
for(let y=1;y<16;y++)for(let x=2;x<=12;x++)pixel(x,y,156,209,159);
for(let y=2;y<15;y++)for(const x of [2,3,11,12])pixel(x,y,0,0,0);
pixel(3,8,25,30,35); // Near-black inner outline, connected to the actual boundary.
pixel(7,8,12,15,18); // Unrelated interior black mark.
pixel(8,8,156,209,159,200); // Translucent material is ineligible.
const P=M.prepareAutomatic(rgba,w,h);
assert(P.seedCount>0);
assert.equal(P.distance[8*w+2],1);
assert.equal(P.distance[8*w+3],1);
assert.equal(P.distance[8*w+4],1);
assert.equal(P.distance[8*w+5],2);
assert.equal(P.distance[8*w+7],65535);
assert.equal(P.distance[8*w+8],65535);
const record={...M.defaultRecord(w,h),radius:0};
const first=M.buildMask(rgba,w,h,record,P);
assert.equal(first[8*w+2],255);assert.equal(first[8*w+3],255);assert.equal(first[8*w+4],255);
assert.equal(first[0],0);
record.radius=2;
const second=M.buildMask(rgba,w,h,record,P);
assert.equal(second[8*w+2],0);assert.equal(second[8*w+3],0);assert.equal(second[8*w+4],0);assert.equal(second[8*w+5],0);assert.equal(second[8*w+10],0);assert.equal(second[8*w+7],255);assert.equal(second[8*w+8],255);
for(const r of [0,1,2,128]){
 record.radius=r;const mask=M.buildMask(rgba,w,h,record,P);
 for(const y of [1,2,3,13,14,15])for(const x of [6,7,8])assert.equal(mask[y*w+x],255,'attachment remains fixed at every reach');
 assert.equal(mask[1*w+2],255,'unoutlined top is never a soft origin');
}
const manual=new Int8Array(w*h);manual[8*w+2]=1;manual[1*w+7]=-1;
record.manualRuns=M.encodeManual(manual);
assert.deepEqual(M.decodeManual(record),manual);
for(const r of [0,1,2,128]){record.radius=r;const mask=M.buildMask(rgba,w,h,record,P,manual);assert.equal(mask[8*w+2],255);assert.equal(mask[1*w+7],0);}
record.automatic=false;assert.equal(M.buildMask(rgba,w,h,record)[8*w+4],0);
// A colored join located inside the PNG, including an irregular diagonal edge.
const diag=new Uint8ClampedArray(12*12*4);
for(let y=2;y<=9;y++)for(let x=2+Math.floor(y/3);x<=9;x++)diag.set([150,210,160,255],(y*12+x)*4);
for(let y=3;y<=8;y++)diag.set([0,0,0,255],(y*12+9)*4);
const dp=M.prepareAutomatic(diag,12,12),dm=M.buildMask(diag,12,12,{...M.defaultRecord(12,12),radius:128},dp);
for(let y=2;y<=9;y++)assert.equal(dm[y*12+2+Math.floor(y/3)],255);
assert.equal(dm[6*12+9],0);
const full=M.defaultRecord(w,h,100);
assert.equal(M.resolveRadius(full,P),-1);
assert.equal(M.buildMask(rgba,w,h,full,P)[8*w+2],255);
assert.equal(M.normalizeRecord(full).radius,null);
assert.equal(M.normalizeRecord(full).hardness,100);
assert.equal(M.defaultHardness({body:true}),95);
assert.equal(M.defaultHardness({slot:'torso'}),95);
assert.equal(M.defaultHardness({slot:'hood'}),95);
assert.equal(M.defaultHardness({slot:'hat',materialKind:'cloth'}),100);
assert.equal(M.defaultHardness({slot:'pauldron',metal:true}),100);
assert.equal(M.defaultHardness({slot:'torso',materialTag:'metal'}),100);
assert.equal(M.defaultHardness({slot:'torso',materialTag:'metal',materialKind:'cloth'}),95);
// Calibrated default uses nearest whole ring: a 20x20 solid region with one dark edge seed.
const n=22,data=new Uint8ClampedArray(n*n*4);
for(let y=1;y<=20;y++)for(let x=1;x<=20;x++)data.set([120,80,60,255],(y*n+x)*4);
for(let y=7;y<=14;y++)data.set([0,0,0,255],(y*n+1)*4);
const prep=M.prepareAutomatic(data,n,n),def=M.defaultRecord(n,n);
const mask=M.buildMask(data,n,n,def,prep);
let count=0;for(let i=0;i<mask.length;i++)if(mask[i]&&!prep.ink[i])count++;
const expected=prep.materialCount*.95;assert(Math.abs(count-expected)<=5,'default selects the nearest full material ring');
const noInk=new Uint8ClampedArray(3*3*4);
for(let i=0;i<9;i++)noInk.set([200,120,60,255],i*4);
assert.equal(M.prepareAutomatic(noInk,3,3).seedCount,0);
assert.equal(M.buildMask(noInk,3,3,M.defaultRecord(3,3)).reduce((n,v)=>n+(v>0),0),9);
// Only exact transparency seeds the origin; semitransparent neighbor is not enough.
const translucent=new Uint8ClampedArray(5*5*4);
for(let i=0;i<25;i++)translucent.set([200,120,60,255],i*4);
translucent.set([0,0,0,255],12*4);translucent[13*4+3]=1;
assert.equal(M.prepareAutomatic(translucent,5,5).seedCount,0);
// No crossing transparent gaps between separate pieces.
const gap=new Uint8ClampedArray(7*3*4);
for(let y=0;y<3;y++)for(const x of [0,1,2,4,5,6])gap.set([140,90,80,255],(y*7+x)*4);
gap.set([0,0,0,255],(7+2)*4);
const g=M.prepareAutomatic(gap,7,3);
assert.equal(g.distance[7+4],65535);
const a=Uint8Array.from([255,0,100]),b=Uint8Array.from([0,255,50]);
assert.deepEqual(M.unionInto(a,b),Uint8Array.from([255,255,100]));
assert.throws(()=>M.unionInto(a,new Uint8Array(1)));
assert.throws(()=>M.normalizeRecord({...record,manualRuns:[[0,2,1],[1,2,-1]]}));
assert.throws(()=>M.normalizeRecord({...record,manualRuns:[[w*h-1,2,1]]}));
assert.throws(()=>M.normalizeCatalog({version:1,sprites:{'../bad.png':record}}));
assert.equal(M.assetKey('./assets/a/b.png'),'a/b.png');
assert.equal(M.assetKey('assets/a/b.png'),'a/b.png');
// Euclidean alpha distance remains independent: GPU distance-field generation uses this API.
const alpha=new Uint8Array(w*h).fill(255);alpha[3*w+3]=0;
const hd=M.distanceSquared(alpha,w,h);assert.equal(hd[3*w+3],0);assert.equal(hd[2*w+2],2);

// Mao'ao-style thick outline with dark antialias fringe: zero direct opaque ink/alpha-zero contacts.
const aw=24,ah=30,arm=new Uint8ClampedArray(aw*ah*4);
function ap(x,y,r,g,b,a=255){arm.set([r,g,b,a],(y*aw+x)*4);}
for(let y=3;y<27;y++)for(let x=4;x<20;x++)ap(x,y,153,191,153);
for(let y=7;y<23;y++){
 for(const x of [3,20])ap(x,y,0,0,0,24);
 for(const x of [4,5,6,7,16,17,18,19])ap(x,y,0,0,0);
}
for(let x=4;x<20;x++){ap(x,2,153,191,153,32);ap(x,27,153,191,153,32);}
const at=M.prepareAutomatic(arm,aw,ah);
assert(at.seedCount>0);
assert.equal(at.distance[15*aw+7],1);
assert.equal(at.distance[15*aw+3],1); // Whole outline cross-section follows the inner contour.
assert.equal(at.distance[15*aw+8],1);
assert.equal(at.distance[15*aw+15],1);
const am=M.buildMask(arm,aw,ah,{...M.defaultRecord(aw,ah),radius:128},at);
for(let y of [3,4,5,24,25,26])for(let x=9;x<15;x++)assert.equal(am[y*aw+x],255,'antialiased colored join remains fixed');
assert.equal(am[15*aw+8],0);

console.log('Portrait wind color origins, expansion, hardness defaults and manual overrides passed');
