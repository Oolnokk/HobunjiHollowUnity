// CoopRelay: co-op through the small server program on the host's own computer (server/hobunji-server.js; see
// "Your own server" in MULTIPLAYER.md). Both sides keep one WebSocket to it and come back by themselves when it drops.
//
//   host(code, handlers)   the host's game: onInfo({ url, token }), onGuest(number, link), onMessage(number, message),
//                          onGone(number), onState(state, note)
//   join(invite, handlers) the join page (js/coop-join-page.js): onMessage(message), onState(state, note)
//   makeInvite / readInvite   the one link for all friends
//
// States: 'connecting' | 'waiting' (at the server, no host there) | 'open' | 'refused' (final).
// A link has the shape of the direct connection in js/coop-webrtc.js: send(message, { reliable, json }), close(), stats(), state.
// Every message goes through CoopRtc.clean() before anything else sees it.
(() => {
  'use strict';
  const PIECE = 200000, MAX_CHARS = 30000000, FAST_LIMIT = 1 << 16; // Characters per frame: well under the server's 1 MB.
  const RETRY_MS = [1000, 2000, 4000, 8000, 10000], SILENT_MS = 15000; // Back within ten seconds of the server returning.

  // ── Game messages on a text wire ──────────────────────────────────────
  // '0' whole, 'f' whole and may be dropped, '1' + ('0' more follows | '1' last) + piece. The wire keeps the order.
  function encode(json, put) {
    if (json.length <= PIECE) { put('0' + json); return; }
    for (let at = 0; at < json.length;) {
      let end = Math.min(json.length, at + PIECE);
      if (end < json.length && (json.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--; // Never cut an emoji in half.
      put('1' + (end === json.length ? '1' : '0') + json.slice(at, end));
      at = end;
    }
  }
  function createDecoder(onMessage) {
    let parts = [], size = 0;
    return text => {
      let json = null;
      if (text[0] === '0' || text[0] === 'f') json = text.slice(1);
      else if (text[0] === '1') {
        size += text.length;
        if (size > MAX_CHARS) { parts = []; return; }
        parts.push(text.slice(2));
        if (text[1] !== '1') return;
        json = parts.join(''); parts = []; size = 0;
      } else return;
      let message;
      try { const raw = JSON.parse(json); message = window.CoopRtc.clean(raw, { text: raw?.type === 'chat' }); } catch (error) { console.warn('[coop] unreadable message', error); return; }
      onMessage(message);
    };
  }

  // ── One WebSocket that comes back ─────────────────────────────────────
  function openSocket(address, hello, { onText, onControl, onState }) {
    let socket = null, closed = false, failures = 0, retry = 0, slow = 0, state = '';
    const counts = { bytesSent: 0, bytesReceived: 0, dropped: 0 };
    function setState(next, note = '') { state = next; onState(next, note); }
    function again() {
      clearTimeout(slow);
      if (closed) return;
      socket = null;
      setState('connecting', failures ? 'The server does not answer. Trying again…' : 'The connection was lost. Trying again…');
      retry = setTimeout(open, RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]);
    }
    function open() {
      let mine;
      try { mine = socket = new WebSocket(address); } catch (error) { closed = true; setState('refused', 'This browser cannot reach the server: ' + (error?.message || error)); return; }
      slow = setTimeout(() => { if (socket === mine && mine.readyState !== 1) { again(); mine.close(); } }, SILENT_MS); // Let go first: close() reports an error too.
      mine.onopen = () => { clearTimeout(slow); mine.send('!' + JSON.stringify(hello)); };
      mine.onclose = () => { if (socket === mine) again(); };
      mine.onerror = () => { if (socket === mine) again(); }; // Some clients report a refused connection only as an error. It is dead already.
      mine.onmessage = event => {
        if (socket !== mine || typeof event.data !== 'string') return;
        counts.bytesReceived += event.data.length;
        if (event.data[0] !== '!') { onText(event.data); return; }
        let about; try { about = JSON.parse(event.data.slice(1)); } catch (_) { return; }
        if (about.refused) { stop(); setState('refused', String(about.refused).slice(0, 200)); return; }
        failures = 0;
        onControl(about);
      };
    }
    function stop() { closed = true; clearTimeout(retry); clearTimeout(slow); const old = socket; socket = null; if (old) { old.onclose = null; old.close(); } }
    setState('connecting');
    open();
    return {
      put(text) { if (socket?.readyState === 1) { socket.send(text); counts.bytesSent += text.length; } },
      busy: () => (socket?.bufferedAmount || 0) > FAST_LIMIT,
      counts, setState, stop, get state() { return state; },
    };
  }

  function makeLink(wire, prefix, close) {
    return {
      send(message, { reliable = true, json = JSON.stringify(message) } = {}) {
        if (reliable) encode(json, text => wire.put(prefix + text));
        else if (json.length > PIECE || wire.busy()) wire.counts.dropped++;
        else wire.put(prefix + 'f' + json);
      },
      close, stats: () => ({ ...wire.counts }), get state() { return wire.state; },
    };
  }

  // ── Host ──────────────────────────────────────────────────────────────
  function host(code, { onInfo, onGuest, onMessage, onGone, onState }) {
    const match = /^(\d{1,5})-([\w-]{20,})$/.exec(String(code).trim());
    if (!match || Number(match[1]) > 65535) throw new Error('That is not a server code. Copy it from the server window.');
    const guests = new Map(); // number -> decoder
    const clear = () => { for (const number of Array.from(guests.keys())) { guests.delete(number); onGone(number); } };
    const wire = openSocket('ws://127.0.0.1:' + match[1], { host: match[2] }, {
      onState(state, note) { if (state !== 'open') clear(); onState(state, note); },
      onText(text) { const at = text.indexOf('|'); guests.get(Number(text.slice(0, at)))?.(text.slice(at + 1)); },
      onControl(about) {
        if (about.ready) { onInfo({ url: about.url || null, token: about.token }); if (wire.state !== 'open') wire.setState('open'); }
        if (about.joined) {
          const number = about.joined;
          guests.set(number, createDecoder(message => onMessage(number, message)));
          onGuest(number, makeLink(wire, number + '|', () => { wire.put(number + '|!'); if (guests.delete(number)) onGone(number); }));
        }
        if (about.left && guests.delete(about.left)) onGone(about.left);
      },
    });
    return { stop() { wire.stop(); clear(); }, get state() { return wire.state; } };
  }

  // ── Guest ─────────────────────────────────────────────────────────────
  const INVITE_KIND = 'server';
  function makeInvite(url, token) { return btoa(JSON.stringify([1, INVITE_KIND, url, token])).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function readInvite(text) { // null when it is some other kind of invite.
    try {
      const [version, kind, url, token] = JSON.parse(atob(String(text).trim().split('#').pop().replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/')));
      if (version !== 1 || kind !== INVITE_KIND || typeof token !== 'string') return null;
      const address = new URL(url), here = /^(localhost|127\.0\.0\.1)$/.test(address.hostname);
      if (address.protocol !== 'https:' && !(here && address.protocol === 'http:')) return null;
      address.protocol = address.protocol === 'https:' ? 'wss:' : 'ws:'; address.hash = '';
      return { address: address.href, token };
    } catch (_) { return null; }
  }

  function join(invite, { onMessage, onState }) {
    const { address, token } = typeof invite === 'string' ? readInvite(invite) : invite;
    // Lets the server drop this page's previous connection at once when it comes back after an interruption.
    const resume = Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    let decode = null;
    const wire = openSocket(address, { guest: token, resume }, {
      onState(state, note) { decode = createDecoder(onMessage); onState(state, note); },
      onText(text) { decode(text); },
      onControl(about) { if (about.host === true) wire.setState('open'); else if (about.host === false) wire.setState('waiting', 'Connected. Waiting for the host’s game…'); },
    });
    return makeLink(wire, '', () => wire.stop());
  }

  window.CoopRelay = Object.freeze({ host, join, makeInvite, readInvite });
})();
