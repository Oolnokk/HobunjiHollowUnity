// CoopTransport: how co-op messages travel. js/coop-session.js only knows this shape, so going online
// means adding another create*() here (WebRTC / WebSocket), not changing the session:
//   { kind, send(message, { reliable = true }), close(), stats() }  plus the onMessage(message) callback
//
// `reliable` messages arrive once and in order. Unreliable ones (positions) may be lost or arrive
// late: a newer one replaces them. BroadcastChannel never loses anything, so createLocal can fake a
// bad connection on purpose; without that, two tabs hide every problem an online session will have.
(() => {
  'use strict';
  const CHANNEL_PREFIX = 'hobunji-coop:';

  const number = value => Math.max(0, Number(value) || 0);

  // Two or more tabs/windows of one browser, same origin, no server.
  // simulate: { latencyMs, jitterMs, loss (0..1) } is applied to what THIS tab sends.
  function createLocal({ room = 'local', simulate = null, onMessage }) {
    if (typeof BroadcastChannel !== 'function') throw new Error('This browser has no BroadcastChannel, which two-window co-op needs.');
    const channel = new BroadcastChannel(CHANNEL_PREFIX + room);
    const sim = { latencyMs: number(simulate?.latencyMs), jitterMs: number(simulate?.jitterMs), loss: Math.min(1, number(simulate?.loss)) };
    const counts = { sent: 0, received: 0, dropped: 0 };
    let closed = false;
    let reliableDueAt = 0; // Simulated delay must not reorder reliable messages.

    channel.onmessage = event => { if (!closed) { counts.received++; onMessage(event.data); } };

    function post(message) { if (!closed) { channel.postMessage(message); counts.sent++; } }

    function send(message, { reliable = true, immediate = false } = {}) {
      if (closed) return;
      if (!reliable && Math.random() < sim.loss) { counts.dropped++; return; }
      if (immediate || (!sim.latencyMs && !sim.jitterMs)) { post(message); return; } // `immediate`: the page is closing, a timer would never fire.
      const now = performance.now();
      let due = now + sim.latencyMs + Math.random() * sim.jitterMs;
      if (reliable) { due = Math.max(due, reliableDueAt); reliableDueAt = due; }
      const copy = structuredClone(message); // The real post happens later; the caller may reuse its object.
      setTimeout(() => post(copy), due - now);
    }

    return {
      kind: 'local', send,
      close() { closed = true; channel.close(); },
      stats: () => ({ ...counts, simulate: { ...sim } }),
    };
  }

  window.CoopTransport = { createLocal };
})();
