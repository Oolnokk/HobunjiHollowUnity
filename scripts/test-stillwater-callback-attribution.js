'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync('docs/js/performance-debug.js','utf8');
const start=source.indexOf('  const CALLBACK_MIN_MS='),end=source.indexOf('  function makeCheckboxRow',start);
const gapsStart=source.indexOf('  function clippedInterval('),gapsEnd=source.indexOf('  function exportHitchHistory',gapsStart);
assert(start>=0&&end>start&&gapsStart>=0&&gapsEnd>gapsStart);
const fixture=new Function('assert',`
let clock=0,stackCalls=0,hitchEnabled=false,hitchMode='lunge',profilerEnabled=false,hitchTimingPrevious=null;
const hitch={area:'forest'},hitchHistory=[],gapEvidenceByReport=new WeakMap();
const timers=new Map(),rafs=new Map();let id=0;
const performance={now:()=>clock};
const root={setTimeout(cb,delay,...args){timers.set(++id,{cb,args});return id;},requestAnimationFrame(cb){rafs.set(++id,cb);return id;}};
const nativeTimeout=root.setTimeout;
function hitchSuspended(){return false;}
function callSiteLabel(){stackCalls++;return 'fixture.js:42';}
function recordSubsystem(){}
function timelineFrames(report){return report.frames;}
`+source.slice(start,end)+source.slice(gapsStart,gapsEnd)+`
installRafProfiler();
hitchEnabled=true;installCallbackTimeout();
const report={area:'forest',captureBuild:{callbackAttribution:true},timeline:{recoveryEnded:'pending'},frames:[
{frameId:1,area:'forest',driverCompleted:true,schedulerEndMs:10},
{frameId:2,area:'forest',driverCompleted:true,schedulerStartMs:60,previousRecorderTailMs:3}
]};
hitchHistory.push(report);gapEvidenceByReport.set(report,{start:0,end:60,entries:[],callbacks:[]});
const receiver={};
const timer=root.setTimeout(function named(v){assert.equal(this,receiver);assert.equal(v,7);clock+=12;throw Error('expected');},0,7);
clock=15;
try{const task=timers.get(timer);task.cb.apply(receiver,task.args);assert.fail('expected exception');}catch(e){assert.equal(e.message,'expected');}
const raf=root.requestAnimationFrame(()=>{clock+=8;});
clock=25;rafs.get(raf)(0);
const main=root.requestAnimationFrame(()=>{hitchTimingPrevious={id:2};clock+=20;});
clock=33;rafs.get(main)(0);
assert.equal(callbackRecent.length,2);
const g=summarizeFrameGaps(report).gaps[0];
assert.equal(g.callbackOverlapMs,18);
assert.equal(g.namedCallbackOverlapMs,18);
assert.equal(g.identifiedWorkOverlapMs,21);
assert.equal(g.notCoveredByIdentifiedWorkMs,29);
const evidence=gapEvidenceByReport.get(report);
report.browser={'long-animation-frame':{supported:true}};
evidence.entries.push({type:'long-animation-frame',startMs:35,durationMs:20,gapScripts:[
  {source:'unattributed',functionName:null,startMs:35,durationMs:10},
  {source:'actual.js',functionName:'tick',startMs:45,durationMs:10}
]});
const attributed=summarizeFrameGaps(report).gaps[0];
assert.equal(attributed.scriptOverlapMs,20);
assert.equal(attributed.namedScriptOverlapMs,10);
assert.equal(attributed.identifiedWorkOverlapMs,31);
assert.equal(attributed.notCoveredByIdentifiedWorkMs,19);
assert.equal(attributed.notCoveredByMeasuredTaskScriptProducerOrCallbackMs,9);
for(let i=0;i<50;i++)root.setTimeout(()=>{},0);
assert.equal(stackCalls,12);
hitchEnabled=false;callbackTimeoutRestore();
assert.equal(root.setTimeout,nativeTimeout);
const count=callbackRecent.length;
const off=root.requestAnimationFrame(()=>{clock+=100;});rafs.get(off)(0);
assert.equal(callbackRecent.length,count);
resetCallbackEvidence();assert.equal(callbackRecent.length,0);
return true;
`);
assert.equal(fixture(assert),true);
console.log('PASS callback timing, throw/arguments/receiver, overlap union, scheduler exclusion, bounded stacks and off-state restoration');
