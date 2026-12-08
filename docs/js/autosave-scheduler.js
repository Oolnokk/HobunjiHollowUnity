// Autosave-only scheduling. No continuous frame polling when no save is waiting.
(() => {
  'use strict';
  const root = window;
  const clock = () => performance.now();
  const MIN_IDLE_MS = 3; // Minimum browser-advertised headroom before ordinary save work.
  const MAX_SLICE_MS = 6; // Upper limit for interruptible main-thread work.
  const SLOW_FRAME_MS = 25; // Avoid opportunistic work during frames slower than ~40 fps.
  const diagnostics = { requests: 0, deferred: 0, forced: 0, lastFrameMs: null, lastBudgetMs: null, workerHashes: 0, workerFallbacks: 0 }; // Save Diagnostics counters.
  const scriptUrl = document.currentScript?.src; // Resolve worker relative to the loader, including hosted builds.
  let worker = null, workerDisabled = false, jobId = 0; // Lazy, single reusable hashing worker.
  function wait(timeout = 2000) {
    diagnostics.requests++;
    return new Promise(resolve => {
      const end = clock() + timeout; // Absolute deadline; retries cannot extend it.
      let done = false, idleId = null, rafId = null, retryId = null, watchdog = null;
      let priorFrame = null, frameMs = null; // Sample actual delivered gameplay frames only while this request is pending.
      const canSample = typeof root.requestAnimationFrame === 'function' && root.__hobunjiGameStarted === true && !document.hidden;
      const finish = (budget, forced) => {
        if (done) return;
        done = true;
        if (idleId !== null) root.cancelIdleCallback?.(idleId);
        if (rafId !== null) root.cancelAnimationFrame?.(rafId);
        if (retryId !== null) clearTimeout(retryId);
        if (watchdog !== null) clearTimeout(watchdog);
        diagnostics.lastBudgetMs = budget;
        if (forced) diagnostics.forced++;
        resolve(budget);
      };
      const sample = stamp => {
        if (done) return;
        if (priorFrame !== null) {
          frameMs = stamp - priorFrame;
          diagnostics.lastFrameMs = frameMs;
        }
        priorFrame = stamp;
        rafId = root.requestAnimationFrame(sample);
      };
      const retry = () => {
        diagnostics.deferred++;
        retryId = setTimeout(() => { retryId = null; schedule(); }, Math.min(16, Math.max(0, end - clock())));
      };
      const consider = deadline => {
        idleId = null;
        if (done) return;
        const remaining = Math.max(0, Number(deadline?.timeRemaining?.()) || 0);
        if (deadline?.didTimeout || clock() >= end) return finish(1, true);
        const frameReady = !canSample || document.hidden || (frameMs !== null && frameMs <= SLOW_FRAME_MS);
        if (frameReady && remaining >= MIN_IDLE_MS) return finish(Math.min(MAX_SLICE_MS, remaining), false);
        retry();
      };
      const schedule = () => {
        if (done) return;
        if (clock() >= end) return finish(1, true);
        if (typeof root.requestIdleCallback === 'function') {
          idleId = root.requestIdleCallback(consider, { timeout: Math.max(1, Math.ceil(end - clock())) });
        } else {
          // Without IdleDeadline, use measured frame spacing and a conservative 1ms slice.
          if (!canSample || document.hidden || (frameMs !== null && frameMs <= SLOW_FRAME_MS)) finish(1, false);
          else retry();
        }
      };
      watchdog = setTimeout(() => finish(1, true), timeout);
      if (canSample) rafId = root.requestAnimationFrame(sample);
      schedule();
    });
  }
  function hash(raw) {
    if (workerDisabled || !scriptUrl || typeof root.Worker !== 'function') return Promise.resolve(null);
    return new Promise(resolve => {
      let timer = null, settled = false;
      const id = ++jobId; // Reject stale responses from a prior job.
      const finish = (digest, failed = false) => {
        if (settled) return;
        settled = true;
        if (timer !== null) clearTimeout(timer);
        if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; }
        if (failed) {
          diagnostics.workerFallbacks++;
          workerDisabled = true;
          worker?.terminate();
          worker = null;
        } else diagnostics.workerHashes++;
        resolve(digest);
      };
      try {
        if (!worker) worker = new root.Worker(new URL('autosave-hash-worker.js?v=1', scriptUrl));
        worker.onmessage = ({ data }) => {
          if (data?.id !== id) return;
          if (typeof data.digest !== 'string' || !data.digest.startsWith(raw.length + ':')) finish(null, true);
          else finish(data.digest);
        };
        worker.onerror = () => finish(null, true);
        worker.onmessageerror = () => finish(null, true);
        timer = setTimeout(() => finish(null, true), 2000); // A broken worker never prevents the legacy sliced hash.
        worker.postMessage({ id, raw });
      } catch { finish(null, true); }
    });
  }
  root.HobunjiAutosaveScheduler = { wait, hash, getStatus: () => ({ ...diagnostics }) };
})();
