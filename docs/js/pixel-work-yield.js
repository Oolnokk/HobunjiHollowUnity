// Shared cooperative budget and serialized asset pixel jobs. CPU math for
// fish/item sprites and creature coat shade-fills (kind 'shade-fill', from
// creature-genetics-render.js) run in one worker, with identical local
// fallback. Weaving uses the same worker for motif morphology and composition.
(function () {
  'use strict';

  const SLICE_MS = 6; // Budget for cooperating pixel loops, not a hard browser task deadline.
  // A serial dependency can become urgent while it is already queued. Resolve
  // the source at dispatch, not only at enqueue; numbers remain supported.
  function priorityValue(source) {
    const value=typeof source==='function'?source():source;
    return value===3?3:value===2?2:0;
  }
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const workerUrl = typeof document !== 'undefined' && document.currentScript?.src
    ? new URL('sprite-pixel-worker.js?v=20261227engraving4',document.currentScript.src).href : null;
  let sliceStart=now(), yielding=null, yields=0; // One shared yield, even with simultaneous asset continuations.
  let worker=null, workerDisabled=false, nextId=0;
  const canvasQueue=[]; // Unstarted raster jobs; a running job is never interrupted.
  let canvasDrainScheduled=false, canvasPriorityStreak=0;
  let canvasOwner=null,canvasDependencyPromotions=0; // Only the running raster dependency may inherit a queued pet's priority.
  let pending=null; // At most one transferred pixel job is outstanding.
  let workerDiagnosticFailures=0; // Advisory debug hooks must never strand the sole worker slot.
  const canvasReadback={started:0,workerJobs:0,fallbackJobs:0,bytes:0,bitmapElapsedMs:0,workerElapsedMs:0,lastFailure:null}; // Large weaving snapshot readback diagnostics.
  let canvasReadbackDisabled=typeof URLSearchParams==='function'&&new URLSearchParams(globalThis.location?.search||'').get('weavingReadback')==='local'; // Explicit page-local A/B; optional transport can also disable itself on failure.
  const weaving={motif:{started:0,workerJobs:0,fallbackJobs:0},compose:{started:0,workerJobs:0,fallbackJobs:0}}; // Bounded per-stage counts for mobile hitch exports.
  const workerTiming={slotWaitMs:0,maxSlotWaitMs:0,prepareElapsedMs:0,roundTripElapsedMs:0,replyCopyElapsedMs:0,canvasQueueWaitMs:0,maxCanvasQueueWaitMs:0}; // Wall-clock wait/transfer counters; workerMs is measured inside the worker.
  let workerSlotKind=null; // Includes transfer preparation and reply copying, not just worker execution.
  const stats={queued:0,active:0,completed:0,maxQueued:0,workerJobs:0,fallbackJobs:0,workerFailures:0,workerMs:0,fallbackMs:0,maxCanvasJobMs:0,lastKind:null,lastFailure:null,workerFish:null};

  // Background slices yield to rendering, but a continuously busy renderer
  // must not strand a raster slot (or every job behind that slot).
  const BACKGROUND_WAIT_MS = 100; // Escalate an overdue slice, never its CPU budget.
  // A page whose last slice was overdue has no idle time, and there even the watchdog's timer queues behind whole
  // frames: at 80 ms frames a 6 ms slice came every third frame and a two-motif sprite took 6 s. Such a page grants
  // slices from its own frames instead, at most one per STARVED_GAP_MS, until a background slice finds idle time again.
  const STARVED_GAP_MS = 50;
  let starved=false, frameGrants=0;
  let backgroundEscalations=0, dependencyEscalations=0, fixedPriorityFallbacks=0; // Separate timeout and active-pet promotion of already-posted slices.
  function yieldToMain(source=0) {
    if (typeof scheduler !== 'undefined' && typeof scheduler.postTask === 'function'&&sliceBudget()===SLICE_MS) {
      if(priorityValue(source)>0)return scheduler.postTask(()=>{}, {priority:'user-visible'});
      if(typeof TaskController==='function'){
        const controller=new TaskController({priority:'background'});
        let promoted=false; // An in-flight dependency can be promoted before the 100 ms watchdog.
        const escalate=(dependency=false)=>{
          if(promoted)return;
          promoted=true;
          if(dependency)dependencyEscalations++;else backgroundEscalations++;
          controller.setPriority('user-visible');
        };
        let overdue=false,settled=false;
        const timer=setTimeout(()=>{overdue=true;escalate();},BACKGROUND_WAIT_MS);
        const unsubscribe=source?.onPromote?.(()=>{if(priorityValue(source)>0)escalate(true);});
        if(priorityValue(source)>0)escalate(true);
        const task=Promise.resolve().then(()=>scheduler.postTask(()=>{}, {signal:controller.signal}));
        const turn=starved&&typeof requestAnimationFrame==='function'?Promise.race([task,new Promise(resolve=>{
          const from=now();
          requestAnimationFrame(function frame(){
            if(settled)return;
            if(now()-from<STARVED_GAP_MS){requestAnimationFrame(frame);return;}
            overdue=true;frameGrants++;escalate();resolve(); // Promoted so the now-empty posted task drains instead of piling up.
          });
        })]):task; // Hidden pages get no frames; the watchdog still promotes the task there.
        return turn.finally(()=>{
          settled=true;clearTimeout(timer);unsubscribe?.();starved=overdue;
        });
      }
      // A host without dynamic task priorities must still make forward progress.
      if(typeof scheduler.yield==='function')return scheduler.yield();
      fixedPriorityFallbacks++; // Without dynamic promotion or yield, a fixed background task could block all queued consumers.
      return scheduler.postTask(()=>{}, {priority:'user-visible'});
    }
    if(typeof scheduler!=='undefined'&&typeof scheduler.yield==='function')return scheduler.yield(); // Older scheduler implementations and covered loading screens.
    if (typeof MessageChannel === 'function') {
      return new Promise(resolve => {
        const channel = new MessageChannel();
        channel.port1.onmessage = () => { channel.port1.close();channel.port2.close();resolve(); };
        channel.port2.postMessage(null);
      });
    }
    return new Promise(resolve => setTimeout(resolve,0));
  }
  // Waiting jobs are released one per yield, each with a fresh slice. Releasing them all after one
  // yield ran a slice for every waiting job in the same task: 30-50 ms frames with three or four jobs.
  const waiters=[];
  let urgentYieldStreak=0; // Four preferred slices at most before an older lower-ranked waiter gets a turn.
  const yieldRanks={0:{grants:0,maxWaitMs:0},2:{grants:0,maxWaitMs:0},3:{grants:0,maxWaitMs:0}}; // Export queue latency by real dispatch rank.
  let turnPromotion=null; // One pending browser turn, never one task per enqueue.
  function pickRanked(queue,streak){
    let best=0,rank=priorityValue(queue[0].priority);
    for(let i=1;i<queue.length;i++){const p=priorityValue(queue[i].priority);if(p>rank){best=i;rank=p;}}
    if(streak>=4&&rank>0){const lower=queue.findIndex(job=>priorityValue(job.priority)<rank);if(lower>=0)return lower;}
    return best;
  }
  const turnPriority=()=>waiters.length?priorityValue(waiters[pickRanked(waiters,urgentYieldStreak)].priority):0; // Late arrivals can raise the already-posted turn.
  turnPriority.onPromote=listener=>{turnPromotion=listener;return()=>{if(turnPromotion===listener)turnPromotion=null;};};
  const mainSteps=[]; // Last 16 significant named atomic stages; do not evict a slow readback with dozens of tiny stamps.
  let checkpointOverruns=0,maxCheckpointElapsedMs=0,mainStepCount=0,maxMainStepMs=0;
  function recordSlice(){const ms=Math.max(0,now()-sliceStart);maxCheckpointElapsedMs=Math.max(maxCheckpointElapsedMs,ms);if(ms>sliceBudget())checkpointOverruns++;}
  function measureMainStep(label,fn){const start=now();try{return fn();}finally{const end=now(),ms=end-start;mainStepCount++;maxMainStepMs=Math.max(maxMainStepMs,ms);if(ms>=2){mainSteps.push({label,startMs:start,endMs:end,ms});if(mainSteps.length>16)mainSteps.shift();try{window.GameplayHitchRecorder?.noteMeasuredSpan?.('pixel: '+label,start,end);}catch(_){}}}}
  async function releaseWaiters() {
    if(yielding)return;
    yielding=true;
    try{
      while(waiters.length){
        // Choose again after the browser grants the turn: a pet that arrived
        // during a background wait need not sit behind that obsolete choice.
        try{await yieldToMain(turnPriority);}catch(_){await new Promise(resolve=>setTimeout(resolve,0));}
        yields++;sliceStart=now();
        const pick=pickRanked(waiters,urgentYieldStreak),waiter=waiters.splice(pick,1)[0];
        const rank=priorityValue(waiter.priority),fairnessTurn=urgentYieldStreak>=4;
        urgentYieldStreak=rank>0&&!fairnessTurn?urgentYieldStreak+1:0;
        const record=yieldRanks[rank];record.grants++;record.maxWaitMs=Math.max(record.maxWaitMs,now()-waiter.queuedAt);
        waiter.unsubscribe?.();
        waiter.resolve();
      }
    }finally{yielding=null;}
  }
  // Behind an opaque loading screen nobody sees a long frame, so cooperating loops take bigger slices and the
  // area's art finishes sooner (the world-map loader waits for it). Checked at most once per slice.
  const COVERED_SLICE_MS = 32;
  function sliceBudget(){try{return window.LoadingScreenRuntime?.coversWorld?.()===true?COVERED_SLICE_MS:SLICE_MS;}catch(_){return SLICE_MS;}}
  function maybeYield(priority=0) {
    if(!yielding&&!waiters.length&&now()-sliceStart<SLICE_MS)return Promise.resolve();
    if(!yielding&&!waiters.length&&now()-sliceStart<sliceBudget())return Promise.resolve();
    if(!yielding)recordSlice();
    return new Promise(resolve=>{
      const waiter={resolve,priority,queuedAt:now(),unsubscribe:null};
      waiters.push(waiter);
      waiter.unsubscribe=priority?.onPromote?.(()=>turnPromotion?.());
      turnPromotion?.();
      releaseWaiters();
    });
  }

  // Acquire the slot BEFORE allocating/readback of a canvas. A dozen load
  // events can no longer allocate a dozen full-size ImageData buffers at once.
  // Do not recursively await a canvas job from inside another canvas job.
  function scheduleCanvasDrain() {
    if(canvasDrainScheduled || stats.active) return;
    canvasDrainScheduled=true;
    Promise.resolve().then(drainCanvasQueue); // Collect a synchronous request wave before dispatch.
  }
  function notifyCanvasPriority(){
    if(!canvasOwner)return;
    let rank=priorityValue(canvasOwner.job.priority);
    for(const job of canvasQueue){rank=Math.max(rank,priorityValue(job.priority));if(rank===3)break;}
    if(rank<=canvasOwner.rank)return;
    canvasOwner.rank=rank;canvasDependencyPromotions++;
    for(const listener of canvasOwner.listeners){try{listener();}catch(_){}}
  }
  async function drainCanvasQueue() {
    canvasDrainScheduled=false;
    if(stats.active) return;
    while(canvasQueue.length) {
      let pick=0;
      for(let i=1;i<canvasQueue.length;i++) if(priorityValue(canvasQueue[i].priority)>priorityValue(canvasQueue[pick].priority)) pick=i;
      const fairnessTurn=canvasPriorityStreak>=4; // Oldest lower-ranked job gets a turn across priority classes.
      if(fairnessTurn){
        const lower=canvasQueue.findIndex(job=>priorityValue(job.priority)<priorityValue(canvasQueue[pick].priority));
        if(lower>=0)pick=lower;
      }
      const job=canvasQueue.splice(pick,1)[0]; // Preserve FIFO among equal classes.
      if(!fairnessTurn&&priorityValue(job.priority)>0)canvasPriorityStreak++;else canvasPriorityStreak=0;
      stats.queued--;stats.active++;
      const started=now();
      const waited=Math.max(0,started-job.queuedAt);workerTiming.canvasQueueWaitMs+=waited;workerTiming.maxCanvasQueueWaitMs=Math.max(workerTiming.maxCanvasQueueWaitMs,waited);
      const owner={job,rank:priorityValue(job.priority),listeners:new Set()};
      canvasOwner=owner;
      const grantedPriority=()=>Math.max(owner.rank,priorityValue(job.priority));
      grantedPriority.onPromote=listener=>{owner.listeners.add(listener);return()=>owner.listeners.delete(listener);};
      notifyCanvasPriority();
      try{await maybeYield(grantedPriority);job.resolve(await job.fn(grantedPriority));}
      catch(error){job.reject(error);}
      finally{
        job.unsubscribe?.();owner.listeners.clear();canvasOwner=null;
        stats.active--;stats.completed++;stats.maxCanvasJobMs=Math.max(stats.maxCanvasJobMs,now()-started);
        try{job.finish?.();}catch(_){} // A status widget cannot strand remaining jobs.
      }
    }
  }
  function runCanvasJob(fn, priority=0) {
    stats.queued++;stats.maxQueued=Math.max(stats.maxQueued,stats.queued);
    const finish=globalThis.HobunjiLiveLoadingStatus?.begin?.('sprite art'); // Corner status counts queued and running jobs.
    return new Promise((resolve,reject)=>{
      const job={fn,priority,finish,resolve,reject,queuedAt:now(),unsubscribe:null};
      canvasQueue.push(job);
      job.unsubscribe=priority?.onPromote?.(notifyCanvasPriority);
      notifyCanvasPriority();
      scheduleCanvasDrain();
    });
  }
  function rejectReadback(error){
    const p=pending; // A failed optional bitmap transfer does not imply an unusable compute worker.
    if(!p?.readback)return;
    pending=null;clearTimeout(p.timer);p.reject(error instanceof Error?error:new Error(String(error)));
  }
  function failWorker(error) {
    workerDisabled=true;stats.workerFailures++;stats.lastFailure=String(error?.message||error).slice(0,160);
    const p=pending;pending=null;
    if(p){clearTimeout(p.timer);p.reject(error instanceof Error?error:new Error(stats.lastFailure));}
    if(worker){const failed=worker;worker=null;try{failed.terminate();}catch(_){}} // Clear ownership even if native cleanup fails.
  }
  function ensureWorker() {
    if(workerDisabled||!workerUrl||typeof window.Worker!=='function')return null;
    if(worker)return worker;
    try{
      const instance=new window.Worker(workerUrl);
      worker=instance;
      instance.onmessage=event=>{
        if(worker!==instance)return; // Ignore events from a terminated worker.
        const m=event.data,p=pending;
        if(!p||m?.id!==p.id)return;
        if(m.error){
          if(p.readback){rejectReadback(new Error(m.error));return;}
          failWorker(new Error(m.error));return;
        }
        if(!(m.buffer instanceof ArrayBuffer)||m.buffer.byteLength!==p.bytes){
          const error=new Error('Invalid pixel worker reply');
          if(p.readback)rejectReadback(error);else failWorker(error);
          return;
        }
        pending=null;clearTimeout(p.timer);
        stats.workerMs+=Number(m.ms)||0;
        if(m.fish)stats.workerFish=m.fish;
        try{if(m.shadeFill)window.ColorFill?.recordShadeFill?.(m.shadeFill);}catch(_){workerDiagnosticFailures++;} // Advisory Pixel Probe diagnostics cannot prevent promise settlement.
        p.resolve(m.buffer);
      };
      instance.onerror=event=>{event.preventDefault?.();if(worker===instance)failWorker(new Error(event.message||'Pixel worker failed'));};
      instance.onmessageerror=()=>{if(worker===instance)failWorker(new Error('Pixel worker message could not be decoded'));};
      return worker;
    }catch(error){failWorker(error);return null;}
  }
  // Copies are sliced so a multi-megabyte sprite never costs one 20-60 ms main-thread task; the result is
  // not read until the whole job finishes, so slicing cannot change any output.
  const COPY_CHUNK_BYTES=1<<20; // Bound each atomic copy, including wider typed arrays.
  const copyTiming={bytes:0,chunks:0,checks:0,cpuMs:0,checkpointWaitMs:0}; // Existing hitch export separates actual copy work from scheduler delay.
  async function copyCheckpoint(priority){
    const start=now();
    copyTiming.checks++;
    await maybeYield(priority);
    copyTiming.checkpointWaitMs+=Math.max(0,now()-start);
  }
  async function copyInSlices(dest,src,destOffset=0,priority=0){
    if(!src.length)return;
    const chunkElements=Math.max(1,Math.floor(COPY_CHUNK_BYTES/src.BYTES_PER_ELEMENT)); // One MiB, not one million arbitrary elements.
    await copyCheckpoint(priority); // Enter through the same fairness queue as all other pixel work.
    let burstStart=now(); // A synchronous copy burst cannot borrow time from another continuation.
    let budget=sliceBudget();
    for(let i=0;i<src.length;i+=chunkElements){
      const end=Math.min(src.length,i+chunkElements);
      const start=now();
      dest.set(src.subarray(i,end),destOffset+i);
      const finished=now();
      copyTiming.bytes+=(end-i)*src.BYTES_PER_ELEMENT;
      copyTiming.chunks++;
      copyTiming.cpuMs+=Math.max(0,finished-start);
      // Do not requeue after every tiny chunk just because another task is
      // waiting. Give this continuation one bounded burst, then arbitrate.
      if(finished-burstStart>=budget||finished-sliceStart>=budget||end===src.length){
        if(finished-burstStart>=2){try{globalThis.window?.GameplayHitchRecorder?.noteMeasuredSpan?.('pixel: transfer copy burst',burstStart,finished);}catch(_){}}
        if(finished-burstStart<budget&&finished-sliceStart<budget)break; // Final partial burst needs no extra checkpoint.
        await copyCheckpoint(priority);
        burstStart=now();
        budget=sliceBudget();
      }
    }
  }
  let workerSlotBusy=false; // Reserved during transfer preparation, compute and reply copy.
  const workerWaiters=[]; // Explicit FIFO/priority arbitration prevents background weaving from winning every shared-worker handoff.
  let workerPriorityStreak=0, maxWaitingWorkerJobs=0, workerPriorityGrants=0;
  let workerOwner=null,workerDependencyPromotions=0,workerSlotPhase=null; // Scoped inheritance: only the slot holder receives a waiting consumer's rank.
  const isUrgentWorker=source=>priorityValue(source)>0; // Owned animation and initial appearance both outrank background work.
  function notifyWorkerPriority(){
    if(!workerOwner)return;
    let rank=priorityValue(workerOwner.source);
    for(const job of workerWaiters){rank=Math.max(rank,priorityValue(job.priority));if(rank===3)break;}
    if(rank<=workerOwner.rank)return;
    workerOwner.rank=rank;workerDependencyPromotions++;
    for(const listener of workerOwner.listeners){try{listener();}catch(_){}}
  }
  function reserveWorkerSlot(kind,source) {
    workerSlotBusy=true;workerSlotKind=kind;workerSlotPhase='reserved';
    const owner={source,rank:priorityValue(source),listeners:new Set()};
    workerOwner=owner;
    const priority=()=>Math.max(owner.rank,priorityValue(source));
    priority.onPromote=listener=>{owner.listeners.add(listener);return()=>owner.listeners.delete(listener);};
    const unsubscribe=source?.onPromote?.(notifyWorkerPriority);
    notifyWorkerPriority();
    const release=()=>{
      unsubscribe?.();owner.listeners.clear();workerOwner=null;
      workerSlotBusy=false;workerSlotKind=null;workerSlotPhase=null;
      if(!workerWaiters.length)return;
      const fairnessTurn=workerPriorityStreak>=4; // Oldest nonurgent request gets a turn after four urgent jobs.
      const preferred=pickRanked(workerWaiters,workerPriorityStreak);
      const next=workerWaiters.splice(preferred,1)[0];
      next.unsubscribe?.();
      next.resolve(grantWorkerSlot(next.kind,next.priority,fairnessTurn)); // Reserve before waking the next consumer.
    };
    release.priority=priority;
    return release;
  }
  function grantWorkerSlot(kind,priority,fairnessTurn=false){
    if(isUrgentWorker(priority)){workerPriorityGrants++;workerPriorityStreak=fairnessTurn?0:workerPriorityStreak+1;}else workerPriorityStreak=0;
    return reserveWorkerSlot(kind,priority);
  }
  function acquireWorkerSlot(kind,priority){
    if(!workerSlotBusy)return Promise.resolve(grantWorkerSlot(kind,priority));
    return new Promise(resolve=>{const job={kind,priority,resolve,unsubscribe:null};workerWaiters.push(job);job.unsubscribe=priority?.onPromote?.(notifyWorkerPriority);notifyWorkerPriority();maxWaitingWorkerJobs=Math.max(maxWaitingWorkerJobs,workerWaiters.length);});
  }
  async function processPixels(kind,data,args,fallback,options={}) {
    const priority=options.priority??0; // Dynamic priority follows the active animal dependency through transfer and compute waits.
    stats.lastKind=kind;
    const weave=kind==='weaving-motif'?weaving.motif:kind==='weaving-compose'?weaving.compose:null;
    if(weave)weave.started++;
    const initialWorker=ensureWorker();
    if(initialWorker&&(options.waitForWorker!==false||!workerSlotBusy)){
      const queuedAt=now();
      const releaseSlot=await acquireWorkerSlot(kind,priority);
      const waited=Math.max(0,now()-queuedAt);workerTiming.slotWaitMs+=waited;workerTiming.maxSlotWaitMs=Math.max(workerTiming.maxSlotWaitMs,waited);
      const slotPriority=releaseSlot.priority; // Keep the donated rank through transfer and reply-copy, never the unrelated fallback.
      workerSlotPhase='prepare';
      const prepareAt=now();
      const w=ensureWorker(); // A prior owner may have failed while this job waited.
      try{
        if(!w)throw new Error('Pixel worker unavailable after queue wait');
        // Transfer a private copy. Keep the untouched caller buffer for retry
        // if worker creation, imports, CSP or processing fail.
        const copy=new Uint8ClampedArray(data.length);
        await copyInSlices(copy,data,0,slotPriority);
        const transfers=[copy.buffer]; // Keep caller inputs attached for retry.
        const workerArgs=options.prepareArgs?await options.prepareArgs(async source=>{
          const dest=new source.constructor(source.length);
          await copyInSlices(dest,source,0,slotPriority);
          transfers.push(dest.buffer);
          return dest;
        }):args;
        // A worker can fail asynchronously during the sliced transfer preparation.
        if(workerDisabled||worker!==w)throw new Error('Pixel worker unavailable before dispatch');
        workerTiming.prepareElapsedMs+=Math.max(0,now()-prepareAt);
        workerSlotPhase='compute-or-reply';
        const id=++nextId, dispatchedAt=now();
        const reply=await new Promise((resolve,reject)=>{
          pending={id,bytes:copy.byteLength,resolve,reject,timer:setTimeout(()=>failWorker(new Error('Pixel worker timed out')),30000)};
          try{w.postMessage({id,kind,args:workerArgs,buffer:copy.buffer},transfers);}
          catch(error){failWorker(error);}
        });
        const repliedAt=now();workerTiming.roundTripElapsedMs+=Math.max(0,repliedAt-dispatchedAt);
        workerSlotPhase='reply-copy';
        await maybeYield(slotPriority); // Worker-message continuations also obey the cooperative task budget.
        await copyInSlices(data,new Uint8ClampedArray(reply),0,slotPriority);workerTiming.replyCopyElapsedMs+=Math.max(0,now()-repliedAt);stats.workerJobs++;if(weave)weave.workerJobs++;return;
      }catch(_){/* Original buffer remains intact; use the cooperative path. */}
      finally{releaseSlot();}
    }
    stats.fallbackJobs++;if(weave)weave.fallbackJobs++;
    const started=now();
    try{await maybeYield(priority);await fallback();}
    finally{stats.fallbackMs+=now()-started;}
  }
  // Transfer an immutable private canvas snapshot, never a live gameplay surface.
  // The reply owns its RGBA storage, so no dummy input or full reply copy is needed.
  const BITMAP_PREPARE_TIMEOUT_MS=10000; // Bound slot ownership even if the browser never resolves createImageBitmap.
  function prepareReadbackBitmap(canvas){
    return new Promise((resolve,reject)=>{
      let expired=false; // Close a late bitmap instead of leaking its native backing store.
      const timer=setTimeout(()=>{expired=true;reject(new Error('Pixel bitmap preparation timed out'));},BITMAP_PREPARE_TIMEOUT_MS);
      Promise.resolve().then(()=>measureMainStep('weaving bitmap request',()=>window.createImageBitmap(canvas,{colorSpaceConversion:'none'}))).then(bitmap=>{
        clearTimeout(timer);
        if(expired){try{bitmap?.close();}catch(_){}return;} // A late native cleanup failure must not become an unhandled rejection.
        resolve(bitmap);
      },error=>{clearTimeout(timer);if(!expired)reject(error);});
    });
  }
  async function readCanvasPixels(canvas,fallback,options={}){
    const priority=options.priority??0; // Use the same worker priority and donation as composition.
    const width=canvas.width,height=canvas.height,bytes=width*height*4; // Expected exact RGBA reply size.
    canvasReadback.started++;
    if(!canvasReadbackDisabled&&bytes>=128*1024&&typeof window.createImageBitmap==='function'&&
       typeof window.OffscreenCanvas==='function'&&typeof window.ImageData==='function'&&ensureWorker()){
      const queuedAt=now(); // Include optional reads in shared worker queue latency.
      const release=await acquireWorkerSlot('weaving-readback',priority);
      const waited=Math.max(0,now()-queuedAt);workerTiming.slotWaitMs+=waited;workerTiming.maxSlotWaitMs=Math.max(workerTiming.maxSlotWaitMs,waited);
      let bitmap=null; // Transfer ownership to the worker only after dispatch succeeds.
      if(canvasReadbackDisabled){release();canvasReadback.fallbackJobs++;await maybeYield(priority);return fallback();} // A prior queued read may have disabled this transport.
      try{
        const w=ensureWorker();
        if(!w)throw new Error('Pixel worker unavailable after readback queue wait');
        workerSlotPhase='prepare';
        await maybeYield(release.priority);
        const start=now();
        bitmap=await prepareReadbackBitmap(canvas);
        canvasReadback.bitmapElapsedMs+=Math.max(0,now()-start);
        if(workerDisabled||worker!==w)throw new Error('Pixel worker unavailable before bitmap dispatch');
        workerSlotPhase='compute-or-reply';
        const id=++nextId,dispatchedAt=now();
        const reply=await new Promise((resolve,reject)=>{
          pending={id,bytes,readback:true,resolve,reject,timer:setTimeout(()=>failWorker(new Error('Pixel worker readback timed out')),30000)};
          try{w.postMessage({id,kind:'weaving-readback',bitmap,width,height},[bitmap]);bitmap=null;}
          catch(error){rejectReadback(error);} // DataCloneError can be specific to ImageBitmap.
        });
        canvasReadback.workerElapsedMs+=Math.max(0,now()-dispatchedAt);
        workerSlotPhase='reply-copy'; // No pixel copy: ImageData wraps the transferred buffer.
        await maybeYield(release.priority);
        const result=new window.ImageData(new Uint8ClampedArray(reply),width,height);
        canvasReadback.workerJobs++;canvasReadback.bytes+=bytes;stats.workerJobs++;
        return result;
      }catch(error){
        canvasReadbackDisabled=true;
        canvasReadback.lastFailure=String(error?.message||error).slice(0,160);
      }finally{
        try{bitmap?.close();}catch(_){}finally{release();} // Cleanup cannot suppress the cooperative fallback.
      }
    }
    canvasReadback.fallbackJobs++;
    await maybeYield(priority);
    return fallback();
  }
  function hitchContext(){return {backgroundEscalations,backgroundStarved:starved,frameGrants,dependencyEscalations,fixedPriorityFallbacks,workerDiagnosticFailures,canvasReadback:{...canvasReadback,disabled:canvasReadbackDisabled},workerTiming:{...workerTiming,computeMs:stats.workerMs,copy:{...copyTiming}},checkpointOverruns,maxCheckpointElapsedMs,mainStepCount,maxMainStepMs,waitingYields:waiters.length,yieldRanks:{0:{...yieldRanks[0]},2:{...yieldRanks[2]},3:{...yieldRanks[3]}},waitingYieldRanks:waiters.reduce((counts,w)=>(counts[priorityValue(w.priority)]++,counts),{0:0,2:0,3:0}),recentMainSteps:mainSteps.map(step=>({...step})),note:'Checkpoint elapsed time includes time spent outside pixel work; atomic main steps are measured wall time.',workerState:workerDisabled?'failed-fallback':worker?'ready':workerUrl&&typeof window.Worker==='function'?'idle':'unavailable',canvasSlotPriority:canvasOwner?.rank??null,canvasDependencyPromotions,workerSlotKind,workerSlotPhase,workerSlotPriority:workerOwner?.rank??null,workerDependencyPromotions,weavingRaster:window.ClothingWeavingSystem?.rasterQueueSnapshot?.()??null,waitingWorkerJobs:workerWaiters.length,maxWaitingWorkerJobs,workerPriorityGrants,workerJobs:stats.workerJobs,fallbackJobs:stats.fallbackJobs,workerFailures:stats.workerFailures,lastFailure:stats.lastFailure,weaving:{motif:{...weaving.motif},compose:{...weaving.compose}}};}
  window.PixelWorkYield={
    SLICE_MS,maybeYield,measureMainStep,runCanvasJob,processPixels,readCanvasPixels,
    canUseWorker:()=>!workerDisabled&&!!workerUrl&&typeof window.Worker==='function',
    hitchContext,
    getDebug:()=>({sliceMs:SLICE_MS,yields,...stats,...hitchContext()}),
  };
})();
