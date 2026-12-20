'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('docs/js/autosave-scheduler.js', 'utf8');
const workerSource = fs.readFileSync('docs/js/autosave-hash-worker.js', 'utf8');

function harness({ hidden = false, workerFails = false, idleAvailable = true, workerStalls = false, workerBadDigest = false } = {}) {
  let now = 0, next = 0, previousFrame = null; // Deterministic event clock and callback IDs.
  const timers = new Map(), frames = new Map(), idles = new Map();
  const document = { hidden, currentScript: { src: 'https://example.test/js/autosave-scheduler.js' } };
  const root = {
    __hobunjiGameStarted: true,
    RuntimeFrameScheduler: {
      register(id, fn, options) {
        assert.equal(options.phase, 'post-game');
        assert.equal(frames.has(id), false, 'each pending wait owns a distinct subscription');
        frames.set(id, fn);
        return () => frames.delete(id);
      },
    },
    cancelIdleCallback(id) { idles.delete(id); },
    Worker: class {
      postMessage(data) {
        if (workerFails) return this.onerror();
        if (workerStalls) return; // Simulates a blocked worker without completing the request.
        if (workerBadDigest) return this.onmessage({ data: { id: data.id, digest: data.raw.length + ':bad' } });
        const self = { postMessage: result => this.onmessage({ data: result }) };
        vm.runInNewContext(workerSource, { self });
        self.onmessage({ data });
      }
      terminate() {}
    },
  };
  if (idleAvailable) root.requestIdleCallback = fn => { idles.set(++next, fn); return next; };
  function setTimeout(fn, delay) { timers.set(++next, { at: now + delay, fn }); return next; }
  function advance(to) {
    for (;;) {
      const due = [...timers].filter(([, t]) => t.at <= to).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn();
    }
    now = to;
  }
  function frame(stamp) { advance(stamp); const deltaMs = previousFrame === null ? 0 : stamp - previousFrame; previousFrame = stamp; [...frames.values()].forEach(fn => fn({ timestamp: stamp, deltaMs })); }
  function idle(ms, didTimeout = false) { const pending = [...idles.values()]; idles.clear(); pending.forEach(fn => fn({ timeRemaining: () => ms, didTimeout })); }
  vm.runInNewContext(source, { window: root, document, performance: { now: () => now }, URL, setTimeout, clearTimeout: id => timers.delete(id) });
  return { api: root.HobunjiAutosaveScheduler, frame, idle, advance, pending: () => frames.size + idles.size + timers.size };
}
async function main() {
  let h = harness();
  const ready = h.api.wait(2000);
  h.frame(16); h.frame(32); h.idle(1); // Insufficient actual deadline despite healthy frame spacing.
  assert.equal(h.api.getStatus().deferred, 1);
  h.advance(48); h.frame(48); h.idle(4);
  assert.equal(await ready, 4);
  assert.equal(h.pending(), 0, 'no permanent frame polling or abandoned timers');

  h = harness();
  const slow = h.api.wait(250);
  h.frame(40); h.frame(80); h.idle(10);
  assert.equal(h.api.getStatus().deferred, 1, 'slow frames defer despite generous idle deadline');
  h.advance(250);
  assert.equal(await slow, 1);
  assert.equal(h.api.getStatus().forced, 1);
  assert.equal(h.pending(), 0);

  h = harness({ hidden: true });
  const hidden = h.api.wait(250);
  h.idle(9);
  assert.equal(await hidden, 6, 'hidden page does not require animation frames');
  assert.equal(h.pending(), 0);

  h = harness({ idleAvailable: false });
  const fallback = h.api.wait(250);
  h.frame(16); h.frame(32); h.advance(48);
  assert.equal(await fallback, 1, 'non-idle browsers use conservative frame-aware scheduling');
  assert.equal(h.pending(), 0);

  h = harness();
  const cancelled = new AbortController(); // Urgent writer cancels the pending idle wait.
  const pending = h.api.wait(2000, cancelled.signal);
  cancelled.abort();
  assert.equal(await pending, 1);
  assert.equal(h.api.getStatus().cancelledWaits, 1);
  assert.equal(h.pending(), 0);

  h = harness();
  const staleFrame = h.api.wait(250);
  h.frame(16); h.frame(32); h.advance(100); h.idle(10);
  assert.equal(h.api.getStatus().deferred, 1, 'old frame samples are not evidence of headroom');
  h.advance(250);
  assert.equal(await staleFrame, 1);

  h = harness();
  const simultaneousA = h.api.wait(250), simultaneousB = h.api.wait(250);
  h.frame(16); h.frame(32); h.idle(5);
  assert.equal(await simultaneousA, 5);
  assert.equal(await simultaneousB, 5);
  assert.equal(h.pending(), 0, 'all temporary shared-frame subscriptions are released');

  const raw = 'ASCII𐀀é\u0000'.repeat(150000); // UTF-16 and large payload parity.
  const core = fs.readFileSync('docs/js/local-save-folder-core.js', 'utf8');
  const start = core.indexOf('  function contentFingerprint(raw)');
  const end = core.indexOf('\n  // Background autosaves', start);
  const expected = vm.runInNewContext(core.slice(start, end) + '\ncontentFingerprint(raw)', { raw });
  assert.equal(await h.api.hash(raw), expected);
  assert.equal(h.api.getStatus().workerHashes, 1);
  const baseline = JSON.stringify({characters:[{id:'a',xp:1}],worlds:[{id:'w',inventory:{ore:1}}]});
  const replaced = await h.api.mergeMetadata(baseline,{characters:[],worlds:[{id:'w',raw:'{"id":"w","inventory":{"ore":2}}'}]});
  assert.equal(replaced,JSON.stringify({characters:[{id:'a',xp:1}],worlds:[{id:'w',inventory:{ore:2}}]}));
  assert.equal(h.api.getStatus().workerMerges,1);
  assert.equal(h.pending(),0,'metadata merge releases worker timeout');
  h = harness({ workerFails: true });
  assert.equal(await h.api.hash(raw), null, 'worker failure requests legacy fallback');
  assert.equal(await h.api.hash(raw), null, 'broken worker stays disabled');
  assert.equal(h.api.getStatus().workerFallbacks, 1);
  assert.equal(h.pending(), 0);
  h = harness({ workerBadDigest: true });
  assert.equal(await h.api.hash(raw), null, 'malformed worker digest cannot authorize a no-op');
  assert.equal(h.pending(), 0);
  h = harness({ workerStalls: true });
  const active = h.api.hash(raw, { timeout: 100 });
  assert.equal(await h.api.hash(raw), null, 'overlap must not steal the active worker handlers');
  assert.equal(h.api.getStatus().workerBusySkips, 1);
  h.advance(100);
  assert.equal(await active, null, 'worker timeout completes the original request');
  assert.equal(h.api.getStatus().workerTimeouts, 1);
  assert.equal(await h.api.hash(raw), null, 'cooldown avoids immediate worker restart');
  assert.equal(h.api.getStatus().workerCooldownSkips, 1);
  h.advance(30100);
  const retried = h.api.hash(raw, { timeout: 100 });
  h.advance(30200);
  assert.equal(await retried, null, 'worker may retry after the cooldown');
  assert.equal(h.api.getStatus().workerTimeouts, 2, 'timeout did not permanently disable hashing');
  assert.equal(h.pending(), 0);
  h = harness({ workerStalls: true });
  const abortHash = new AbortController();
  const activeHash = h.api.hash(raw, { signal: abortHash.signal });
  abortHash.abort();
  assert.equal(await activeHash, null);
  assert.equal(h.api.getStatus().cancelledHashes, 1);
  assert.equal(h.api.getStatus().workerFallbacks, 0, 'intentional cancellation is not a permanent worker failure');
  assert.equal(h.pending(), 0);
  console.log('autosave scheduler: ok');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
