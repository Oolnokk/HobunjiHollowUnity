// Character mail: durable key-item ownership, authored scroll art, and a presentation-only courier.
(() => {
  'use strict';
  const global = window; // Runtime dependencies and existing UI/asset owners.
  const series = new Map(); // Repeatable authored letter templates; instance ownership remains in KeyItemSystem.
  const letters = new Map(); // Authored immutable letters, registered by their producing content module on every boot.
  const paperPath = 'assets/objectsprites/scroll.png'; // Same paper used by mastery scrolls.
  const paperColor = 0xE7D5AF, bindingMode = 'layered-scroll:795033'; // Existing paper color with a plain brown binding.
  const receivedKey = id => 'mail:' + id;
  const queuedKey = id => 'mail-pending:' + id;
  const readKey = id => 'mail-read:' + id;
  const keyItems = () => global.KeyItemSystem; // Single save authority, including its character mirror.
  let deps = null, queue = [], active = null, loading = null, canvasPromise = null; // At most one flight or asset preparation at a time.
  let retryAt = 0; // Bounded retry interval for transient save failures.
  const debug = { delivered: 0, deferred: 0, cancelled: 0, failed: 0, lastError: null }; // Mobile-visible delivery status.
  const devLetter = { id: 'dev-courier-test', title: 'Courier test letter', from: 'Developer tools',
    body: 'This is a test of the Pingdort mail service.\n\nThe scroll uses the same paper and binding art as mastery scrolls. Opening this page should clear its unread pulse.' };
  function identity() {
    const profile = global.__hobunjiPlayerProfile; // Scope active flight and asynchronous asset completions to the actual character/world.
    return profile?.characterId && profile?.worldId ? profile.characterId + ':' + profile.worldId : null;
  }
  function art() {
    if (!canvasPromise) canvasPromise = Promise.resolve().then(() => global.SpriteRecolor.getRecoloredCanvas(paperPath, paperColor, bindingMode))
      .catch(error => { canvasPromise = null; throw error; }); // Share one decode/composite; failed loads can retry.
    return canvasPromise;
  }
  function renderIcon(host) {
    art().then(source => {
      const icon = document.createElement('canvas'); // Draw a private small display copy; never move the cached source out of another caller.
      icon.width = 64; icon.height = 64;
      const scale = Math.min(64 / source.width, 64 / source.height);
      const w = source.width * scale, h = source.height * scale;
      icon.getContext('2d').drawImage(source, (64-w)/2, (64-h)/2, w, h);
      icon.className = 'mail-scroll-icon'; icon.setAttribute('aria-hidden', 'true');
      host.replaceChildren(icon);
    }).catch(error => { debug.lastError = String(error); }); // Existing scroll glyph is the fallback.
  }
  function register(letter) {
    if (!letter || typeof letter.id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(letter.id)
      || ![letter.title, letter.from].every(value => typeof value === 'string' && value.trim()) || typeof letter.body !== 'string') return false;
    if (letters.has(letter.id)) return false;
    const copy = Object.freeze({ id: letter.id, title: letter.title, from: letter.from, body: letter.body }); // Content is authored, not read from untrusted markup.
    letters.set(copy.id, copy);
    keyItems().defineMany([
      { id: receivedKey(copy.id), scope: 'character', label: copy.title, icon: '📜', desc: 'Letter from ' + copy.from,
        renderIcon, onOpen: () => open(copy.id), isUnread: () => !keyItems().has(readKey(copy.id)) },
      { id: queuedKey(copy.id), scope: 'character', hidden: true },
      { id: readKey(copy.id), scope: 'character', hidden: true },
    ]);
    refreshQueue();
    return true;
  }
  // A template may write each letter from its instance name: compose(instance) -> { title, from, body }.
  function seriesLetter(template, instance, id) {
    return { ...template, ...template.compose?.(instance), id };
  }
  function restoreSeries() {
    const owned = global.__hobunjiPlayerProfile?.gearInventory?.keyItems; // Character mail travels across worlds.
    if (!Array.isArray(owned)) return;
    for (const key of owned) {
      const match = typeof key === 'string' && key.match(/^mail(?:-pending)?:([a-zA-Z0-9_-]{1,100})$/);
      if (!match || letters.has(match[1])) continue;
      for (const [prefix, template] of series) {
        if (match[1].startsWith(prefix + '-') && match[1].length > prefix.length + 1) {
          register(seriesLetter(template, match[1].slice(prefix.length + 1), match[1]));
          break;
        }
      }
    }
  }
  function registerSeries(template) {
    if (!template || typeof template.id !== 'string' || !/^[a-zA-Z0-9_-]{1,40}$/.test(template.id)
      || ![template.title, template.from].every(value => typeof value === 'string' && value.trim()) || typeof template.body !== 'string') return false;
    if (series.has(template.id)) return false;
    series.set(template.id, Object.freeze({ ...template }));
    restoreSeries();
    return true;
  }
  function sendSeries(prefix, instance) {
    const template = series.get(prefix); // Template text is authored once, not stored in player saves.
    if (!template || typeof instance !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(instance)) return { ok: false, message: 'Unknown or invalid letter instance.' };
    const id = prefix + '-' + instance;
    if (!letters.has(id) && !register(seriesLetter(template, instance, id))) return { ok: false, message: 'Invalid letter instance.' };
    return send(id);
  }
  function refreshQueue() {
    const keys = keyItems(); // Queue derives from canonical persisted keys, never a competing save blob.
    queue = [...letters.keys()].filter(id => keys.has(queuedKey(id)) && !keys.has(receivedKey(id)));
  }
  function send(id) {
    if (!letters.has(id)) return { ok: false, message: 'Unknown letter.' };
    const keys = keyItems(); // An already delivered or queued authored letter is idempotent.
    if (keys.has(receivedKey(id)) || keys.has(queuedKey(id))) return { ok: true, queued: false };
    const result = keys.grant(queuedKey(id));
    refreshQueue();
    return { ok: !!result.ok, queued: !!result.granted, message: result.message };
  }
  function received() {
    return [...letters.values()].filter(letter => keyItems().has(receivedKey(letter.id)));
  }
  // Orders tab view: every received letter with its read state. Ownership stays in KeyItemSystem.
  function lettersList() {
    return received().map(letter => ({ id: letter.id, title: letter.title, from: letter.from, body: letter.body,
      read: keyItems().has(readKey(letter.id)) }));
  }
  function markRead(id) {
    if (!keyItems().has(receivedKey(id)) || keyItems().has(readKey(id))) return;
    const result = keyItems().grant(readKey(id)); // Persist read state only after the common reader renders the letter.
    if (!result.ok) global.__farmLog?.('[mail] Could not mark letter read: ' + result.message, 'warn');
  }
  function open(id) {
    if (!keyItems().has(receivedKey(id))) return false;
    return global.TownProposals?.openMail(received(), id, markRead) === true;
  }
  function finish(id) {
    const result = keyItems().grant(receivedKey(id)); // Grant first; even a crash before pending cleanup cannot duplicate the letter.
    if (!result.ok) { retryAt = performance.now() + 3000; debug.lastError = result.message; return false; }
    const cleanup = keyItems().revoke(queuedKey(id));
    if (!cleanup.ok) debug.lastError = cleanup.message; // A received ID always wins over a leftover pending marker.
    if (result.granted) { debug.delivered++; deps?.showToast?.('📜 New letter: ' + letters.get(id).title, true); }
    refreshQueue();
    return true;
  }
  function disposeFlight(flight) {
    if (!flight) return;
    flight.rig.root.removeFromParent(); flight.rig.dispose();
    flight.scroll.removeFromParent(); flight.scroll.geometry.dispose(); flight.scroll.material.dispose(); flight.texture.dispose();
  }
  function cancel() {
    if (!active) return;
    disposeFlight(active); active = null; debug.cancelled++; // Pending key remains for a safe retry in the next outdoor area.
  }
  function playerPosition(out) {
    const player = global.ActorRegistry?.getLocalPlayer?.(); // This presentation belongs to the local recipient, not another co-op avatar.
    const y = deps.getPlayerWorldY();
    if (!player || !Number.isFinite(player.x) || !Number.isFinite(player.y) || !Number.isFinite(y)) return false;
    out.set(player.x / deps.TILE, y, player.y / deps.TILE);
    return true;
  }
  async function begin(id) {
    const request = { id, owner: identity(), area: deps.getArea() }; // Scope asynchronous rig loading to the originating save/map.
    if (!request.owner) return;
    loading = request;
    let rig = null, scroll = null, texture = null;
    try {
      const canvas = await art();
      rig = await global.PingdortRegistration.createRig({ base: { color: global.PingdortRegistration.MESSENGER_COAT_HEX } }); // Brown-coated native authored wing bones, pose art and camera correction.
      if (loading !== request || request.owner !== identity() || request.area !== deps.getArea() || !deps.canFly()) { rig.dispose(); rig = null; return; }
      const scene = deps.getScene(), THREE = deps.THREE, png = global.HobunjiSpritePngSurface;
      const origin = new THREE.Vector3(); // Scratch target reused for this flight's entire lifetime.
      if (!scene || !playerPosition(origin)) { rig.dispose(); rig = null; return; }
      texture = png.makeCanvasTexture(THREE, canvas, 'mail-scroll');
      scroll = new THREE.Mesh(new THREE.PlaneGeometry(.34 * canvas.width / canvas.height, .34),
        png.makeMaterial(THREE, texture, 'mail-scroll', { side: THREE.DoubleSide }));
      scroll.name = 'Pingdort mail scroll'; scroll.visible = true; // Authored PNG alpha/ink, no generated outline or gameplay collision.
      rig.root.name = 'Mail courier pingdort'; rig.root.scale.setScalar(.6);
      scene.add(rig.root); scene.add(scroll);
      active = { ...request, scene, rig, scroll, texture, origin, drop: new THREE.Vector3(), time: 0, dropped: false, delivered: false };
      updateFlight(active, 0);
      rig = null; scroll = null; texture = null; // Ownership transferred to the active flight.
    } catch (error) {
      if (rig) { rig.root.removeFromParent(); rig.dispose(); }
      if (scroll) { scroll.removeFromParent(); scroll.geometry.dispose(); scroll.material.dispose(); }
      texture?.dispose();
      if (loading !== request) return; // A superseded save/map request may dispose its own resources, but cannot deliver or cancel newer mail.
      if (active?.id === id && active.owner === request.owner) active = null;
      debug.failed++; debug.lastError = String(error);
      global.__farmLog?.('[mail] Courier presentation failed: ' + String(error), 'warn');
      if (request.owner === identity() && request.area === deps.getArea() && deps.canFly()) finish(id); // Never lose real mail to an art failure.
    } finally { if (loading === request) loading = null; }
  }
  function updateFlight(flight, delta) {
    const t = flight.time += Math.min(.08, Math.max(0, delta)); // Presentation time freezes while the game is paused.
    const { origin, drop, rig, scroll } = flight;
    if (!flight.dropped && !playerPosition(origin)) return;
    const release = 1.2, landing = 1.86, end = 2.75; // Fly in, release, fall, then exit the scene.
    const x = (t-release)*3.2;
    rig.root.position.set(origin.x + x, origin.y + 2.2 + Math.min(1.8, x*x*.045), origin.z + .25);
    rig.update(deps.camera, 'flap', t, !flight.dropped && t < release); // The native rig's flap pose animates its authored wing bones.
    if (!flight.dropped && t < release) {
      scroll.position.copy(rig.root.position); scroll.position.y -= .24; // Carried directly beneath the gripping bird before release.
      scroll.quaternion.copy(deps.camera.quaternion);
    }
    if (!flight.dropped && t >= release) {
      flight.dropped = true;
      const ground = deps.getPlayerGroundY?.(); // A jumping recipient still receives mail at the actual ground beneath them.
      drop.set(origin.x, Number.isFinite(ground) ? ground : origin.y, origin.z + .25);
      flight.releaseY = rig.root.position.y - .24; // Freeze the actual drop point instead of dragging it after a moving player.
      scroll.visible = true;
    }
    if (flight.dropped && !flight.delivered) {
      const progress = Math.min(1, (t-release)/(landing-release));
      scroll.position.set(drop.x + .16*progress, drop.y + .14 + Math.max(0, flight.releaseY-drop.y-.14)*(1-progress*progress), drop.z);
      scroll.quaternion.copy(deps.camera.quaternion); scroll.rotateZ(progress * 1.5);
      if (t >= landing) { flight.delivered = finish(flight.id); scroll.visible = false; }
    }
    if (t >= end || (t >= landing && !flight.delivered)) { disposeFlight(flight); active = null; }
  }
  function tick({ deltaMs }) {
    if (!deps) return;
    if (active && (active.owner !== identity() || active.area !== deps.getArea() || active.scene !== deps.getScene())) cancel();
    if (active) {
      if (deps.canFly()) updateFlight(active, deltaMs / 1000);
      return;
    }
    if (loading || !queue.length || performance.now() < retryAt) return;
    if (!deps.canFly()) {
      retryAt = performance.now() + 250; // Deferred deliveries need only a bounded eligibility poll, not a hostile-actor scan every frame.
      debug.deferred++;
      return;
    }
    void begin(queue[0]);
  }
  function snapshot() {
    return { ...debug, change: 'Pingdort mail: safe cancelled loads / bounded deferred checks / repeatable test letters',
      queued: [...queue], unread: received().filter(letter => !keyItems().has(readKey(letter.id))).map(letter => letter.id),
      active: active?.id || null, loading: loading?.id || null, eligible: deps?.canFly?.() || false };
  }
  function init(value) {
    deps = value;
    restoreSeries();
    refreshQueue();
    global.RuntimeFrameScheduler.register('pingdort-mail', tick, { phase: 'pre-render', when: () => !!active || queue.length > 0 });
    const sendButton = document.getElementById('devMailBtn');
    if (sendButton) sendButton.onclick = () => {
      if (!deps.isDevMode()) return;
      if (active?.id === devLetter.id || loading?.id === devLetter.id
        || (keyItems().has(queuedKey(devLetter.id)) && !keyItems().has(receivedKey(devLetter.id)))) {
        deps.showToast('A test letter is already queued or arriving.', true); return;
      }
      // Dev-only test mail is intentionally repeatable; never remove a story letter.
      if (keyItems().has(receivedKey(devLetter.id))) {
        for (const key of [queuedKey(devLetter.id), readKey(devLetter.id), receivedKey(devLetter.id)]) { // Recover a stale pending marker before resetting this test letter only.
          const result = keyItems().revoke(key);
          if (!result.ok) { deps.showToast(result.message, false); return; }
        }
      }
      const result = send(devLetter.id);
      deps.showToast(result.queued ? 'Test letter queued; close menus and go outdoors.' : result.message || 'Test letter already queued.', result.ok);
    };
    const diagnosticButton = document.getElementById('devMailDiagnosticsBtn');
    if (diagnosticButton) diagnosticButton.onclick = async () => {
      if (!deps.isDevMode()) return;
      const report = JSON.stringify(snapshot(), null, 2);
      try { await navigator.clipboard.writeText(report); deps.showToast('Mail diagnostics copied.', true); }
      catch (_) { global.__farmLog?.('[mail] ' + report, 'items'); deps.showToast('Mail diagnostics written to debug log.', true); }
    };
  }
  global.MailDelivery = Object.freeze({ register, registerSeries, sendSeries, send, open, received, letters: lettersList, snapshot, init });
  register(devLetter); // The only built-in message is explicitly a developer test; story authors register their own content.
  document.addEventListener('hobunjiPlayerReady', () => { cancel(); loading = null; retryAt = 0; restoreSeries(); refreshQueue(); });
  const style = document.createElement('style'); // CSS derives every ancestor pulse from body.mail-unread-present, which KeyItems.renderPackKeys sets from the actual unread key chips (no polling, no :has()).
  style.textContent = `
    @keyframes mail-unread-pulse { 0%,100% { box-shadow: inset 0 0 0 1px #f5d58b66; } 50% { box-shadow: inset 0 0 0 2px #ffe3a1, 0 0 8px #eac36aaa; } }
    body.mail-unread-present #menuBtn,
    body.mail-unread-present .mp-tab[data-mpanel="inventory"],
    body.mail-unread-present #invTabOrders,
    #invOrdersList .ord-unread { animation: mail-unread-pulse 1.5s ease-in-out infinite; }
    #invKeyList .mail-scroll-icon { width: 1.8em; height: 1.8em; object-fit: contain; vertical-align: middle; }
    @media (prefers-reduced-motion: reduce) {
      body.mail-unread-present #menuBtn,
      body.mail-unread-present .mp-tab[data-mpanel="inventory"],
      body.mail-unread-present #invTabOrders,
      body.mail-unread-present [data-menu-section-id="invKeySection"],
      body.mail-unread-present #invKeySection > .inv-key-header,
      #invKeyList .mail-unread { animation: none; outline: 2px solid #f5d58b; outline-offset: -2px; }
    }`;
  document.head.appendChild(style);
})();
