// CoopOnline: the host's side of online co-op, inside the host's own game (see "Online co-op" in MULTIPLAYER.md).
// Adds direct connections (js/coop-webrtc.js) and friends on the host's own server (js/coop-relay.js) to the two-window channel, so js/coop-session.js sees one transport; gives a
// joining computer a copy of this world; and owns the invite window in Settings.
(() => {
  'use strict';
  const MAX_INVITES = 3, CONNECT_MS = 45000;
  const SERVER_CODE_KEY = 'hobunjiCoopServerCode', HOSTING_KEY = 'hobunjiCoopServerHosting'; // The code for next time; and (this tab only) that it was hosting, so a reload goes on.
  const META_KEY = 'hobunjiSaveMeta';
  const SKIP_KEYS = /^(hobunjiCoopServer|hobunjiSaveCheckpoint|hobunjiSaveMeta$|hobunjiPlayerProfile$|hobunjiPlayerChat)/i;
  // What other members' households need in every window. The rest of a member's record is between them and the host.
  const HOUSEHOLD_FIELDS = ['visiting', 'residence', 'departure', 'joinedAt', 'displacedHousehold', 'romanceState', 'cookingState', 'npcFarmPlotState', 'doorstepVisitState'];
  const HOST_ONLY_WORLD_FIELDS = ['shippingStock', 'pendingSupplyOrders'];

  const connections = new Map(); // invite id -> { invite, link, peerId, state }
  let onGuestMessage = null;     // Set while a hosting session is open.
  let onChange = null, dialog = null;
  let server = null, serverInfo = { state: 'off', note: '', url: null };

  const plain = value => !!value && typeof value === 'object' && !Array.isArray(value);
  const parse = text => { try { return JSON.parse(text); } catch (_) { return undefined; } };
  const changed = () => onChange?.();

  // ── Transport ─────────────────────────────────────────────────────────
  // One shape for the session: the two-window channel plus every connected computer.
  function attach(local, onMessage) {
    onGuestMessage = onMessage;
    return {
      kind: 'hub',
      send(message, options = {}) {
        local.send(message, options);
        const target = message.to || message.for || null;
        let json = null;
        for (const connection of connections.values()) {
          if (!connection.peerId || (target && target !== connection.peerId)) continue;
          json ??= JSON.stringify(message);
          connection.link.send(message, { reliable: options.reliable !== false, json });
        }
      },
      close() { onGuestMessage = null; local.close(); if (!starting) stopServer(); for (const connection of connections.values()) connection.peerId = null; },
      stats: () => ({ ...local.stats(), online: Array.from(connections.values(), ({ state, peerId, link }) => ({ state, peerId, ...link.stats() })) }),
    };
  }

  function receive(connection, message) {
    if (!plain(message)) return;
    if (message.online === 'world?') { giveWorld(connection, message); return; }
    if (!onGuestMessage || message.role !== 'join' || typeof message.from !== 'string' || message.from.length > 60) return;
    if (message.from !== connection.peerId) { // One computer speaks for one player. A reloaded game comes back under a new id.
      if (message.type !== 'hello' || Array.from(connections.values()).some(other => other.peerId === message.from && other.state === 'open')) return;
      const old = connection.peerId;
      connection.peerId = message.from;
      if (old) onGuestMessage({ v: message.v, type: 'bye', from: old, role: 'join' });
    }
    if (message.by !== undefined) message.by = connection.peerId;
    onGuestMessage(message);
  }

  function drop(connection) {
    connections.delete(connection.id);
    if (connection.peerId) onGuestMessage?.({ v: connection.version, type: 'bye', from: connection.peerId, role: 'join' });
    changed();
  }

  // ── The world for a joining computer ──────────────────────────────────
  // `own`: the farmers on that computer, as [{ id, playerId }]. A farmer's own record is only given to who has their playerId.
  function packWorld(own) {
    const worldId = window.__hobunjiPlayerProfile?.worldId, meta = parse(localStorage.getItem(META_KEY)), world = meta?.worlds?.find(entry => entry.id === worldId);
    if (!world) throw new Error('The host’s world is not loaded yet.');
    const owns = id => id !== world.ownerCharacterId && own.some(entry => entry?.id === id && entry.playerId && entry.playerId === meta.characters?.find(c => c.id === id)?.playerId);
    const members = {};
    for (const [id, member] of Object.entries(world.members || {})) members[id] = owns(id) ? member : Object.fromEntries(HOUSEHOLD_FIELDS.filter(name => member?.[name] !== undefined).map(name => [name, member[name]]));
    const shared = { ...world, members };
    for (const name of HOST_ONLY_WORLD_FIELDS) delete shared[name];
    const storage = {};
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (SKIP_KEYS.test(key)) continue;
      const value = parse(localStorage.getItem(key));
      if (key.includes(worldId)) storage[key] = value === undefined ? { text: localStorage.getItem(key) } : { json: value };
      else if (plain(value) && Object.hasOwn(value, worldId)) storage[key] = { part: value[worldId] };
    }
    const people = (meta.characters || []).filter(c => members[c.id]).map(({ id, nickname, appearance, species }) => ({ id, nickname, appearance, species, coopHostOnly: true }));
    return { world: shared, storage, people };
  }

  function giveWorld(connection, message) {
    try {
      if (window.__hobunjiGameStarted !== true || !onGuestMessage) throw new Error('The host has to be in their world and hosting. Try again in a moment.');
      window.CoopWorld?.saveNow?.();
      connection.link.send({ online: 'world', ...packWorld(Array.isArray(message.own) ? message.own.slice(0, 200) : []) });
    } catch (error) { connection.link.send({ online: 'no', note: String(error?.message || error) }); }
  }

  // The desktop app's pages have no web address, so its links lead to the public copy of the game, which any browser opens.
  const PUBLIC_GAME = 'https://oolnokk.github.io/HobunjiHollowUnity/';
  function joinAddress(code) {
    const here = window.location.href.split(/[?#]/)[0];
    return new URL('coop.html#' + code, /^https?:/.test(here) ? here : PUBLIC_GAME).href;
  }

  // ── Invites ───────────────────────────────────────────────────────────
  async function invite() {
    if (window.HobunjiCoopGuest) throw new Error('Only the host can invite.');
    for (const connection of connections.values()) if (connection.state === 'waiting' && !connection.accepted) connection.link.close(); // One unanswered invite at a time.
    if (connections.size >= MAX_INVITES) throw new Error('The game is full.');
    const connection = { id: '', link: null, peerId: null, state: 'waiting', version: 0 };
    const made = await window.CoopRtc.invite({
      onMessage: message => { connection.version = message?.v ?? connection.version; receive(connection, message); },
      onState: state => { connection.state = state; if (state === 'closed') drop(connection); else changed(); },
    });
    connection.id = made.id; connection.link = made.link; connection.accept = made.accept;
    connections.set(made.id, connection);
    if (window.CoopSession.getStatus().role !== 'host') window.CoopSession.host();
    changed();
    return { id: made.id, url: joinAddress(made.code) };
  }

  async function accept(replyText) {
    const { id } = window.CoopRtc.unpackCode(replyText, 'reply'), connection = connections.get(id);
    if (!connection) throw new Error('That reply belongs to an older invite. Make a new one.');
    await connection.accept(replyText);
    connection.accepted = true;
    setTimeout(() => { if (connection.state === 'waiting') connection.link.close(); }, CONNECT_MS);
    return id;
  }

  // ── The host's own server ─────────────────────────────────────────────
  // Everybody who comes in there is one more connection, with the same rules as a direct one.
  let starting = false; // Turning hosting on ends an earlier session first; that must not end the server connection.
  function startServer(code) {
    if (window.HobunjiCoopGuest) throw new Error('Only the host can invite.');
    stopServer();
    const say = next => { serverInfo = { ...serverInfo, ...next }; changed(); };
    const relay = window.CoopRelay.host(code, {
      onInfo: ({ url, token }) => {
        localStorage.setItem(SERVER_CODE_KEY, String(code).trim());
        try { sessionStorage.setItem(HOSTING_KEY, '1'); } catch (_) {}
        say({ url: url ? joinAddress(window.CoopRelay.makeInvite(url, token)) : null });
      },
      onGuest: (number, link) => { connections.set('server-' + number, { id: 'server-' + number, link, peerId: null, state: 'open', version: 0 }); changed(); },
      onMessage: (number, message) => { const connection = connections.get('server-' + number); if (connection) { connection.version = message?.v ?? connection.version; receive(connection, message); } },
      onGone: number => { const connection = connections.get('server-' + number); if (connection) { connection.state = 'closed'; drop(connection); } },
      onState: (state, note) => { say({ state, note, url: state === 'open' ? serverInfo.url : null }); if (state === 'refused') try { sessionStorage.removeItem(HOSTING_KEY); } catch (_) {} },
    });
    server = relay;
    if (window.CoopSession.getStatus().role !== 'host') { starting = true; try { window.CoopSession.host(); } finally { starting = false; } }
  }
  function stopServer() {
    const old = server; server = null;
    old?.stop();
    serverInfo = { state: 'off', note: '', url: null };
    try { sessionStorage.removeItem(HOSTING_KEY); } catch (_) {}
    changed();
  }
  const savedCode = () => localStorage.getItem(SERVER_CODE_KEY) || '';

  // ── Invite window ─────────────────────────────────────────────────────
  function el(tag, style, props = {}) { const node = Object.assign(document.createElement(tag), props); node.style.cssText = style; return node; }
  const BUTTON = 'padding:9px 14px;border:0;border-radius:8px;background:#f8d890;color:#1d3027;font:600 15px system-ui;cursor:pointer';
  const FIELD = 'width:100%;box-sizing:border-box;margin:6px 0;padding:8px;border:1px solid #6f8a7c;border-radius:8px;background:#12201a;color:#fff;font:13px/1.4 ui-monospace,monospace;resize:vertical';

  function openDialog() {
    dialog?.remove();
    const back = dialog = el('div', 'position:fixed;inset:0;z-index:2147483100;background:rgba(0,0,0,.6);display:flex;padding:14px;overflow:auto');
    const card = el('div', 'margin:auto;width:min(480px,100%);box-sizing:border-box;padding:18px;border-radius:14px;background:#1d3027;color:#fff;font:15px/1.5 system-ui', { id: 'coopInviteDialog' });
    card.setAttribute('role', 'dialog'); card.setAttribute('aria-label', 'Invite a friend');
    for (const type of ['keydown', 'keyup', 'keypress', 'pointerdown', 'wheel']) back.addEventListener(type, event => event.stopPropagation()); // Typing here is not playing.
    const note = el('p', 'min-height:1.5em;margin:10px 0 0;color:#f8d890', { id: 'coopInviteNote' }), close = el('button', BUTTON + ';background:#3c5549;color:#fff', { type: 'button', textContent: 'Close' });
    note.setAttribute('role', 'status');
    const say = error => { note.textContent = String(error?.message || error); };
    const ways = el('div', 'display:flex;gap:8px;margin:0 0 12px;flex-wrap:wrap'), body = el('div', '');
    const panels = { server: serverPanel, direct: directPanel }, buttons = {};
    function choose(way) {
      for (const [name, button] of Object.entries(buttons)) { button.setAttribute('aria-pressed', String(name === way)); button.style.background = name === way ? '#f8d890' : '#3c5549'; button.style.color = name === way ? '#1d3027' : '#fff'; }
      onChange = null; note.textContent = ''; body.replaceChildren();
      panels[way](body, say);
    }
    for (const [way, text] of [['server', 'My own server'], ['direct', 'Without a server']]) { buttons[way] = el('button', BUTTON, { type: 'button', textContent: text, id: 'coopWay-' + way }); buttons[way].onclick = () => choose(way); ways.append(buttons[way]); }
    close.onclick = () => { back.remove(); if (dialog === back) { dialog = null; onChange = null; } };
    card.append(el('h2', 'margin:0 0 8px;font-size:20px', { textContent: 'Play online with a friend' }), ways, body, note,
      el('p', 'margin:12px 0;font-size:13px;color:#c9d6cf', { textContent: 'You can switch to another window while you play together: the game keeps going, and nothing hunts you meanwhile.' }), close);
    back.append(card); document.body.append(back);
    choose(savedCode() ? 'server' : 'direct');
  }

  function copyButton(field, say) {
    const copy = el('button', BUTTON, { type: 'button', textContent: 'Copy link', disabled: true });
    copy.onclick = async () => { try { await navigator.clipboard.writeText(field.value); copy.textContent = 'Copied'; } catch (_) { field.select(); say('Press Ctrl+C to copy the link.'); } };
    return copy;
  }

  // One link for everybody, which goes on working.
  function serverPanel(body, say) {
    const code = el('input', FIELD, { id: 'coopServerCode', type: 'password', autocomplete: 'off', placeholder: '8790-…', value: savedCode() }), connect = el('button', BUTTON, { type: 'button', id: 'coopServerConnect' });
    const link = el('textarea', FIELD, { id: 'coopServerLink', readOnly: true, rows: 3 }), copy = copyButton(link, say);
    body.append(
      el('p', 'margin:0', { textContent: '1. Start the Hobunji server on this computer and paste the server code it shows. Once is enough: the game remembers it.' }), code, connect,
      el('p', 'margin:14px 0 0', { textContent: '2. Send this link to your friends. It is the same for everybody, and works until the server is restarted.' }), link, copy);
    connect.onclick = () => { if (server && serverInfo.state !== 'refused') { stopServer(); return; } try { startServer(code.value); } catch (error) { say(error); } };
    onChange = () => {
      const { state, url } = serverInfo, on = state !== 'off' && state !== 'refused';
      connect.textContent = on ? 'Disconnect' : 'Connect';
      code.disabled = on;
      if (link.value !== (url || '')) { link.value = url || ''; copy.textContent = 'Copy link'; }
      copy.disabled = !url;
      const friends = Array.from(connections.values()).filter(connection => connection.id.startsWith('server-')).length;
      say(state === 'off' ? '' : state === 'open' ? (!url ? 'Connected. The server has no address for friends yet; its window says why.' : friends ? `Connected. Friends here: ${friends}.` : 'Connected. Waiting for friends.')
        : serverInfo.note || 'Looking for the server… If the browser asks whether this page may reach this device or local network, allow it.');
    };
    onChange();
    if (!server && savedCode()) connect.onclick();
  }

  function directPanel(body, say) {
    const link = el('textarea', FIELD, { id: 'coopInviteLink', readOnly: true, rows: 3, value: 'Making an invite…' }), copy = copyButton(link, say);
    const reply = el('textarea', FIELD, { id: 'coopInviteReply', rows: 3, placeholder: 'Paste their reply code here' }), connect = el('button', BUTTON, { type: 'button', id: 'coopInviteConnect', textContent: 'Connect' });
    body.append(
      el('p', 'margin:0', { textContent: '1. Send this link to one friend. It works once, and only while your game stays open.' }), link, copy,
      el('p', 'margin:14px 0 0', { textContent: '2. They get a reply code. Paste it here.' }), reply, connect,
      el('p', 'margin:12px 0 0;font-size:13px;color:#c9d6cf', { textContent: 'The link and the code contain your internet addresses, so only send them to each other.' }));
    let id = null, done = false;
    connect.onclick = async () => { try { id = await accept(reply.value); say('Connecting… this can take half a minute.'); connect.disabled = true; } catch (error) { say(error); } };
    const mine = onChange = () => {
      const state = id && connections.get(id)?.state;
      if (done || !id || !connect.disabled) return;
      if (state === 'open') { done = true; say('Connected! They are now choosing a farmer.'); }
      else if (!state) { say('The connection failed. Make a new invite; if it keeps failing, one of your networks blocks direct connections.'); connect.disabled = false; }
    };
    invite().then(made => { link.value = made.url; copy.disabled = false; }, error => { link.value = ''; if (onChange === mine) say(error); });
  }

  // A reloaded game goes on hosting by itself; friends at the server are still there.
  function resume() {
    let hosting = false;
    try { hosting = sessionStorage.getItem(HOSTING_KEY) === '1'; } catch (_) {}
    if (hosting && savedCode() && !window.HobunjiCoopGuest) try { startServer(savedCode()); } catch (error) { console.warn('[coop] could not go back to the server', error); }
  }

  window.CoopOnline = Object.freeze({ attach, invite, accept, openDialog, packWorld, startServer, stopServer, serverStatus: () => ({ ...serverInfo }), debug: () => Array.from(connections.values(), ({ id, state, peerId, link }) => ({ id, state, peerId, ...link.stats() })) });
  const bind = () => { document.getElementById('coopInviteBtn')?.addEventListener('click', openDialog); resume(); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind, { once: true }); else bind();
})();
