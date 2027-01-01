// CoopRtc: a direct connection between two computers for co-op (see "Online co-op" in MULTIPLAYER.md).
// No game server and no lobby service: the host makes an invite code, the guest answers with a reply code, the players
// pass both on themselves (chat, mail). Used by the host's game (js/coop-online.js) and the join page (js/coop-join-page.js).
//
//   Link      one connection: send(message, { reliable }), onMessage, onState; big messages are cut up and queued
//   codes     everything the other side needs to connect, in a few hundred characters
//   clean()   every message from another computer goes through this before anything else sees it
(() => {
  'use strict';
  // Asked once per invite what this computer's public address is. They see that address and nothing about the game.
  const STUN = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }];
  const CODE_VERSION = 1, GATHER_MS = 5000, GATHER_LIMIT_MS = 40000, ICE_NUDGE_MS = 4000;
  const PIECE = 15000;                 // Characters per packet: under 64 KB even when every one takes four bytes.
  const MAX_PIECES = 2000;             // 30 million characters; a whole world is far smaller.
  const QUEUE_HIGH = 1 << 20, QUEUE_LOW = 1 << 18, FAST_LIMIT = 1 << 16;
  const MAX_DEPTH = 40, MAX_NODES = 600000, MAX_TEXT = 400000;

  // ── Data from another computer ────────────────────────────────────────
  const BAD_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
  const ADDRESS = /^\s*(?:(?:[a-z][a-z0-9+.-]*:)?[\\/]{2}|(?:javascript|vbscript|data|blob|file|filesystem):)/i, PICTURE = /^data:image\/(?:png|jpeg|webp);base64,[a-z0-9+/=]*$/i;
  // Plain data only. Text cannot become markup, and cannot make this browser load something from elsewhere.
  function clean(value, { text = false } = {}) {
    let nodes = 0;
    const words = raw => {
      const s = raw.length > MAX_TEXT && !PICTURE.test(raw) ? raw.slice(0, MAX_TEXT) : raw;
      if (!text && ADDRESS.test(s) && !PICTURE.test(s)) return '';
      return s.replace(/</g, '‹').replace(/>/g, '›');
    };
    const walk = (v, depth) => {
      if (++nodes > MAX_NODES || depth > MAX_DEPTH) throw new Error('A message from the other computer was too large.');
      if (typeof v === 'string') return words(v);
      if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
      if (typeof v === 'boolean' || v === null) return v;
      if (Array.isArray(v)) return v.map(item => walk(item, depth + 1));
      if (typeof v !== 'object') return null;
      const out = {};
      for (const key of Object.keys(v)) if (!BAD_KEYS.has(key)) out[words(key)] = walk(v[key], depth + 1);
      return out;
    };
    return walk(value, 0);
  }

  // ── Codes ─────────────────────────────────────────────────────────────
  const toBase64Url = bytes => btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const fromBase64Url = text => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
  const line = (sdp, name) => sdp.match(new RegExp('^a=' + name + ':(.*)$', 'm'))?.[1].trim() || '';

  function packCode(kind, id, sdp) {
    const print = line(sdp, 'fingerprint').replace(/^sha-256 /i, '');
    const routes = Array.from(sdp.matchAll(/^a=candidate:\S+ 1 udp (\d+) (\S+) (\d+) typ (host|srflx|prflx)/gim), m => [m[4][0] === 'h' ? 0 : 1, m[2], Number(m[3]), Number(m[1])]);
    if (!print || !routes.length) throw new Error('This browser found no way to connect. Check that you are online.');
    const body = [CODE_VERSION, kind, id, line(sdp, 'ice-ufrag'), line(sdp, 'ice-pwd'), toBase64Url(Uint8Array.from(print.split(':'), h => parseInt(h, 16))), line(sdp, 'mid') || '0', routes.slice(0, 12)];
    return toBase64Url(new TextEncoder().encode(JSON.stringify(body)));
  }

  // Accepts a bare code or a whole invite link. Every field is checked, because it ends up inside an SDP text.
  function unpackCode(text, kind) {
    const wrong = () => new Error(kind === 'invite' ? 'That is not an invite link. Ask the host to copy it again.' : 'That is not a reply code. Ask your friend to copy it again.');
    let body;
    try { body = JSON.parse(new TextDecoder().decode(fromBase64Url(String(text).trim().split('#').pop().replace(/\s+/g, '')))); } catch (_) { throw wrong(); }
    if (!Array.isArray(body) || body[1] !== kind) throw wrong();
    if (body[0] !== CODE_VERSION) throw new Error('You run different versions of the game. Use the host’s newest link.');
    const [, , id, ufrag, pwd, print, mid, routes] = body, word = /^[\w+/=-]{1,256}$/;
    const okRoute = r => Array.isArray(r) && /^[\w.:-]{1,100}$/.test(r[1]) && Number.isInteger(r[2]) && r[2] > 0 && r[2] < 65536 && Number.isInteger(r[3]);
    if (![id, ufrag, pwd, print, mid].every(v => typeof v === 'string' && word.test(v)) || !Array.isArray(routes) || !routes.every(okRoute)) throw wrong();
    const candidates = routes.map(([type, address, port, priority], i) => `candidate:${i + 1} 1 udp ${priority} ${address} ${port} typ ${type ? 'srflx raddr 0.0.0.0 rport 0' : 'host'}`);
    const sdp = ['v=0', 'o=- 1 2 IN IP4 127.0.0.1', 's=-', 't=0 0', 'a=group:BUNDLE ' + mid, 'm=application 9 UDP/DTLS/SCTP webrtc-datachannel', 'c=IN IP4 0.0.0.0',
      'a=ice-ufrag:' + ufrag, 'a=ice-pwd:' + pwd, 'a=ice-options:trickle', 'a=fingerprint:sha-256 ' + Array.from(fromBase64Url(print), b => b.toString(16).padStart(2, '0').toUpperCase()).join(':'),
      'a=setup:' + (kind === 'invite' ? 'actpass' : 'active'), 'a=mid:' + mid, 'a=sctp-port:5000', 'a=max-message-size:262144', ''].join('\r\n');
    return { id, mid, sdp, candidates };
  }

  // Waits for the address lookup, but not for ever: with something to offer after a few seconds, that has to do. A busy
  // game can be slow to hear about even the first address.
  function gathered(pc) {
    const startedAt = performance.now();
    return new Promise(resolve => {
      const timer = setInterval(() => {
        const waited = performance.now() - startedAt;
        if (pc.iceGatheringState !== 'complete' && waited < GATHER_LIMIT_MS && (waited < GATHER_MS || !/^a=candidate:/m.test(pc.localDescription?.sdp || ''))) return;
        clearInterval(timer); resolve();
      }, 100);
    });
  }

  // ── One connection ────────────────────────────────────────────────────
  function makeLink(pc, { onMessage, onState }) {
    const counts = { sent: 0, received: 0, bytesSent: 0, bytesReceived: 0, dropped: 0 }, queue = [];
    let solid = null, fast = null, state = 'waiting', partial = null, serial = 0, nudge = 0;

    function setState(next) { if (state === next || state === 'closed') return; state = next; if (next !== 'waiting') clearInterval(nudge); onState?.(next); }
    function refresh() { if (solid?.readyState === 'open' && fast?.readyState === 'open') setState('open'); }
    function close() { if (state === 'closed') return; setState('closed'); queue.length = 0; try { pc.close(); } catch (_) {} }

    function deliver(json) {
      let message;
      try { const raw = JSON.parse(json); message = clean(raw, { text: raw?.type === 'chat' }); } catch (error) { console.warn('[coop] unreadable message', error); return; }
      counts.received++;
      onMessage(message);
    }
    function receive(data) { // '0' + whole, or '1' + serial,index,count, + piece
      if (typeof data !== 'string' || data.length > PIECE + 100) return;
      counts.bytesReceived += data.length;
      if (data[0] === '0') { deliver(data.slice(1)); return; }
      const head = /^1(\d+),(\d+),(\d+),/.exec(data);
      if (!head) return;
      const [id, index, total] = [Number(head[1]), Number(head[2]), Number(head[3])];
      if (index === 0) partial = total <= MAX_PIECES ? { id, total, parts: [] } : null;
      if (!partial || partial.id !== id || partial.parts.length !== index) { partial = null; return; }
      partial.parts.push(data.slice(head[0].length));
      if (partial.parts.length === partial.total) { const json = partial.parts.join(''); partial = null; deliver(json); }
    }
    function drain() { while (queue.length && solid?.readyState === 'open' && solid.bufferedAmount < QUEUE_HIGH) { const packet = queue.shift(); counts.bytesSent += packet.length; solid.send(packet); } }

    function useChannel(channel) {
      if (channel.label === 'solid') { solid = channel; channel.bufferedAmountLowThreshold = QUEUE_LOW; channel.onbufferedamountlow = drain; }
      else if (channel.label === 'fast') fast = channel;
      else { channel.close(); return; }
      channel.onopen = refresh; channel.onclose = close;
      channel.onmessage = event => receive(event.data);
      refresh();
    }
    pc.addEventListener('connectionstatechange', () => { if (pc.connectionState === 'closed' || (pc.connectionState === 'failed' && state === 'open')) close(); });
    pc.addEventListener('datachannel', event => useChannel(event.channel));

    return {
      useChannel, close, stats: () => ({ ...counts, queued: queue.length }),
      get state() { return state; },
      // The guest starts looking long before the host has pasted the reply. Browsers give up after a while, so remind them.
      keepTrying(candidates) {
        const add = () => { for (const candidate of candidates) pc.addIceCandidate({ candidate: candidate.candidate, sdpMid: candidate.mid }).catch(() => {}); };
        add(); nudge = setInterval(add, ICE_NUDGE_MS);
      },
      send(message, { reliable = true, json = null } = {}) {
        if (state !== 'open') return false;
        const text = json ?? JSON.stringify(message);
        if (!reliable && text.length < PIECE) {
          if (fast.bufferedAmount > FAST_LIMIT) { counts.dropped++; return false; } // A newer one is coming anyway.
          counts.sent++; counts.bytesSent += text.length; fast.send('0' + text);
          return true;
        }
        counts.sent++;
        if (text.length < PIECE) queue.push('0' + text);
        else {
          const id = ++serial, pieces = [];
          for (let at = 0; at < text.length;) {
            let end = Math.min(text.length, at + PIECE);
            if (end < text.length && (text.charCodeAt(end - 1) & 0xfc00) === 0xd800) end--; // Never cut an emoji in half.
            pieces.push(text.slice(at, end)); at = end;
          }
          pieces.forEach((piece, i) => queue.push(`1${id},${i},${pieces.length},` + piece));
        }
        drain();
        return true;
      },
    };
  }

  const newConnection = () => {
    if (typeof RTCPeerConnection !== 'function') throw new Error('This browser cannot make direct connections.');
    return new RTCPeerConnection({ iceServers: STUN });
  };

  // Host: { code, link, accept(replyCode) }
  async function invite(handlers) {
    const pc = newConnection(), link = makeLink(pc, handlers), id = toBase64Url(crypto.getRandomValues(new Uint8Array(6)));
    link.useChannel(pc.createDataChannel('solid'));
    link.useChannel(pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 }));
    await pc.setLocalDescription(await pc.createOffer());
    await gathered(pc);
    return {
      id, link, code: packCode('invite', id, pc.localDescription.sdp),
      async accept(replyText) {
        const reply = unpackCode(replyText, 'reply');
        if (reply.id !== id) throw new Error('That reply belongs to another invite.');
        await pc.setRemoteDescription({ type: 'answer', sdp: reply.sdp });
        link.keepTrying(reply.candidates.map(candidate => ({ candidate, mid: reply.mid })));
      },
    };
  }

  // Guest: { code, link }
  async function answer(inviteText, handlers) {
    const offer = unpackCode(inviteText, 'invite'), pc = newConnection(), link = makeLink(pc, handlers);
    await pc.setRemoteDescription({ type: 'offer', sdp: offer.sdp });
    await pc.setLocalDescription(await pc.createAnswer());
    await gathered(pc);
    const code = packCode('reply', offer.id, pc.localDescription.sdp);
    link.keepTrying(offer.candidates.map(candidate => ({ candidate, mid: offer.mid })));
    return { code, link };
  }

  window.CoopRtc = Object.freeze({ invite, answer, clean, packCode, unpackCode, makeLink });
})();
