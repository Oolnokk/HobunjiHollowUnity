// pixel-work-yield.js lets long async pixel jobs give the browser a frame:
// maybeYield() must resolve without yielding while under its slice budget,
// and actually hand control back (a macrotask turn) once over it.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('docs/js/pixel-work-yield.js', 'utf8');
let clock = 0;
const sandbox = {
  performance: { now: () => clock },
  setTimeout,
  MessageChannel,
};
sandbox.window = sandbox;
vm.runInNewContext(source, sandbox);
const api = sandbox.PixelWorkYield;

(async () => {
  let otherTaskRan = false;
  setTimeout(() => { otherTaskRan = true; }, 0);

  clock = api.SLICE_MS - 1;
  await api.maybeYield();
  assert.equal(api.getDebug().yields, 0, 'no yield while under the slice budget');
  assert.equal(otherTaskRan, false, 'under budget the job keeps the main thread');

  clock = api.SLICE_MS + 50;
  await new Promise(resolve => setTimeout(resolve, 5)); // Lets the queued timer fire first, as a frame would.
  otherTaskRan = false;
  setTimeout(() => { otherTaskRan = true; }, 0);
  const pending = api.maybeYield();
  assert.equal(otherTaskRan, false);
  await pending;
  assert.equal(api.getDebug().yields, 1, 'over budget it yields once');

  await api.maybeYield();
  assert.equal(api.getDebug().yields, 1, 'the budget restarts after a yield');

  // Several jobs waiting on one yield: each resumes only with a fresh slice. A job that spends
  // its slice makes the others wait for another task instead of running in the same one.
  clock += api.SLICE_MS + 1;
  const resumedAt = [];
  const job = async (name) => { await api.maybeYield(); resumedAt.push([name, api.getDebug().yields]); clock += api.SLICE_MS + 1; };
  await Promise.all([job('a'), job('b'), job('c')]);
  assert.equal(resumedAt.length, 3);
  assert.equal(new Set(resumedAt.map(([, t]) => t)).size, 3, 'each job resumes after its own yield: ' + JSON.stringify(resumedAt));

  const step=api.measureMainStep('fixture readback',()=>{clock+=12;return 17;});
  assert.equal(step,17,'diagnostic wrapper preserves result');
  for(let i=0;i<40;i++)api.measureMainStep('tiny stamp',()=>{});
  assert.equal(api.hitchContext().recentMainSteps.find(s=>s.label==='fixture readback').ms,12,'small checkpoints do not evict significant work');
  assert.equal(api.hitchContext().maxMainStepMs,12);
  const order = [];
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const active = api.runCanvasJob(async () => { order.push('active'); entered(); await new Promise(resolve => { release=resolve; }); });
  await started;
  const enqueue = (name, priority) => api.runCanvasJob(async () => { order.push(name); if(name==='bad')throw Error('fixture'); }, priority);
  const pendingJobs = [enqueue('ordinary',0),enqueue('pet',2),enqueue('shoulder',3),enqueue('bad',3),enqueue('companion',3),enqueue('pet2',2)];
  release();
  const outcomes = await Promise.allSettled([active,...pendingJobs]);
  assert.deepEqual(order,['active','shoulder','bad','companion','pet','ordinary','pet2'],'pending pet raster jobs overtake ordinary jobs but preserve fairness and never interrupt active work');
  assert.equal(outcomes[4].status,'rejected');
  assert.equal(api.getDebug().active,0);
  assert.equal(api.getDebug().queued,0);
  // A wildlife composition already waiting on the raster queue becomes an urgent dependency.
  let dynamicPriority=0, unblock, enter;
  const enteredDynamic=new Promise(resolve=>{enter=resolve;});
  const dynamicOrder=[];
  const holding=api.runCanvasJob(async()=>{enter();await new Promise(resolve=>{unblock=resolve;});});
  await enteredDynamic;
  const ordinaryJob=api.runCanvasJob(()=>dynamicOrder.push('ordinary'));
  const promotedJob=api.runCanvasJob(()=>dynamicOrder.push('promoted'),()=>dynamicPriority);
  dynamicPriority=3;
  unblock();
  await Promise.all([holding,ordinaryJob,promotedJob]);
  assert.deepEqual(dynamicOrder,['promoted','ordinary'],'queued raster dependency sees late priority promotion');

  // A queued pet inherits the active shared canvas owner, not unrelated jobs.
  let unblockCanvas,activeCanvasRank,canvasNotifications=0,canvasEntered;
  const canvasStarted=new Promise(resolve=>{canvasEntered=resolve;});
  const canvasOwner=api.runCanvasJob(async rank=>{activeCanvasRank=rank;rank.onPromote(()=>canvasNotifications++);await new Promise(resolve=>{unblockCanvas=resolve;canvasEntered();});});
  await canvasStarted;
  const waitingCanvas=api.runCanvasJob(rank=>assert.equal(rank(),2),2);
  assert.equal(activeCanvasRank(),2);
  assert.equal(canvasNotifications,1);
  assert.equal(api.hitchContext().canvasSlotPriority,2);
  unblockCanvas();
  await Promise.all([canvasOwner,waitingCanvas]);
  assert.equal(api.hitchContext().canvasSlotPriority,null);
  assert(api.hitchContext().canvasDependencyPromotions>0);

  // Simulate an already-occupied pixel worker, ordinary queued art and a late-promoted pet.
  const dispatches=[], workerJobs=[];
  class HeldWorker {
    postMessage(message){dispatches.push(message.kind);workerJobs.push(()=>this.onmessage({data:{id:message.id,buffer:message.buffer,ms:1}}));}
    terminate(){}
  }
  const workerSandbox={performance:{now:()=>0},document:{currentScript:{src:'https://example.test/js/pixel-work-yield.js'}},URL,Worker:HeldWorker,setTimeout,clearTimeout,ArrayBuffer,Uint8ClampedArray};
  workerSandbox.window=workerSandbox;
  vm.runInNewContext(source,workerSandbox);
  const workerApi=workerSandbox.PixelWorkYield;
  const submit=(kind,priority=0)=>workerApi.processPixels(kind,new Uint8ClampedArray(4),{},()=>{throw Error('unexpected fallback');},{priority});
  const firstWorker=submit('active');
  await new Promise(resolve=>setTimeout(resolve,0));
  const ordinaryWorker=submit('ordinary');
  let latePriority=0;
  const petWorker=submit('pet',()=>latePriority);
  latePriority=3;
  const extraWorker=submit('extra');
  for(let j=0;j<4;j++){
    assert.equal(workerJobs.length,1,'only one worker dispatch is active');
    workerJobs.shift()();
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  await Promise.all([firstWorker,ordinaryWorker,petWorker,extraWorker]);
  assert.deepEqual(dispatches,['active','pet','ordinary','extra'],'late pet promotion overtakes older ordinary pixel jobs');
  assert.equal(workerApi.getDebug().workerPriorityGrants,1);
  assert.equal(workerApi.getDebug().waitingWorkerJobs,0);

  // Continuous urgent work must still serve the oldest ordinary request.
  dispatches.length=0;
  const busy=submit('busy');
  await new Promise(resolve=>setTimeout(resolve,0));
  const fairnessJobs=[busy,...Array.from({length:6},(_,i)=>submit('urgent'+i,3)),submit('old-animation',2),submit('ordinary2')];
  for(let j=0;j<fairnessJobs.length;j++){
    assert.equal(workerJobs.length,1);
    workerJobs.shift()();
    await new Promise(resolve=>setTimeout(resolve,0));
  }
  await Promise.all(fairnessJobs);
  assert.deepEqual(dispatches,['busy','urgent0','urgent1','urgent2','urgent3','old-animation','urgent4','urgent5','ordinary2']);
  // Worker failure must release every queued consumer and fall back on its intact input.
  let failingWorker;
  class FailingWorker {
    constructor(){failingWorker=this;}
    postMessage(message){this.message=message;}
    terminate(){}
  }
  const failureSandbox={...workerSandbox,Worker:FailingWorker};
  failureSandbox.window=failureSandbox;
  vm.runInNewContext(source,failureSandbox);
  const failureApi=failureSandbox.PixelWorkYield;
  const fallbackOrder=[];
  const failedSubmit=(kind,priority)=>{
    const data=new Uint8ClampedArray([1,2,3,4]);
    return failureApi.processPixels(kind,data,{},()=>{assert.deepEqual(Array.from(data),[1,2,3,4]);fallbackOrder.push(kind);},{priority});
  };
  const failureJobs=[failedSubmit('active',0),failedSubmit('normal',0),failedSubmit('pet',3)];
  await new Promise(resolve=>setTimeout(resolve,0));
  failingWorker.onmessage({data:{id:failingWorker.message.id,error:'fixture failure'}});
  await Promise.all(failureJobs);
  assert.deepEqual(fallbackOrder.slice().sort(),['active','normal','pet']);
  assert.equal(failureApi.getDebug().waitingWorkerJobs,0);
  assert.equal(failureApi.getDebug().workerSlotKind,null);
  assert.equal(failureApi.getDebug().workerFailures,1);
  assert.equal(failureApi.getDebug().fallbackJobs,3);

  // Fake native task scheduler: initial-pet slices receive user-visible priority, not a larger budget.
  let priorityClock=0;
  const posted=[], resumed=[];
  const prioritySandbox={performance:{now:()=>priorityClock},setTimeout,MessageChannel,
    scheduler:{postTask(fn,opts){return new Promise(resolve=>posted.push({priority:opts.priority,run:()=>{fn();resolve();}}));}}};
  prioritySandbox.window=prioritySandbox;
  vm.runInNewContext(source,prioritySandbox);
  const priorityApi=prioritySandbox.PixelWorkYield;
  priorityClock=100;
  const request=(name,priority)=>priorityApi.maybeYield(priority).then(()=>resumed.push(name));
  const requests=[request('first',3),request('ordinary',0),...Array.from({length:5},(_,i)=>request('pet'+i,3))];
  const priorities=[];
  for(let i=0;i<requests.length;i++){
    assert(posted.length,'one task posted for each waiter');
    const task=posted.shift();priorities.push(task.priority);task.run();
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
  }
  await Promise.all(requests);
  assert.deepEqual(resumed,['first','pet0','pet1','pet2','ordinary','pet3','pet4']);
  assert.deepEqual(priorities,Array(7).fill('user-visible'),'fixed-priority hosts cannot post an unpromotable background task');
  assert.equal(priorityApi.hitchContext().fixedPriorityFallbacks,1);
  // A background native task must be promoted if the browser has not run it
  // after the bounded wait. Its one-task-per-slice contract is unchanged.
  let delayedClock=0, delayedTask, promotionTimer, promoted=0, cancelled=0;
  const waits=[]; // Watchdog delay of each posted background slice.
  class FakeTaskController {
    constructor(options){this.signal={priority:options.priority};}
    setPriority(priority){this.signal.priority=priority;promoted++;}
  }
  const delayedSandbox={performance:{now:()=>delayedClock},TaskController:FakeTaskController,
    setTimeout(fn,ms){waits.push(ms);promotionTimer=fn;return 1;},
    clearTimeout(){cancelled++;},
    scheduler:{postTask(fn,opts){return new Promise(resolve=>{delayedTask={signal:opts.signal,run:()=>{fn();resolve();}};});}}};
  delayedSandbox.window=delayedSandbox;
  vm.runInNewContext(source,delayedSandbox);
  const delayedApi=delayedSandbox.PixelWorkYield;
  delayedClock=100;
  const delayed=delayedApi.maybeYield();
  await Promise.resolve();
  assert.equal(delayedTask.signal.priority,'background');
  promotionTimer();
  assert.equal(promoted,1);
  assert.equal(delayedTask.signal.priority,'user-visible');
  assert.equal(delayedApi.getDebug().yields,0,'promotion does not execute an extra slice');
  delayedTask.run();
  await delayed;
  assert.equal(delayedApi.getDebug().yields,1);
  assert.equal(delayedApi.getDebug().backgroundEscalations,1);
  assert.equal(cancelled,1);
  // A background slice already posted before a nearby pet arrives must be
  // promoted immediately, without waiting for its ordinary 100ms timeout.
  let rank=0, promoteListener=null, unsubscribed=0;
  const dependency=()=>rank;
  dependency.onPromote=listener=>{promoteListener=listener;return()=>{promoteListener=null;unsubscribed++;};};
  delayedClock+=100;
  const promotedSlice=delayedApi.maybeYield(dependency);
  await Promise.resolve();
  assert.equal(delayedTask.signal.priority,'background');
  rank=3;promoteListener();
  assert.equal(delayedTask.signal.priority,'user-visible','already posted slice inherits new dependency priority');
  promotionTimer();
  assert.equal(promoted,2,'watchdog cannot promote the same task twice');
  delayedTask.run();
  await promotedSlice;
  assert.equal(unsubscribed,1,'completed task removes its promotion subscription');
  assert.equal(promoteListener,null);
  assert.equal(delayedApi.hitchContext().dependencyEscalations,1);
  assert.equal(delayedApi.hitchContext().backgroundEscalations,1);
  assert.equal(delayedApi.getDebug().yields,2);
  assert.equal(cancelled,2);
  // A page with no idle time grants slices from its own frames, at most one per 50 ms, until idle time returns.
  assert.deepEqual(waits,[100,100]);
  const frames=[];
  delayedSandbox.requestAnimationFrame=fn=>{frames.push(fn);};
  const flush=async()=>{for(let i=0;i<8;i++)await Promise.resolve();};
  let grants=0;
  delayedClock+=100;
  const starvedSlice=delayedApi.maybeYield().then(()=>grants++); // The previous slice was overdue.
  await flush();
  assert.equal(delayedApi.hitchContext().backgroundStarved,true);
  delayedClock+=10;frames.shift()();await flush();
  assert.equal(grants,0,'fast frames are not charged a slice each');
  delayedClock+=80;frames.shift()();await flush();
  assert.equal(grants,1,'one slow frame is enough for a slice');
  await starvedSlice;
  assert.equal(delayedApi.hitchContext().frameGrants,1);
  delayedClock+=100;
  const idleSlice=delayedApi.maybeYield();
  await flush();
  delayedTask.run();
  await idleSlice;
  assert.equal(delayedApi.hitchContext().backgroundStarved,false,'finding idle time ends frame grants');
  const staleFrames=frames.splice(0);
  staleFrames.forEach(fn=>{delayedClock+=100;fn();});
  assert.equal(frames.length,0,'a settled slice stops asking for frames');
  assert.equal(delayedApi.hitchContext().frameGrants,1);
  // SW-01D: reproduce the 46-waiter backlog using an independent native-task fixture.
  let backlogClock=0;
  const backlogTasks=[],order46=[];
  const backlogSandbox={performance:{now:()=>backlogClock},TaskController:FakeTaskController,
    setTimeout:()=>1,clearTimeout(){},
    scheduler:{postTask(fn,opts){return new Promise(resolve=>backlogTasks.push({opts,run:()=>{fn();resolve();}}));}}};
  backlogSandbox.window=backlogSandbox;
  vm.runInNewContext(source,backlogSandbox);
  const backlogApi=backlogSandbox.PixelWorkYield;
  backlogClock=100;
  const background=Array.from({length:46},(_,i)=>backlogApi.maybeYield(0).then(()=>order46.push('ordinary'+i)));
  await Promise.resolve();
  assert.equal(backlogTasks[0].opts.signal.priority,'background');
  const animation=backlogApi.maybeYield(2).then(()=>order46.push('animation'));
  assert.equal(backlogTasks[0].opts.signal.priority,'user-visible','late owned animation promotes a posted background turn');
  const initial=backlogApi.maybeYield(3).then(()=>order46.push('initial'));
  for(let i=0;i<48;i++){
    for(let j=0;j<50&&!backlogTasks.length;j++)await Promise.resolve();
    assert.equal(backlogTasks.length,1,'one fresh browser turn per grant');
    backlogTasks.shift().run();
  }
  await Promise.all([...background,animation,initial]);
  assert.deepEqual(order46.slice(0,2),['initial','animation']);
  assert.equal(order46.length,48);
  assert.equal(backlogApi.hitchContext().yieldRanks[2].grants,1);
  assert.equal(backlogApi.hitchContext().waitingYields,0);

  // A worker's ordinary active transfer is a dependency of a queued animation.
  const heldOrdinary=submit('ordinary-owner');
  await new Promise(resolve=>setTimeout(resolve,0));
  const queuedAnimation=submit('animation',2);
  assert.equal(workerApi.hitchContext().workerSlotPriority,2);
  assert(workerApi.hitchContext().workerDependencyPromotions>0);
  workerJobs.shift()();await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(workerApi.hitchContext().workerSlotKind,'animation');
  workerJobs.shift()();await Promise.all([heldOrdinary,queuedAnimation]);
  assert.equal(workerApi.hitchContext().workerSlotPriority,null);
  assert.ok(workerApi.hitchContext().workerTiming.computeMs>=4,'hitch export separates worker-reported compute from elapsed queue/transfer stages');
  // Execute the production copy loop against a clock where every atomic copy
  // takes 1 ms and each checkpoint incurs 100 ms of contention. A 9 MiB
  // transfer should spend two time-bounded bursts, not nine scheduler turns.
  const copyStart=source.indexOf('  const COPY_CHUNK_BYTES');
  const copyEnd=source.indexOf('  let workerSlotBusy',copyStart);
  assert(copyStart>=0&&copyEnd>copyStart);
  const measuredSpans=[]; // Verify diagnostic timestamps exclude checkpoint waits.
  const copyFixture={window:{GameplayHitchRecorder:{noteMeasuredSpan:(label,start,end)=>measuredSpans.push({label,ms:end-start})}}};
  vm.runInNewContext([
    'let clock=0,sliceStart=0,checkpointCount=0;',
    'const now=()=>clock, sliceBudget=()=>6;',
    'async function maybeYield(){checkpointCount++;clock+=100;sliceStart=clock;}',
    source.slice(copyStart,copyEnd),
    'this.copy=copyInSlices;this.timing=copyTiming;this.advance=()=>{clock++;};'
  ].join('\n'),copyFixture);
  const mib=1<<20; // Exercise byte-sized chunks and a nonzero destination offset.
  const input=new Uint8Array(9*mib);
  for(let i=0;i<input.length;i+=mib)input[i]=i/mib+1;
  const output=new Uint8Array(input.length+2);
  output[0]=222;output[output.length-1]=111;
  const destination={set(data,offset){assert(data.byteLength<=mib);output.set(data,offset);copyFixture.advance();}};
  await copyFixture.copy(destination,input,1,3);
  assert.deepEqual(output.subarray(1,-1),input,'burst copying preserves all bytes and offsets');
  assert.equal(output[0],222);assert.equal(output[output.length-1],111);
  assert.equal(copyFixture.timing.bytes,9*mib);
  assert.equal(copyFixture.timing.chunks,9);
  assert.equal(copyFixture.timing.checks,2,'contention incurs one checkpoint per budget, not per chunk');
  assert.equal(copyFixture.timing.cpuMs,9);
  assert.equal(copyFixture.timing.checkpointWaitMs,200);
  assert.deepEqual(measuredSpans,[{label:'pixel: transfer copy burst',ms:6},{label:'pixel: transfer copy burst',ms:3}]);
  const wide=new Uint32Array(mib/4+1); // Wider elements must still obey the atomic byte cap.
  wide[wide.length-1]=0x12345678;
  const wideOutput=new Uint32Array(wide.length);
  await copyFixture.copy({set(data,offset){assert(data.byteLength<=mib);wideOutput.set(data,offset);copyFixture.advance();}},wide);
  assert.deepEqual(wideOutput,wide);
  assert.equal(copyFixture.timing.chunks,11);
  const checks=copyFixture.timing.checks;
  await copyFixture.copy(destination,new Uint8Array(0));
  assert.equal(copyFixture.timing.checks,checks,'empty copies do not schedule unnecessary work');
  console.log('ok - PixelWorkYield yields only once a slice of continuous work is used up, one job per slice');
})().catch(error => { console.error(error); process.exit(1); });
