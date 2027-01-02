// The join page (coop.html): holds the connection to the host and runs the joined game inside itself, so the game can reload
// (making a new farmer does) without losing the connection. See "Online co-op" in MULTIPLAYER.md.
//
// The framed game is the same ?coop=join page as in two-window co-op. It finds window.parent.HobunjiOnlineJoin:
//   install(shadow)     called by js/coop-guest-sandbox.js: puts the host's world into the game's private copy of the saves
//   connect(receive)    called by js/coop-transport.js: messages from the host; returns send(message, { reliable })
// The guest's farmer is written back to this browser's own saves here, and only the farmer: the world stays the host's.
(() => {
  'use strict';
  const META_KEY = 'hobunjiSaveMeta', CONNECT_HELP_MS = 45000, ASK_AGAIN_MS = 3000, LAST_SAVE_MS = 500;
  const $ = id => document.getElementById(id);
  const own = (() => { try { return JSON.parse(localStorage.getItem(META_KEY)) || {}; } catch (_) { return {}; } })();
  const arrived = new Map((own.characters || []).map(character => [character.id, character])); // As they were when this page opened.
  let link = null, toGame = null, pack = null, helpTimer = 0, lastFromHost = null, leaving = false, atServer = false, askTimer = 0;

  function show(step, note = '') {
    for (const section of document.querySelectorAll('[data-step]')) section.hidden = section.dataset.step !== step;
    $('joinPanel').hidden = step === 'playing';
    $('joinNote').textContent = note;
  }
  // Tell the game at once that the host is gone, so that it says hello again over the next connection.
  function hostGone() { if (lastFromHost) toGame?.({ v: lastFromHost.v, type: 'bye', from: lastFromHost.from, role: 'host' }); lastFromHost = null; }
  function joinServer(invite) { // Comes back by itself, so there is nothing to type and nothing to send back.
    const old = link; link = null;
    if (old) { old.close(); hostGone(); }
    show('working', 'Connecting…');
    let made = null;
    made = window.CoopRelay.join(invite, {
      onMessage: message => { if (link === made) fromHost(message); },
      onState: (state, text) => { if (made && link !== made) return; atServer = true; if (state === 'open') onState('open'); else { hostGone(); if (state === 'refused') fail(text); else if (!pack) show('working', text || 'Connecting…'); } },
    });
    link = made;
  }
  const fail = error => { clearTimeout(helpTimer); show('invite', String(error?.message || error)); };

  async function start(inviteText) {
    try {
      const server = window.CoopRelay.readInvite(inviteText);
      if (server) { joinServer(server); return; }
      atServer = false;
      const old = link; link = null; // First, or its closing would count as a lost connection.
      if (old) { old.close(); hostGone(); }
      show('working', 'Making your reply code…');
      let made = null;
      made = await window.CoopRtc.answer(inviteText, { onMessage: message => { if (made && link !== made.link) return; fromHost(message); }, onState: state => { if (!made || link !== made.link) return; onState(state); } });
      link = made.link;
      $('joinReply').value = made.code; $('joinCopy').textContent = 'Copy reply code';
      show('reply');
    } catch (error) { fail(error); }
  }

  const askWorld = () => link?.send({ online: 'world?', own: (own.characters || []).map(({ id, playerId }) => ({ id, playerId })) });

  function onState(state) {
    clearTimeout(helpTimer);
    if (state === 'open') {
      if (pack) { show('playing'); return; } // Reconnected: the game is still there and says hello by itself.
      show('working', 'Connected. Getting the world…');
      askWorld();
    } else if (state === 'closed' && !leaving) { link = null; hostGone(); fail('The connection to the host was lost. Ask for a new invite link to go on where you were.'); }
  }

  function fromHost(message) {
    if (message?.online === 'no') {
      if (!atServer) { fail(message.note); return; }
      show('working', 'Connected. The host is not in their world yet…'); // They may just be loading: keep asking.
      clearTimeout(askTimer); askTimer = setTimeout(() => { if (!pack) askWorld(); }, ASK_AGAIN_MS);
      return;
    }
    if (message?.online === 'world') {
      if (pack || !message.world?.id) return;
      pack = message;
      const frame = document.createElement('iframe');
      frame.id = 'joinGame'; frame.title = 'Hobunji Hollow';
      frame.allow = 'fullscreen; gamepad; autoplay; clipboard-write; screen-wake-lock';
      const mine = new URLSearchParams(location.search); mine.set('coop', 'join'); // Game options on the join link still count.
      frame.src = 'index.html?' + mine;
      document.body.append(frame); frame.focus();
      show('playing');
      return;
    }
    if (message?.role === 'host') { lastFromHost = message; toGame?.(message); }
  }

  // ── For the framed game ───────────────────────────────────────────────
  function install(shadow) {
    const { world, storage = {}, people = [] } = structuredClone(pack);
    for (const [key, { json, text, part }] of Object.entries(storage)) {
      if (part !== undefined) { let all = {}; try { all = JSON.parse(shadow.get(key)) || {}; } catch (_) {} all[world.id] = part; shadow.set(key, JSON.stringify(all)); }
      else shadow.set(key, json !== undefined ? JSON.stringify(json) : String(text ?? ''));
    }
    const characters = (own.characters || []).filter(c => c.id !== world.ownerCharacterId), ids = new Set(characters.map(c => c.id));
    shadow.set(META_KEY, JSON.stringify({ version: own.version || 1, characters: [...characters, ...people.filter(c => !ids.has(c.id))], worlds: [world] }));
  }

  function connect(receive) {
    toGame = receive;
    return (message, options) => { if (message?.m?.k === 'w:save') keepFarmer(message.m.character); link?.send(message, options); };
  }

  function keepFarmer(character) {
    if (!character?.id || character.coopHostOnly) return;
    try {
      const meta = JSON.parse(localStorage.getItem(META_KEY)) || { version: 1, characters: [], worlds: [] };
      meta.characters ||= [];
      const index = meta.characters.findIndex(entry => entry.id === character.id);
      if (index < 0) meta.characters.push(character); else meta.characters[index] = character;
      window.CoopKeptFarmers.keep(character, arrived.get(character.id)); // First: a save folder would bring the earlier farmer back.
      localStorage.setItem(META_KEY, JSON.stringify(meta));
      const at = (own.characters ||= []).findIndex(entry => entry.id === character.id); // So a reloaded game starts from here.
      if (at < 0) own.characters.push(character); else own.characters[at] = character;
    } catch (error) { console.warn('[coop] could not keep the farmer in this browser', error); }
  }

  // To the player's own farm. The farmer's last save goes out first, to the host and into this browser.
  function sendLastSave() { try { $('joinGame')?.contentWindow?.CoopWorld?.leaving?.(); } catch (_) {} }
  function leave() {
    if (leaving) return;
    sendLastSave();
    leaving = true;
    setTimeout(() => {
      try { $('joinGame')?.contentWindow?.HobunjiBrowserSafety?.allowNextUnload?.(); } catch (_) {}
      location.href = 'index.html' + location.search;
    }, pack ? LAST_SAVE_MS : 0);
  }
  // The desktop app, before it closes or restarts this window (desktop/close-save.cjs).
  async function saveBeforeClose() { if (!pack) return; sendLastSave(); await new Promise(done => setTimeout(done, LAST_SAVE_MS)); }

  window.HobunjiOnlineJoin = Object.freeze({ install, connect, leave, saveBeforeClose, debug: () => ({ state: link?.state || 'none', hasWorld: !!pack, ...link?.stats() }) });

  window.addEventListener('DOMContentLoaded', () => {
    $('joinBack').addEventListener('click', leave);
    $('joinStart').addEventListener('click', () => start($('joinInvite').value));
    $('joinCopy').addEventListener('click', async () => {
      clearTimeout(helpTimer);
      try { await navigator.clipboard.writeText($('joinReply').value); $('joinCopy').textContent = 'Copied'; } catch (_) { $('joinReply').select(); $('joinNote').textContent = 'Press Ctrl+C to copy the code.'; }
      helpTimer = setTimeout(() => { $('joinNote').textContent = 'Still waiting. The host has to paste your code and press Connect. If they did, one of your networks may block direct connections.'; }, CONNECT_HELP_MS);
    });
    if (location.hash.length > 1) { $('joinInvite').value = location.href; start(location.hash); } else show('invite');
  });
  window.addEventListener('beforeunload', event => { // Asking first also gives the last save time to get out.
    if (leaving || !pack || link?.state !== 'open') return;
    sendLastSave();
    event.preventDefault(); event.returnValue = '';
  });
  window.addEventListener('pagehide', () => { leaving = true; });
})();
