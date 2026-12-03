// Shared startup/scene readiness lifecycle. Predicate waits are not frame work.
// Named installers stop after success, failure, timeout or cancellation.
(function (global) {
  'use strict';

  const active = new Map(); // Pending named installers; terminal installers release their callbacks.
  const reports = new Map(); // One diagnostic record per static installer ID, never per scene/entity.

  function makePoll(checkReady, timeoutMs, intervalMs, onFinish) {
    const startedAt = performance.now(); // Monotonic wall clock for boot, not simulated game time.
    let timer = null, status = 'pending', running = false;
    function finish(next, error) {
      if (status !== 'pending') return false;
      status = next;
      if (timer !== null) global.clearTimeout(timer);
      timer = null;
      checkReady = null; // Release captured dependencies on every terminal path.
      const notify = onFinish;
      onFinish = null;
      notify(next, error);
      return true;
    }
    function poll() {
      timer = null;
      if (status !== 'pending' || running) return;
      running = true;
      try {
        const ready = checkReady();
        if (status !== 'pending') return; // A predicate may explicitly cancel its own lease.
        if (ready) finish('ready');
        else {
          const remaining = timeoutMs - (performance.now() - startedAt); // Do not wait an entire retry interval beyond the deadline.
          if (remaining <= 0) finish('timed-out');
          else timer = global.setTimeout(poll, Math.min(intervalMs, remaining));
        }
      } catch (error) {
        finish('failed', error);
      } finally {
        running = false;
      }
    }
    return {
      checkNow() {
        if (status !== 'pending' || running) return status === 'ready';
        if (timer !== null) global.clearTimeout(timer);
        timer = null;
        poll();
        return status === 'ready';
      },
      cancel: () => finish('cancelled'),
    };
  }

  // Preserve the legacy scene wait contract: resolve without a value on
  // readiness OR timeout; a predicate exception rejects the promise.
  function pollUntilReady(checkReady, timeoutMs = 4000, intervalMs = 50) {
    return new Promise((resolve, reject) => {
      makePoll(checkReady, timeoutMs, intervalMs, (status, error) => {
        if (status === 'failed') reject(error);
        else resolve();
      }).checkNow();
    });
  }

  function installWhenReady(id, checkReady, {timeoutMs = 20000, intervalMs = 250} = {}) {
    if (typeof id !== 'string' || !id || typeof checkReady !== 'function') throw new TypeError('Installer needs a static ID and predicate');
    if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || !Number.isFinite(intervalMs) || intervalMs <= 0) throw new RangeError('Installer needs finite timeout and positive interval');
    if (active.has(id)) return active.get(id); // Repeated bootstrap cannot create competing retries.
    const record = {id, status:'pending', attempts:0, startedAt:performance.now(), finishedAt:null, error:null};
    reports.set(id, record);
    const poller = makePoll(() => {
      record.attempts++;
      return checkReady();
    }, timeoutMs, intervalMs, (status, error) => {
      record.status = status;
      record.finishedAt = performance.now();
      record.error = error ? String(error?.message || error) : null;
      active.delete(id);
      if (status === 'failed' || status === 'timed-out') global.__farmLog?.('[startup] ' + id + ': ' + status + (record.error ? ' — ' + record.error : ''), 'warn', 'startup');
    });
    const handle = Object.freeze({
      checkNow: poller.checkNow,
      cancel: poller.cancel,
      snapshot: () => snapshotRecord(record),
    });
    active.set(id, handle);
    handle.checkNow();
    return handle;
  }

  // Explicit handoffs retry failures without duplicating active or successful leases.
  function ensureInstalled(id, checkReady, options) {
    const pending = active.get(id); // Existing lease owns immediate recheck and retirement.
    if (pending) return pending.checkNow();
    if (reports.get(id)?.status === 'ready') return true;
    return installWhenReady(id, checkReady, options).snapshot().status === 'ready';
  }

  function snapshotRecord(record) {
    return {id:record.id,status:record.status,attempts:record.attempts,
      elapsedMs:Math.round((record.finishedAt ?? performance.now()) - record.startedAt),error:record.error};
  }

  function debugSnapshot() {
    return {pending:active.size,installers:[...reports.values()].map(snapshotRecord)};
  }

  function debugReportLines() {
    const snapshot = debugSnapshot(); // Allocate only for a requested diagnostic report.
    if (!snapshot.installers.length) return [];
    return ['Startup installers: pending=' + snapshot.pending + ' · ' + snapshot.installers.map(r =>
      r.id + '=' + r.status + ' (' + r.attempts + ' attempts, ' + r.elapsedMs + 'ms' + (r.error ? ', ' + r.error : '') + ')').join('; ')];
  }

  global.SceneReadyPoller = {pollUntilReady,installWhenReady,ensureInstalled,debugSnapshot,debugReportLines};
})(window);
