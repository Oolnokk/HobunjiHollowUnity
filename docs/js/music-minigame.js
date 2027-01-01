(() => {
  'use strict';

  // Lyre performance minigame — a full-screen iframe overlay hosting the
  // self-contained app at assets/minigames/lyre-performance.html (its own
  // audio engine, note charts, controls, and songbook). Wiring pattern
  // mirrors js/fishing-minigame.js (window.<Namespace> + init(deps), a
  // `state` getter callers poll for `.active`, player movement/action-bar
  // guarded at their own call sites in game.js) — the iframe boundary is
  // the one deliberate difference, needed because this is a large
  // pre-built app rather than something authored directly against this
  // page's DOM/CSS (see the srcdoc comment in the original mockup this was
  // ported from: it avoids ID/CSS collisions with the host page).
  //
  // ── Independent performances ─────────────────────────────────────────
  // NPC instruments own hidden audio iframes; the player's Performance mode
  // owns a separate visible iframe. Jam sessions must not replace an NPC's
  // playback with the player's sampler: flute and Kurraya timbres, rhythm and
  // note animations must all stay independent. Puzzle mode alone temporarily
  // suspends NPC backing audio while its single-note challenge is active.
  // leaderByArea tracks area/session ownership for transitions; it never
  // mutes an independently performing musician.
  let deps = null;
  function init(injectedDeps) { deps = injectedDeps; }

  // Cache-busted like every other versioned asset this page loads (see
  // index.html's own script tags) — without a query param here, a CDN or
  // browser that already cached an older lyre-performance.html under this
  // exact URL would keep serving it indefinitely after an update, since
  // nothing about the request ever changes.
  const MUSIC_MINIGAME_SRC = 'assets/minigames/lyre-performance.html?v=20261231tnAudit2&overworld=1';
  const PUZZLE_MINIGAME_SRC = 'assets/minigames/kurraya-puzzle.html?v=20261231tn1'; // The default eight-note puzzle surface, independent of the performance engine.
  // The ONE songbook entry the ported app currently knows (see
  // lyre-performance.html's SONGBOOK) — surfaced to the compact song
  // picker below alongside Free Play and the built-in practice patterns.
  // Update this once a second song exists in the songbook.
  const KNOWN_SONG_TITLE = 'When the Kininjis Bloom';
  const KNOWN_SONG_ID = 'when-the-kininjis-bloom'; // Matches SONGBOOK's key in lyre-performance.html.
  const AMBIENT_RECHECK_S = 1; // How often tick() re-evaluates who should be ambiently performing — this doesn't need per-frame precision.

  // ── Rebindable note keys ──────────────────────────────────────────────
  // The falling glyphs always show plain ordinal numbers (1-4 — see
  // NOTE_INPUT_GLYPHS_BY_LAYOUT in lyre-performance.html) rather than a
  // literal key name, specifically so this mapping can be rebound to any
  // key without the on-screen prompts going stale. Settings UI lives in
  // #lyreNoteKeyBindings (see renderNoteKeySettings, called once at boot
  // by game.js the same way it calls window.InputSettingsPanel.render()).
  const NOTE_KEY_STORAGE_KEY = 'hobunji.lyreNoteKeys.v1';
  const DEFAULT_NOTE_KEY_CODES = ['KeyA', 'KeyS', 'KeyD', 'KeyF'];
  function loadNoteKeyBindings() {
    try {
      const saved = JSON.parse(localStorage.getItem(NOTE_KEY_STORAGE_KEY) || 'null');
      if (Array.isArray(saved) && saved.length === 4) return saved.slice();
    } catch {}
    return DEFAULT_NOTE_KEY_CODES.slice();
  }
  const noteKeyCodes = loadNoteKeyBindings(); // index -> KeyboardEvent.code, e.g. noteKeyCodes[0] === 'KeyA'.
  function saveNoteKeyBindings() { localStorage.setItem(NOTE_KEY_STORAGE_KEY, JSON.stringify(noteKeyCodes)); }
  function noteIndexForKeyCode(code) {
    const index = noteKeyCodes.indexOf(code);
    return index === -1 ? null : index;
  }
  function keyLabel(code) {
    return String(code || 'Unbound').replace(/^Key/, '').replace(/^Digit/, '');
  }
  const RESERVED_LYRE_KEY_LABELS = { ArrowLeft:'the LT bank shift', ArrowUp:'the RT bank shift', ArrowRight:'the LB bank shift', ArrowDown:'the RB bank shift' }; // Fixed bank-shift keys — see keyboardBankByCode below.
  function renderNoteKeySettings() {
    const container = document.getElementById('lyreNoteKeyBindings');
    if (!container) return;
    container.innerHTML = '';
    for (let noteIndex = 0; noteIndex < 4; noteIndex++) {
      const row = document.createElement('div');
      row.className = 'input-binding-row';
      row.innerHTML = `<span class="settings-name">Note ${noteIndex + 1}</span><button type="button" class="input-bind-btn">${keyLabel(noteKeyCodes[noteIndex])}</button><div class="input-binding-warning"></div>`;
      const button = row.children[1];
      const warn = row.querySelector('.input-binding-warning');
      button.addEventListener('click', () => {
        button.classList.add('is-listening');
        button.textContent = 'Press key…';
        const once = event => {
          event.preventDefault();
          const code = event.code;
          const conflictIndex = noteKeyCodes.indexOf(code);
          if (RESERVED_LYRE_KEY_LABELS[code]) {
            warn.textContent = `Reserved for ${RESERVED_LYRE_KEY_LABELS[code]}.`;
            button.textContent = keyLabel(noteKeyCodes[noteIndex]);
            button.classList.remove('is-listening');
          } else if (conflictIndex !== -1 && conflictIndex !== noteIndex) {
            warn.textContent = `Already bound to Note ${conflictIndex + 1}.`;
            button.textContent = keyLabel(noteKeyCodes[noteIndex]);
            button.classList.remove('is-listening');
          } else {
            noteKeyCodes[noteIndex] = code;
            warn.textContent = '';
            saveNoteKeyBindings();
            renderNoteKeySettings();
          }
          window.removeEventListener('keydown', once, true);
        };
        window.addEventListener('keydown', once, true);
      });
      container.appendChild(row);
    }
  }

  // ── Pattern loadout + freeplay key ──────────────────────────────────────
  // Both settle into the app's own combined settings blob
  // (musicSystemDemoSettingsV13, written by lyre-performance.html's own
  // saveSettings/loadSettings) rather than a dedicated key like the note
  // bindings above, since autoPickSlots/scaleName/tonicMidi already live
  // there and the app reloads that blob fresh every session (the iframe is
  // torn down and rebuilt each time — see close()) — so a change made here
  // from the overworld Settings menu is picked up the next time a
  // performance starts, the same way a note-key rebind is. The pattern
  // library/scale list below mirror AUTO_PICK_PATTERN_LIBRARY/SCALES in
  // lyre-performance.html — that vocabulary is part of the app's fixed
  // design, not something read live from a (possibly not currently loaded)
  // iframe instance.
  const LYRE_APP_SETTINGS_KEY = 'musicSystemDemoSettingsV13';
  function loadLyreAppSettings() {
    try { return JSON.parse(localStorage.getItem(LYRE_APP_SETTINGS_KEY) || 'null') || {}; }
    catch { return {}; }
  }
  function saveLyreAppSettings(patch) {
    try { localStorage.setItem(LYRE_APP_SETTINGS_KEY, JSON.stringify({ ...loadLyreAppSettings(), ...patch })); }
    catch {}
  }
  // In-game scale choices (engine id → in-world name), default first. lyre-performance.html's PLAYER_SCALE_NAMES mirrors the ids.
  const PLAYER_SCALES = Object.freeze({
    'Pentatonic Minor': 'Lesser Northern (Pent Minor)',
    'Pentatonic Major': 'Greater Northern (Pent Major)',
    'Major': 'Greater Iki\'ami (Major)',
    'Phrygian': 'Mashtzo-Mammakhi (Phrygian)',
  });
  function playerScaleName(name) { return Object.prototype.hasOwnProperty.call(PLAYER_SCALES, name) ? name : 'Pentatonic Minor'; }
  function gameMusicDevMode() { return document.getElementById('settingDevMode')?.checked === true; } // Game's real Dev Mode setting gates any tuning override.
  function sharedPerformanceTuningSignature() {
    const saved = loadLyreAppSettings(); // In Dev Mode the saved Root note / Scale pair remains shared by musicians and player.
    const tonic = gameMusicDevMode() && Number.isFinite(saved.tonicMidi) ? saved.tonicMidi : 48; // Ordinary gameplay stays on C3.
    const scale = playerScaleName(saved.scaleName); // Single shared default.
    return `${tonic}|${scale}`;
  }
  const AUTO_PICK_PATTERNS = [
    ['direct', 'Single Note'], // Only the basic figures; players add their own in the pattern editor.
    ['strum-1', 'Gallop'],
    ['strum-bar', 'Bar Strum'],
    ['tremolo-triplet', 'Triplet Tremolo'],
    ['tremolo-8', '8th Tremolo'],
    ['tremolo-16', '16th Tremolo'],
    ['tremolo-32', '32nd Tremolo'],
  ];
  const DEFAULT_AUTO_PICK_SLOTS = ['direct', 'strum-bar', 'tremolo-16', 'strum-1']; // Up, Right, Down, Left — matches lyre-performance.html's own default.
  const AUTO_PICK_SLOT_LABELS = ['Up', 'Right', 'Down', 'Left'];
  function renderPatternLoadoutSettings() {
    // Legacy game.js settings-render call: directional patterns now live in Loadout → Instrument.
  }

  const FREEPLAY_TONIC_NOTES = [['C',0],['C#',1],['D',2],['D#',3],['E',4],['F',5],['F#',6],['G',7],['G#',8],['A',9],['A#',10],['B',11]];
  const FREEPLAY_TONIC_BASE_MIDI = 48; // C3 — matches lyre-performance.html's own default tonicMidi.
  function renderFreeplayKeySettings() {
    const container = document.getElementById('lyreFreeplayKeySettings');
    if (!container) return;
    container.innerHTML = '';
    const saved = loadLyreAppSettings();
    const currentScale = playerScaleName(saved.scaleName);

    const keyRow = document.createElement('div');
    keyRow.className = 'input-binding-row';
    if (gameMusicDevMode()) {
      const savedTonicMidi = Number.isFinite(saved.tonicMidi) ? saved.tonicMidi : FREEPLAY_TONIC_BASE_MIDI;
      const currentOffset = ((savedTonicMidi - FREEPLAY_TONIC_BASE_MIDI) % 12 + 12) % 12;
      keyRow.innerHTML = `<span class="settings-name">Shared root note (player + NPCs)</span><select class="settings-select">${FREEPLAY_TONIC_NOTES.map(([name, offset]) => `<option value="${offset}"${offset === currentOffset ? ' selected' : ''}>${name}</option>`).join('')}</select>`;
      keyRow.querySelector('select').addEventListener('change', event => {
        if (!gameMusicDevMode()) { renderFreeplayKeySettings(); return; }
        saveLyreAppSettings({ tonicMidi: FREEPLAY_TONIC_BASE_MIDI + Number(event.target.value) });
      });
    } else {
      keyRow.textContent = 'Root note: C — locked (enable Dev Mode to edit)'; // The instrument iframe enforces the same lock.
    }
    container.appendChild(keyRow);

    const scaleRow = document.createElement('div');
    scaleRow.className = 'input-binding-row';
    scaleRow.innerHTML = `<span class="settings-name">Shared scale (player + NPCs)</span><select class="settings-select">${Object.entries(PLAYER_SCALES).map(([id, label]) => `<option value="${id}"${id === currentScale ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
    scaleRow.querySelector('select').addEventListener('change', event => saveLyreAppSettings({ scaleName: event.target.value }));
    container.appendChild(scaleRow);
  }

  document.getElementById('settingDevMode')?.addEventListener('change',renderFreeplayKeySettings); // Immediately relock or reveal the settings when Dev Mode changes.

  const overlayEl = document.getElementById('musicMinigameOverlay');
  const frameEl = document.getElementById('musicMinigameFrame');
  const closeBtnEl = document.getElementById('musicMinigameCloseBtn');
  const modeBtnEl = document.getElementById('musicMinigameModeBtn'); // In-world switch between default Puzzle and legacy Performance modes.
  const menuBtnEl = document.getElementById('menuBtn');

  // While the overlay is open, the menu button becomes the minigame's own
  // exit button (its usual job — pause/menu — is meaningless mid-
  // performance, and the player has no other obvious way back out besides
  // the small ✕ in the overlay's corner), and the farm-edit/furniture-
  // placer buttons — which don't apply while playing an instrument and
  // would otherwise float uselessly over the overlay — are hidden. The
  // hiding is a body class + CSS !important (see style.css), not direct
  // style.display here: those two buttons' own visibility is re-asserted
  // by refreshActionBar() (FurniturePlacer.refreshVisibility() /
  // DevSpawner.refreshEditorButtonVisibility(), both called on basically
  // every action-bar update) on its own schedule regardless of the
  // overlay, which silently clobbered a one-time style.display write here.
  let _menuBtnOriginal = null;
  function setHostChromeSuppressed(suppressed) {
    document.body.classList.toggle('music-minigame-open', suppressed);
    if (!menuBtnEl) return;
    if (suppressed) {
      if (_menuBtnOriginal == null) _menuBtnOriginal = { html: menuBtnEl.innerHTML, label: menuBtnEl.getAttribute('aria-label') };
      menuBtnEl.innerHTML = '✕';
      menuBtnEl.setAttribute('aria-label', 'Exit minigame');
    } else if (_menuBtnOriginal) {
      menuBtnEl.innerHTML = _menuBtnOriginal.html;
      menuBtnEl.setAttribute('aria-label', _menuBtnOriginal.label || 'Open menu');
      _menuBtnOriginal = null;
    }
  }
  // Captured in the bubble phase, ahead of game.js's own menuBtn handler,
  // so the normal open/closeMenu logic never runs while the overlay is up.
  menuBtnEl?.addEventListener('click', (event) => {
    if (!playerSession) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, true);

  let playerSession = null; // { mode:'lead'|'jam'|'puzzle', area, npcId, songId } while the overlay is open, else null.
  let puzzleBeatClock = null; // The occupied plate's tempo/time origin is also the puzzle flute's release-grid origin.
  let musicActionLock = null; // Suppresses player tool/item attacks while either hosted instrument mode owns inputs.
  const leaderByArea = new Map(); // area -> { type:'player'|'npc', id, songId, startedAt }
  const ambientFrameGains = new WeakMap(); // Last applied distance gain per hidden iframe; avoids repeated audio automation.
  const ambientFrames = new Map(); // npcId -> hidden <iframe>, for each NPC currently the ambient audio source in their area.
  let unsubscribePuzzleController = null; // Shared music-priority controller subscription, retired when the puzzle closes or changes mode.
  const puzzleHeldActions = new Set(); // Edge-tracks controller buttons so holding a note cannot produce repeats.
  let lastPuzzleSong = null; // Kept for in-game diagnostics and future puzzle/ruin mechanisms.
  let lastPuzzleInputTiming = null; // Last sounded input edge and transport delay for mobile debugging of stutter.
  let lastPuzzleDisplaySignature = null; // Avoids rewriting the iframe's control legend every note/frame when the displayed bindings are unchanged.
  function silenceAmbientForPuzzle() {
    // Puzzle input is strictly monophonic; any nearby NPC backing track must
    // also go quiet until Performance mode or normal overworld playback resumes.
    const area = playerSession?.area;
    if (!area || playerSession?.instrumentMode !== 'puzzle') return;
    for (const performer of deps?.listInstrumentPerformers?.() || []) {
      if (performer.area !== area || !ambientFrames.has(performer.npcId)) continue;
      stopAmbientForNpc(performer.npcId); // The NPC's own song will restart independently when the puzzle ends.
    }
  }
  function puzzlePressMs(event) {
    const now=window.performance?.now?.()??Date.now(); // Controller edges use the host's monotonic clock; key events preserve the original hardware event time.
    const timestamp=Number(event?.timeStamp);
    return Number.isFinite(timestamp)&&Math.abs(timestamp-now)<5000?timestamp:now;
  }
  function controllerPuzzlePressMs(frame) {
    const nowMs = Number(frame?.now); // The shared input-phase controller poll's actual wall-clock timestamp.
    const previousMs = Number(frame?.previousNow); // Rejects a pad's stale, pre-poll timestamp rather than backdating unrelated movement.
    const padMs = Number(frame?.pad?.timestamp); // Gamepad API hardware update timestamp, when exposed by the browser.
    if (!frame?.padChanged && Number.isFinite(nowMs) && Number.isFinite(previousMs) && previousMs > 0
      && Number.isFinite(padMs) && padMs > 0 && padMs >= previousMs - 8
      && padMs <= nowMs + 8 && nowMs - padMs <= 5000) return Math.min(padMs, nowMs);
    return Number.isFinite(nowMs) && nowMs > 0 ? nowMs : puzzlePressMs();
  }
  function publishPuzzleNote(index,pressedAtMs) {
    if(playerSession?.instrumentMode!=='puzzle'||playerSession.echoChallenge)return;
    const detail={noteIndex:index,area:playerSession.area,instrumentKey:playerSession.instrumentKey,pressedAtMs};
    window.dispatchEvent(new CustomEvent('hobunji-kurraya-puzzle-note',{detail})); // Physical inputs can be judged before the iframe's audio or message queue runs.
  }
  function puzzleNote(index,pressedAtMs=puzzlePressMs(),source='unknown') {
    if (playerSession?.instrumentMode !== 'puzzle' || !Number.isInteger(index)
      || index<0 || index>=(window.KurrayaPuzzle?.NOTE_CODES?.length??8)) return;
    const deliveredAtMs = puzzlePressMs(); // Diagnostic only; never replaces a valid hardware timestamp for actual score judging.
    lastPuzzleInputTiming = {source,noteIndex:index,pressedAtMs,deliveredAtMs,
      deliveryLagMs:Math.max(0,deliveredAtMs-pressedAtMs)}; // Accessible from existing MusicMinigame.diagnostics() on mobile.
    publishPuzzleNote(index,pressedAtMs); // Judge the physical edge before any iframe/audio work, even when the iframe has not loaded yet.
    try {
      puzzleView()?.playNote?.(index,{publishInput:false,pressedAtEpochMs:(window.performance?.timeOrigin??Date.now()-puzzlePressMs())+pressedAtMs});
    } catch (error) {
      window.__farmLog?.('Kurraya puzzle note failed: ' + error.message, 'warn');
    }
  }
  const puzzleFaceActions = ['musicNote1','musicNote2','musicNote3','musicNote4']; // Match the performance note order and its configurable bindings.
  const puzzleBookAction = 'musicBank3'; // Reuse the music binding that defaults to LB, including conflict checks and remaps.
  function puzzleView() {
    return frameEl?.contentWindow?.HobunjiPuzzleInstrument;
  }
  function setPuzzleBeatClock(bpm,startedAtMs=null) {
    const tempo=Number(bpm);
    if(!Number.isFinite(tempo)||tempo<=0)return false;
    const perf=window.performance,now=perf?.now?.()??Date.now();
    const start=startedAtMs!==null&&Number.isFinite(Number(startedAtMs))?Number(startedAtMs):now;
    puzzleBeatClock={bpm:tempo,originEpochMs:(perf?.timeOrigin??Date.now()-now)+start}; // Convert the host clock to an epoch usable by its same-origin iframe.
    if(playerSession?.instrumentMode==='puzzle')puzzleView()?.setBeatClock?.(puzzleBeatClock);
    return true;
  }
  function clearPuzzleBeatClock() {
    puzzleBeatClock=null;
    if(playerSession?.instrumentMode==='puzzle')puzzleView()?.setBeatClock?.(null);
  }
  function musicControllerBindings() {
    const bindings = window.InputBindings?.getCurrentBindings?.()?.controller || {};
    const defaults = window.InputBindings?.getDefaultBindings?.('controller') || {};
    return action => Object.prototype.hasOwnProperty.call(bindings,action) ? bindings[action] : defaults[action];
  }
  function showPuzzleInput(device, binding = musicControllerBindings()) {
    const view = puzzleView(); // Only cache a signature when the iframe exists and can accept the display update.
    if (!view?.setInputDevice) return;
    const label = code => code ? window.InputBindings?.buttonLabel?.(code) || code : '—'; // Use the same glyph names as the game settings.
    const faces = puzzleFaceActions.map(binding); // The displayed notes follow the same binding snapshot as playback.
    const modifier = binding('musicBank1');
    const upper = faces.map(face => modifier && face ? label(modifier) + ' + ' + label(face) : '—');
    const labels = faces.map(label).concat(upper); // Used in the signature and the actual controls so their contents cannot drift.
    const bookLabel = label(binding(puzzleBookAction)); // Included when a player's saved bindings change.
    const signature = JSON.stringify([device, labels, bookLabel]); // One cheap comparison prevents repeated iframe DOM writes in the note path.
    if (signature === lastPuzzleDisplaySignature) return;
    view.setInputDevice(device,labels,bookLabel);
    lastPuzzleDisplaySignature = signature;
  }
  function puzzleKeyboard(event) {
    if (playerSession?.instrumentMode !== 'puzzle') return;
    if (event.repeat) return;
    if (event.code === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      close();
      return;
    }
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (document.activeElement?.matches?.('input,textarea,select,[contenteditable="true"]')) return;
    const index = window.KurrayaPuzzle.NOTE_CODES.indexOf(event.code); // Keep host and iframe keyboard paths on the same map.
    if (index < 0 && event.code !== 'KeyB') return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (index < 0) puzzleView()?.toggleSongbook?.();
    else puzzleNote(index,puzzlePressMs(event),'keyboard');
    showPuzzleInput('desktop'); // Judge the physical event before writing to the iframe's visual controls.
  }
  function stopPuzzleInputs() {
    window.removeEventListener?.('keydown', puzzleKeyboard, true);
    unsubscribePuzzleController?.();
    unsubscribePuzzleController = null;
    puzzleHeldActions.clear();
    lastPuzzleDisplaySignature = null;
    if (window.ControllerInput?.owner === 'music-puzzle') window.ControllerInput.setOwner('gameplay');
  }
  function startPuzzleInputs() {
    stopPuzzleInputs();
    window.ControllerInput?.setOwner?.('music-puzzle');
    showPuzzleInput(deps.getLastInputDevice?.() || 'desktop');
    window.addEventListener('keydown',puzzleKeyboard,true);
    const binding = musicControllerBindings(); // Settings are closed during a puzzle session.
    const isDown = (frame,code) => Boolean(code && frame.pad && frame.isDown(code,{triggerThreshold:0.3,buttonThreshold:0.55,stickThreshold:0.55}));
    function pressed(action,down) {
      const fresh = down && !puzzleHeldActions.has(action); // Track physical face edges independently of the modifier.
      if (down) puzzleHeldActions.add(action);
      else puzzleHeldActions.delete(action);
      return fresh;
    }
    const exitCode = binding('musicPause'); // Resolve once for this puzzle session.
    const bookCode = binding(puzzleBookAction);
    const modifier = binding('musicBank1');
    const faceCodes = puzzleFaceActions.map(binding);
    function readFrame(frame,ready) {
      const shifted = isDown(frame,modifier); // LT changes the pitch of the next face press.
      const shiftedNow = pressed('shift',shifted);
      const stickMoved = pressed('stick',(frame.move?.magnitude || 0) > 0 || (frame.look?.magnitude || 0) > 0);
      const exit = pressed('exit',isDown(frame,exitCode));
      const book = pressed('book',isDown(frame,bookCode));
      let note = -1; // Consume all edges but sound only the first new note.
      for (let index = 0; index < faceCodes.length; index++) {
        if (pressed(index,isDown(frame,faceCodes[index])) && note < 0) note = index;
      }
      if (!ready) return; // Seed held buttons from the shared snapshot so opening the HUD cannot play a note.
      if (exit) { close(); return; }
      if (book) puzzleView()?.toggleSongbook?.();
      if (note >= 0) puzzleNote(note + (shifted ? faceCodes.length : 0),controllerPuzzlePressMs(frame),'controller');
      if (frame.pressed?.size || shiftedNow || stickMoved || book || note >= 0) showPuzzleInput('controller',binding); // Input dispatch precedes nonessential iframe/UI writes.
    }
    const initialFrame = window.ControllerInput?.frame?.(); // Snapshot from the normal controller poller, even if the overlay opened mid-press.
    if (initialFrame) readFrame(initialFrame,false);
    unsubscribePuzzleController = window.ControllerInput?.subscribe?.('music-puzzle', frame => {
      if (playerSession?.instrumentMode === 'puzzle') readFrame(frame,true);
    },window.ControllerInput.PRIORITY.music) || null;
  }

  function bridgeOf(frame) {
    try { return frame?.contentWindow?.HobunjiMusicControlBridge || null; }
    catch { return null; }
  }

  function syncPlayerWithNpc(performers = deps?.listInstrumentPerformers?.() || []) {
    if (playerSession?.instrumentMode !== 'performance') return false; // Never synchronize the puzzle instrument.
    const playerBridge = bridgeOf(frameEl); // Player keeps this separate voice regardless of the NPC's instrument sample.
    const area = playerSession.area;
    const audible = person => person.area === area && (deps?.getNpcMusicGain?.(person.npcId) ?? 1) > .002; // Never synchronize to an inaudible distant performer.
    const musician = performers.find(person => audible(person) && person.npcId === playerSession.npcId)
      || performers.find(audible); // Retain the existing leader while on duty; choose a new one only when necessary.
    if (!musician) {
      if (playerSession.mode === 'jam') {
        playerBridge?.stopJamFollow?.(); // Recovers the player's original scale, tonic and solo clock when the NPC leaves.
        Object.assign(playerSession,{mode:'lead',npcId:null,songId:null});
        leaderByArea.set(area,{type:'player',id:'player',startedAt:Date.now()});
        const picker = document.getElementById('compactSongPicker'); // Existing picker resumes without rebuilding musical input handlers.
        if (picker) picker.style.display = '';
      }
      return false;
    }
    if (playerSession.mode === 'jam' && playerSession.npcId && playerSession.npcId !== musician.npcId) {
      playerBridge?.stopJamFollow?.(); // Do not follow the departed musician's beat while their replacement iframe loads.
      playerSession.npcId = musician.npcId;
      playerSession.songId = musician.songId;
    }
    if (!ambientFrames.has(musician.npcId)) startAmbientForNpc(musician.npcId,musician.songId); // A freshly arrived NPC still owns its own audio.
    const leaderSnapshot = bridgeOf(ambientFrames.get(musician.npcId))?.jamLeaderSnapshot?.(); // Small cached-state read, no audio copies or DOM work.
    if (!leaderSnapshot?.playing) return false; // A newly loaded NPC may still be resolving its audio/sample.
    if (leaderSnapshot.songId !== KNOWN_SONG_ID) {
      playerBridge?.stopJamFollow?.(); // Unsupported future songs remain audible but must not leave a stale harmony clock.
      return false;
    }
    if (!playerBridge?.followJamLeader?.(leaderSnapshot)) return false; // Retry after asynchronous player iframe load.
    if (playerSession.mode === 'lead' && leaderByArea.get(area)?.type === 'player') leaderByArea.delete(area);
    Object.assign(playerSession,{mode:'jam',npcId:musician.npcId,songId:musician.songId});
    const picker = document.getElementById('compactSongPicker'); // Late NPC arrival hides conflicting solo song controls.
    if (picker) picker.style.display = 'none';
    return true;
  }

  // ── Player session (the visible overlay) ────────────────────────────
  function onPlayerFrameLoaded() {
    if (!playerSession) return;
    if (playerSession.instrumentMode === 'puzzle') {
      puzzleView()?.setBeatClock?.(puzzleBeatClock); // An instrument equipped after stepping onto a plate must inherit its already-running beat.
      // The puzzle iframe owns its eight single-note buttons and audio; never boot the chord/timing bridge here.
      startPuzzleInputs();
      if (playerSession.echoChallenge) {
        const challenge = playerSession.echoChallenge; // The ruin owns the generated melody; the iframe owns playback and the eight-note touch/keyboard/controller UI.
        if (!frameEl?.contentWindow?.HobunjiPuzzleInstrument?.startEchoChallenge?.(challenge.id,challenge.notes)) {
          window.__farmLog?.('Ruin echo challenge could not start in the music iframe.', 'warn');
          deps?.showToast?.('Melody playback failed to initialize. Step on the trigger again.',false);
        }
      }
      return;
    }
    const bridge = bridgeOf(frameEl);
    if (!bridge) { window.__farmLog?.('music minigame: control bridge missing after load', 'warn'); return; }
    bridge.enterJamMode?.(); // The player owns an independent voice; the NPC keeps playing through its own ambient frame.
    syncPlayerWithNpc(); // Join the NPC's running tempo and chord measure immediately if both iframes are ready.
    const footstepUrls = deps.getPlayerFootstepSampleUrls?.() || []; // Surface recordings feed the same sample-accurate beat scheduler used in Music Lab.
    bridge.useGameplayFootstepMetronome?.(footstepUrls).catch(error => window.__farmLog?.(`kurraya metronome: ${error.message}`, 'warn'));
    buildEdgeControls(frameEl);
    // Host capture handlers route music keys; retaining host focus also keeps viewport mouse-look active.
    try { window.focus(); } catch {}
  }
  frameEl?.addEventListener('load', onPlayerFrameLoaded);

  let unsubscribeModeToggle = null; // Stays installed through iframe reloads so one held RS click cannot switch twice.
  function startModeToggle() {
    if (!window.ControllerInput || playerSession.echoChallenge) return;
    const code = musicControllerBindings()('musicModeToggle'); // Use the music context, where RS click defaults to switching modes.
    if (!code) return;
    const isDown = frame => Boolean(frame?.pad && frame.isDown(code));
    let held = isDown(window.ControllerInput.frame?.()); // An input held while opening the instrument cannot change modes.
    unsubscribeModeToggle = window.ControllerInput.subscribe('music-mode-toggle',frame => {
      const down = isDown(frame); // Share controller edge state across Puzzle and Performance.
      const fresh = down && !held;
      held = down;
      if (fresh) toggleInstrumentMode();
    },window.ControllerInput.PRIORITY.music - 1);
  }

  function toggleInstrumentMode() {
    switchInstrumentMode(playerSession?.instrumentMode === 'puzzle' ? 'performance' : 'puzzle');
  }

  function switchInstrumentMode(view) {
    if (!playerSession || !frameEl) return false;
    const next = view === 'performance' ? 'performance' : 'puzzle';
    if (next === 'performance' && playerSession.echoChallenge) return false; // A ruin challenge cannot be bypassed by swapping to the unrelated chord/timing minigame.
    if (playerSession.instrumentMode === next) return true;
    teardownEdgeControls();
    stopPuzzleInputs();
    if (playerSession.instrumentMode === 'performance') bridgeOf(frameEl)?.stopJamFollow?.(); // Switching back to Puzzle releases the NPC clock without persisting pitch changes.
    const area = playerSession.area;
    if (next === 'performance') {
      const performer = deps.listInstrumentPerformers?.()?.find(person => person.area === area && (deps?.getNpcMusicGain?.(person.npcId) ?? 1) > .002); // An NPC's separate audio source may have been suspended by the puzzle.
      if (performer) {
        if (!ambientFrames.has(performer.npcId)) startAmbientForNpc(performer.npcId, performer.songId); // Resume independently immediately instead of duplicating their song in the player's iframe.
        Object.assign(playerSession,{mode:'jam',npcId:performer.npcId,songId:performer.songId,songSnapshot:null});
        deps.showToast?.('Playing along with ' + performer.name + '.',true);
      } else {
        leaderByArea.set(area,{type:'player',id:'player',startedAt:Date.now()});
        Object.assign(playerSession,{mode:'lead',npcId:null,songId:null,songSnapshot:null});
      }
      window.ControllerInput?.setOwner?.('music-performance'); // Performance has the same exclusive controller ownership as Puzzle, including LT/Action 2.
    } else {
      if (playerSession.mode === 'lead' && leaderByArea.get(area)?.type === 'player') leaderByArea.delete(area);
      playerSession.mode = 'puzzle'; // Puzzle alone suspends the nearby NPC soundtrack.
      playerSession.npcId = null;
      playerSession.songSnapshot = null;
    }
    playerSession.instrumentMode = next;
    if (next === 'puzzle') {
      window.ShoulderCamPointerLock?.release?.(); // Give the cursor back to the playable glyphs when entering from a locked camera.
      window.ControllerInput?.setOwner?.('music-puzzle'); // Claim the frame before a switch from Performance can also trigger the gameplay RS action.
      silenceAmbientForPuzzle();
    }
    if (overlayEl.dataset) overlayEl.dataset.instrumentMode = next; // Real DOM dataset controls Kurraya's presentation and responsive CSS.
    if (modeBtnEl) {
      const mode = next === 'puzzle' ? 'Performance Mode' : 'Puzzle Mode'; // Name the mode the player is about to enter.
      const code = musicControllerBindings()('musicModeToggle');
      const hint = code && window.InputBindings?.buttonLabel?.(code);
      modeBtnEl.textContent = hint ? mode + ' (' + hint + ')' : mode;
      modeBtnEl.setAttribute('aria-label','Switch to ' + mode);
    }
    frameEl.title = next === 'puzzle' ? 'Eight-note melody puzzle' : 'Instrument performance';
    frameEl.src = next === 'puzzle'
      ? PUZZLE_MINIGAME_SRC + (playerSession.instrumentKey === 'flute' ? '&instrument=flute' : playerSession.instrumentKey === 'tnakatong' ? '&instrument=tnakatong' : '') +
        (/(?:[?&])debugMusic=1(?:&|$)/.test(window.location?.search || '') ? '&debugMusic=1' : '')
      : MUSIC_MINIGAME_SRC + '&instrument-key=' + encodeURIComponent(playerSession.instrumentKey) + (playerSession.instrumentKey === 'flute' ? '&instrument=flute' : ''); // Player frame loads the equipped instrument's own four slots; NPC frames have none.
    if(next==='puzzle')startPuzzleInputs(); // Capture physical notes immediately; iframe load only attaches/restarts the audible instrument.
    return true;
  }
  modeBtnEl?.addEventListener('click',event => {
    event.stopPropagation();
    toggleInstrumentMode();
  });

  function beginPlayerSession(options = {}) {
    if (playerSession || !overlayEl || !frameEl || !deps) return false;
    if (window.Shattercasks?.heldBurdenInfo?.()) {
      deps.showToast?.('Free your hands before playing an instrument.', false);
      return false;
    }
    const proposedEcho = options?.echoChallenge; // Optional, ephemeral encounter melody; no songbook writes or global music-mode changes.
    if (proposedEcho && (!proposedEcho.id || !Array.isArray(proposedEcho.notes) || proposedEcho.notes.length < 3 ||
        proposedEcho.notes.length > 12 || !proposedEcho.notes.every(note => Number.isInteger(note) && note >= 0 && note < (window.KurrayaPuzzle?.NOTE_CODES.length ?? 8)))) return false;
    window.EquipmentPanel?.ensureStarterFlute?.(); // Existing saved characters receive their one-time flute before the first music session.
    const instrumentKey = deps.getEquippedInstrument?.(); // Both instrument modes use the currently assigned slot item.
    if (!instrumentKey) { deps.showToast?.('Equip an instrument in your gear before playing.',false); return false; }
    window.SocialActionWheel?.stopDance?.('instrument'); // Both menu paths release any previous dance pose before taking instrument ownership.
    const initialMode = !proposedEcho && options?.initialMode === 'performance' ? 'performance' : 'puzzle'; // Callers choose the opening mode; ruin echoes and unspecified callers stay in Puzzle.
    playerSession = {
      active:true,mode:'puzzle',instrumentMode:'initializing',area:deps.getCurrentArea(),
      instrumentKey:instrumentKey,instrumentItem:{key:instrumentKey},
      echoChallenge:proposedEcho ? {id:String(proposedEcho.id),notes:proposedEcho.notes.slice()} : null
    };
    musicActionLock = window.CharacterActionLocks?.acquire?.({
      owner:'music-minigame',reason:'Playing an instrument',
      participants:[{id:'player',channels:['tools','actions']}],
    }) || null; // Combat and held-item actions obey this even outside the shared controller dispatcher.
    window.Combat?.input?.abortAllPresses?.(); // Cancel a weapon hold already underway, without turning its release into an attack.
    overlayEl.classList.add('open');
    if (modeBtnEl) { modeBtnEl.disabled = !!proposedEcho; modeBtnEl.hidden = !!proposedEcho; } // Ruin echoes use puzzle-only controls; restore the performance switch on close.
    switchInstrumentMode(initialMode); // Initialize directly, without loading or claiming the other mode first.
    startModeToggle();
    if (instrumentKey === 'flute') window.KurrayaInstrument?.beginFlute?.(); // A flute session has its own mouth-held gameplay animation.
    else if (instrumentKey === 'tnakatong') window.TnakatongInstrument?.begin?.();
    else if (instrumentKey === 'kurraya') window.KurrayaInstrument?.beginPlayerKurraya?.(); // Enables player-only plucking-hand animation; NPCs have their own note clocks.
    deps.beginMusicCamera?.(null);
    deps.refreshActionBar?.();
    setHostChromeSuppressed(true);
    return true;
  }

  function close() {
    if (!playerSession) return;
    const { area, mode } = playerSession;
    playerSession = null;
    window.TnakatongInstrument?.end?.();
    window.KurrayaInstrument?.endFlute?.(); // Stops the head-mounted flute without disturbing Kurraya or any other equipped gear.
    window.KurrayaInstrument?.endPlayerKurraya?.(); // Releases free-hand ownership when the player leaves the Kurraya session.
    overlayEl?.classList.remove('open');
    if (modeBtnEl) { modeBtnEl.disabled = false; modeBtnEl.hidden = false; }
    if (overlayEl?.dataset) delete overlayEl.dataset.instrumentMode;
    stopPuzzleInputs();
    if (window.ControllerInput?.owner === 'music-performance') window.ControllerInput.setOwner('gameplay'); // Restore pad input on either exit path.
    musicActionLock?.release?.();
    musicActionLock = null;
    unsubscribeModeToggle?.();
    unsubscribeModeToggle = null;
    if (frameEl) frameEl.src = 'about:blank'; // Tears the iframe down immediately, stopping its AudioContext with it.
    teardownEdgeControls();
    if (mode === 'lead') {
      const leader = leaderByArea.get(area);
      if (leader?.type === 'player') leaderByArea.delete(area); // Frees the area up — an on-duty instrument NPC picks leadership back up on tick()'s next pass.
    }
    // Jam mode never tears down the NPC's separate iframe, so leaving the
    // performance does not restart or change the NPC's song.
    deps?.endMusicCamera?.();
    deps?.refreshActionBar?.();
    setHostChromeSuppressed(false);
  }

  closeBtnEl?.addEventListener('click', (event) => { event.stopPropagation(); close(); });
  closeBtnEl?.addEventListener('pointerdown', (event) => { event.stopPropagation(); });
  // The iframe's own Start/Escape (see requestExitOrPause in
  // lyre-performance.html) asks to be closed the same way — its usual job,
  // pausing, doesn't make sense hosted inside the live game where the same
  // physical button is "open the menu" everywhere else.
  window.addEventListener('message', (event) => {
    if (event.source !== frameEl?.contentWindow) return;
    const data = event.data;
    if (data?.source !== 'hobunji-music-minigame') return;
    if (data.type === 'exit-requested') close();
    if (data.type === 'puzzle-note' && playerSession?.instrumentMode === 'puzzle' &&
        Number.isInteger(data.noteIndex) && data.noteIndex >= 0 && data.noteIndex < (window.KurrayaPuzzle?.NOTE_CODES?.length ?? 8)) {
      const rawEpoch=Number(data.pressedAtEpochMs);
      const projected=rawEpoch-(window.performance?.timeOrigin??NaN);
      const pressedAtMs=Number.isFinite(projected)&&Math.abs(projected-puzzlePressMs())<5000?projected:puzzlePressMs(); // Translate child time origin before judging its actual pointer timestamp.
      publishPuzzleNote(data.noteIndex,pressedAtMs); // The iframe separately reports its sounded-note event after audio actually plays; that one alone animates.
    }
    if (data.type === 'puzzle-echo-result' && playerSession?.instrumentMode === 'puzzle' &&
        playerSession.echoChallenge?.id === data.id) {
      const detail = {id:data.id,solved:data.solved === true,
        progress:Number(data.progress)||0,mistakes:Number(data.mistakes)||0}; // Only the active iframe and current ruin challenge may report a result.
      window.dispatchEvent(new CustomEvent('hobunji-ruin-melody-result',{detail}));
      window.__farmLog?.('Ruin echo ' + detail.id + ': ' + (detail.solved ? 'solved' : 'retry'), 'input');
      if (detail.solved) {
        // Let the last played note sound before tearing down the instrument iframe; closing instantly silenced the winning tone.
        const solvedId = detail.id;
        setTimeout(() => { if (playerSession?.echoChallenge?.id === solvedId) close(); },480);
      }
    }
    if (data.type === 'puzzle-song-recognized' && playerSession?.instrumentMode === 'puzzle') {
      const song = window.KurrayaPuzzle?.normalizeSong?.(data.song) || data.song;
      if (!song || typeof song.id !== 'string' || !Array.isArray(song.notes)) return;
      lastPuzzleSong = {id:song.id,title:song.title,scale:data.scale,tonicMidi:data.tonicMidi};
      const detail = {songId:song.id,title:song.title,notes:song.notes.slice(),scale:data.scale,tonicMidi:data.tonicMidi};
      window.dispatchEvent(new CustomEvent('hobunji-kurraya-puzzle-song',{detail}));
      window.HobunjiActivityEvents?.emit?.('kurraya_puzzle_song_recognized',detail);
      window.__farmLog?.('Kurraya puzzle recognized: ' + song.title,'input');
    }
  });

  // Drives each performer's Kurraya twitch (see js/kurraya-instrument.js via
  // game.js's triggerPlayerKurrayaTwitch/triggerNpcKurrayaTwitch) off the
  // actual notes sounding, not a canned animation loop. Every iframe here
  // reports 'lead' or 'backup' purely as roles WITHIN that one performance
  // (see registerVoice in lyre-performance.html) — which real-world
  // performer that maps to depends on whose iframe it came from and, for
  // the player's overlay in backup mode, which role the note itself was.
  window.addEventListener('message', (event) => {
    const data = event.data;
    if (!data || data.source !== 'hobunji-music-minigame') return;
    if (data.type === 'ambient-transport-changed') {
      for (const frame of ambientFrames.values()) {
        if (event.source === frame.contentWindow) { syncPlayerWithNpc(); break; } // New NPC song/loop: align before waiting for the next 1 Hz scheduled check.
      }
      return;
    }
    if (data.type === 'sounded-note') onSoundedNote(data, event.source);
  });
  // One 'kurraya_played' activity per player session, on the first note the
  // player actually sounds (see js/activity-events.js).
  function announcePlayerPlaying() {
    if (!playerSession || playerSession.announcedPlaying) return;
    playerSession.announcedPlaying = true;
    window.HobunjiActivityEvents?.emit('kurraya_played', { mode: playerSession.mode });
  }
  function animatePlayerNote(data) {
    if (!playerSession) return; // Only the local player's sounded notes animate their equipped instrument.
    if (playerSession.instrumentKey === 'flute') window.KurrayaInstrument?.playFluteNote?.();
    else if (playerSession.instrumentKey === 'tnakatong') window.TnakatongInstrument?.note?.(data);
    else window.KurrayaInstrument?.playPlayerKurrayaNote?.(); // One authored note drives holder, independent hand, grip spans and leg stance. No second twitch on the sprite.
  }
  function onSoundedNote(data, source) {
    if (source === frameEl?.contentWindow) {
      animatePlayerNote(data); // This iframe never speaks for an NPC, even when the player is jamming alongside one.
      announcePlayerPlaying();
      return;
    }
    for (const [npcId, frame] of ambientFrames) {
      if (source === frame.contentWindow) { deps?.triggerNpcKurrayaTwitch?.(npcId); return; }
    }
  }

  function teardownEdgeControls() {
    window.__hobunjiHostedMusicResizeCleanup?.();
    window.__hobunjiHostedMusicResizeCleanup = null; // The retired performance picker must not hold a window resize listener.
    if (typeof clearInterval === 'function') clearInterval(window.__hobunjiModeLabelTimer); // Retire legacy performance HUD polling on puzzle switch/exit.
    window.__hobunjiModeLabelTimer = null;
    const leftMount = document.getElementById('leftMusicControls');
    const rightMount = document.getElementById('rightMusicControls');
    if (leftMount) leftMount.innerHTML = '';
    if (rightMount) rightMount.innerHTML = '';
    document.getElementById('compactSongPicker')?.remove();
    document.getElementById('musicLayoutHud')?.remove();
    document.getElementById('musicModeShiftHud')?.remove();
    const performanceHud = document.getElementById('musicPerformanceHud');
    if (performanceHud) {
      if (performanceHud.__hobunjiStatusListener) window.removeEventListener('message', performanceHud.__hobunjiStatusListener);
      performanceHud.remove();
    }
    // installHostedKeyboardBridge (see buildEdgeControls) attaches its
    // keydown/keyup to the HOST window in the capture phase, which runs
    // before ANY bubble-phase listener on window regardless of
    // registration order — including game.js's own movement/action keydown
    // handler. Without removing it here, it stays attached forever after
    // the overlay closes and keeps swallowing whatever keys are currently
    // bound to Lyre notes/banks (A/S/D/F and the arrows by default) before
    // movement ever sees them.
    const staleKeyboard = window.__hobunjiHostedKeyboardBridgeHandlers;
    if (staleKeyboard) {
      window.removeEventListener('keydown', staleKeyboard.keydown, true);
      window.removeEventListener('keyup', staleKeyboard.keyup, true);
      window.removeEventListener('blur', staleKeyboard.blur);
      window.__hobunjiHostedKeyboardBridgeHandlers = null;
    }
    // Retires the rAF gamepad poller (see pollHostedController) rather than
    // leaving it running forever against a bridge whose iframe document is
    // about to be torn down.
    window.__hobunjiHostedControllerPollGeneration = (window.__hobunjiHostedControllerPollGeneration || 0) + 1;
  }

  // ── Edge controls (the actual touch/mouse/keyboard/gamepad play surface) ──
  // Ported directly from the reference mockup's own buildHostedMusicEdgeControls
  // (docs/references/(HA)MusicMinigameV3.html) rather than an original design:
  // a 4-way Auto Pick tap cross + Pause/Restart Harmony on the left
  // (compactUtilityPanel), five bank columns of four direct-address note
  // buttons on the right (fiveGroupBoardPanel — deliberately no X/A/B/Y
  // face-button diamond, matching the reference's own default layout), a
  // manual mobile/keyboard/controller cycle button (#musicLayoutHud), an
  // active-bank reminder shown only for keyboard/controller
  // (#musicModeShiftHud), and a collapsible song picker above the left
  // panel (#compactSongPicker). The iframe's own native buttons stay
  // hidden by its "hosted-minigame" body styling (see
  // lyre-performance.html) so the 3D scene stays clear; this drives the
  // same HobunjiMusicControlBridge methods that ARE still exposed.
  // Rebuilt fresh each time the overlay opens (the iframe is a brand-new
  // document every time, per close()'s src='about:blank'), and each call
  // owns its own closures for layout/bank/keyboard/gamepad state — no
  // module-level state to reset between sessions.
  function buildEdgeControls(frame) {
    const leftMount = document.getElementById('leftMusicControls');
    const rightMount = document.getElementById('rightMusicControls');
    const bridge = bridgeOf(frame);
    if (!leftMount || !rightMount || !bridge) return false;

    const groupDefinitions = [
      { slot:'open', control:null, color:'#67e3d3', keyboardHint:'Open', controllerHint:'Open' },
      { slot:'lt', control:'lt', color:'#ffb86c', keyboardHint:'◀', controllerHint:'LT' },
      { slot:'rt', control:'rt', color:'#ff92a9', keyboardHint:'▶', controllerHint:'RT' },
      { slot:'lb', control:'lb', color:'#b39cff', keyboardHint:'▲', controllerHint:'LB' },
      { slot:'rb', control:'rb', color:'#92efbb', keyboardHint:'▼', controllerHint:'RB' },
    ];
    const noteDefinitions = [{ noteIndex:0 }, { noteIndex:1 }, { noteIndex:2 }, { noteIndex:3 }];
    const noteGlyphsByLayout = { mobile:['1','2','3','4'], keyboard:['1','2','3','4'], controller:['X','A','B','Y'] }; // Keyboard shows ordinal numbers, not the literal bound key — see noteKeyCodes, which is player-rebindable.
    const bankSlotByControl = Object.fromEntries(groupDefinitions.filter(g => g.control).map(g => [g.control, g.slot]));
    const controlForBankSlot = Object.fromEntries(groupDefinitions.filter(g => g.control).map(g => [g.slot, g.control]));
    const hostedBankOffsetBySlot = { open:0, lt:4, rt:8, lb:12, rb:16 }; // Used only by the Lyre highlight, so hosted keyboard/controller visuals have one authoritative active string.
    const keyboardBankByCode = { ArrowLeft:'lt', ArrowUp:'rt', ArrowRight:'lb', ArrowDown:'rb' }; // Keyboard shift order follows the visible bank sequence: Left, Up, Right, Down.
    const autoPickSectorByArrow = { ArrowUp:0, ArrowRight:1, ArrowDown:2, ArrowLeft:3 }; // Shift+Arrow selects one of the four slottable Auto Pick modes.
    let activeInputLayout = ['mobile','keyboard','controller'].includes(window.__hobunjiHostedControlLayout) ? window.__hobunjiHostedControlLayout : 'mobile'; // Persists the player's last manual choice across overlay opens.
    let activeBankSlot = 'open'; // Which color group glows in keyboard/controller layouts.
    let activeBankResetTimer = 0; // Transient-tap fallback only; real held keyboard/controller banks suppress this.
    const hostedKeyboardSources = new Map(); // Lets keyup release the exact held bridge inputs a keydown created.
    const heldBankControls = new Set(); // Real keyboard/controller bank holds own the Lyre highlight until physical release.
    const hostedControllerSources = new Map(); // Records held gamepad notes/banks so Controller layout routes every down/up pair through the bridge.

    // Create the picker once in a real session: hide it for an NPC-led jam, reshow it if the musician leaves.
    const showSongPicker = Boolean(playerSession);

    leftMount.innerHTML = `
      <aside class="edgeMusicPanel compactUtilityPanel" aria-label="Left-side utility controls">
        <div class="concertinaGroupHead"><strong>Auto Pick</strong><small>4 slottable modes</small></div>
        <div class="edgeLeftStickRow fourWayAutoPickRow" aria-label="Four-way Auto Pick controls">
          <div class="autoPickCrossWrap">
            <div class="autoPickLoadoutHint" style="font-size:11px;opacity:.85">Assign patterns in Loadout → Instrument</div>
            <div class="autoPickCross" aria-label="Four-way Auto Pick mode cross">
              <button class="edgeControllerBtn autoPickCrossBtn" type="button" data-auto-pick-sector="0" aria-label="Select Up Auto Pick mode"><span class="directionGlyph">▲</span><span class="modeText">UP</span></button>
              <button class="edgeControllerBtn autoPickCrossBtn" type="button" data-auto-pick-sector="1" aria-label="Select Right Auto Pick mode"><span class="directionGlyph">▶</span><span class="modeText">RIGHT</span></button>
              <button class="edgeControllerBtn autoPickCrossBtn" type="button" data-auto-pick-sector="2" aria-label="Select Down Auto Pick mode"><span class="directionGlyph">▼</span><span class="modeText">DOWN</span></button>
              <button class="edgeControllerBtn autoPickCrossBtn" type="button" data-auto-pick-sector="3" aria-label="Select Left Auto Pick mode"><span class="directionGlyph">◀</span><span class="modeText">LEFT</span></button>
              <div class="autoPickCrossCenter">MODE</div>
            </div>
            <div class="autoPickCrossHint" data-auto-pick-hint>Tap direction</div>
          </div>
          <div class="edgeStickSide">
            <button class="edgeControllerBtn system" type="button" data-bridge-action="pause"><span class="glyph">START</span><span class="action-label">Exit</span></button>
            <button class="edgeControllerBtn system" type="button" data-bridge-reset-harmony><span class="glyph">↻</span><span class="action-label">Restart Harmony</span></button>
          </div>
        </div>
      </aside>`;

    rightMount.innerHTML = `
      <aside class="edgeMusicPanel fiveGroupBoardPanel" aria-label="Five-group note board">
        <div class="concertinaGroupHead"><strong>Five groups</strong><small>hold notes to continue Auto Pick</small></div>
        <div class="fiveGroupBoard">${groupDefinitions.map(group => `
          <section class="fiveGroupColumn" data-bank-slot="${group.slot}" style="--group-color:${group.color}" aria-label="${group.slot}">
            <div class="fiveGroupColorCap" aria-hidden="true"></div>
            <div class="fiveGroupButtons">${noteDefinitions.map(note => `<button class="edgeControllerBtn fiveGroupNoteBtn" type="button" data-direct-bank="${group.slot}" data-direct-note="${note.noteIndex}" style="--group-color:${group.color}"><span class="noteOrdinal"></span></button>`).join('')}</div>
          </section>`).join('')}</div>
        <div class="fiveGroupScaleReadout" aria-live="polite"><strong></strong><small></small></div>
        <div class="fiveGroupBottomBar">
          <div class="fiveGroupScaleRow" aria-label="Scale controls">
            <button class="edgeControllerBtn system" type="button" data-bridge-action="scale-prev"><span class="glyph">◀</span><span class="action-label">Prev scale</span></button>
            <button class="edgeControllerBtn system" type="button" data-bridge-action="scale-next"><span class="glyph">▶</span><span class="action-label">Next scale</span></button>
          </div>
          <div class="concertinaStrumWrap" aria-label="Right stick strum input">
            <div class="edgeStickPad strum" data-bridge-stick="right"><div class="edgeStickNub">STRUM</div></div>
            <small>Strum</small>
          </div>
        </div>
      </aside>`;

    // ── Compact song picker (lead mode only) ───────────────────────────
    let compactSongPicker = null;
    if (showSongPicker) {
      compactSongPicker = document.createElement('section');
      compactSongPicker.id = 'compactSongPicker';
      compactSongPicker.style.display = playerSession?.mode === 'jam' ? 'none' : ''; // Initial NPC-led session must not invite an unsynchronized song change.
      compactSongPicker.setAttribute('aria-label', 'Song selector');
      compactSongPicker.innerHTML = `<button id="compactSongPickerToggle" type="button" aria-expanded="false"><span class="songPickerTitle">Song</span><span class="songPickerChevron">▼</span></button><div id="compactSongPickerList" role="listbox" aria-label="Songs"></div>`;
      leftMount.parentElement?.appendChild(compactSongPicker);

      const positionCompactSongPicker = () => {
        const panel = leftMount.querySelector('.compactUtilityPanel');
        if (!panel) return;
        const bottomInset = Math.max(6, parseFloat(getComputedStyle(leftMount).bottom) || 6);
        const panelHeight = panel.getBoundingClientRect().height;
        compactSongPicker.style.bottom = `${Math.ceil(bottomInset + panelHeight + 7)}px`;
      };

      const renderCompactSongPicker = (menuState = null) => {
        let menu = menuState;
        try { menu ||= bridge.gameplayMenuState?.(); } catch (_) { menu = null; }
        if (!menu) return;
        const title = compactSongPicker.querySelector('.songPickerTitle');
        const list = compactSongPicker.querySelector('#compactSongPickerList');
        if (title) title.textContent = menu.selectedSongTitle || 'Choose song';
        if (!list) return;
        list.replaceChildren();
        let lastGroup = '';
        for (const song of menu.songs || []) {
          const group = String(song.group || 'Songs');
          if (group !== lastGroup) {
            const heading = document.createElement('div');
            heading.className = 'compactSongPickerGroup';
            heading.textContent = group;
            list.appendChild(heading);
            lastGroup = group;
          }
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'compactSongPickerItem';
          button.classList.toggle('selected', song.id === menu.selectedSong);
          button.dataset.compactSong = song.id;
          button.setAttribute('role', 'option');
          button.setAttribute('aria-selected', song.id === menu.selectedSong ? 'true' : 'false');
          const label = document.createElement('span');
          label.textContent = song.title;
          const meta = document.createElement('small');
          meta.textContent = song.id === menu.selectedSong ? 'Selected' : (song.bpm ? `${song.bpm} BPM` : 'Choose');
          button.append(label, meta);
          list.appendChild(button);
        }
      };
      compactSongPicker.querySelector('#compactSongPickerToggle')?.addEventListener('click', event => {
        event.preventDefault();
        const open = !compactSongPicker.classList.contains('open');
        compactSongPicker.classList.toggle('open', open);
        event.currentTarget.setAttribute('aria-expanded', open ? 'true' : 'false');
        if (open) renderCompactSongPicker();
      });
      compactSongPicker.querySelector('#compactSongPickerList')?.addEventListener('click', async event => {
        const button = event.target.closest('[data-compact-song]');
        if (!button) return;
        event.preventDefault();
        const songId = button.dataset.compactSong;
        let menu = bridge.selectGameplaySong?.(songId);
        compactSongPicker.classList.remove('open');
        compactSongPicker.querySelector('#compactSongPickerToggle')?.setAttribute('aria-expanded', 'false');
        if (songId !== 'freeplay') {
          try { menu = await bridge.startGameplaySong?.() || menu; }
          catch (error) { window.__farmLog?.(`music minigame: song start failed — ${error.message}`, 'warn'); }
        }
        renderCompactSongPicker(menu);
      });
      requestAnimationFrame(positionCompactSongPicker);
      setTimeout(positionCompactSongPicker, 120);
      window.addEventListener('resize', positionCompactSongPicker, { passive: true });
      window.__hobunjiHostedMusicResizeCleanup = () => window.removeEventListener('resize',positionCompactSongPicker);
      renderCompactSongPicker();
    }

    // ── Manual mobile/keyboard/controller layout cycle ──────────────────
    let layoutHud = document.getElementById('musicLayoutHud');
    if (!layoutHud) {
      layoutHud = document.createElement('section');
      layoutHud.id = 'musicLayoutHud';
      document.body.appendChild(layoutHud);
    }
    let modeHud = document.getElementById('musicModeShiftHud');
    if (!modeHud) {
      modeHud = document.createElement('section');
      modeHud.id = 'musicModeShiftHud';
      document.body.appendChild(modeHud);
    }

    // ── Score/combo/accuracy/chord readout ───────────────────────────────
    // The iframe's own Score/Combo/Accuracy row and chord/mode labels are
    // hidden in hosted mode (see lyre-performance.html) because they're
    // laid out for a full-width screen and clip inside this narrow note-
    // lane strip. lyre-performance.html's own hobunjiHostedMusicBridge
    // script already tracks them via MutationObserver and posts
    // {type:'status', score, combo, accuracy, feedback, chord} on every
    // change — this just renders that into a host-side readout with real
    // screen space — a bar along the bottom, ending just left of the
    // right-hand note buttons (see #musicPerformanceHud in style.css).
    let performanceHud = document.getElementById('musicPerformanceHud');
    if (!performanceHud) {
      performanceHud = document.createElement('section');
      performanceHud.id = 'musicPerformanceHud';
      performanceHud.innerHTML = `
        <div class="perfHudMainRow">
          <div class="perfHudRow perfHudScore"><span>Score</span><strong data-perf="score">0</strong></div>
          <div class="perfHudRow perfHudCombo"><span>Combo</span><strong data-perf="combo">0</strong><span data-perf="accuracy" class="perfHudAccuracy"></span></div>
        </div>
        <div class="perfHudChord" data-perf="chord"></div>
        <div class="perfHudJamSync" data-perf="jam" style="font-size:11px;opacity:.86" aria-live="off"></div>
        <div class="perfHudFeedback" data-perf="feedback"></div>`;
      document.body.appendChild(performanceHud);
    }
    const perfHudNodes = {
      score: performanceHud.querySelector('[data-perf="score"]'),
      combo: performanceHud.querySelector('[data-perf="combo"]'),
      accuracy: performanceHud.querySelector('[data-perf="accuracy"]'),
      chord: performanceHud.querySelector('[data-perf="chord"]'),
      jam: performanceHud.querySelector('[data-perf="jam"]'),
      feedback: performanceHud.querySelector('[data-perf="feedback"]'),
    };
    const onStatusMessage = event => {
      if (event.source !== frame.contentWindow) return;
      const data = event.data;
      if (!data || data.source !== 'hobunji-music-minigame' || data.type !== 'status') return;
      updateScaleReadout(bridge.getState?.()?.scaleName); // Jam following and settings can change the scale without a button press.
      if (perfHudNodes.score) perfHudNodes.score.textContent = data.score;
      if (perfHudNodes.combo) perfHudNodes.combo.textContent = data.combo;
      if (perfHudNodes.accuracy) perfHudNodes.accuracy.textContent = data.accuracy && data.accuracy !== '—' ? `· ${data.accuracy}` : '';
      if (perfHudNodes.chord) perfHudNodes.chord.textContent = data.chord || '';
      if (perfHudNodes.feedback) perfHudNodes.feedback.classList.toggle('show', !!data.feedbackVisible);
      if (perfHudNodes.feedback && data.feedback) perfHudNodes.feedback.textContent = data.feedback;
    };
    window.addEventListener('message', onStatusMessage);
    performanceHud.__hobunjiStatusListener = onStatusMessage;

    const applyHostedLayoutToFrame = () => {
      try { if (frame.contentWindow) frame.contentWindow.__hobunjiHostedInputLayout = activeInputLayout; } catch {}
    };
    const glyphsForLayout = layout => noteGlyphsByLayout[layout] || noteGlyphsByLayout.mobile;
    const heldNoteButtons = new Map(); // Physical input sources own their lit button until release, independently of touch holds.
    const setHostedNoteHeld = (noteIndex, sourceId, isDown) => {
      const button = isDown
        ? rightMount.querySelector(`.fiveGroupNoteBtn[data-direct-bank="${activeBankSlot}"][data-direct-note="${noteIndex}"]`)
        : heldNoteButtons.get(sourceId); // Release the bank captured at note-down even if the modifier changed meanwhile.
      if (!button) return;
      if (isDown) heldNoteButtons.set(sourceId, button);
      else heldNoteButtons.delete(sourceId);
      const held = isDown || [...heldNoteButtons.values()].includes(button); // Another physical source can still own this same note.
      if (button.classList.contains('input-held') !== held) button.classList.toggle('input-held', held);
    };
    const setHostedActionHeld = (action, held) => {
      const selector = `[data-bridge-action="${action}"]`; // Reuses the visible scale/exit buttons for controller action feedback.
      const button = leftMount.querySelector(selector) || rightMount.querySelector(selector); // Actions occur on either side of the instrument overlay.
      if (button && button.classList.contains('input-held') !== held) button.classList.toggle('input-held', held);
    };
    const pulseNoteButton = (bankSlot, noteIndex) => {
      const button = rightMount.querySelector(`.fiveGroupNoteBtn[data-direct-bank="${bankSlot}"][data-direct-note="${noteIndex}"]`);
      if (!button) return;
      button.classList.add('played');
      clearTimeout(button.__fiveGroupPlayedTimer);
      button.__fiveGroupPlayedTimer = setTimeout(() => button.classList.remove('played'), 170);
    };

    const renderLayoutHud = () => {
      const layoutOrder = ['mobile', 'keyboard', 'controller'];
      const prettyLayout = activeInputLayout[0].toUpperCase() + activeInputLayout.slice(1);
      layoutHud.innerHTML = `<button class="layoutCycleBtn" type="button" aria-label="Change music control layout. Current layout: ${prettyLayout}"><span>Layout</span><strong>${prettyLayout}</strong><b aria-hidden="true">↻</b></button>`;
      layoutHud.querySelector('.layoutCycleBtn')?.addEventListener('click', () => {
        const currentIndex = Math.max(0, layoutOrder.indexOf(activeInputLayout));
        setInputLayout(layoutOrder[(currentIndex + 1) % layoutOrder.length]);
      });
    };

    const modeHudGlyphFor = group => activeInputLayout === 'controller' ? group.controllerHint : group.keyboardHint;
    const renderModeHud = () => {
      modeHud.classList.toggle('hidden', activeInputLayout === 'mobile');
      modeHud.innerHTML = `<div class="modeHudTitle">Mode shifts</div><div class="modeHudRow">${groupDefinitions.map(group => `<div class="modeHudChip${group.slot === activeBankSlot ? ' active' : ''}" style="--group-color:${group.color}"><strong>${modeHudGlyphFor(group)}</strong></div>`).join('')}</div>`;
    };

    const updateBoardLabels = () => {
      const activeGlyphs = glyphsForLayout(activeInputLayout);
      rightMount.querySelectorAll('.fiveGroupColumn').forEach(column => {
        const bankSlot = column.dataset.bankSlot || 'open';
        const showColumnGlyphs = activeInputLayout === 'mobile' || bankSlot === activeBankSlot;
        column.classList.toggle('active', activeInputLayout === 'mobile' ? true : bankSlot === activeBankSlot);
        column.querySelectorAll('.fiveGroupNoteBtn').forEach(button => {
          const noteIndex = Number(button.dataset.directNote) || 0;
          const glyph = activeGlyphs[noteIndex];
          const ordinal = button.querySelector('.noteOrdinal');
          if (ordinal) ordinal.textContent = showColumnGlyphs ? glyph : '';
          button.classList.toggle('dim', !showColumnGlyphs);
          button.setAttribute('aria-label', `${bankSlot} note ${glyph}`);
        });
      });
    };

    const applyActiveBankVisuals = () => {
      if (activeInputLayout === 'mobile') activeBankSlot = 'open';
      renderModeHud();
      updateBoardLabels();
    };

    const setActiveBankSlot = slot => {
      activeBankSlot = groupDefinitions.some(g => g.slot === slot) ? slot : 'open';
      applyActiveBankVisuals();
    };

    const scheduleReturnToOpenBank = (delayMs = 340) => {
      clearTimeout(activeBankResetTimer);
      if (heldBankControls.size) return; // A real bank hold owns the highlight; transient input pulses cannot steal it.
      activeBankResetTimer = setTimeout(() => {
        if (!heldBankControls.size) setActiveBankSlot('open');
      }, delayMs);
    };

    const releaseHostedKeyboardInputs = () => {
      for (const [code, binding] of hostedKeyboardSources.entries()) {
        if (binding.kind === 'note') {
          bridge.noteUp(binding.value, binding.sourceId);
          setHostedNoteHeld(binding.value, binding.sourceId, false);
        }
        if (binding.kind === 'bank') {
          bridge.bankUp(binding.value, binding.sourceId);
          heldBankControls.delete(binding.value);
        }
        hostedKeyboardSources.delete(code);
      }
      if (activeInputLayout === 'keyboard' && !heldBankControls.size) setActiveBankSlot('open');
    };

    const setInputLayout = layout => {
      activeInputLayout = ['mobile', 'keyboard', 'controller'].includes(layout) ? layout : 'mobile';
      window.__hobunjiHostedControlLayout = activeInputLayout;
      applyHostedLayoutToFrame();
      releaseHostedKeyboardInputs();
      if (activeInputLayout !== 'controller') releaseHostedControllerInputs();
      renderLayoutHud();
      applyActiveBankVisuals();
      setTimeout(() => readMode(), 0);
    };

    const bindHeldButton = (button, down, up) => {
      let activePointer = null;
      button.addEventListener('pointerdown', event => {
        if (activePointer != null) return;
        event.preventDefault();
        activePointer = event.pointerId;
        button.classList.add('held');
        try { button.setPointerCapture?.(event.pointerId); } catch {}
        down(event);
      });
      const release = event => {
        if (activePointer !== event.pointerId) return;
        event.preventDefault();
        up(event);
        activePointer = null;
        button.classList.remove('held');
      };
      button.addEventListener('pointerup', release);
      button.addEventListener('pointercancel', release);
      button.addEventListener('lostpointercapture', event => {
        if (activePointer == null) return;
        up({ pointerId: activePointer, preventDefault(){} });
        activePointer = null;
        button.classList.remove('held');
      });
      button.addEventListener('contextmenu', event => event.preventDefault());
    };

    const beginVisibleNoteHold = (button, pointerId) => {
      const bankSlot = button.dataset.directBank || 'open'; // Held touch notes keep their color-group bank active for the full press.
      const noteIndex = Math.max(0, Math.min(3, Number(button.dataset.directNote) || 0));
      const bankControl = controlForBankSlot[bankSlot] || null; // Shifted color groups synthesize their bank modifier for as long as the note is held.
      const holdId = `${bankSlot}-${noteIndex}-${pointerId}-${Math.round(performance.now())}`; // Unique bridge sources allow simultaneous held touches without cross-releasing.
      const hold = { bankSlot, noteIndex, bankControl, bankSource:`hold-bank-${holdId}`, noteSource:`hold-note-${holdId}` };
      button.__activeMusicNoteHold = hold;
      setActiveBankSlot(activeInputLayout === 'mobile' ? 'open' : bankSlot);
      bridge.wakeAudio().catch(() => {});
      if (bankControl) bridge.bankDown(bankControl, hold.bankSource);
      bridge.noteDown(noteIndex, hold.noteSource);
      pulseNoteButton(bankSlot, noteIndex);
    };

    const endVisibleNoteHold = button => {
      const hold = button.__activeMusicNoteHold;
      if (!hold) return;
      button.__activeMusicNoteHold = null;
      bridge.noteUp(hold.noteIndex, hold.noteSource);
      if (hold.bankControl) bridge.bankUp(hold.bankControl, hold.bankSource);
      if (activeInputLayout !== 'mobile') scheduleReturnToOpenBank(120);
    };

    rightMount.querySelectorAll('.fiveGroupNoteBtn').forEach(button => {
      bindHeldButton(button,
        event => beginVisibleNoteHold(button, event.pointerId),
        () => endVisibleNoteHold(button));
    });

    leftMount.querySelectorAll('[data-auto-pick-sector]').forEach(button => {
      button.addEventListener('pointerdown', event => {
        event.preventDefault();
        const sector = Math.max(0, Math.min(3, Number(button.dataset.autoPickSector) || 0));
        bridge.wakeAudio().catch(() => {});
        if (typeof bridge.setAutoPickMode === 'function') bridge.setAutoPickMode(sector, 'host-auto-pick-cross');
        else {
          const vectors = [[0,-1],[1,0],[0,1],[-1,0]];
          const [x, y] = vectors[sector];
          bridge.leftStick(x, y, 'host-auto-pick-cross');
          bridge.releaseLeftStick();
        }
        readMode();
      });
      button.addEventListener('contextmenu', event => event.preventDefault());
    });

    [...leftMount.querySelectorAll('[data-bridge-action]'), ...rightMount.querySelectorAll('[data-bridge-action]')].forEach(button => {
      bindHeldButton(button, () => bridge.wakeAudio().catch(() => {}), () => { bridge.tap(button.dataset.bridgeAction); readMode(); });
    });
    leftMount.querySelector('[data-bridge-reset-harmony]')?.addEventListener('click', event => {
      event.preventDefault();
      bridge.resetHarmony();
    });

    const updateModeLabels = snapshot => {
      const stateSnapshot = snapshot || bridge.getState?.() || {};
      const labels = Array.isArray(stateSnapshot.leftStickModeLabels) ? stateSnapshot.leftStickModeLabels : ['SINGLE','F↔R','TREM 16','SKANK'];
      const selectedSector = Math.max(0, Math.min(3, Number.isFinite(Number(stateSnapshot.leftStickSector)) ? Number(stateSnapshot.leftStickSector) : 0));
      leftMount.querySelectorAll('[data-auto-pick-sector]').forEach(button => {
        const sector = Number(button.dataset.autoPickSector);
        const modeText = button.querySelector('.modeText');
        if (modeText) modeText.textContent = String(labels[sector] || `MODE ${sector + 1}`).replace(/\s+/g, ' ').slice(0, 8);
        button.classList.toggle('selected', sector === selectedSector);
      });
      const hint = leftMount.querySelector('[data-auto-pick-hint]');
      if (hint) hint.textContent = activeInputLayout === 'keyboard' ? 'Hold Shift' : (activeInputLayout === 'controller' ? 'Left stick' : 'Tap direction');
    };
    let lastJamHudAt = -Infinity; // Existing 180 ms HUD refresh reads potentially expensive chord diagnostics only once a second.
    const updateScaleReadout = scaleName => {
      const readout = rightMount.querySelector('.fiveGroupScaleReadout');
      if (!readout || !scaleName) return;
      let prompt = `${activeInputLayout === 'mobile' ? 'Tap' : 'Click'} ◀ ▶ to change scale`; // No keyboard binding exists for scale steps.
      if (activeInputLayout === 'controller') {
        const binding = musicControllerBindings();
        const buttons = ['musicScalePrev', 'musicScaleNext'].map(binding).filter(Boolean).map(code => window.InputBindings?.buttonLabel?.(code) || code);
        if (buttons.length) prompt = `${buttons.join(' / ')} to change scale`;
      }
      const label = PLAYER_SCALES[scaleName] || scaleName;
      const [title, hint] = [readout.firstElementChild, readout.lastElementChild];
      if (title.textContent !== label) title.textContent = label; // Unchanged text is left alone so status ticks cause no DOM churn.
      if (hint.textContent !== prompt) hint.textContent = prompt;
    };
    const readMode = () => {
      const state = bridge.getState?.();
      updateModeLabels(state);
      updateScaleReadout(state?.scaleName);
      if (!perfHudNodes.jam || Date.now() - lastJamHudAt < 1000) return;
      lastJamHudAt = Date.now();
      const jam = bridge.jamFollowState?.(); // Read cached follower clock; no extra controller loop or audio transport.
      perfHudNodes.jam.textContent = jam?.active ? `NPC sync · ${jam.bpm} BPM · ${jam.chord} · drift ${jam.driftMs} ms` : '';
    };

    // ── Keyboard: installed on BOTH the host window and the iframe's own
    // window, since frameEl.contentWindow.focus() (see onPlayerFrameLoaded)
    // moves keyboard focus into the iframe, and that focus hand-off fires a
    // `blur` the parent page's own gamepad-focus tracking would otherwise
    // treat as "not focused". Listening on both windows means it doesn't
    // matter which one actually holds focus. ──────────────────────────────
    const installHostedKeyboardBridge = targetWindow => {
      if (!targetWindow) return;
      const previous = targetWindow.__hobunjiHostedKeyboardBridgeHandlers; // Rebuilds replace stale closures left behind by an earlier hosted-control instance.
      if (previous) {
        targetWindow.removeEventListener('keydown', previous.keydown, true);
        targetWindow.removeEventListener('keyup', previous.keyup, true);
        targetWindow.removeEventListener('blur', previous.blur);
      }
      const keydown = event => {
        if (activeInputLayout !== 'keyboard' || event.target?.matches?.('input,select,textarea')) return;
        if (event.repeat) {
          // A physically held key fires a continuous stream of OS auto-repeat
          // keydowns (dozens/sec) for as long as it stays down — unlike a
          // mouse/touch hold, which fires nothing further after the initial
          // press. Only the very first (non-repeat) keydown should ever
          // re-trigger noteDown/bankDown below, but a repeat for a key we're
          // already holding as a Lyre note/bank still needs to be fully
          // consumed here (preventDefault + stopImmediatePropagation) rather
          // than silently falling through to every other keydown listener on
          // the page — otherwise the game's own input handling reprocesses
          // that same repeat stream for the entire hold, adding continuous
          // background work exactly correlated with holding a note that a
          // mouse/touch hold never causes. Keys we're not tracking (e.g. an
          // unrelated key repeating while typing) pass through untouched.
          if (hostedKeyboardSources.has(event.code)) { event.preventDefault(); event.stopImmediatePropagation?.(); }
          return;
        }
        const autoPickSector = autoPickSectorByArrow[event.code];
        if (event.shiftKey && Number.isInteger(autoPickSector)) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          bridge.wakeAudio().catch(() => {});
          if (typeof bridge.setAutoPickMode === 'function') bridge.setAutoPickMode(autoPickSector, 'host-shift-arrow');
          else {
            const vectors = [[0,-1],[1,0],[0,1],[-1,0]];
            const [x, y] = vectors[autoPickSector];
            bridge.leftStick(x, y, 'host-shift-arrow');
            bridge.releaseLeftStick();
          }
          readMode();
          return;
        }
        const noteIndex = noteIndexForKeyCode(event.code);
        if (Number.isInteger(noteIndex)) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          const sourceId = `host-key-${event.code}`;
          hostedKeyboardSources.set(event.code, { kind:'note', value:noteIndex, sourceId });
          bridge.wakeAudio().catch(() => {});
          bridge.noteDown(noteIndex, sourceId);
          setHostedNoteHeld(noteIndex, sourceId, true);
          pulseNoteButton(activeBankSlot, noteIndex);
          return;
        }
        const bankControl = keyboardBankByCode[event.code];
        if (bankControl) {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          const sourceId = `host-key-${event.code}`;
          hostedKeyboardSources.set(event.code, { kind:'bank', value:bankControl, sourceId });
          heldBankControls.add(bankControl);
          clearTimeout(activeBankResetTimer);
          bridge.wakeAudio().catch(() => {});
          bridge.bankDown(bankControl, sourceId);
          setActiveBankSlot(bankSlotByControl[bankControl] || 'open');
        }
      };
      const keyup = event => {
        const binding = hostedKeyboardSources.get(event.code);
        if (!binding) return;
        event.preventDefault();
        event.stopImmediatePropagation?.();
        if (binding.kind === 'note') {
          bridge.noteUp(binding.value, binding.sourceId);
          setHostedNoteHeld(binding.value, binding.sourceId, false);
        }
        if (binding.kind === 'bank') {
          bridge.bankUp(binding.value, binding.sourceId);
          heldBankControls.delete(binding.value);
        }
        hostedKeyboardSources.delete(event.code);
        if (binding.kind === 'bank') {
          const remainingBank = [...heldBankControls].at(-1);
          setActiveBankSlot(remainingBank ? (bankSlotByControl[remainingBank] || 'open') : 'open');
        }
      };
      // A blur on the host window or the iframe's own window can mean focus
      // merely moved to the OTHER half of this hosted pair (e.g. the player
      // mouse-looked/clicked the 3D scene while still physically holding a
      // note key) rather than the player actually alt-tabbing away — both
      // windows fire real note keydown/keyup independently of which one has
      // focus, so releasing every held note on that harmless internal
      // handoff would silently cut an arpeggio off mid-hold even though the
      // key is still down, with no further keydown ever arriving to revive
      // it (repeat events are filtered, and the real keyup lands on an
      // already-cleared source). document.hasFocus() stays true for the
      // whole tab through that handoff — only release when it's actually
      // false, meaning the tab/window itself lost focus.
      const blur = () => { if (!document.hasFocus()) releaseHostedKeyboardInputs(); };
      targetWindow.addEventListener('keydown', keydown, true);
      targetWindow.addEventListener('keyup', keyup, true);
      targetWindow.addEventListener('blur', blur);
      targetWindow.__hobunjiHostedKeyboardBridgeHandlers = { keydown, keyup, blur };
    };
    installHostedKeyboardBridge(window);
    installHostedKeyboardBridge(frame.contentWindow);

    // ── Gamepad: the host owns the entire pad in Controller layout (see
    // __hobunjiHostedInputLayout in lyre-performance.html — the ported
    // app's own pollGamepad stops self-polling once that's set) so bank
    // holds and the Lyre's active-bank glow share one input source. This
    // loop runs continuously via its own generation counter so a rebuilt
    // edge-controls instance invalidates any older poller instead of
    // stacking two. ──────────────────────────────────────────────────────
    const releaseHostedControllerInputs = () => {
      for (const [key, binding] of hostedControllerSources.entries()) {
        if (binding.kind === 'note') {
          bridge.noteUp(binding.value, binding.sourceId);
          setHostedNoteHeld(binding.value, binding.sourceId, false);
        }
        if (binding.kind === 'bank') {
          bridge.bankUp(binding.value, binding.sourceId);
          heldBankControls.delete(binding.value);
        }
        if (binding.kind === 'tap') setHostedActionHeld(binding.value, false);
        hostedControllerSources.delete(key);
      }
      bridge.releaseRightStick?.();
      if (activeInputLayout === 'controller' && !heldBankControls.size) setActiveBankSlot('open');
    };

    const controllerPollGeneration = (window.__hobunjiHostedControllerPollGeneration || 0) + 1;
    window.__hobunjiHostedControllerPollGeneration = controllerPollGeneration;
    let controllerPrevButtons = new Map(); // Used to edge-track semantic music actions after controller remapping.
    let controllerAutoPickSector = -1;
    let controllerRightStickActive = false;
    const controllerBinding = actionId => {
      const currentBindings = window.InputBindings?.getCurrentBindings?.()?.controller; // Used to preserve explicit Unbound values while still supporting shipped defaults before saved settings exist.
      if (currentBindings && Object.prototype.hasOwnProperty.call(currentBindings, actionId)) return currentBindings[actionId];
      const defaults = window.InputBindings?.getDefaultBindings?.('controller'); // Keeps music's controller schema/defaults decoupled from the global gameplay config.
      return defaults && Object.prototype.hasOwnProperty.call(defaults, actionId) ? defaults[actionId] : null;
    };
    const controllerButton = (frame, actionId, key, kind, value) => {
      const bindingCode = controllerBinding(actionId); // Used to route this musical action through the same controller mapping shown in Settings.
      // Banks keep their responsive analog-trigger threshold; everything else
      // uses the ordinary digital one. Read from the frame's shared per-code
      // values rather than re-deriving them from the raw Gamepad each call.
      const pressed = Boolean(bindingCode) && frame.isDown(bindingCode, { triggerThreshold: kind === 'bank' ? 0.28 : 0.55, buttonThreshold: 0.55, stickThreshold: 0.55 });
      const wasPressed = Boolean(controllerPrevButtons.get(actionId)); // Used to emit one note/bank/tap edge per configured press.
      if (pressed === wasPressed) return;
      controllerPrevButtons.set(actionId, pressed);
      const sourceId = `host-gp-${key}`;
      if (kind === 'note') {
        if (pressed) {
          hostedControllerSources.set(key, { kind, value, sourceId });
          bridge.wakeAudio().catch(() => {});
          bridge.noteDown(value, sourceId);
          setHostedNoteHeld(value, sourceId, true);
          pulseNoteButton(activeBankSlot, value);
        } else {
          bridge.noteUp(value, sourceId);
          setHostedNoteHeld(value, sourceId, false);
          hostedControllerSources.delete(key);
        }
        return;
      }
      if (kind === 'bank') {
        if (pressed) {
          hostedControllerSources.set(key, { kind, value, sourceId });
          heldBankControls.add(value);
          clearTimeout(activeBankResetTimer);
          bridge.wakeAudio().catch(() => {});
          bridge.bankDown(value, sourceId);
          setActiveBankSlot(bankSlotByControl[value] || 'open');
        } else {
          bridge.bankUp(value, sourceId);
          hostedControllerSources.delete(key);
          heldBankControls.delete(value);
          const remainingBank = [...heldBankControls].at(-1);
          setActiveBankSlot(remainingBank ? (bankSlotByControl[remainingBank] || 'open') : 'open');
        }
        return;
      }
      if (kind === 'tap') {
        setHostedActionHeld(value, pressed);
        if (pressed) {
          hostedControllerSources.set(key, { kind, value, sourceId });
          bridge.wakeAudio().catch(() => {});
          bridge.tap(value);
          readMode();
        } else hostedControllerSources.delete(key);
      }
    };

    let unsubscribeHostedController = null; // Slot in ControllerInput's shared frame loop for this hosted session.
    const pollHostedController = (frame) => {
      // A newer hosted session supersedes this one: drop out of the shared
      // loop entirely rather than staying registered as a dead no-op.
      if (window.__hobunjiHostedControllerPollGeneration !== controllerPollGeneration) {
        unsubscribeHostedController?.();
        unsubscribeHostedController = null;
        return;
      }
      const gamepad = activeInputLayout === 'controller' ? frame.pad : null;
      if (!gamepad) {
        if (hostedControllerSources.size || controllerRightStickActive) releaseHostedControllerInputs();
        controllerPrevButtons = new Map();
        controllerAutoPickSector = -1;
        return;
      }

      controllerButton(frame, 'musicBank1', 'bank-1', 'bank', 'lt');
      controllerButton(frame, 'musicBank2', 'bank-2', 'bank', 'rt');
      controllerButton(frame, 'musicBank3', 'bank-3', 'bank', 'lb');
      controllerButton(frame, 'musicBank4', 'bank-4', 'bank', 'rb');
      // Resolve modifiers first so simultaneous bank + note presses sound and light the same bank.
      controllerButton(frame, 'musicNote1', 'note-1', 'note', 0);
      controllerButton(frame, 'musicNote2', 'note-2', 'note', 1);
      controllerButton(frame, 'musicNote3', 'note-3', 'note', 2);
      controllerButton(frame, 'musicNote4', 'note-4', 'note', 3);
      controllerButton(frame, 'musicPause', 'pause', 'tap', 'pause');
      controllerButton(frame, 'musicScalePrev', 'scale-prev', 'tap', 'scale-prev');
      controllerButton(frame, 'musicScaleNext', 'scale-next', 'tap', 'scale-next');

      const lxRaw = Number(gamepad.axes[0]) || 0;
      const lyRaw = Number(gamepad.axes[1]) || 0;
      const lx = Math.abs(lxRaw) < 0.22 ? 0 : lxRaw;
      const ly = Math.abs(lyRaw) < 0.22 ? 0 : lyRaw;
      if (Math.hypot(lx, ly) >= 0.58) {
        const sector = Math.abs(lx) > Math.abs(ly) ? (lx > 0 ? 1 : 3) : (ly > 0 ? 2 : 0); // Up, Right, Down, Left.
        if (sector !== controllerAutoPickSector) {
          controllerAutoPickSector = sector;
          bridge.setAutoPickMode?.(sector, 'host-gamepad-auto-pick');
          readMode();
        }
      } else controllerAutoPickSector = -1;

      // The gameplay camera owner reads RS from this same ControllerInput frame.
      // Music owns note buttons and LS only; RS never triggers a manual strum.

    };
    unsubscribeHostedController = window.ControllerInput?.subscribe?.(
      'music-minigame', pollHostedController, window.ControllerInput.PRIORITY.music,
    ) || null;

    // Right stick (strum) still uses a drag gesture — a single up/down
    // flick, not a 4-way pick, so it stays discoverable without a gamepad.
    const bindStick = (pad, hand, maxTranslate) => {
      const nub = pad?.querySelector('.edgeStickNub');
      if (!pad || !nub) return;
      let pointerId = null;
      const normalized = event => {
        const rect = pad.getBoundingClientRect();
        let x = ((event.clientX - rect.left) / rect.width - 0.5) * 2;
        let y = ((event.clientY - rect.top) / rect.height - 0.5) * 2;
        const length = Math.hypot(x, y);
        if (length > 1) { x /= length; y /= length; }
        return [x, y];
      };
      const route = event => {
        const [x, y] = normalized(event);
        nub.style.transform = `translate(${Math.max(-1, Math.min(1, x)) * maxTranslate}px, ${Math.max(-1, Math.min(1, y)) * maxTranslate}px)`;
        if (hand === 'left') bridge.leftStick(x, y, 'host-left-stick');
        else bridge.rightStick(x, y, 'host-right-stick');
      };
      pad.addEventListener('pointerdown', event => {
        if (pointerId != null) return;
        event.preventDefault();
        pointerId = event.pointerId;
        pad.classList.add('held');
        try { pad.setPointerCapture?.(event.pointerId); } catch {}
        bridge.wakeAudio().catch(() => {});
        bridge.announceInput(hand === 'left' ? 'arpPad' : 'strumPad');
        route(event);
      });
      pad.addEventListener('pointermove', event => { if (pointerId === event.pointerId) { event.preventDefault(); route(event); } });
      const release = event => {
        if (pointerId !== event.pointerId) return;
        event.preventDefault();
        if (hand === 'left') bridge.releaseLeftStick(); else bridge.releaseRightStick();
        pointerId = null;
        pad.classList.remove('held');
        nub.style.transform = 'translate(0,0)';
        readMode();
      };
      pad.addEventListener('pointerup', release);
      pad.addEventListener('pointercancel', release);
      pad.addEventListener('lostpointercapture', () => {
        if (pointerId == null) return;
        if (hand === 'left') bridge.releaseLeftStick(); else bridge.releaseRightStick();
        pointerId = null;
        pad.classList.remove('held');
        nub.style.transform = 'translate(0,0)';
        readMode();
      });
      pad.addEventListener('contextmenu', event => event.preventDefault());
    };
    bindStick(rightMount.querySelector('[data-bridge-stick="right"]'), 'right', 20);

    applyHostedLayoutToFrame();
    renderLayoutHud();
    readMode();
    applyActiveBankVisuals();
    clearInterval(window.__hobunjiModeLabelTimer);
    window.__hobunjiModeLabelTimer = setInterval(readMode, 180); // Keeps host labels synchronized after slot edits inside Music setup.

    return true;
  }

  // ── Ambient NPC performance (no visible UI, no human input) ─────────
  function stopAmbientForNpc(npcId) {
    const frame = ambientFrames.get(npcId);
    if (!frame) return;
    ambientFrames.delete(npcId);
    try { bridgeOf(frame)?.stopAmbientLead?.(); }
    catch (error) { window.__farmLog?.(`[music] NPC performance teardown failed: ${error.message}`, 'warn'); }
    finally { frame.remove(); } // Never retain a retired iframe if audio teardown throws.
  }

  function updateAmbientGain(npcId, frame) {
    const bridge = bridgeOf(frame);
    if (!bridge?.setAmbientGain) return; // A not-yet-loaded iframe is retried on its load event.
    const raw = deps?.getNpcMusicGain?.(npcId) ?? 1; // Older host/test adapters retain unity gain.
    const gain = Number.isFinite(raw) ? Math.max(0, Math.min(1, raw)) : 0;
    const previous = ambientFrameGains.get(frame);
    if (previous !== undefined && Math.abs(previous-gain) < .005 && gain !== 0 && gain !== 1) return;
    if (previous === gain) return;
    bridge.setAmbientGain(gain);
    ambientFrameGains.set(frame, gain);
  }

  function startAmbientForNpc(npcId, songId) {
    const frame = document.createElement('iframe');
    frame.className = 'musicAmbientFrame';
    frame.setAttribute('aria-hidden', 'true');
    frame.title = 'Ambient instrument performance';
    frame.allow = 'autoplay';
    ambientFrames.set(npcId, frame); // Register the owner before the real document can load.
    // Gives the ambient metronome a beat matching the ground this NPC is
    // actually standing on (see game.js's npcFootstepSampleUrl) instead of
    // a generic click — null falls back to the iframe's own default.
    const footstepSampleUrl = deps.getNpcFootstepSampleUrl?.(npcId) || null;
    frame.addEventListener('load', () => {
      if (ambientFrames.get(npcId) !== frame) return; // Ignore a load from a retired performer.
      updateAmbientGain(npcId, frame); // Store gain before the iframe creates its audio graph or schedules its first attack.
      bridgeOf(frame)?.startAmbientLead?.(songId, footstepSampleUrl)?.catch(error => {
        if (ambientFrames.get(npcId) === frame) window.__farmLog?.(`[music] NPC performance failed: ${error.message}`, 'info');
      });
    }, { once: true });
    frame.src = MUSIC_MINIGAME_SRC;
    document.body.appendChild(frame); // Avoid an about:blank load consuming the one-shot handler.
  }

  let lastSharedTuningSignature = sharedPerformanceTuningSignature(); // The existing one-second ambient scheduler watches in-game tuning changes without extra timers.
  let _tickAccum = 0;
  let gainTickAccum = 0; // Ten updates per second only while there are live ambient performers.
  function tick(dt) {
    if (ambientFrames.size) {
      gainTickAccum += dt;
      if (gainTickAccum >= .1) {
        gainTickAccum %= .1;
        for (const [npcId, frame] of ambientFrames) updateAmbientGain(npcId, frame);
      }
    } else gainTickAccum = 0;
    _tickAccum += dt;
    if (_tickAccum < AMBIENT_RECHECK_S) return;
    _tickAccum = 0;
    if (!deps) return;
    if (playerSession?.instrumentMode === 'performance') bridgeOf(frameEl)?.syncGameplayTuning?.(); // Dev Mode toggling off relocks an already-open player's iframe without another timer.
    const nextTuningSignature = sharedPerformanceTuningSignature(); // Do not restart NPC audio when unrelated Auto Pick preferences change.
    if (nextTuningSignature !== lastSharedTuningSignature) {
      lastSharedTuningSignature = nextTuningSignature;
      for (const npcId of [...ambientFrames.keys()]) stopAmbientForNpc(npcId); // Hidden NPC iframes hold their original note set; relaunch them in the new key.
      for (const [area, leader] of leaderByArea) if (leader.type === 'npc') leaderByArea.delete(area); // Never discard the player's own solo leader.
      window.__farmLog?.(`[music] Shared player/NPC tuning changed to ${nextTuningSignature}; restarting ambient performers`, 'info');
    }
    const performers = deps.listInstrumentPerformers();
    const performerById = new Map(performers.map(performer => [performer.npcId,performer])); // One linear lookup table replaces an O(N²) schedule scan when multiple hidden NPC frames exist.
    if (playerSession?.instrumentMode === 'puzzle') silenceAmbientForPuzzle(); // Includes NPCs whose schedules become active mid-puzzle.
    // Keep the transport alive within the player's map, even at zero gain,
    // so approaching a musician never restarts the performance or beat clock.
    const currentArea = deps.getCurrentArea();

    // Stop ambient audio (and release leadership) for anyone no longer on
    // duty, or on duty in a map the player has since left.
    for (const npcId of [...ambientFrames.keys()]) {
      const performer = performerById.get(npcId);
      if (performer && performer.area === currentArea) continue;
      stopAmbientForNpc(npcId);
      for (const [area, leader] of leaderByArea) {
        if (leader.type === 'npc' && leader.id === npcId) leaderByArea.delete(area);
      }
    }

    for (const performer of performers) {
      if (performer.area !== currentArea) continue; // Not audible from here — don't even start it.
      if (playerSession?.instrumentMode === 'puzzle' && playerSession.area === performer.area) continue; // Puzzle mode never has an NPC chord or root-pad backing track.
      if (ambientFrames.has(performer.npcId)) continue; // Already sounding.
      const leader = leaderByArea.get(performer.area);
      if (leader?.type === 'player' && playerSession?.instrumentMode !== 'performance') continue; // Outside a jam, preserve the original leader's claim.
      leaderByArea.set(performer.area, { type: 'npc', id: performer.npcId, songId: performer.songId, startedAt: Date.now() });
      startAmbientForNpc(performer.npcId, performer.songId);
    }
    syncPlayerWithNpc(performers); // Reuses this existing one-second scheduler: no extra animation frame loop or timer.
  }

  window.MusicMinigame = {
    init,
    beginPlayerSession,
    setPuzzleBeatClock,clearPuzzleBeatClock, // Cave and ruin scores use one existing instrument to schedule flute release.
    getEquippedInstrument: () => deps?.getEquippedInstrument?.() || null,
    close,
    switchInstrumentMode, // Lets other gameplay systems open the legacy performance controls without rewriting the puzzle path.
    get lastPuzzleSong() { return lastPuzzleSong; },
    tick,
    renderNoteKeySettings, // Called once at boot by game.js, the same way it calls window.InputSettingsPanel.render().
    renderPatternLoadoutSettings,
    renderFreeplayKeySettings,
    patternOptions: () => [...AUTO_PICK_PATTERNS.map(pair => pair.slice()), // Loadout → Instrument reuses the exact existing automatic pattern list,
      ...(window.PickingPatterns?.LEARNABLE || []).filter(pattern => window.InstrumentPatternLoadout?.hasLearned?.(pattern.id)).map(pattern => [pattern.id, pattern.name]), // learned in the world,
      ...(window.PickingPatterns?.storedPatterns() || []).map(pattern => [pattern.id, pattern.name])], // then the player's own.
    get state() { return playerSession; },
    // True while any instrument NPC's ambient audio is sounding, even when
    // the player's own overlay is closed — see updateLyreDucking in
    // js/music-system.js, which ducks the game's ambient bgm/cues for as
    // long as either this or the player session is active.
    get ambientActive() {
      for (const frame of ambientFrames.values()) if ((ambientFrameGains.get(frame) ?? 1) > .002) return true;
      return false; // Do not duck the background soundtrack for inaudible performances.
    },
    diagnostics: () => ({latestChange:'Distance-attenuated NPC performances and shared inn-floor footstep samples; uninterrupted NPC transport.',
      controllerOwner:window.ControllerInput?.owner||null,actionLockActive:!!musicActionLock,
      jamFollow:bridgeOf(frameEl)?.jamFollowState?.()||{active:false},
      sharedTuning:sharedPerformanceTuningSignature(), // On-mobile diagnostics compare the effective key with each musician's actual audible state.
      musicDevTuning:gameMusicDevMode(),
      instrumentSlots:window.InstrumentPatternLoadout?.getSlots?.(deps?.getEquippedInstrument?.()) || null,
      playerTuning:playerSession?.instrumentMode === 'performance' ? (() => { const state = bridgeOf(frameEl)?.getState?.(); return {tonicMidi:state?.tonicMidi,scaleName:state?.scaleName}; })() : null, // On-device key readout without the console.
      player:playerSession?{mode:playerSession.mode,instrumentMode:playerSession.instrumentMode,instrumentKey:playerSession.instrumentKey,echoChallengeId:playerSession.echoChallenge?.id||null,npcId:playerSession.npcId||null}:null,
      lastPuzzleSong:lastPuzzleSong,puzzleBeatClock,lastPuzzleInputTiming, // Mobile diagnostics show the actual physical note timing and audio transport.
      flute:window.KurrayaInstrument?.fluteDiagnostics?.()||null,
      tnakatong:window.TnakatongInstrument?.diagnostics?.()||null,
      npcPerformances:[...ambientFrames].map(([npcId,frame])=>({npcId,distanceGain:ambientFrameGains.get(frame)??null,...bridgeOf(frame)?.ambientPerformanceState?.()}))}),
  };
})();
