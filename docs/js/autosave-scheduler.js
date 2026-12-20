// Autosave-only scheduling. No continuous frame polling when no save is waiting.
(() => {
  'use strict';
  const root = window;
  const clock = () => performance.now();
  const MIN_IDLE_MS = 3; // Minimum browser-advertised headroom before ordinary save work.
  const MAX_SLICE_MS = 6; // Upper limit for interruptible main-thread work.
  const SLOW_FRAME_MS = 25; // Avoid opportunistic work during frames slower than ~40 fps.
  const HASH_TIMEOUT_COOLDOWN_MS = 30000; // Avoid repeatedly starting stalled workers while preserving later off-thread hashing.
  const diagnostics = { requests: 0, deferred: 0, forced: 0, lastFrameMs: null, lastBudgetMs: null, workerHashes: 0, workerMerges: 0, workerFallbacks: 0, workerTimeouts: 0, workerCooldownSkips: 0, workerBusySkips: 0, cancelledWaits: 0, cancelledHashes: 0, lastWorkerPostMs: null, lastWorkerRoundTripMs: null }; // Save Diagnostics counters.
  const scriptUrl = document.currentScript?.src; // Resolve worker relative to the loader, including hosted builds.
  let waitId = 0; // Unique temporary subscriptions on the shared frame owner.
  let worker = null, workerDisabled = false, workerBusy = false, jobId = 0; // Lazy, single reusable hashing worker.
  let workerRetryAt = 0; // A budget timeout is transient; actual worker errors still disable it for the session.
  function wait(timeout = 2000, signal) {
    diagnostics.requests++;
    return new Promise(resolve => {
      const end = clock() + timeout; // Absolute deadline; retries cannot extend it.
      let done = false, idleId = null, stopSampling = null, retryId = null, watchdog = null;
      let priorFrame = null, frameMs = null; // Sample actual delivered gameplay frames only while this request is pending.
      const frameOwner = root.RuntimeFrameScheduler; // Reuse the canonical gameplay frame owner; never create a second RAF loop.
      const canSample = typeof frameOwner?.register === 'function' && root.__hobunjiGameStarted === true && !document.hidden;
      const onAbort = () => { diagnostics.cancelledWaits++; finish(1, false); }; // Wake a draining save without waiting for an idle slot.
      const finish = (budget, forced) => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        if (idleId !== null) root.cancelIdleCallback?.(idleId);
        stopSampling?.();
        if (retryId !== null) clearTimeout(retryId);
        if (watchdog !== null) clearTimeout(watchdog);
        diagnostics.lastBudgetMs = budget;
        if (forced) diagnostics.forced++;
        resolve(budget);
      };
      const sample = ({ timestamp, deltaMs }) => {
        if (done || !Number.isFinite(timestamp)) return;
        frameMs = Number.isFinite(deltaMs) && deltaMs > 0 ? deltaMs : null;
        diagnostics.lastFrameMs = frameMs;
        priorFrame = timestamp;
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
        const frameReady = !canSample || document.hidden || (frameMs !== null && frameMs > 0 && frameMs <= SLOW_FRAME_MS && clock() - priorFrame <= SLOW_FRAME_MS);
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
          if (!canSample || document.hidden || (frameMs !== null && frameMs > 0 && frameMs <= SLOW_FRAME_MS && clock() - priorFrame <= SLOW_FRAME_MS)) finish(1, false);
          else retry();
        }
      };
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      watchdog = setTimeout(() => finish(1, true), timeout);
      if (canSample) stopSampling = frameOwner.register('autosave-idle-sample-' + (++waitId), sample, {
        phase: 'post-game', owner: 'HobunjiAutosaveScheduler', description: 'Temporary frame-headroom sample while an autosave waits',
      });
      schedule();
    });
  }
  function runWorker(raw, records, { signal, timeout = 2000 } = {}) {
    if (workerDisabled || !scriptUrl || typeof root.Worker !== 'function' || signal?.aborted || timeout <= 0) return Promise.resolve(null);
    if (clock() < workerRetryAt) { diagnostics.workerCooldownSkips++; return Promise.resolve(null); }
    if (workerBusy) { diagnostics.workerBusySkips++; return Promise.resolve(null); } // Never replace another job's handlers.
    workerBusy = true;
    return new Promise(resolve => {
      let timer = null, settled = false;
      const id = ++jobId; // Reject stale responses from a prior job.
      const started = clock(); // Round-trip includes main-thread string cloning and worker startup.
      const onAbort = () => finish(null, false, true);
      const finish = (result, failed = false, cancelled = false, timedOut = false) => {
        if (settled) return;
        settled = true;
        workerBusy = false;
        signal?.removeEventListener('abort', onAbort);
        diagnostics.lastWorkerRoundTripMs = clock() - started;
        if (timer !== null) clearTimeout(timer);
        if (worker) { worker.onmessage = null; worker.onerror = null; worker.onmessageerror = null; }
        if (failed || cancelled || timedOut) {
          if (failed) { diagnostics.workerFallbacks++; workerDisabled = true; }
          else if (timedOut) { diagnostics.workerFallbacks++; diagnostics.workerTimeouts++; workerRetryAt = clock() + HASH_TIMEOUT_COOLDOWN_MS; }
          else diagnostics.cancelledHashes++;
          worker?.terminate();
          worker = null;
        } else if (result !== null) {
          if (records) diagnostics.workerMerges++;
          else diagnostics.workerHashes++;
        }
        resolve(result);
      };
      try {
        if (!worker) worker = new root.Worker(new URL('autosave-hash-worker.js?v=3', scriptUrl));
        worker.onmessage = ({ data }) => {
          if (data?.id !== id) return;
          if (records) {
            // A malformed scope uses the canonical synchronous fallback; do not disable a healthy worker.
            finish(typeof data.merged === 'string' && data.merged.startsWith('{') && data.merged.endsWith('}') ? data.merged : null);
            return;
          }
          if (typeof data.digest !== 'string' || !data.digest.startsWith(raw.length + ':') || !/^\d+:[0-9a-z]+:[0-9a-z]+$/.test(data.digest)) finish(null, true);
          else finish(data.digest);
        };
        worker.onerror = () => finish(null, true);
        worker.onmessageerror = () => finish(null, true);
        signal?.addEventListener('abort', onAbort, { once: true });
        timer = setTimeout(() => finish(null, false, false, true), timeout); // Deadline expiry falls back now; retry the worker after a bounded cooldown.
        const postStarted = clock(); // Measure synchronous transfer cost rather than assuming the worker is free.
        worker.postMessage(records ? { id, raw, records } : { id, raw });
        diagnostics.lastWorkerPostMs = clock() - postStarted;
      } catch { finish(null, true); }
    });
  }
  const hash = (raw, options) => runWorker(raw, null, options);
  const mergeMetadata = (raw, records, options) => runWorker(raw, records, options);
  root.HobunjiAutosaveScheduler = { wait, hash, mergeMetadata, isWorkerBusy: () => workerBusy, canMergeMetadata: () => !workerDisabled && clock() >= workerRetryAt && !!scriptUrl && typeof root.Worker === 'function', getStatus: () => ({ ...diagnostics }) };
})();
