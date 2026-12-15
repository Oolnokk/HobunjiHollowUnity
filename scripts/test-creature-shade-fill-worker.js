#!/usr/bin/env node
'use strict';
// Creature coat recolours (js/creature-genetics-render.js recolorPixelsAsync) run
// in the pixel worker as kind 'shade-fill'. The worker must produce exactly the
// pixels the main-thread fill does: masked, source-keyed and authored-reference
// variants, plus the diagnostics hand-off to ColorFill.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const read=name=>fs.readFileSync('docs/js/'+name,'utf8');
function load(ctx,name){vm.runInContext(read(name),ctx,{filename:name});}
function fixture(n,seed=99){
  const data=new Uint8ClampedArray(n*4);let x=seed;
  const rand=()=>{x=(Math.imul(x,1664525)+1013904223)>>>0;return x>>>24;};
  const palette=[[0,0,0],[255,255,255],[153,191,153],[120,160,118],[163,200,159],[40,60,38],[200,90,60],[18,18,18]];
  for(let i=0;i<n;i++){const c=i%5===0?[rand(),rand(),rand()]:palette[rand()%palette.length];data.set([...c,i%17===0?0:255],i*4);}
  return data;
}
// The keyed-mask algorithm as it stood inline in creature-genetics-render.js before it moved to ColorFill.sourceKeyMask.
function legacyKeyMask(px,sourceKey,CF){
  const n=parseInt(sourceKey.hex.slice(1),16),keyRgb=[(n>>16)&255,(n>>8)&255,n&255];
  const matches=new Uint8Array(px.length>>2),keyHsv=CF.rgbToHsv(...keyRgb);
  const tolerance=Number.isFinite(sourceKey.hueTolerance)?sourceKey.hueTolerance:20;
  const minSaturation=Math.max(0.04,keyHsv.s*(Number.isFinite(sourceKey.minSaturationRatio)?sourceKey.minSaturationRatio:0.45));
  const minValue=Number.isFinite(sourceKey.minValue)?Math.max(0,Math.min(1,sourceKey.minValue)):0;
  for(let i=0;i<px.length;i+=4){
    if(!px[i+3])continue;
    const hsv=CF.rgbToHsv(px[i],px[i+1],px[i+2]);
    if(hsv.v<minValue||hsv.s<minSaturation)continue;
    if(CF.hueDistance(hsv.h,keyHsv.h)<=tolerance)matches[i>>2]=1;
  }
  return matches;
}
class FakeWorker{
  constructor(){
    const self={postMessage:m=>Promise.resolve().then(()=>this.onmessage({data:m}))};
    const context=vm.createContext({self,window:self,ArrayBuffer,Uint8ClampedArray,Uint8Array,performance:{now:()=>0},importScripts:(...urls)=>urls.forEach(url=>load(context,url.split('?')[0]))});
    load(context,'sprite-pixel-worker.js');this.self=self;
  }
  postMessage(m){const clone=structuredClone(m,{transfer:[m.buffer]});Promise.resolve().then(()=>this.self.onmessage({data:clone}));}
  terminate(){}
}
const w={Worker:FakeWorker,SCRATCHBONES_CONFIG:{game:{portrait:{tinting:{neutralLuminance:.42}}}}};
const context=vm.createContext({window:w,ArrayBuffer,Uint8ClampedArray,Uint8Array,URL,structuredClone,
  document:{currentScript:{src:'https://example.com/docs/js/pixel-work-yield.js'},getElementById:()=>null,querySelector:()=>null},
  performance:{now:()=>0},scheduler:{yield:async()=>{}},setTimeout,clearTimeout,console});
for(const name of ['color-fill.js','sprite-recolor.js','fish-catalog.js','pixel-work-yield.js'])load(context,name);
const P=w.PixelWorkYield,CF=w.ColorFill;
const sourceKey={hex:'#99BF99',hueTolerance:15,minSaturationRatio:0.6,minValue:0.12};
(async()=>{
  const sample=fixture(30000);
  assert.deepEqual(CF.sourceKeyMask(sample,sourceKey),legacyKeyMask(sample,sourceKey,CF),'sourceKeyMask matches the legacy keyed selection');
  assert.deepEqual(CF.sourceKeyMask(sample,{hex:'#A3C89F'}),legacyKeyMask(sample,{hex:'#A3C89F'},CF),'defaults match too');
  const reference={baseValue:0.61,peakLuminance:0.61,count:0,referenceHex:'#99BF99',config:CF.shadeFillConfig()};
  const mask=new Uint8Array(30000).map((_,i)=>i%3?1:0);
  const cases=[
    ['masked',{mask},{applyMask:mask,sampleMask:mask}],
    ['masked+reference',{mask,shadeReference:reference},{applyMask:mask,sampleMask:mask,shadeReference:reference}],
    ['keyed',{sourceKey},null],
    ['keyed+reference',{sourceKey,shadeReference:reference},null],
    ['whole sprite',{},{}],
  ];
  for(const [label,args,options] of cases){
    const want=sample.slice(),got=sample.slice();
    const opts=options||(()=>{const m=CF.sourceKeyMask(want,sourceKey);return {applyMask:m,sampleMask:m,shadeReference:args.shadeReference||null};})();
    CF.shadeFillPixels(want,[180,40,90],{...opts,debugLabel:'animal-base:'+label});
    const mainFill=CF.debugSnapshot().lastShadeFill;
    await P.runCanvasJob(()=>P.processPixels('shade-fill',got,{targetRgb:[180,40,90],config:CF.shadeFillConfig(),debugLabel:'animal-base:'+label,...args},()=>{throw Error('unexpected fallback');}));
    assert.deepEqual(got,want,'worker parity: '+label);
    const workerFill=CF.debugSnapshot().shadeFillsByLabel['animal-base:'+label];
    assert.equal(workerFill.appliedCount,mainFill.appliedCount,'worker diagnostics recorded: '+label);
    assert.equal(workerFill.baseValue,mainFill.baseValue);
  }
  assert.equal(P.getDebug().workerJobs,cases.length);assert.equal(P.getDebug().fallbackJobs,0);
  console.log('creature shade-fill worker: '+cases.length+' cases byte-identical');
})().catch(e=>{console.error(e);process.exit(1);});
