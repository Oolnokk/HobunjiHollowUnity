// Keeps a co-op game going while its window is hidden.
//
// Browsers stop requestAnimationFrame in a hidden tab, minimised or fully covered window, and the whole game runs from
// it (js/runtime-frame-scheduler.js). In co-op that froze the world for everybody. Background workers are not slowed
// down that way, so while a co-op window with company is hidden a tiny worker beats 30 times a second and every waiting
// requestAnimationFrame callback is answered from that beat. Nothing else changes: same frame loop, same order.
//
//   running()   true while this window is hidden and kept going. game.js then draws nothing and holds its own player;
//               everybody treats that player as away (player._away): not hunted, not hurt, not waited for at bedtime.
//   wait(ms)    a delay that is on time in a hidden window too, where browsers round setTimeout up to seconds or a minute.
//
// Single-player is untouched: js/coop-session.js installs this when a session starts and keep()s it only while somebody
// else is there, so a hidden window still pauses otherwise. Browsers that suspend the whole page (phones switching app,
// a sleeping computer) cannot be helped from here; the others then see the connection go quiet.
(() => {
  'use strict';
  const BEAT_MS = 33;
  // One beat at a time: the next is sent only after the last was handled, so a slow frame cannot pile them up.
  const WORKER_SOURCE = `let ready=true;setInterval(()=>{if(ready){ready=false;postMessage(0)}},${BEAT_MS});onmessage=()=>{ready=true}`;

  const frames = new Map(); // native handle -> callback not run yet
  const waits = new Set();  // { due, done }
  let nativeRequest = null, nativeCancel = null;
  let wanted = false, worker = null, releaseLock = null, beats = 0;

  const hidden = () => typeof document !== 'undefined' && document.hidden === true;
  const running = () => wanted && !!worker && hidden();

  function install() {
    if (nativeRequest || typeof window.requestAnimationFrame !== 'function') return;
    nativeRequest = window.requestAnimationFrame.bind(window);
    nativeCancel = window.cancelAnimationFrame.bind(window);
    window.requestAnimationFrame = callback => {
      const handle = nativeRequest(now => { if (frames.delete(handle)) callback(now); });
      frames.set(handle, callback);
      return handle;
    };
    window.cancelAnimationFrame = handle => { frames.delete(handle); nativeCancel(handle); };
    document.addEventListener('visibilitychange', update);
  }

  function beat() {
    if (running()) {
      beats++;
      const now = performance.now(), due = Array.from(frames); // What these ask for next belongs to the next beat.
      frames.clear();
      for (const [handle] of due) nativeCancel(handle);
      for (const [, callback] of due) { try { callback(now); } catch (error) { console.error('[coop-background] frame callback failed', error); } }
      for (const entry of Array.from(waits)) if (entry.due <= now) entry.done();
    }
    worker?.postMessage(0);
  }

  function update() {
    if (wanted && hidden()) {
      if (worker) return;
      try {
        const url = URL.createObjectURL(new Blob([WORKER_SOURCE], { type: 'text/javascript' }));
        worker = new Worker(url);
        URL.revokeObjectURL(url);
        worker.onmessage = beat;
        worker.onerror = () => stopWorker();
      } catch (error) { worker = null; console.warn('[coop-background] this browser pauses hidden windows', error); }
    } else stopWorker();
  }
  function stopWorker() { worker?.terminate(); worker = null; }

  // Somebody else is playing with this window. Holding a web lock asks the browser not to put the tab to sleep.
  function keep(next) {
    if (wanted === !!next) return;
    wanted = !!next;
    if (wanted) {
      window.navigator?.locks?.request?.('hobunji-coop-awake', { mode: 'shared' }, () => new Promise(resolve => { if (wanted) releaseLock = resolve; else resolve(); }))?.catch?.(() => {});
    } else { releaseLock?.(); releaseLock = null; }
    update();
  }

  function wait(ms) {
    const delay = Math.max(0, Number(ms) || 0);
    return new Promise(resolve => {
      const entry = { due: performance.now() + delay, done: () => { if (waits.delete(entry)) { clearTimeout(timer); resolve(); } } };
      const timer = setTimeout(() => entry.done(), delay);
      waits.add(entry);
    });
  }

  window.CoopBackground = { install, keep, running, wait, debug: () => ({ wanted, running: running(), beats, frames: frames.size, waits: waits.size }) };
})();
