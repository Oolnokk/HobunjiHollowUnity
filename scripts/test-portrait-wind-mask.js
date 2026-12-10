// Color-seeded rigidity, default material policy, and independent manual overrides.
const assert=require('node:assert/strict');
const M=require('../docs/js/portrait-wind-mask.js');
const w=9,h=7,rgba=new Uint8ClampedArray(w*h*4);
function pixel(x,y,r,g,b,a=255){rgba.set([r,g,b,a],(y*w+x)*4);}
for(let y=1;y<6;y++)for(let x=1;x<8;x++)pixel(x,y,180,90,80);
pixel(1,3,0,0,0); // True silhouette ink origin.
pixel(4,3,12,15,18); // Interior ink is not an origin or an expansion pixel.
pixel(7,3,180,90,80,200); // Translucent colored material is not eligible.
pixel(1,1,25,30,35); // Near-black HSL origin.
const P=M.prepareAutomatic(rgba,w,h);
assert.equal(P.seedCount,2);
assert.equal(P.distance[3*w+1],0);
assert.equal(P.distance[3*w+2],1);
assert.equal(P.distance[3*w+3],2);
assert.equal(P.distance[3*w+4],65535);
assert.equal(P.distance[3*w+7],65535);
const record={...M.defaultRecord(w,h),radius:0};
const first=M.buildMask(rgba,w,h,record,P);
assert.equal(first[3*w+1],0);assert.equal(first[3*w+2],255);
assert.equal(first[3*w+4],255);assert.equal(first[0],0);
record.radius=2;
const second=M.buildMask(rgba,w,h,record,P);
assert.equal(second[3*w+2],0);assert.equal(second[3*w+3],0);assert.equal(second[3*w+4],255);
assert.equal(second[3*w+7],255);
const manual=new Int8Array(w*h);manual[3*w+1]=1;manual[3*w+4]=-1;
record.manualRuns=M.encodeManual(manual);
assert.deepEqual(M.decodeManual(record),manual);
for(const r of [0,1,2,128]){record.radius=r;const mask=M.buildMask(rgba,w,h,record,P,manual);assert.equal(mask[3*w+1],255);assert.equal(mask[3*w+4],0);}
record.automatic=false;assert.equal(M.buildMask(rgba,w,h,record)[3*w+2],0);
const full=M.defaultRecord(w,h,100);
assert.equal(M.resolveRadius(full,P),-1);
assert.equal(M.buildMask(rgba,w,h,full,P)[3*w+1],255);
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
data.set([0,0,0,255],(10*n+1)*4);
const prep=M.prepareAutomatic(data,n,n),def=M.defaultRecord(n,n);
const mask=M.buildMask(data,n,n,def,prep);
let count=0;for(const v of mask)if(v)count++;
const expected=400*.95;assert(Math.abs(count-expected)<=5,'default selects the nearest full expansion ring');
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
console.log('Portrait wind color origins, expansion, hardness defaults and manual overrides passed');
