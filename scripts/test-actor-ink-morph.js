'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),window={};
const fakeDocument={baseURI:'https://example.invalid/',createElement(){
  const c={width:0,height:0,data:null};c.getContext=()=>({
    drawImage(image){c.data=new Uint8ClampedArray(image.data);},
    getImageData(){return {data:new Uint8ClampedArray(c.data)};},
    createImageData(w,h){return {data:new Uint8ClampedArray(w*h*4)};},
    putImageData(image){c.data=new Uint8ClampedArray(image.data);},
    clearRect(){c.data=new Uint8ClampedArray(c.width*c.height*4);}
  });return c;
}};
vm.runInNewContext(fs.readFileSync('docs/js/tool-metal-recolor.js','utf8'),{window,document:fakeDocument});
vm.runInNewContext(fs.readFileSync('docs/js/actor-surface-effects.js','utf8'),{window,document:fakeDocument});
const S=window.ActorSurfaceEffects;
const source=Uint8Array.from([255,255,255,255,0,0,0,255,255,255,255,0,255,255,255,255]);
const painted=S.bakeStatic(source,4,1,{outline:0,color:'#aa0000',opacity:1},Uint8Array.from([1,1,1,0]));
assert.deepEqual(Array.from(painted),[170,0,0,255,0,0,0,255,255,255,255,0,255,255,255,255]);
assert.equal(painted.byteLength,source.byteLength);
assert.equal(S.progress(0),0);assert.equal(S.progress(1),1);assert.equal(S.progress(99),1);
assert.equal(S.planMorph,undefined);assert.equal(S.bakeAtlas,undefined);
assert.equal(S.normalize({maskA:'assets/a.png',maskB:'assets/b.png'}).maskB,'assets/b.png');
assert.equal(S.normalize({maskA:'assets/a.png'}).maskB,'assets/a.png');
// A second condition cannot erase an earlier mask or original ink/alpha.
const second=S.bakeStatic(painted,4,1,{outline:0,color:'#3366aa',opacity:1},Uint8Array.from([0,1,0,1]));
assert.deepEqual(Array.from(second),[170,0,0,255,0,0,0,255,255,255,255,0,51,102,170,255]);
const spectral=S.bakeStatic(source,4,1,{outline:0,color:'#4fd9c6',opacity:1,spectralOnly:true},Uint8Array.from([1,1,1,0]));
assert.deepEqual(Array.from(spectral),[79,217,198,255,0,0,0,0,0,0,0,0,0,0,0,0]);
const lowFrost=S.bakeStatic(source,4,1,{mode:'frost',opacity:.2,seed:7}),highFrost=S.bakeStatic(source,4,1,{mode:'frost',opacity:1,seed:7});
assert.ok(Math.abs(lowFrost[0]-source[0])<Math.abs(highFrost[0]-source[0]));assert.equal(lowFrost[7],255);assert.equal(lowFrost[11],0);
const patchSource=new Uint8Array(11*11*4).fill(255);
const soft=S.bakeStatic(patchSource,11,11,{shape:'patches',outline:0,color:'#aa0000',opacity:1,patches:[{x:.5,y:.5,rx:.4,ry:.4}]});
const channel=(x,y)=>soft[(y*11+x)*4+1];
assert.equal(channel(5,5),0);assert.ok(channel(8,5)>0&&channel(8,5)<255);assert.equal(channel(10,5),255);
assert.equal(soft[(5*11+5)*4+3],255);
// Negative marks are outlined individually; later fills cover earlier borders,
 // but never cover original ink or transparent pixels.
const baseSkin=new Uint8ClampedArray(9*5*4).fill(255),pixel=(x,y)=>(y*9+x)*4;
baseSkin.set([0,0,0,255],pixel(4,1));baseSkin[pixel(5,1)+3]=0;
const lower=new Uint8Array(45),higher=new Uint8Array(45);
lower[2*9+2]=lower[2*9+3]=1;higher[2*9+4]=higher[2*9+5]=higher[1*9+4]=higher[1*9+5]=1;
const composed=new Uint8ClampedArray(baseSkin);
S.paintStatusRule(composed,baseSkin,9,5,{priorityInk:true,outline:1,color:'#aa0000',opacity:1},lower);
assert.deepEqual(Array.from(composed.slice(pixel(4,2),pixel(4,2)+4)),[0,0,0,255]);
S.paintStatusRule(composed,baseSkin,9,5,{priorityInk:true,outline:1,color:'#4fd9c6',opacity:1},higher);
assert.deepEqual(Array.from(composed.slice(pixel(4,2),pixel(4,2)+4)),[79,217,198,255]);
assert.deepEqual(Array.from(composed.slice(pixel(3,2),pixel(3,2)+4)),[0,0,0,255]);
assert.deepEqual(Array.from(composed.slice(pixel(4,1),pixel(4,1)+4)),[0,0,0,255]);
assert.equal(composed[pixel(5,1)+3],0);
const exposure=new Uint8Array(45).fill(1);exposure[2*9+4]=0;exposure[2*9+5]=0;const exposed=new Uint8ClampedArray(baseSkin);S.paintStatusRule(exposed,baseSkin,9,5,{priorityInk:true,appearanceOnly:true,outline:3,color:'#aa0000',opacity:1},higher,null,exposure);assert.deepEqual(Array.from(exposed.slice(pixel(4,2),pixel(4,2)+4)),[255,255,255,255]);assert.deepEqual(Array.from(exposed.slice(pixel(5,2),pixel(5,2)+4)),[255,255,255,255]);
const spectralPriority=S.bakeStatic(baseSkin,9,5,{priorityInk:true,outline:1,spectralOnly:true,color:'#4fd9c6',opacity:1},higher);
assert.equal(spectralPriority[pixel(3,2)+3],0,'black outlines never glow in the spectral replay');
assert.equal(spectralPriority[pixel(4,2)+3],255);
// Full overlays have no unpainted splotches or black borders; both compose in order.
const overlaySkin=new Uint8ClampedArray(64*96*4).fill(255),overlayResult=new Uint8ClampedArray(overlaySkin);
S.paintStatusRule(overlayResult,overlaySkin,64,96,{priorityInk:true,mode:'burn',opacity:.5,outline:5});
assert.ok(overlayResult.every((v,i)=>i%4===3?v===255:v>0&&v<255));
const burnt=overlayResult.slice();S.paintStatusRule(overlayResult,overlaySkin,64,96,{priorityInk:true,mode:'frost',opacity:.7,outline:5});
assert.ok(overlayResult.some((v,i)=>v!==burnt[i]));
// A vertical full-portrait cut crosses the entire sprite and remains in place when clothing occludes its middle.
const W=100,H=200,skin=new Uint8ClampedArray(W*H*4).fill(255),exposedMask=new Uint8Array(W*H).fill(1);
for(let y=70;y<130;y++)exposedMask.fill(0,y*W,(y+1)*W);
const rule={priorityInk:true,fullPortraitCuts:true,appearanceOnly:true,outline:0,opacity:1,color:'#aa0000',strips:[{x:.5,y:.5,length:1,width:.02,angle:90}]};
const cut=new Uint8ClampedArray(skin);S.paintStatusRule(cut,skin,W,H,rule,null,null,exposedMask);
const redAt=(data,y)=>Array.from({length:W},(_,x)=>data[(y*W+x)*4+1]===0&&data[(y*W+x)*4]===170).filter(Boolean).length;
assert.ok(redAt(cut,2)>0&&redAt(cut,197)>0);assert.equal(redAt(cut,100),0);
const outlined1=new Uint8ClampedArray(skin),outlined5=new Uint8ClampedArray(skin);
S.paintStatusRule(outlined1,skin,W,H,{...rule,outline:1},null,null,exposedMask);
S.paintStatusRule(outlined5,skin,W,H,{...rule,outline:5},null,null,exposedMask);
const black=data=>{let n=0;for(let i=0;i<data.length;i+=4)if(data[i]===0&&data[i+1]===0&&data[i+2]===0)n++;return n;};
assert.ok(black(outlined5)>black(outlined1)*2,'verdigris thickness must materially increase ink area');
assert.ok(outlined5.slice(70*W*4,130*W*4).every(v=>v===255),'no fill or outline on clothing');
// One diagonal slash passes through the actual neutral waist seam. The pants
// UVs are deliberately narrower and offset from the portrait's original UVs.
const bodyRule=S.normalize({priorityInk:true,bodySpaceCuts:true,fullPortraitCuts:true,outline:0,color:'#aa0000',opacity:1,strips:[{x:.5,y:.5,length:1,width:.015,angle:60}]});
const upperFrame={key:'upper',waistX:.5,waistY:1,aspect:1,grid:null,segments:0};
const lowerFrame={...upperFrame,key:'lower',segments:1,grid:Float32Array.from([.2,1,.8,1,.2,1.6,.8,1.6])};
const bodyUpper=S.bodyCutMask(200,200,bodyRule,upperFrame,new Uint8Array(40000).fill(1));
const bodyLower=S.bodyCutMask(120,120,bodyRule,lowerFrame,new Uint8Array(14400).fill(1));
const meanRow=(mask,w,y)=>{let sum=0,n=0;for(let x=0;x<w;x++)if(mask[y*w+x]){sum+=x+.5;n++;}assert.ok(n,'slash must cross the seam');return sum/n/w;};
assert.ok(Math.abs(meanRow(bodyUpper,200,199)-(.2+.6*meanRow(bodyLower,120,0)))<.02,'same line meets both fitted waist edges');
const garmentPixels=new Uint8ClampedArray(120*120*4).fill(255);garmentPixels[3]=0;
const garmentPaint=garmentPixels.slice();S.paintStatusRule(garmentPaint,garmentPixels,120,120,bodyRule,null,null,null,lowerFrame);
assert.ok(garmentPaint.some((value,i)=>i%4!==3&&value!==garmentPixels[i]));assert.equal(garmentPaint[3],0);
 // Real portrait rigs use an array of front/back materials. Verify both maps and two simultaneous paints.
(async()=>{
  let freed=0;const makeMap=()=>({image:{width:11,height:11,data:new Uint8ClampedArray(11*11*4).fill(255)},version:0,clone(){return {...this,dispose(){freed++;}};}});
  const makeMaterial=map=>({map,clone(){return {...this,dispose(){}};}});
  const front=makeMaterial(makeMap()),back=makeMaterial(makeMap()),plain={map:null},original=[front,back,plain];
  const listeners=new Set(),geometry={addEventListener(type,fn){if(type==='dispose')listeners.add(fn);},removeEventListener(type,fn){listeners.delete(fn);},dispose(){for(const fn of [...listeners])fn();}};
  const mesh={isMesh:true,material:original,geometry},root={traverse:cb=>cb(mesh)},anatomy={surfaceNode:()=>root};
  const rules=[{statusId:'a',shape:'patches',outline:0,color:'#aa0000',opacity:1,patches:[{x:.2,y:.5,rx:.15,ry:.25}]},{statusId:'b',shape:'patches',outline:0,color:'#3366aa',opacity:1,patches:[{x:.8,y:.5,rx:.15,ry:.25}]}];
  await S.apply(root,anatomy,rules,fakeDocument.baseURI,{a:1,b:1});
  assert.notEqual(mesh.material,original);assert.equal(mesh.material[2],plain);
  for(const material of mesh.material.slice(0,2)){const data=material.map.image.data;assert.deepEqual(Array.from(data.slice((5*11+2)*4,(5*11+2)*4+4)),[170,0,0,255]);assert.deepEqual(Array.from(data.slice((5*11+8)*4,(5*11+8)*4+4)),[51,102,170,255]);}
  assert.equal(S.debugSnapshot().bakedBytes,11*11*4*2);
  assert.equal(S.needsRefresh(root,anatomy,rules),false);
  // Expression/wardrobe updates alter the original texture, not the painted clone.
  front.map.image.data.set([100,120,140,255],(1*11+5)*4);front.map.version++;
  assert.equal(S.needsRefresh(root,anatomy,rules),true);
  await S.apply(root,anatomy,rules,fakeDocument.baseURI,{a:1,b:1});
  assert.equal(S.needsRefresh(root,anatomy,rules),false);
  assert.deepEqual(Array.from(mesh.material[0].map.image.data.slice((1*11+5)*4,(1*11+5)*4+4)),[100,120,140,255]);
  // A late limb mesh replacement must invalidate the existing binding.
  const replacement={isMesh:true,material:makeMaterial(makeMap())};const expanded={surfaceNode:()=>({traverse:cb=>{cb(mesh);cb(replacement);}})};
  assert.equal(S.needsRefresh(root,expanded,rules),true);
  await S.apply(root,expanded,rules,fakeDocument.baseURI,{a:1,b:1});
  assert.equal(S.needsRefresh(root,expanded,rules),false);
  S.setBuildup(root,{a:0,b:0});assert.equal(mesh.material[0].map,front.map);assert.equal(mesh.material[1].map,back.map);
  S.setBuildup(root,{a:1,b:1});assert.notEqual(mesh.material[0].map,front.map);
  geometry.dispose();assert.equal(mesh.material,original,'rig disposal restores the real material before the owner releases it');assert.equal(listeners.size,0);
  S.clear(root);assert.equal(mesh.material,original);assert.equal(freed,5);assert.equal(S.debugSnapshot().bakedBytes,0);
  console.log('Static soft masks, layered front/back paint, original ink/alpha and cleanup verified');
})().catch(err=>{console.error(err);process.exitCode=1;});
