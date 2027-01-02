// CoopSession: the co-op session, stage 4 (see "Two-window co-op" in MULTIPLAYER.md).
//
//   index.html?coop=host    this window hosts           index.html?coop=join    this window joins
//   &coopRoom=name          separate rooms              &coopLag=80 &coopJitter=40 &coopLoss=0.1   fake a bad connection
//
// What is shared now: who is here, where they are, what they look like, the pose they are drawn in with
// whatever they hold (js/player-pose-stream.js), chat, being downed and revived, the host's clock,
// sleep/wait votes, outdoors the creatures, companions, mounts, shots and damage (js/coop-creatures.js),
// and the farm, storage, wilderness ground, townspeople and the guest's save (js/coop-world.js). This file
// only carries the messages of those two. NOT shared: loot and chests (each player has their own), and
// creatures indoors. A remote player is `presenceOnly` (seen and voting, never a target) except
// while this window runs the creatures their window shows.
//
// Shape: a star. Guests talk only to the host; the host relays everyone to everyone. A
// BroadcastChannel would let guests hear each other directly, but an online session will not.
// A guest tab runs on a private copy of the saves (js/coop-guest-sandbox.js).
(() => {
  'use strict';

  const PROTOCOL = 7;             // Bump when messages change shape; mismatched windows refuse each other.
  const SEND_INTERVAL_MS = 50;    // Position updates, 20 per second.
  const BUSY_INTERVAL_MS = 25;    // ...and 40 while a hand or weapon is moving: a strike lasts only about 50 ms.
  const CLOCK_INTERVAL_MS = 250;  // Host clock updates: a quarter of a game minute.
  const PROFILE_INTERVAL_MS = 2000; // How often the local look is compared with what was last sent.
  const BEAT_MS = 1000;           // Keep-alive, and how often a guest looks for a host.
  const STALL_MS = 3000;          // A beat this late means that this window was held up itself.
  const HELD_POSE_MS = 1000;      // The world is drawn less often than we send (an open menu): say the last pose again for this long.
  const INTERPOLATION_MS = 120;   // Remote players are drawn this far in the past, so there is a next position to move to.
  const TIMEOUT_MS = 10000;       // Silence after which a visible window counts as gone...
  const HIDDEN_TIMEOUT_MS = 150000; // ...and a hidden one, whose timers browsers slow to one a minute.
  const BUSY_TIMEOUT_MS = 90000; // ...and one behind a loading screen: building a map can hold a window still for longer than TIMEOUT_MS.
  const SNAP_PX = 165;            // Three tiles. Longer jumps (teleport, door) are not glided across.
  const MAX_SAMPLES = 40;
  const MAX_CHAT = 300;
  const RETURN_GRACE_MS = 2000;   // Nobody can hurt a player in the first moments after their window is shown again.
  const REVIVE_TILES = 4;         // A rescuer further away than this (lag included) is not believed.
  const FRAME_ID = 'CoopSession';

  let role = 'off';               // 'off' | 'host' | 'join'
  let phase = 'off';              // 'off' | 'loading' | 'hosting' | 'searching' | 'connected' | 'refused'
  let note = '';                  // Why a guest is not connected, in words for the player.
  let selfId = null, hostId = null, hostHeardAt = 0, startedAt = 0;
  let transport = null, beatTimer = 0, beatAt = -Infinity, wasStalled = false;
  let lastStateAt = -Infinity, lastClockAt = -Infinity, lastProfileAt = -Infinity, sentProfileJson = '', selfProfile = null;
  let drawn = { pose: null, at: -Infinity, area: null }; // The last pose this window drew of its own player.
  let detachers = [];
  const peers = new Map();        // id -> { id, name, profile, profileJson, samples, offset, hidden, heardAt, entity }
  const listeners = new Set();

  const registry = () => window.ActorRegistry;
  const localPlayer = () => registry()?.getLocalPlayer?.() || null;
  const worldId = () => window.__hobunjiPlayerProfile?.worldId ?? null;
  const ready = () => window.__hobunjiGameStarted === true && !!localPlayer() && !!window.__hobunjiPlayerProfile;
  const isAway = () => window.CoopBackground?.running?.() === true; // Hidden, but still running.
  const isHidden = () => typeof document !== 'undefined' && document.hidden === true && !isAway(); // Hidden and therefore paused.
  const isLoading = () => window.LoadingScreenRuntime?.coversWorld?.() === true;
  const patience = peer => (peer?.hidden ? HIDDEN_TIMEOUT_MS : peer?.busy ? BUSY_TIMEOUT_MS : TIMEOUT_MS); // How long it may say nothing.
  const toast = (text, ok = true) => { try { window.ToastNotifications?.showToast?.(text, ok); } catch (_) {} };
  const finite = value => typeof value === 'number' && Number.isFinite(value);

  function changed() {
    window.CoopBackground?.keep?.(role !== 'off' && peers.size > 0);
    for (const fn of listeners) { try { fn(getStatus()); } catch (error) { console.warn('[coop] listener failed', error); } }
  }
  function setPhase(next, nextNote = '') { if (phase === next && note === nextNote) return; phase = next; note = nextNote; changed(); }

  // Places built anew per visit or per site (mine floors, ruins) travel as "area#build": only windows standing in the same build of a
  // map see each other there (js/coop-indoors.js). Peers' entities, and the messages handed to the modules, carry the plain name then.
  const netArea = area => { const build = typeof area === 'string' ? window.CoopIndoors?.instanceOf?.(area) ?? null : null; return build === null ? area : `${area}#${build}`; };
  const ownArea = area => { const cut = typeof area === 'string' ? area.indexOf('#') : -1; return cut > 0 && netArea(area.slice(0, cut)) === area ? area.slice(0, cut) : area; };

  function send(type, body, options) {
    transport?.send({ v: PROTOCOL, type, from: selfId, role, hidden: isHidden(), ...(isLoading() ? { busy: true } : {}), ...body }, options);
  }

  // ── What this window says about its own player ────────────────────────
  // What the creatures of another window may see of our player: rolling (and able to shake off a grip), riding, untouchable, prone.
  const BODY = Object.freeze({ DODGING: 1, PAID_DODGE: 2, MOUNTED: 4, INVULNERABLE: 8, PRONE: 16, BUSY: 32 });
  const bodyFlags = me => (me.dodging ? BODY.DODGING | (me._grappleEscapeDodgePaid === true ? BODY.PAID_DODGE : 0) : 0)
    | (window.Mounts?.isMountedActor?.(me) ? BODY.MOUNTED : 0) | (performance.now() < (Number(me.invulnUntil) || 0) ? BODY.INVULNERABLE : 0) | (me.prone ? BODY.PRONE : 0)
    | (window.AttackReadiness?.activityFor?.(me) ? BODY.BUSY : 0);
  function localState(pose) {
    const me = localPlayer(), down = window.PlayerDowned?.bleedOut?.();
    return {
      t: performance.now(), x: me.x, y: me.y, a: me.angle, area: netArea(registry().areaOf(me)),
      g: window.CoopWorld?.mapCycle?.(registry().areaOf(me)) ?? null, feet: finite(me.physicalFeetY) ? me.physicalFeetY : null, h: me.health, mh: me.maxHealth,
      p: pose || null, f: window.CoopCreatures?.following() ?? null, w: isAway() ? 1 : 0,
      s: me.stamina, sm: me.maxStamina, v: bodyFlags(me), d: down ? [down.remainingS, down.totalS] : null,
    };
  }

  function readLocalProfile() {
    const own = window.__hobunjiPlayerProfile;
    const dressed = window.EquipmentPanel?.applyGearClothingToPlayerData?.(own) || own;
    return {
      name: String(own.nickname || 'Player').slice(0, 40), characterId: own.characterId ?? null,
      look: { appearance: dressed.appearance, equippedCosmetics: dressed.equippedCosmetics || [], appliedDyes: dressed.appliedDyes || {}, wornClothingItems: dressed.wornClothingItems },
      gear: window.PlayerPoseStream?.gearLooks?.() || {}, // Mastery fire and plating of the tools they can draw.
      pet: window.CoopShoulderPets?.own() || null, // On their shoulder.
    };
  }

  function refreshLocalProfile() { // Returns true when it changed since it was last sent.
    try { selfProfile = readLocalProfile(); } catch (error) { console.warn('[coop] could not read the local look', error); if (!selfProfile) return false; }
    const json = JSON.stringify(selfProfile);
    if (json === sentProfileJson) return false;
    sentProfileJson = json;
    return true;
  }

  // ── Remote players ────────────────────────────────────────────────────
  function touch(peer, message) {
    peer.heardAt = performance.now();
    peer.busy = message.busy === true;
    const hidden = message.hidden === true;
    if (peer.hidden !== hidden) { peer.hidden = hidden; changed(); }
  }

  function addPeer(id) {
    let peer = peers.get(id);
    if (!peer) { peer = { id, name: 'Player', profile: null, profileJson: '', lookJson: '', samples: [], pose: {}, intervalMs: SEND_INTERVAL_MS, offset: null, hidden: false, busy: false, away: false, heardAt: performance.now(), entity: null }; peers.set(id, peer); }
    return peer;
  }

  // An entry that says the same stays the same object: a weapon is rebuilt when its look is another one (js/player-pose-stream.js).
  function keepSameLooks(previous, gear) {
    for (const key in gear || {}) if (previous?.[key] && JSON.stringify(previous[key]) === JSON.stringify(gear[key])) gear[key] = previous[key];
  }

  function setProfile(peer, profile) {
    if (!profile?.look?.appearance) return;
    const json = JSON.stringify(profile);
    if (json === peer.profileJson) return;
    keepSameLooks(peer.profile?.gear, profile.gear);
    const lookJson = JSON.stringify([profile.name, profile.look]), newLook = lookJson !== peer.lookJson;
    peer.profileJson = json; peer.lookJson = lookJson; peer.profile = profile; peer.name = String(profile.name || 'Player').slice(0, 40);
    if (peer.entity) {
      peer.entity.name = peer.name; peer.entity.avatarProfile = profile.look; peer.entity.heldGear = profile.gear || null; peer.entity.coopPet = profile.pet || null;
      if (newLook) window.RemotePlayerAvatar?.rebuild?.(peer.entity);
    }
    changed();
  }

  function pushSample(peer, s) {
    if (!s || !finite(s.t) || !finite(s.x) || !finite(s.y)) return;
    const last = peer.samples[peer.samples.length - 1];
    if (last && s.t <= last.t) return; // Late or repeated.
    if (last && s.t - last.t > BUSY_INTERVAL_MS / 2) peer.intervalMs = s.t - last.t; // Not a repeated pose and the drawn one right behind it.
    if (s.p && window.PlayerPoseStream?.valid(s.p) !== true) s.p = null;
    // Sender clock -> our clock: the fastest delivery seen, allowed to creep up so a clock drift cannot strand it.
    const offset = performance.now() - s.t;
    peer.offset = peer.offset === null ? offset : Math.min(offset, peer.offset + 0.5);
    if (peer.away !== (s.w === 1)) { peer.away = s.w === 1; changed(); }
    peer.samples.push(s);
    if (peer.samples.length > MAX_SAMPLES) peer.samples.shift();
    if (!peer.entity && peer.profile) spawn(peer, s);
  }

  function spawn(peer, s) {
    const entity = {
      x: s.x, y: s.y, vx: 0, vy: 0, angle: finite(s.a) ? s.a : 0, climbing: false,
      health: 100, maxHealth: 100, stamina: 100, maxStamina: 100,
      areaId: ownArea(s.area ?? null), physicalFeetY: null, name: peer.name, avatarProfile: peer.profile.look, heldGear: peer.profile.gear || null, coopPet: peer.profile.pet || null, netPose: null, isNetworkPlayer: true, coopOwner: peer.id, coopFollowing: null, coopMapCycle: s.g ?? null,
    };
    if (!registry().registerPlayer(entity, { playerId: peer.id, presenceOnly: p => window.CoopCreatures?.simulatesFor(p) !== true })) return;
    peer.entity = entity;
    toast(`${peer.name} is here.`);
    changed();
  }

  function removePeer(id, reason) {
    const peer = peers.get(id);
    if (!peer) return;
    window.CoopWorld?.peerLeft(id);
    peers.delete(id);
    if (peer.entity) { window.RemotePlayerState?.detach?.(peer.entity); registry().unregisterPlayer(peer.entity); window.RemotePlayerAvatar?.sync?.(); toast(`${peer.name} ${reason || 'left'}.`, false); }
    changed();
  }

  // Writes the entity from the two samples around "a moment ago".
  function applySamples(peer, now) {
    const { entity, samples } = peer;
    if (!entity || !samples.length || window.SharedCutscene?.isInCrowd?.(entity)) return; // A crowd scene placed them.
    const at = now - peer.offset - INTERPOLATION_MS;
    while (samples.length > 2 && samples[1].t <= at) samples.shift();
    const a = samples[0], b = samples[1];
    let x = a.x, y = a.y, angle = a.a, from = a, pose = a.p || null, k = 0;
    if (b && at > a.t) {
      k = Math.min(1, (at - a.t) / (b.t - a.t));
      if (a.area !== b.area || Math.hypot(b.x - a.x, b.y - a.y) > SNAP_PX) { if (k >= 1) { x = b.x; y = b.y; angle = b.a; from = b; pose = b.p || null; } }
      else {
        x += (b.x - a.x) * k; y += (b.y - a.y) * k;
        const turn = b.a - a.a;
        angle = a.a + Math.atan2(Math.sin(turn), Math.cos(turn)) * k;
        if (k >= 0.5) from = b;
        pose = a.p && b.p ? window.PlayerPoseStream.blend(a.p, b.p, k, peer.pose) : from.p || null;
      }
    }
    entity.x = x; entity.y = y;
    entity.netPose = pose;
    if (finite(angle)) entity.angle = angle;
    peer.netArea = from.area ?? null; entity.areaId = ownArea(peer.netArea);
    entity.coopFollowing = from.f ?? null; // Whose creatures their window shows.
    entity.coopMapCycle = from.g ?? null; // Which Tothal cycle's map they stand on.
    entity._away = from.w === 1;
    entity.physicalFeetY = finite(from.feet) ? from.feet : null;
    const body = Number.isSafeInteger(from.v) ? from.v : 0;
    entity.dodging = !!(body & BODY.DODGING); entity._grappleEscapeDodgePaid = !!(body & BODY.PAID_DODGE);
    entity.coopMounted = !!(body & BODY.MOUNTED); entity.prone = !!(body & BODY.PRONE); entity.coopBusy = !!(body & BODY.BUSY);
    entity.invulnUntil = body & BODY.INVULNERABLE ? performance.now() + 60 : 0; // Said again with every sample.
    if (finite(from.s)) entity.stamina = from.s;
    if (finite(from.sm)) entity.maxStamina = from.sm;
    if (finite(from.h)) entity.health = from.h;
    if (finite(from.mh)) entity.maxHealth = from.mh;
    window.CoopWagons?.carry(entity, a.k, b?.k, k, from.k); // Aboard a wagon: where they stand in it, on our copy of it.
    const down = Array.isArray(from.d) && finite(from.d[0]) && finite(from.d[1]) ? from.d : null;
    if (down || entity._downed) window.RemotePlayerState?.mirrorDowned?.(entity, down && { remainingS: down[0], totalS: down[1] }, pulses => sendRevive(peer.id, pulses));
  }

  // ── Chat and rescue ───────────────────────────────────────────────────
  function onLocalChat(event) { // The player pressed Enter in the chat box (js/player-chat.js).
    const text = String(event.detail?.text || '').slice(0, MAX_CHAT);
    if (text && peers.size) send('chat', { id: selfId, text });
  }

  function showChat(id, rawText) {
    const peer = peers.get(id), text = String(rawText || '').slice(0, MAX_CHAT);
    if (!peer || !text) return;
    window.PlayerChat?.addLog?.({ name: peer.name, text, system: false });
    if (!window.RemotePlayerAvatar?.say?.(peer.entity, text) && !window.PlayerChat?.isOpen) toast(`${peer.name}: ${text}`);
  }

  // This window's player is holding Revive on someone. Only their own window may heal them, so it gets the pulses.
  function sendRevive(targetId, pulses) { send('revive', { to: role === 'join' ? hostId : targetId, target: targetId, by: selfId, pulses }); }

  function receiveRevive(message, rescuer) { // `rescuer` is a peer here.
    const pulses = Number(message.pulses), me = localPlayer(), them = rescuer?.entity;
    if (!Number.isSafeInteger(pulses) || pulses < 1 || pulses > 4 || !me || !them || registry().isElsewhere?.(them, registry().areaOf(me))) return;
    const tile = window.Combat?.deps?.TILE || 55;
    if (Math.hypot(them.x - me.x, them.y - me.y) > tile * REVIVE_TILES) return;
    window.PlayerDowned?.applyRevivePulses?.(pulses, 'assisted-revive', { rescuerName: rescuer.name });
  }

  // ── Creatures and world (js/coop-creatures.js, js/coop-world.js) ──────────────────────────────────
  const creatureLink = {
    get selfId() { return selfId; },
    rank: id => (id === (role === 'host' ? selfId : hostId) ? '' : id), // The host first, then guests by id.
    peers: () => peers.keys(),
    areaOf: id => peers.get(id)?.entity?.areaId ?? null,
    netArea, areaNameOf: id => peers.get(id)?.netArea ?? null, // As it travels: with the build.
    offsetOf: id => peers.get(id)?.offset ?? 0,
    entityOf: id => peers.get(id)?.entity || null,
    isHidden: id => peers.get(id)?.hidden === true,
    get isHost() { return role === 'host'; },
    get hostId() { return role === 'host' ? selfId : hostId; },
    profileOf: id => peers.get(id)?.profile || null,
    changed,
    send(body, target, options) {
      if (!peers.size) return;
      const area = netArea(body.area);
      send('world', { by: selfId, for: target || null, m: area === body.area ? body : { ...body, area } }, options);
    },
  };
  const receiveWorld = message => { // false: refused, so a host does not pass it on.
    if (!message.m || message.by === selfId || (message.for && message.for !== selfId)) return;
    const area = ownArea(message.m.area), m = area === message.m.area ? message.m : { ...message.m, area };
    try { return (({ w: window.CoopWorld, g: window.CoopWagons, c: window.CoopCombat, i: window.CoopIndoors })[/^([wgci]):/.exec(m.k)?.[1]] || window.CoopCreatures)?.receive(message.by, m); } catch (error) { console.warn('[coop] world message failed', message.m.k, error); }
  };

  // ── Host ──────────────────────────────────────────────────────────────
  const publicPeers = exceptId => [
    { id: selfId, profile: selfProfile },
    ...Array.from(peers.values()).filter(peer => peer.id !== exceptId && peer.profile).map(peer => ({ id: peer.id, profile: peer.profile })),
  ];
  const clockNow = () => {
    const calendar = window.CalendarSystem;
    return calendar?.isInitialized?.() === false ? null : { day: calendar?.getRawDay?.(), time01: calendar?.getRawTime01?.() };
  };

  function onHostMessage(message) {
    if (message.role === 'host') { // Two hosts in one room: the one that started later steps down.
      if (finite(message.startedAt) && (message.startedAt < startedAt || (message.startedAt === startedAt && message.from < selfId))) {
        stop(); toast('Another window is already hosting, so this one stopped hosting.', false);
      }
      return;
    }
    if (message.role !== 'join') return;
    const known = peers.get(message.from);
    if (known) touch(known, message);
    switch (message.type) {
      case 'hello': {
        const refuse = text => send('refused', { to: message.from, note: text });
        if (!ready()) return refuse('The host is still loading.');
        if (message.worldId !== worldId()) return refuse(`The host is playing “${window.__hobunjiPlayerProfile.worldLabel || 'another world'}”. Load that world with a different farmer to join.`);
        if (message.profile?.characterId && message.profile.characterId === window.WorldMetaStore?.readField?.(worldId(), 'ownerCharacterId')) return refuse('That farmer owns this world, so they have to be the one hosting. Join with a different farmer.');
        if (!known && peers.size >= registry().MAX_PLAYERS - 1) return refuse('The host’s game is full.');
        const peer = addPeer(message.from);
        touch(peer, message);
        setProfile(peer, message.profile);
        refreshLocalProfile();
        send('welcome', { to: peer.id, startedAt, players: publicPeers(peer.id), clock: clockNow() });
        for (const other of peers.values()) if (other !== peer) send('profile', { to: other.id, id: peer.id, profile: peer.profile });
        if (!known && message.profile?.characterId && message.profile.characterId === selfProfile?.characterId) toast('The other window loaded the same farmer as you.', false);
        return;
      }
      case 'bye': if (known) { removePeer(known.id, 'left'); send('gone', { id: message.from }); } return;
      case 'profile': if (known) { setProfile(known, message.profile); send('profile', { id: known.id, profile: known.profile }); } return;
      case 'state': if (known) pushSample(known, message.s); return;
      case 'chat': if (known) { showChat(known.id, message.text); for (const other of peers.values()) if (other !== known) send('chat', { to: other.id, id: known.id, text: message.text }); } return;
      case 'revive':
        if (!known) return;
        if (message.target === selfId) receiveRevive(message, known);
        else if (peers.has(message.target)) send('revive', { to: message.target, target: message.target, by: known.id, pulses: message.pulses });
        return;
      case 'world': {
        if (!known || message.by !== known.id) return;
        if (receiveWorld(message) === false || message.for === selfId) return;
        for (const other of peers.values()) { // Positions only concern whoever is in that area.
          if (other === known || (message.for && message.for !== other.id) || (message.m?.area && other.netArea !== message.m.area)) continue;
          send('world', { to: other.id, by: known.id, for: message.for, m: message.m }, { reliable: !['move', 'shot', 'w:npc', 'g:farm', 'g:driven', 'c:look', 'c:shatter', 'c:trail', 'c:stamp', 'c:sound', 'c:voice', 'c:held'].includes(message.m?.k) });
        }
        return;
      }
      case 'rest': if (known?.entity) voteRest(known, message); return;
      case 'rest-cancel': if (known?.entity) window.TimeConsensus?.cancelRest?.(known.entity); return;
    }
  }

  // A guest lay down or chose Wait: their vote joins the host's consensus, and if theirs is the
  // longest it is the host that advances the clock.
  function voteRest(peer, message) {
    const minutes = Math.min(24 * 60, Math.max(0, Number(message.minutes) || 0));
    window.TimeConsensus?.requestRest?.(peer.entity, {
      kind: message.kind === 'sleep' ? 'sleep' : 'wait', source: 'coop-guest', minutes, context: message.context || null,
      run: resolution => { void window.CalendarSystem?.devAdvanceHours?.(Math.max(1, Math.round(minutes / 60)), { resolution }); },
    });
  }

  // ── Guest ─────────────────────────────────────────────────────────────
  function onGuestMessage(message) {
    if (message.role !== 'host' || (message.to && message.to !== selfId) || (hostId && message.from !== hostId)) return;
    hostHeardAt = performance.now();
    if (message.type === 'refused') { if (!hostId) setPhase('refused', String(message.note || 'The host refused.').slice(0, 300)); return; }
    if (message.type === 'welcome') {
      hostId = message.from;
      window.CalendarSystem?.setClockAuthority?.('guest');
      for (const { id, profile } of message.players || []) if (id !== selfId) setProfile(addPeer(id), profile);
      applyClock(message.clock);
      setPhase('connected');
      return;
    }
    if (!hostId) return;
    const host = peers.get(hostId);
    if (host) touch(host, message);
    switch (message.type) {
      case 'snap':
        for (const entry of message.players || []) { const peer = entry.id !== selfId && peers.get(entry.id); if (peer) { peer.heardAt = performance.now(); pushSample(peer, entry.s); } }
        return;
      case 'profile': if (message.id !== selfId) setProfile(addPeer(message.id), message.profile); return;
      case 'chat': showChat(message.id, message.text); return;
      case 'revive': if (message.target === selfId) receiveRevive(message, peers.get(message.by)); return;
      case 'world': receiveWorld(message); return;
      case 'clock': applyClock(message.clock); return;
      case 'passage': receivePassage(message.record); return;
      case 'gone': if (message.id === selfId) loseHost('The host dropped this window. Trying again…'); else removePeer(message.id, 'left'); return;
      case 'bye': loseHost('The host closed their game. Waiting for them to come back…'); return;
    }
  }

  function applyClock(clock) {
    if (clock && finite(clock.day) && finite(clock.time01)) window.CalendarSystem?.restoreClock?.({ day: clock.day, time01: clock.time01, source: 'coop-host' });
  }

  // Everyone slept or waited on the host: finish this player's own rest with the host's result.
  function receivePassage(record) {
    if (!record) return;
    applyClock(record.to);
    const mine = (record.participants || []).some(participant => participant.playerId === selfId);
    if (!mine) return;
    window.TimeConsensus?.cancelRest?.(localPlayer());
    window.CalendarSystem?.receiveRemotePassage?.(record, selfId);
  }

  function loseHost(text) {
    hostId = null;
    for (const id of Array.from(peers.keys())) removePeer(id, 'disconnected');
    window.CalendarSystem?.setClockAuthority?.('host'); // Alone again: this private copy keeps its own time.
    setPhase('searching', text);
  }

  // ── Timers ────────────────────────────────────────────────────────────
  // Runs from a timer, not the frame loop, so a window that is paused (hidden, in a browser without background workers) still says "I am here".
  function beat() {
    const now = performance.now();
    // This window itself stood still (it built a map): what the others said meanwhile is still waiting to be read, so judge them next time.
    const stalled = now - beatAt > STALL_MS && !wasStalled;
    beatAt = now; wasStalled = stalled;
    const silentFor = peer => !stalled && now - peer.heardAt > patience(peer);
    if (role === 'host') {
      setPhase(ready() ? 'hosting' : 'loading');
      send('beat', { startedAt });
      for (const peer of Array.from(peers.values())) if (silentFor(peer)) { removePeer(peer.id, 'timed out'); send('gone', { id: peer.id }); }
      return;
    }
    if (!ready()) { setPhase('loading'); return; }
    if (hostId) {
      const host = peers.get(hostId);
      if (!stalled && now - hostHeardAt > patience(host)) loseHost('Lost the host. Trying again…');
      else { send('beat', {}); return; }
    }
    if (phase === 'loading' || (phase === 'refused' && now - hostHeardAt > TIMEOUT_MS)) setPhase('searching', window.HobunjiCoopGuest.online ? 'Waiting for the host…' : 'Looking for a window that is hosting…');
    refreshLocalProfile();
    send('hello', { worldId: worldId(), profile: selfProfile });
  }

  function sendInterval() { // The host also keeps up with a busy guest, for the other guests.
    if (window.PlayerPoseStream?.isBusy()) return BUSY_INTERVAL_MS;
    if (role === 'host' && peers.size > 1) for (const peer of peers.values()) if (peer.intervalMs < SEND_INTERVAL_MS * 0.8) return BUSY_INTERVAL_MS;
    return SEND_INTERVAL_MS;
  }

  function sendDrawn(pose) { // From inside the frame that was just drawn.
    drawn = { pose, at: performance.now(), area: registry()?.areaOf(localPlayer()) };
    sendState(pose);
  }
  // Nothing was drawn since the last message. No pose would make the others put this player's weapon away and build it again.
  const heldPose = now => (now - drawn.at <= HELD_POSE_MS && drawn.area === registry().areaOf(localPlayer()) ? drawn.pose : null);

  function sendState(pose, held = null) {
    if (role === 'off' || !peers.size || !ready()) return;
    const aboard = window.CoopWagons?.localSpot(pose), own = localState(pose || (aboard && window.CoopWagons.heldPose()) || held);
    if (aboard) own.k = aboard; // Their place in a wagon.
    if (role === 'join') { send('state', { s: own }, { reliable: false }); return; }
    const players = [{ id: selfId, s: own }];
    for (const peer of peers.values()) { const s = peer.samples[peer.samples.length - 1]; if (s) players.push({ id: peer.id, s }); }
    send('snap', { players }, { reliable: false });
  }

  function noteAway(now) {
    const me = localPlayer(), away = isAway();
    if (!!me._away === away) return;
    me._away = away;
    if (!away) me.invulnUntil = Math.max(Number(me.invulnUntil) || 0, now + RETURN_GRACE_MS);
  }

  function frame() {
    if (role === 'off' || !ready()) return;
    const now = performance.now();
    noteAway(now);
    for (const peer of peers.values()) applySamples(peer, now);
    window.CoopIndoors?.frame();
    window.CoopCreatures?.frame();
    window.CoopWagons?.frame();
    window.CoopCombat?.frame();
    window.CoopWorld?.frame();
    if (!peers.size) return;
    if (now - lastStateAt >= sendInterval()) {
      lastStateAt = now;
      const stream = window.PlayerPoseStream;
      const undrawn = stream?.cancel() === true; // Nothing was drawn since the last request (an open menu, a loading screen): do not wait for it.
      if (isAway()) sendState(null);
      else if (!stream?.request(sendDrawn) || undrawn) sendState(null, heldPose(now)); // Normally answered by the frame about to be drawn.
    }
    if (role === 'host' && now - lastClockAt >= CLOCK_INTERVAL_MS) { lastClockAt = now; send('clock', { clock: clockNow() }, { reliable: false }); }
    if (now - lastProfileAt >= PROFILE_INTERVAL_MS) { lastProfileAt = now; if (refreshLocalProfile()) send('profile', { id: selfId, profile: selfProfile }); }
  }

  function onMessage(message) {
    if (role === 'off' || !message || message.from === selfId) return;
    if (message.v !== PROTOCOL) { if (role === 'join' && !hostId) setPhase('refused', 'You run different versions of the game. Reload both, or use the host’s newest link.'); return; }
    if (role === 'host') onHostMessage(message); else onGuestMessage(message);
  }

  function onVote(event) { // A guest's own sleep/wait vote goes to the host.
    if (role !== 'join' || !hostId || event.id !== registry().idOf(localPlayer())) return;
    if (event.type === 'rest') send('rest', { kind: event.kind, minutes: event.minutes, context: event.context || null });
    else if (event.type === 'cancel') send('rest-cancel', {});
  }

  function onHostPassage(record) {
    if (role !== 'host' || !peers.size) return;
    const localId = registry().idOf(localPlayer());
    send('passage', { record: { ...record, participants: record.participants.map(p => ({ ...p, playerId: p.playerId === localId ? selfId : p.playerId })) } });
  }

  // ── Session ───────────────────────────────────────────────────────────
  function start(nextRole, options = {}) {
    if (nextRole !== 'host' && nextRole !== 'join') throw new Error('CoopSession.start needs "host" or "join"');
    if (nextRole === 'join' && !window.HobunjiCoopGuest) throw new Error('Joining needs the ?coop=join page, which protects the saves.');
    if (nextRole === 'host' && window.HobunjiCoopGuest) throw new Error('A joined window cannot host.');
    if (role !== 'off') stop();
    transport = window.CoopTransport.create(nextRole, { room: options.room || 'local', simulate: options.simulate, onMessage });
    role = nextRole;
    window.CoopBackground?.install?.();
    selfId = 'peer-' + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6); // New every page load: a duplicated tab is another player.
    startedAt = Date.now(); hostId = null; sentProfileJson = ''; selfProfile = null;
    lastStateAt = lastClockAt = lastProfileAt = -Infinity; drawn = { pose: null, at: -Infinity, area: null };
    window.RuntimeFrameScheduler.register(FRAME_ID, frame, { phase: 'pre-game', owner: 'CoopSession', description: 'Moves remote players and sends this player\'s position while a co-op session is open.', enabled: true });
    detachers = [window.TimeConsensus?.onEvent?.(onVote), window.CalendarSystem?.onPassageComplete?.(onHostPassage)].filter(Boolean);
    window.addEventListener('hobunji-player-chat-send', onLocalChat);
    detachers.push(() => window.removeEventListener('hobunji-player-chat-send', onLocalChat));
    window.CoopIndoors?.begin(creatureLink);
    window.CoopCreatures?.begin(creatureLink);
    window.CoopWagons?.begin(creatureLink);
    window.CoopCombat?.begin(creatureLink);
    window.CoopWorld?.begin(creatureLink);
    beatTimer = setInterval(beat, BEAT_MS);
    setPhase('loading');
    beat();
    return getStatus();
  }

  function stop() {
    if (role === 'off') return;
    window.CoopWorld?.leaving();
    send('bye', {}, { immediate: true });
    clearInterval(beatTimer);
    for (const detach of detachers) detach();
    detachers = [];
    window.RuntimeFrameScheduler.unregister?.(FRAME_ID);
    window.PlayerPoseStream?.cancel();
    window.CoopIndoors?.end();
    window.CoopCreatures?.end();
    window.CoopWagons?.end();
    window.CoopCombat?.end();
    window.CoopWorld?.end();
    for (const id of Array.from(peers.keys())) removePeer(id, 'disconnected');
    if (role === 'join') window.CalendarSystem?.setClockAuthority?.('host');
    role = 'off'; hostId = null;
    const me = localPlayer(); if (me) me._away = false;
    transport.close(); transport = null;
    setPhase('off');
  }

  function getStatus() {
    return {
      role, phase, note, selfId, hostId,
      players: Array.from(peers.values(), peer => ({ id: peer.id, name: peer.name, hidden: peer.hidden, away: peer.away, area: peer.entity?.areaId ?? null, present: !!peer.entity })),
      transport: transport?.stats() || null,
    };
  }

  function optionsFromUrl(params) {
    return { room: params.get('coopRoom') || 'local', simulate: { latencyMs: params.get('coopLag'), jitterMs: params.get('coopJitter'), loss: params.get('coopLoss') } };
  }

  window.addEventListener('pagehide', () => { if (role === 'off') return; window.CoopWorld?.leaving(); send('bye', {}, { immediate: true }); });

  window.CoopSession = {
    start, stop, getStatus,
    host: options => start('host', options || optionsFromUrl(new URLSearchParams(window.location?.search || ''))),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    startFromUrl() {
      const params = new URLSearchParams(window.location?.search || '');
      const wanted = params.get('coop');
      if (params.get('previewArena') === '1' || (wanted !== 'host' && wanted !== 'join')) return null;
      return start(wanted, optionsFromUrl(params));
    },
  };
})();
