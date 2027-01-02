(() => {
  'use strict';

  // Kurraya hold assembly + reactive twitch — extracted out of game.js
  // following the same window.<Namespace> + init(deps) pattern already used
  // by js/fishing-minigame.js and js/mount-system.js.
  //
  // Ported directly from the reference mockup's authored two-plane
  // "avatarEquipmentAuthoring.kurraya" fit (EMBEDDED_FOROJI_RECORD in the
  // uploaded HAMusicMinigameV2.html — a front-view plane crossed with a
  // top-view plane, tilted together) and its note-reactive twitch
  // (triggerKurrayaGameplayTwitch/updateKurrayaGameplayTwitch) instead of a
  // plain flat billboard: front.png alone read as a static 2D cutout from
  // most angles, and an idle sine sway had nothing to do with the actual
  // music. The twitch fires per real sounded note instead (see
  // js/music-minigame.js's 'sounded-note' relay), so the instrument visibly
  // reacts to what's actually playing rather than looping on its own
  // independent clock.
  let deps = null;
  function init(injectedDeps) {
    deps = injectedDeps;
    installHostedSampleHook();
    installMinimalPerformanceUiHook();
    installFluteUpdater();
  }

  const KURRAYA_TOP_ASSET = { path: 'assets/toolsprites/kurraya_top.png', width: 318, height: 247 };
  const KURRAYA_AUDIO_ASSET = { path: 'assets/audio/music/instruments/sfx_kurraya_pluck.m4a', filename: 'sfx_kurraya_pluck.m4a' }; // Bundled pluck fed into hosted Kurraya samplers unless the user explicitly chose a custom Kurraya source in Music Lab.
  const TNAKATONG_AUDIO_ASSET = { path: "assets/audio/music/instruments/sfx_t'nakatong_hit.m4a", filename: "sfx_t'nakatong_hit.m4a" }; // Same root as Kurraya; never restore the pluck cache.
  const FLUTE_AUDIO_ASSET = { path: 'assets/audio/music/instruments/sfx_flute_note.m4a', filename: 'sfx_flute_note.m4a' }; // Optional authored flute recording; performance uses its MIDI-pitched flute fallback until this file exists.
  const KURRAYA_CUSTOM_SAMPLE_KEY = 'hobunji.kurrayaCustomSample.v1'; // Read by hosted-sample startup so an explicitly imported Music Lab Kurraya SFX survives into gameplay.
  const KURRAYA_MUSIC_FRAME_SRC = 'assets/minigames/lyre-performance.html'; // Identifies both the player's visible performance iframe and ambient NPC performance iframes.
  const KURRAYA_MINIMAL_PERFORMANCE_UI = true; // Temporary presentation flag used to leave only notes, Auto Pick/arpeggio selection, and scale selection visible during player performances.
  const KURRAYA_MINIMAL_UI_HIDDEN_SELECTORS = [ // Host-side music chrome suppressed while the temporary minimal presentation is active.
    '#compactSongPicker',
    '#musicLayoutHud',
    '#musicModeShiftHud',
    '#musicPerformanceHud',
    '#musicMinigameCloseBtn',
    '#leftMusicControls .concertinaGroupHead',
    '#leftMusicControls .edgeStickSide',
    '#leftMusicControls .autoPickCrossHint',
    '#rightMusicControls .concertinaGroupHead',
    '#rightMusicControls .concertinaStrumWrap',
  ];
  const KURRAYA_SAMPLE_RESTORE_WAIT_MS = 350; // Gives the minigame's ordinary bundled-sample IndexedDB restore a short chance before fetching the guaranteed repo asset.
  const KURRAYA_CUSTOM_SAMPLE_RESTORE_WAIT_MS = 1200; // Gives user-imported Music Lab PCM extra IndexedDB/decode time on slower phones before treating its preference as stale.
  const KURRAYA_SAMPLE_IMPORT_TIMEOUT_MS = 5000; // Prevents a failed browser decoder from blocking Kurraya controls indefinitely.
  const KURRAYA_SAMPLE_ANALYSIS_WAIT_MS = 1400; // Lets the existing root-note analyzer finish before the first pitched performance begins.
  const KURRAYA_SAMPLE_GATED_BRIDGE_METHODS = [ // Sound-producing/control methods queued behind sample readiness so no fallback-pluck note leaks through first.
    'noteDown', 'noteUp', 'bankDown', 'bankUp', 'tap',
    'leftStick', 'setAutoPickMode', 'rightStick', 'releaseLeftStick', 'releaseRightStick',
    'useGameplayFootstepMetronome', 'resetHarmony', 'setHarmonyPattern', 'startGameplaySong', 'startBackupPreviewSong',
    'startAmbientLead', 'stopBackupPreview', 'enterJamMode',
  ];
  // The front plane's own geometry/scale already comes from the caller's
  // TOOL_ITEM_DEFS.kurraya/toolTextures — only the top plane's relationship
  // to it, and the whole assembly's rest tilt, are authored data here.
  const KURRAYA_TOP_PART = {
    position: { x: 0.0005558199292840047, y: 0.43167346207010837, z: -0.155 },
    rotationDeg: { x: 90, y: -1.987846675914698e-16, z: -178.43603708156874 },
    scaleRelativeToFront: 0.46 / 0.46, // Both parts were authored at the same 0.46 plane scale — kept as an explicit ratio rather than assuming equal.
  };
  // The assembly's authored attachment tilt is the z slant alone. The mockup fit it came from also carried a y turn of
  // about 5.2°, which angled the nut back into the portrait and had to be undone by hand in the editor; it is left out.
  const KURRAYA_REST_ROTATION = { x: 0, y: 0, z: -72.398815421906 * Math.PI / 180 };
  const KURRAYA_TWITCH_AXIS = 'z';
  // In game the instrument is held exactly at that tilt: left hand on the neck, right hand plucking.
  const KURRAYA_NECK_GRIP_HEIGHT = 0.23; // Fraction of the front plane's height above its centre where the fretting hand holds the neck.

  const FRET_HAND_SEAT = { x: 0, y: 0.2, z: -0.7, pitch: 25, yaw: 0, roll: 0 }; // Fretting hand relative to the neck grip, in hand heights along the hand's own axes: palm behind the neck, fingers hooked over its lower edge.
  const REFERENCE_HOLD_BASE = { x: -0.205, y: 0.132, z: 0 }; // Tool-hand anchor of the mao-ao body the note was authored on, avatar-local.

  // The authored free right (plucking) hand, avatar-local. rendered = where the hand model's origin belongs; the socket
  // sits one calibration offset away.
  function pluckHandPose(THREE, pose, calibrationPosition = null) {
    if (!THREE || !pose) return null;
    const num = value => Number(value) || 0, deg = Math.PI / 180;
    const quaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(num(pose.pitch) * deg, num(pose.yaw) * deg, num(pose.roll) * deg, 'YXZ'));
    const rendered = new THREE.Vector3(num(calibrationPosition?.x), num(calibrationPosition?.y), num(calibrationPosition?.z))
      .applyQuaternion(quaternion).add(new THREE.Vector3(num(pose.x), num(pose.y), num(pose.z)));
    return { rendered, quaternion };
  }
  const restQuaternion = (THREE) => new THREE.Quaternion().setFromEuler(new THREE.Euler(KURRAYA_REST_ROTATION.x, KURRAYA_REST_ROTATION.y, KURRAYA_REST_ROTATION.z));
  // The free hand is authored avatar-local on the reference body, but the instrument moves with species height and ground
  // clearance. Keep the hand's authored place ON THE INSTRUMENT: express it against the reference body's hold for this same
  // note pose, then read it back from the live instrument.
  // A posterior-relative pose carries posteriorHandOrigin (written by the editor's conversion) in place of the hand anchor.
  function pluckHandWorld(THREE, holder, rendered) {
    const assembly = liveAssembly(holder), pose = holder?.userData?.kurrayaPose;
    if (!assembly || !pose) return null;
    const num = value => Number(value) || 0, deg = Math.PI / 180, scale = Number(pose.scale) > 0 ? Number(pose.scale) : 1;
    assembly.updateMatrix();
    const origin = (pose.posteriorRelative && pose.posteriorHandOrigin) || REFERENCE_HOLD_BASE;
    const reference = new THREE.Matrix4().compose(
      new THREE.Vector3(num(origin.x) + num(pose.x), num(origin.y) + num(pose.y) * (pose.posteriorRelative ? Number(origin.spine) || 1 : 1), num(origin.z) + num(pose.z)),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(num(pose.pitch) * deg, num(pose.yaw) * deg, num(pose.roll) * deg, 'YXZ')),
      new THREE.Vector3(scale, scale, scale))
      .multiply(new THREE.Matrix4().compose(assembly.position, restQuaternion(THREE), assembly.scale));
    assembly.updateWorldMatrix(true, false);
    return assembly.localToWorld(rendered.clone().applyMatrix4(reference.invert()));
  }
  // Moves the fretting LEFT hand onto the neck. `socket` arrives as the authored primary grip, which is shaped for a right
  // hand: seat it as one (the socket is the middle of the hand, so on the neck itself the flat neck would cut the palm),
  // then render its reflection across the holder. The two hand models carry different built-in turns, hence the bases
  // (from rig.copyGripWristBasis). handUnit = rendered hand height; offsetFor(q) = world calibration offset at that turn.
  function seatFretHand(THREE, holder, socket, handUnit, rightBasis, leftBasis, offsetFor = null) {
    const neck = neckGripWorld(holder, new THREE.Vector3());
    if (!neck) return false;
    const seat = FRET_HAND_SEAT, deg = Math.PI / 180;
    const right = socket.quaternion.clone()
      .multiply(new THREE.Quaternion().setFromEuler(new THREE.Euler(seat.pitch * deg, seat.yaw * deg, seat.roll * deg, 'YXZ')));
    const frame = holder.getWorldQuaternion(new THREE.Quaternion()), unframe = frame.clone().invert();
    const local = unframe.clone().multiply(right).multiply(rightBasis);
    local.set(local.x, -local.y, -local.z, local.w);
    local.multiply(new THREE.Quaternion(0, 1, 0, 0)); // Half-roll about the fingers: the palm faces up into the neck it sits under.
    const left = frame.clone().multiply(local).multiply(leftBasis.clone().invert()).normalize();
    const reach = new THREE.Vector3(seat.x, seat.y, seat.z).multiplyScalar(handUnit).applyQuaternion(right);
    if (offsetFor) reach.add(offsetFor(right));
    reach.applyQuaternion(unframe); reach.x = -reach.x; reach.applyQuaternion(frame);
    socket.quaternion.copy(left);
    socket.position.copy(neck).add(reach);
    if (offsetFor) socket.position.sub(offsetFor(left));
    return true;
  }
  // World position of the neck grip on a live assembly (or on a holder wrapping one).
  function liveAssembly(holder) {
    let assembly = null;
    holder?.traverse?.(node => { if (!assembly && node.userData?.kurrayaNeckY) assembly = node; });
    return assembly;
  }
  function neckGripWorld(holder, target) {
    const assembly = liveAssembly(holder);
    if (!assembly) return null;
    assembly.updateWorldMatrix(true, false);
    return assembly.localToWorld(target.set(0, assembly.userData.kurrayaNeckY, 0));
  }

  let _hostedSampleHookInstalled = false; // Ensures init() registers the document-level iframe load hook only once.
  let _minimalPerformanceUiHookInstalled = false; // Ensures the host DOM observer for the temporary minimal Kurraya presentation is registered only once.
  let _minimalPerformanceUiRefreshPending = false; // Coalesces UI mutations into one animation-frame refresh while music controls are being rebuilt.

  function sampleLog(message, level = 'info') {
    window.__farmLog?.(`kurraya sample: ${message}`, level);
  }

  function isKurrayaMusicFrame(frame) {
    const src = frame?.getAttribute?.('src') || ''; // Used to ignore unrelated iframes and the player's about:blank teardown load.
    return src.includes(KURRAYA_MUSIC_FRAME_SRC);
  }
  function isFluteMusicFrame(frame) {
    return /(?:[?&])instrument=flute(?:&|$)/.test(frame?.getAttribute?.('src') || ''); // Host and iframe agree on the selected instrument without changing shared performance controls.
  }

  function setMinimalElementHidden(element, hidden) {
    if (!element) return;
    const savedDisplayAttribute = 'data-kurraya-minimal-display'; // Stores any pre-existing inline display value so temporary suppression can be reversed cleanly.
    if (hidden) {
      if (!element.hasAttribute(savedDisplayAttribute)) element.setAttribute(savedDisplayAttribute, element.style.display || '');
      if (element.style.display !== 'none') element.style.setProperty('display', 'none', 'important');
      return;
    }
    if (!element.hasAttribute(savedDisplayAttribute)) return;
    const previousDisplay = element.getAttribute(savedDisplayAttribute) || ''; // Restores the exact inline display value that existed before minimal mode hid the element.
    element.style.removeProperty('display');
    if (previousDisplay) element.style.display = previousDisplay;
    element.removeAttribute(savedDisplayAttribute);
  }

  function setMinimalFrameHidden(frame, hidden) {
    if (!frame) return;
    const savedOpacityAttribute = 'data-kurraya-minimal-opacity'; // Stores the iframe's prior inline opacity while its visual minigame surface is temporarily suppressed.
    const savedPointerAttribute = 'data-kurraya-minimal-pointer-events'; // Stores the iframe's prior pointer behavior while host-side controls remain interactive.
    if (hidden) {
      if (!frame.hasAttribute(savedOpacityAttribute)) frame.setAttribute(savedOpacityAttribute, frame.style.opacity || '');
      if (!frame.hasAttribute(savedPointerAttribute)) frame.setAttribute(savedPointerAttribute, frame.style.pointerEvents || '');
      if (frame.style.opacity !== '0') frame.style.opacity = '0';
      if (frame.style.pointerEvents !== 'none') frame.style.pointerEvents = 'none';
      return;
    }
    if (frame.hasAttribute(savedOpacityAttribute)) {
      const previousOpacity = frame.getAttribute(savedOpacityAttribute) || ''; // Restores the iframe's previous inline opacity when the performance closes.
      frame.style.removeProperty('opacity');
      if (previousOpacity) frame.style.opacity = previousOpacity;
      frame.removeAttribute(savedOpacityAttribute);
    }
    if (frame.hasAttribute(savedPointerAttribute)) {
      const previousPointerEvents = frame.getAttribute(savedPointerAttribute) || ''; // Restores the iframe's previous inline pointer behavior after minimal mode ends.
      frame.style.removeProperty('pointer-events');
      if (previousPointerEvents) frame.style.pointerEvents = previousPointerEvents;
      frame.removeAttribute(savedPointerAttribute);
    }
  }

  function applyMinimalPerformanceUi() {
    if (!KURRAYA_MINIMAL_PERFORMANCE_UI || typeof document === 'undefined') return;
    const overlay = document.getElementById('musicMinigameOverlay'); // Supplies the authoritative open/closed state for the player's visible Kurraya performance.
    const performanceOpen = Boolean(overlay?.classList.contains('open') && overlay.dataset.instrumentMode === 'performance'); // Only legacy performance hides its iframe; puzzle mode must keep its notes visible.
    const playerFrame = document.getElementById('musicMinigameFrame'); // Keeps the music engine alive and focusable while hiding its lyre/chart presentation surface.
    setMinimalFrameHidden(playerFrame, performanceOpen);
    for (const selector of KURRAYA_MINIMAL_UI_HIDDEN_SELECTORS) {
      document.querySelectorAll(selector).forEach(element => setMinimalElementHidden(element, performanceOpen));
    }
  }

  function queueMinimalPerformanceUiRefresh() {
    if (_minimalPerformanceUiRefreshPending || typeof requestAnimationFrame !== 'function') return;
    _minimalPerformanceUiRefreshPending = true;
    requestAnimationFrame(() => {
      _minimalPerformanceUiRefreshPending = false;
      applyMinimalPerformanceUi();
    });
  }

  function installMinimalPerformanceUiHook() {
    if (!KURRAYA_MINIMAL_PERFORMANCE_UI || _minimalPerformanceUiHookInstalled || typeof document === 'undefined' || !document.documentElement) return;
    _minimalPerformanceUiHookInstalled = true;
    const observer = new MutationObserver(queueMinimalPerformanceUiRefresh); // Watches the overlay class plus dynamically-created song/HUD/control chrome from music-minigame.js.
    // Every element applyMinimalPerformanceUi() reads or hides -- the overlay's
    // own class, #musicMinigameFrame, #leftMusicControls/#rightMusicControls
    // and everything music-minigame.js builds inside them, #musicMinigameCloseBtn
    // -- lives inside #musicMinigameOverlay itself (static markup in index.html),
    // so watching document.documentElement's entire page meant any unrelated DOM
    // change anywhere (a HUD tick, a settings update, anything) queued this
    // refresh too, for no reason. #musicMinigameOverlay is always present from
    // load, so it's a safe, always-available narrower root.
    const watchRoot = document.getElementById('musicMinigameOverlay') || document.documentElement;
    observer.observe(watchRoot, { subtree: true, childList: true, attributes: true, attributeFilter: ['class','data-instrument-mode'] });
    queueMinimalPerformanceUiRefresh();
  }

  function waitForAnalysisText(readout, predicate, timeoutMs) {
    return new Promise(resolve => {
      const currentText = readout?.textContent || ''; // Used for the immediate-success path when the minigame already finished the requested sample step.
      if (!readout || predicate(currentText)) { resolve(Boolean(readout)); return; }
      let finished = false; // Shared by the observer and timeout so the promise resolves exactly once.
      const observer = new MutationObserver(() => { // Watches the minigame's existing mobile-visible diagnostics instead of reaching into its private sampler state.
        const nextText = readout.textContent || ''; // Used to test each sampler/analysis status update against the requested completion condition.
        if (!predicate(nextText) || finished) return;
        finished = true;
        clearTimeout(timeoutId);
        observer.disconnect();
        resolve(true);
      });
      const timeoutId = setTimeout(() => { // Releases the bridge if decoding/analysis fails or a browser never emits the expected status text.
        if (finished) return;
        finished = true;
        observer.disconnect();
        resolve(false);
      }, timeoutMs);
      observer.observe(readout, { childList: true, subtree: true, characterData: true });
    });
  }

  function assignFileToInput(input, file, frameWindow) {
    const DataTransferClass = frameWindow?.DataTransfer || window.DataTransfer; // Preferred browser-native way to provide the bundled File to the existing picker handler.
    if (typeof DataTransferClass === 'function') {
      const transfer = new DataTransferClass(); // Supplies a real FileList so the minigame follows its normal manual-import code path unchanged.
      transfer.items.add(file);
      input.files = transfer.files;
      return () => {};
    }
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    return () => { try { delete input.files; } catch {} };
  }

  async function importBundledSampleIntoFrame(frame, bridge, audioAsset = KURRAYA_AUDIO_ASSET) {
    const frameDocument = frame.contentDocument; // Used to drive the minigame's existing hidden audio-file input and read its diagnostics.
    const frameWindow = frame.contentWindow; // Supplies realm-correct File/DataTransfer constructors for Android and other stricter browsers.
    const readout = frameDocument?.getElementById('analysisReadout'); // Existing Mobile Debug/readout is the source of truth for import and root-analysis completion.
    const input = frameDocument?.getElementById('audioFile'); // Existing sampler import input owns decode, normalization, pitch analysis, markers, caching, and error handling.
    if (!frameDocument || !frameWindow || !bridge || !readout || !input) throw new Error('hosted sampler controls were not available');

    const isFlute = audioAsset === FLUTE_AUDIO_ASSET;
    const useKurrayaCache = audioAsset === KURRAYA_AUDIO_ASSET; // Flute performances never read the Kurraya Music Lab's saved custom pluck.
    let fluteResponse = null; // Resolve an absent optional flute file before attempting an autoplay-restricted AudioContext.resume().
    if (isFlute) {
      fluteResponse = await fetch(audioAsset.path);
      if (fluteResponse.status === 404) {
        sampleLog('flute recording not yet bundled; using MIDI flute fallback');
        return; // The first real note gesture will wake audio; a suspended iframe load must not block the fallback.
      }
      if (!fluteResponse.ok) throw new Error(`sample fetch returned HTTP ${fluteResponse.status}`);
    }
    try { await bridge.wakeAudio?.(); } catch {}
    let customSample = null; // Holds the Music Lab's explicit replacement preference; unrelated sampler imports do not opt into gameplay.
    if (useKurrayaCache) try { customSample = JSON.parse(localStorage.getItem(KURRAYA_CUSTOM_SAMPLE_KEY) || 'null'); } catch {}
    const preferredName = String(customSample?.name || KURRAYA_AUDIO_ASSET.filename); // Kurraya restores its saved source; flute skips the cache check and chooses its own audio asset.
    const restored = !useKurrayaCache ? false : await waitForAnalysisText(
      readout,
      text => text.includes(`Restored ${preferredName}`),
      customSample ? KURRAYA_CUSTOM_SAMPLE_RESTORE_WAIT_MS : KURRAYA_SAMPLE_RESTORE_WAIT_MS
    );
    if (restored) {
      sampleLog(`restored ${preferredName} from sampler cache`);
      return;
    }
    if (customSample) {
      try { localStorage.removeItem(KURRAYA_CUSTOM_SAMPLE_KEY); } catch {} // Stale preference must not permanently block the guaranteed bundled fallback.
      sampleLog(`custom Kurraya sample ${preferredName} was not restorable; reverting to bundled source`, 'warn');
    }

    const response = fluteResponse || await fetch(audioAsset.path); // Flute preflight reuses its response; Kurraya retains the existing wake-then-fetch order.
    if (!response.ok) throw new Error(`sample fetch returned HTTP ${response.status}`);
    const blob = await response.blob(); // Preserves the M4A bytes while allowing the existing file-import handler to decode them normally.
    const file = new frameWindow.File([blob], audioAsset.filename, { type: blob.type || 'audio/mp4' }); // Makes the repo asset indistinguishable from a user-selected sample to the existing sampler pipeline.
    const cleanupInputFiles = assignFileToInput(input, file, frameWindow); // Removes only the fallback synthetic FileList shim when one was needed.
    const importReady = waitForAnalysisText( // Starts listening before dispatch so very fast decoders cannot race past the readiness check.
      readout,
      text => text.startsWith(`Ready: ${audioAsset.filename}`) || text.startsWith('Import failed:'),
      KURRAYA_SAMPLE_IMPORT_TIMEOUT_MS
    );
    input.dispatchEvent(new frameWindow.Event('change', { bubbles: true }));
    const imported = await importReady; // Holds playback until the existing decoder has either accepted or rejected the bundled sample.
    cleanupInputFiles();
    const importText = readout.textContent || ''; // Used to distinguish a successful ready state from the import handler's visible failure state.
    if (!imported || importText.startsWith('Import failed:')) throw new Error(importText || 'sample import timed out');

    if (audioAsset !== TNAKATONG_AUDIO_ASSET) await waitForAnalysisText( // Root analysis updates sampleRootMidi; waiting here keeps the first ambient/player notes correctly pitched.
      readout,
      text => text.startsWith('Analyzed '),
      KURRAYA_SAMPLE_ANALYSIS_WAIT_MS
    );
    sampleLog(`loaded ${audioAsset.filename} through the existing sampler`);
  }

  function gateHostedMusicBridge(frame) {
    let bridge = null; // Filled from the same-origin minigame window and then wrapped before target-phase iframe load listeners can start playback.
    try { bridge = frame.contentWindow?.HobunjiMusicControlBridge || null; } catch {}
    if (!bridge || bridge.__kurrayaBundledSampleGate) return;
    const audioAsset = isFluteMusicFrame(frame) ? FLUTE_AUDIO_ASSET
      : /(?:[?&])instrument-key=tnakatong(?:&|$)/.test(frame.getAttribute('src') || '') ? TNAKATONG_AUDIO_ASSET : KURRAYA_AUDIO_ASSET; // An equipped flute must never import the Kurraya sample into its performance iframe.
    const sampleReady = importBundledSampleIntoFrame(frame, bridge, audioAsset).catch(error => { // Shared promise preserves bridge call order and falls back gracefully if this browser cannot decode the M4A.
      sampleLog(`could not load ${audioAsset.filename}: ${error?.message || error}; using sampler fallback`, 'warn');
    });
    Object.defineProperty(bridge, '__kurrayaBundledSampleGate', { configurable: true, value: sampleReady });

    for (const methodName of KURRAYA_SAMPLE_GATED_BRIDGE_METHODS) {
      const original = bridge[methodName]; // Retains each minigame bridge operation so it can run unchanged after sample readiness.
      if (typeof original !== 'function') continue;
      bridge[methodName] = (...args) => sampleReady.then(() => original.apply(bridge, args));
    }
  }

  function installHostedSampleHook() {
    if (_hostedSampleHookInstalled || typeof document === 'undefined') return;
    _hostedSampleHookInstalled = true;
    document.addEventListener('load', event => {
      const frame = event.target; // Resource-load capture reaches dynamically-created ambient iframes as well as the player's persistent music iframe.
      if (!(frame instanceof HTMLIFrameElement) || !isKurrayaMusicFrame(frame)) return;
      gateHostedMusicBridge(frame);
    }, true);
  }

  let _kurrayaTopTexture = null;
  function kurrayaTopTexture() {
    if (_kurrayaTopTexture) return _kurrayaTopTexture;
    const THREE = deps.THREE;
    _kurrayaTopTexture = deps.toolTexLoader.load(KURRAYA_TOP_ASSET.path);
    _kurrayaTopTexture.magFilter = THREE.NearestFilter;
    _kurrayaTopTexture.minFilter = THREE.NearestFilter;
    return _kurrayaTopTexture;
  }

  // Builds the crossed front+top plane assembly at its authored rest tilt.
  // Position/scale of the outer group is left to the caller (station-tool
  // props and the player's held-item holder each have their own existing
  // hand-attachment convention); only the parts' relative geometry to each
  // other is authored here.
  function buildAssembly(preview = null) {
    const THREE = preview?.THREE || deps?.THREE; // Editor injects the same plane builder's dependencies; gameplay still uses init(deps).
    const frontTex = preview?.frontTexture || deps?.toolTextures?.kurraya; // The two-plane asset is never replaced by a generic one-plane stand-in.
    if (!THREE || !frontTex) return null;
    const def = deps?.getKurrayaDef?.();
    const width = preview?.frontTexture?.image?.width || def?._imgW || 320; // Front image dimensions size the preview like runtime.
    const height = preview?.frontTexture?.image?.height || def?._imgH || 663;
    const frontW = (preview?.toolModelWidth || deps?.TOOL_MODEL_WIDTH || 0.5) * 0.92, frontH = frontW * (height / width);
    const group = new THREE.Group();
    group.name = 'kurraya_assembly';
    const frontGeo = new THREE.PlaneGeometry(frontW, frontH);
    const frontMat = new THREE.MeshBasicMaterial({ map: frontTex, transparent: true, alphaTest: 0.05, side: THREE.DoubleSide });
    const front = new THREE.Mesh(frontGeo, frontMat);
    front.renderOrder = preview?.renderOrder ?? deps?.heldObjectRenderOrder;
    group.add(front);

    const topAspect = KURRAYA_TOP_ASSET.height / KURRAYA_TOP_ASSET.width;
    const topW = frontW * KURRAYA_TOP_PART.scaleRelativeToFront;
    const topGeo = new THREE.PlaneGeometry(topW, topW * topAspect);
    const topMat = new THREE.MeshBasicMaterial({ map: preview?.topTexture || kurrayaTopTexture(), transparent: true, alphaTest: 0.05, side: THREE.DoubleSide });
    const top = new THREE.Mesh(topGeo, topMat);
    top.renderOrder = preview?.renderOrder ?? deps?.heldObjectRenderOrder;
    // The reference mockup builds front/top as siblings with their OWN
    // individual 0.46 mesh scale, while position lives in their shared
    // parent's un-scaled local space — so top.position is already an
    // absolute offset calibrated against that same 0.46 front scale, not a
    // fraction of frontW to be multiplied in. Converting by (frontW/0.46)
    // instead of frontW alone reproduces that reference scale exactly
    // (this fit's frontW happens to equal 0.46 already) while staying
    // correct if frontW is ever tuned differently.
    const REFERENCE_FRONT_SCALE = 0.46;
    const topPosScale = frontW / REFERENCE_FRONT_SCALE;
    top.position.set(KURRAYA_TOP_PART.position.x * topPosScale, KURRAYA_TOP_PART.position.y * topPosScale, KURRAYA_TOP_PART.position.z * topPosScale);
    top.rotation.set(
      THREE.MathUtils.degToRad(KURRAYA_TOP_PART.rotationDeg.x),
      THREE.MathUtils.degToRad(KURRAYA_TOP_PART.rotationDeg.y),
      THREE.MathUtils.degToRad(KURRAYA_TOP_PART.rotationDeg.z)
    );
    group.add(top);

    group.userData.kurrayaAssembly = true;
    group.userData.kurrayaFrontHeight = frontH;
    setAssemblyGameView(group, !preview); // Editor previews pass `preview` and start in the raw authoring space.
    return group;
  }
  // Game view = as played. The Attack Editor flips between the two: game view, or raw authoring while a gizmo is active.
  function setAssemblyGameView(group, gameView) {
    if (!group?.userData?.kurrayaAssembly || group.userData.kurrayaGameView === !!gameView) return;
    group.rotation.set(KURRAYA_REST_ROTATION.x, KURRAYA_REST_ROTATION.y, KURRAYA_REST_ROTATION.z);
    if (gameView) group.userData.kurrayaNeckY = group.userData.kurrayaFrontHeight * KURRAYA_NECK_GRIP_HEIGHT;
    else delete group.userData.kurrayaNeckY; // Only the game view takes the fretting/plucking hand placement.
    group.userData.kurrayaGameView = !!gameView;
  }

  // The editor and runtime use the identical easing path. Only the neutral
  // scale is fixed across a note; all other authored channels can animate.
  function notePoseAt(note, progress) {
    const phases = note?.poses;
    if (!phases?.neutral || !phases?.windup || !phases?.strike) return null;
    const t = Math.max(0, Math.min(1, Number(progress) || 0)); // Progress is clamped for overlapping or delayed sound events.
    const sample = (key) => {
      const n = Number(phases.neutral[key]) || 0, w = Number(phases.windup[key]) || 0, s = Number(phases.strike[key]) || 0;
      if (window.SharedAttackPose?.sequencedPoseLerp) return window.SharedAttackPose.sequencedPoseLerp(note.sequence || 'attack',t,note.windupFrac,note.strikeFrac,note.holdFrac,w,s,n,n);
      // Test/older-client fallback follows the same endpoint order.
      const wf = note.windupFrac, sf = note.strikeFrac, hf = note.holdFrac;
      const blend = (x,y,p) => x + (y-x)*Math.max(0,Math.min(1,p));
      return t <= wf ? blend(n,w,t/Math.max(wf,1e-6)) : t <= sf ? blend(w,s,(t-wf)/Math.max(sf-wf,1e-6)) : t <= hf ? s : blend(s,n,(t-hf)/Math.max(1-hf,1e-6));
    };
    return {
      x:sample('x'),y:sample('y'),z:sample('z'),
      pitch:sample('pitch'),yaw:sample('yaw'),roll:sample('roll'),bodyYaw:sample('bodyYaw'),
      bodySink:sample('bodySink'), // Same phase easing as the editor; the player's existing leg/body composer consumes this.
      scale:Number(phases.neutral.scale)||1,headRelative:note.headRelative===true,posteriorRelative:note.posteriorRelative===true,posteriorHandOrigin:phases.neutral.posteriorHandOrigin,
    };
  }

  function sampledNoteProgress(note, startedAt, previousProgress, now) {
    if (!note || startedAt === null) return null;
    const durationMs = Math.max(50, (Number(note.durationS) || 0.32) * 1000); // The same authored duration is used by hands, holder and body.
    let progress = Math.max(0, (now - startedAt) / durationMs);
    if (previousProgress < note.strikeFrac - 1e-6 && progress > note.holdFrac) progress = note.strikeFrac; // Rescue only an actually skipped Strike; rounding near Strike must not replay it.
    return progress >= 1 ? null : progress; // The next sampled frame returns the action to Neutral.
  }

  // One twitch-state record per performer (player or NPC). Existing callbacks
  // still drive it on each sounded Kurraya note, but the response is now authored.
  function newTwitchState() { return { active:false,axis:KURRAYA_TWITCH_AXIS,base:0,amplitude:0.04,startedAt:0,durationMs:0,phase:0,frequency:16,basePosition:null,baseRotation:null }; }
  function restoreNoteTransform(twitchState,group) {
    if(twitchState.basePosition && group.position) Object.assign(group.position,twitchState.basePosition);
    if(twitchState.baseRotation) Object.assign(group.rotation,twitchState.baseRotation);
  }
  function triggerTwitch(twitchState, group) {
    if (!group?.userData.kurrayaAssembly) return;
    const note=window.HeldActionAnimations?.kurrayaPlayNote; // Runtime owns this action's live source, not a duplicated hard-coded motion.
    if(note) {
      if(twitchState.active && !group.userData.npcKurrayaHolder) restoreNoteTransform(twitchState,group); // Authored NPC holder is resampled after walker update; never replay an obsolete instrument-only rest transform.
      twitchState.basePosition={x:group.position.x,y:group.position.y,z:group.position.z};
      twitchState.baseRotation={x:group.rotation.x,y:group.rotation.y,z:group.rotation.z};
      twitchState.active=true;
      twitchState.startedAt=performance.now();
      twitchState.durationMs=Math.max(50,(Number(note.durationS)||0.32)*1000);
      return;
    }
    const axis=twitchState.axis; // Compatible fallback for pages not yet loading the new held-animation asset.
    if(twitchState.active)group.rotation[axis]=twitchState.base;
    else twitchState.base=KURRAYA_REST_ROTATION[axis];
    twitchState.active=true;
    twitchState.amplitude=Math.min(0.22,(Number(twitchState.amplitude)||0.04)+0.06+Math.random()*0.025);
    twitchState.startedAt=performance.now();
    twitchState.durationMs=270+Math.random()*120;
    twitchState.phase=Math.random()*Math.PI*2;
    twitchState.frequency=16+Math.random()*8;
  }
  function npcNoteProgress(twitchState, now = performance.now()) {
    const note = window.HeldActionAnimations?.kurrayaPlayNote; // The NPC samples the identical authored note duration as the player.
    if (!note || !twitchState?.active) return 0;
    const progress = (now - twitchState.startedAt) / Math.max(50, (Number(note.durationS) || 0.32) * 1000); // The sounded-note event provides this clock.
    if (progress >= 1) { twitchState.active = false; return 0; }
    return Math.max(0, progress);
  }
  function npcNotePose(twitchState, now = performance.now()) {
    const note = window.HeldActionAnimations?.kurrayaPlayNote; // One Neutral/Windup/Strike source for both player and NPC.
    return note?.poses?.neutral ? notePoseAt(note, npcNoteProgress(twitchState, now)) || note.poses.neutral : null;
  }
  function updateTwitch(twitchState,group) {
    if (group?.userData?.npcKurrayaHolder) return; // Authored holder/hand/body now updates after NPC walker.update; never add a second wrist rotation.
    if(!twitchState.active||!group?.userData.kurrayaAssembly)return;
    const elapsed=performance.now()-twitchState.startedAt;
    const note=window.HeldActionAnimations?.kurrayaPlayNote;
    if(note && twitchState.baseRotation) {
      if(elapsed>=twitchState.durationMs){
        restoreNoteTransform(twitchState,group);
        twitchState.active=false;
        return;
      }
      const pose=notePoseAt(note,elapsed/twitchState.durationMs);
      const rest=note.poses.neutral;
      for(const axis of ['x','y','z']){
        const delta=pose[axis]-(Number(rest[axis])||0);
        group.position[axis]=twitchState.basePosition[axis]+(Math.abs(delta)<1e-9?0:delta); // Exactly preserve resting position when all keyframes agree; avoid interpolated roundoff drift.
      }
      const deg=Math.PI/180;
      for(const [axis,channel] of [['x','pitch'],['y','yaw'],['z','roll']]){
        const delta=pose[channel]-(Number(rest[channel])||0);
        group.rotation[axis]=twitchState.baseRotation[axis]+(Math.abs(delta)<1e-9?0:delta*deg); // Shared authored rotation can remain static while only plucking fingers move.
      }
      return;
    }
    const axis=twitchState.axis;
    if(elapsed>=twitchState.durationMs){group.rotation[axis]=twitchState.base;twitchState.active=false;return;}
    const progress=elapsed/twitchState.durationMs;
    const envelope=Math.pow(1-progress,1.35);
    group.rotation[axis]=twitchState.base+Math.sin((elapsed/1000)*twitchState.frequency+twitchState.phase)*twitchState.amplitude*envelope;
  }

  const playerKurrayaNote = { active: false, startedAt: null, noteProgress: 0, notePose: null, noteCount: 0, heldAssembly: null, nextResolveAtMs: 0 }; // Player-only note clock and hand assembly reference, resolved exclusively from the player's avatar subtree.
  function beginPlayerKurraya() {
    window.WeaponStanceDropRuntime?.endInstrumentNote?.(); // A fresh performance starts from a standing idle, not the previous flute/Kurraya body sink.
    playerKurrayaNote.active = true; clearPlayerKurrayaNote();
    playerKurrayaNote.heldAssembly = null;
    playerKurrayaNote.nextResolveAtMs = 0; // Allow an immediate first scan for the already-equipped instrument.
  }
  function playPlayerKurrayaNote() {
    if (!playerKurrayaNote.active) return false;
    clearPlayerKurrayaNote();
    playerKurrayaNote.startedAt = performance.now(); // Reset hand keyframes on each sounded player note.
    window.WeaponStanceDropRuntime?.beginInstrumentNote?.('kurraya'); // Share the exact sound timestamp for the authored 3% Strike leg/body bend.
    playerKurrayaNote.noteCount++;
    return true;
  }
  function endPlayerKurraya() {
    window.WeaponStanceDropRuntime?.endInstrumentNote?.(); // Restore the player body when the Kurraya minigame closes, even if the note was interrupted.
    playerKurrayaNote.active = false; clearPlayerKurrayaNote();
    playerKurrayaNote.heldAssembly = null; playerKurrayaNote.nextResolveAtMs = 0;
  }
  function playerKurrayaHandTarget() {
    // The held instrument's Neutral stance belongs to the editor even before
    // performance starts. Only a visible assembly in the player's OWN body may
    // claim the hands; never borrow a hidden bag prop or an NPC's Kurraya.
    const cachedAssembly = playerKurrayaNote.heldAssembly; // Track the instrument's own visibility, not only its shared bag holder.
    if (cachedAssembly && (!cachedAssembly.parent || cachedAssembly.visible === false || cachedAssembly.parent.visible === false))
      playerKurrayaNote.heldAssembly = null; // An unequipped or hidden Kurraya cannot own the hands.
    if (!playerKurrayaNote.heldAssembly?.parent
        && performance.now() >= playerKurrayaNote.nextResolveAtMs) {
      playerKurrayaNote.nextResolveAtMs = performance.now() + 500; // Avoid traversing the portrait subtree every render frame on slow mobile devices.
      const player = window.Combat?.deps?.playerMesh || window.PlayerBodyTransformComposer?.getPlayerMesh?.();
      player?.traverse?.(node => {
        if (!playerKurrayaNote.heldAssembly?.parent && node?.userData?.kurrayaAssembly
            && node.visible !== false && node.parent?.visible !== false) {
          playerKurrayaNote.heldAssembly = node; // Existing held Kurraya can be gripped at Neutral before a note is sounded.
        }
      });
    }
    const assembly = playerKurrayaNote.heldAssembly;
    if (!assembly?.parent || assembly.visible === false || assembly.parent.visible === false) return null;
    return { holder: assembly.parent, toolKey: 'kurraya', gripContext: 'melee', root: assembly, groundPoseIdle: true }; // Ground clearance holds through notes too: lifting only between them made the instrument drop and pop back on every note for short species.
  }
  function clearPlayerKurrayaNote() {
    playerKurrayaNote.startedAt = null;
    playerKurrayaNote.noteProgress = 0;
    playerKurrayaNote.notePose = null;
  }
  function advancePlayerKurrayaNote(now) {
    if (!playerKurrayaNote.active || playerKurrayaNote.startedAt === null) return;
    const note = window.HeldActionAnimations?.kurrayaPlayNote; // The editor-authored action controls the holder, independent plucking hand and knees.
    const progress = sampledNoteProgress(note, playerKurrayaNote.startedAt, playerKurrayaNote.noteProgress, now);
    if (progress === null) { clearPlayerKurrayaNote(); return; }
    playerKurrayaNote.noteProgress = progress;
    playerKurrayaNote.notePose = notePoseAt(note, progress);
  }
  function playerNoteProgress() {
    return playerKurrayaNote.noteProgress; // The game loop's one frame sample is authoritative for all instrument pose consumers.
  }
  function playerHeldPose() {
    const action = window.HeldActionAnimations?.kurrayaPlayNote; // The Attack Editor's saved action is the only source of held-instrument poses.
    if (!action?.poses?.neutral) return null;
    return playerKurrayaNote.notePose || action.poses.neutral; // Holder, free hand and body share the same sampled note frame.
  }

  // One rendered instrument size for every body: what the male kenkari holds. `parent` (the holder's parent) carries the
  // species rig stretch, so it is divided out; leaving it in made the "same" instrument differ by up to 1.7x between species.
  // The shared tool factor still applies, so the Attack Editor's Tool scale / Species scale multiplier (0 = one size) stay usable.
  const RENDERED_SIZE = 0.58, AUTHORED_SCALE = 0.85; // World scale of the assembly at the authored Neutral scale.
  function bodyScale(pose, speciesId, gender, rigScaleY = null, parent = null) {
    const authored = Number(pose?.scale) > 0 ? Number(pose.scale) : 1;
    const factor = Number(window.HobunjiHandToolGrips?.effectiveToolScaleForTool?.('kurraya', speciesId, gender, rigScaleY));
    let stretch = 1;
    if (parent?.getWorldScale) {
      const world = parent.getWorldScale(parent.position.clone());
      stretch = Math.sqrt(Math.abs(world.x * world.y)) || 1; // Uneven rigs (wide or tall) keep the same visible area.
    }
    return authored * RENDERED_SIZE / AUTHORED_SCALE * (factor > 0 ? factor : 1) / stretch;
  }

  // The instrument's centre hangs a fixed distance below the authored shoulder points. Species pose scaling alone put it at the
  // waist of tletingan and engh-sho, and the face is no guide either: heads sit much higher above the shoulders on those two.
  const SHOULDER_DROP = 0.096; // World units, measured on the kenkari and mao-ao holds that look right.
  const HEIGHT_REFERENCE_Y = 0.08; // The authored Neutral Y that hangs exactly SHOULDER_DROP below the shoulders.
  function hangFromShoulders(holder, avatar, pose) {
    const parent = holder?.parent, rig = avatar?.parent, data = avatar?.userData;
    if (!parent || !rig || !data) return false;
    const targets = data.instanceHandShoulders || window.HobunjiSpeciesPoseScale?.shoulderTargetsFor?.(data.speciesId, data.gender); // Floor-relative, in the avatar's parent.
    const shoulderY = (Number(targets?.left?.y) + Number(targets?.right?.y)) / 2;
    if (!Number.isFinite(shoulderY)) return false; // No authored shoulders: keep the hand-derived height.
    rig.updateWorldMatrix(true, false); parent.updateWorldMatrix(true, false);
    const point = holder.position.clone().set(0, shoulderY, 0);
    parent.worldToLocal(rig.localToWorld(point));
    const height = point.y, stretchY = parent.getWorldScale(point).y || 1;
    holder.position.y = height - SHOULDER_DROP / stretchY + ((Number(pose?.y) || 0) - HEIGHT_REFERENCE_Y);
    return true;
  }

  // Posterior-relative poses (the third origin beside the hand/shoulder default and head-relative): x/y/z are the holder's
  // offset from the body's hip point on its midline; y is a fraction of the spine (hip to neck base, stretch included), so
  // long and short backs carry the object at the same place along them. posteriorY is the live leg rig's standingPosteriorY,
  // in the avatar's parent frame. No arm, orbit or grip-scale mapping.
  function spineLengthIn(parent, avatar) { // Spine length in `parent` units.
    const neck = avatar?.userData?.neckRig;
    const stretch = Math.max(0, Number(neck?.neckReachAppliedY) || 0); // A head hung low (mashtzarr) does not shorten the back.
    const local = Number(neck?.spineBase?.y) + stretch - Number(neck?.spinePosteriorY);
    if (!(local > 0) || !parent) return null;
    avatar.updateWorldMatrix(true, false); parent.updateWorldMatrix(true, false);
    const scale = avatar.position.clone();
    const world = Math.abs(avatar.getWorldScale(scale).y);
    return local * world / (Math.abs(parent.getWorldScale(scale).y) || 1);
  }
  function placeFromPosterior(holder, avatar, pose, posteriorY) {
    const parent = holder?.parent, rig = avatar?.parent || parent, hip = Number(posteriorY);
    const spine = spineLengthIn(parent, avatar);
    if (!parent || !Number.isFinite(hip) || spine === null) return false;
    rig.updateWorldMatrix(true, false); parent.updateWorldMatrix(true, false);
    const origin = holder.position.clone().set(0, hip, 0);
    parent.worldToLocal(rig.localToWorld(origin));
    holder.position.set(origin.x + (Number(pose?.x) || 0), origin.y + (Number(pose?.y) || 0) * spine, origin.z + (Number(pose?.z) || 0));
    return true;
  }

  function applyPlayerHeldPose(holder, pose, baseX, baseY, speciesPose = null, grip = null) {
    if (!holder?.position?.set || !holder?.rotation?.set || !holder?.scale?.setScalar || !pose) return false;
    if (holder.userData) holder.userData.kurrayaPose = pose; // Read by pluckHandWorld so the hand uses this exact note frame.
    const value = key => Number.isFinite(Number(pose[key])) ? Number(pose[key]) : 0; // All editor channels stay finite before reaching a Three.js transform.
    holder.position.set((Number(baseX) || 0) + value('x'), (Number(baseY) || 0) + value('y'), value('z'));
    if (!pose.posteriorRelative && speciesPose) window.HobunjiSpeciesPoseScale?.transformPosePoint?.(holder.position, speciesPose); // Same authored species/height/orbit mapping as the editor preview.
    const deg = Math.PI / 180;
    holder.rotation.set(value('pitch') * deg, value('yaw') * deg, value('roll') * deg, 'YXZ'); // Yaw × Pitch × Roll, identical to the editor's qYaw*qPitch*qRoll.
    const effectiveScale = bodyScale(pose, speciesPose?.speciesId, speciesPose?.gender, null, holder.parent); // Constant throughout a note.
    holder.scale.setScalar(effectiveScale);
    if (pose.posteriorRelative) placeFromPosterior(holder, speciesPose?.avatar, pose, speciesPose?.posteriorY);
    else {
      window.SharedAttackPose?.anchorScaleAtPoint?.(holder, grip, effectiveScale); // Editor pivots scaled instruments on this same authored main-hand grip.
      hangFromShoulders(holder, speciesPose?.avatar, pose);
    }
    return true;
  }

  function playerRightHandPose() {
    const note = window.HeldActionAnimations?.kurrayaPlayNote; // Gameplay and editor both own the same authored free Neutral hand.
    if (!note?.poses?.neutral || (!playerKurrayaNote.active && !playerKurrayaHandTarget())) return null;
    return window.HobunjiHandToolGrips?.sampleFreeRightHand?.(note.poses, note, playerNoteProgress(), note.sequence) || null; // At rest progress=0, retaining the author's right-hand placement.
  }
  function playerGripAnimationState() {
    if (!playerKurrayaNote.active) return null;
    const note = window.HeldActionAnimations?.kurrayaPlayNote;
    return window.HobunjiHandToolGrips?.animationGripAt?.(playerNoteProgress(), note, note?.poses, note?.sequence, 'kurraya') || null; // Real note timeline drives 2H percentages, not the previous weapon swing.
  }
  const fluteState = {active:false,root:null,texture:null,frame:null,loads:0,failures:0,lastError:'',noteStartedAt:null,noteProgress:0,notePose:null,noteCount:0,anchorStatus:'idle'}; // Persistent mount state and shared pose for the flute, hands and legs.
  let fluteUpdaterInstalled = false; // Prevents repeat init() calls from accumulating per-frame callbacks.
  function installFluteUpdater() {
    if (fluteUpdaterInstalled) return;
    const composer = window.PlayerBodyTransformComposer; // Supplies the head transform after the note's body sink and final neck aim.
    if (composer?.addPostHeadAimHook) {
      composer.addPostHeadAimHook((_undo, _debug, camera) => updateFlute(camera));
    } else if (window.DynamicSurfaces?.addBeforeRenderClient) {
      window.DynamicSurfaces.addBeforeRenderClient((_scene, camera) => updateFlute(camera));
    } else return;
    fluteUpdaterInstalled = true;
  }
  function prepareFluteCanvas(source) {
    const canvas = document.createElement('canvas');
    const originalWidth = source.naturalWidth || source.width;
    const originalHeight = source.naturalHeight || source.height;
    canvas.width = originalWidth; canvas.height = originalHeight;
    const ctx = canvas.getContext('2d',{willReadFrequently:true});
    ctx.drawImage(source,0,0);
    const sourcePixels = ctx.getImageData(0,0,originalWidth,originalHeight);
    const rgba = sourcePixels.data;
    // Old PNG exports sometimes bake an opaque black/white matte into otherwise transparent art.
    // Remove only matte-coloured areas connected to an image edge, preserving the flute's dark outlines and interior holes.
    const pixelsCount = originalWidth * originalHeight; // Opaque PNG black/white padding is flood-cleared only where it touches an image edge.
    const before = rgba.slice(); // Keep original edge pixels for a one-pixel black stroke recovery around the painted flute.
    const visited = new Uint8Array(pixelsCount); // Each background shade is scanned once, not one flood per perimeter pixel.
    const queue = new Int32Array(pixelsCount); // Fixed storage prevents allocations in the large image flood.
    for (let kind=1;kind<=2;kind++) {
      let head=0,tail=0; // Current dark/white edge-connected matte region.
      function enqueue(index) {
        if(visited[index]===kind)return;
        const offset=index*4;
        if(rgba[offset+3]<230)return;
        const r=rgba[offset],g=rgba[offset+1],b=rgba[offset+2];
        const isMatte=kind===1 ? Math.max(r,g,b)<28 : Math.min(r,g,b)>232;
        if(!isMatte)return;
        visited[index]=kind;
        queue[tail++]=index;
        rgba[offset+3]=0;
      }
      for(let x=0;x<originalWidth;x++){enqueue(x);enqueue((originalHeight-1)*originalWidth+x);}
      for(let y=1;y+1<originalHeight;y++){enqueue(y*originalWidth);enqueue(y*originalWidth+originalWidth-1);}
      while(head<tail){
        const cell=queue[head++],x=cell%originalWidth,y=(cell-x)/originalWidth;
        if(x>0)enqueue(cell-1);
        if(x+1<originalWidth)enqueue(cell+1);
        if(y>0)enqueue(cell-originalWidth);
        if(y+1<originalHeight)enqueue(cell+originalWidth);
      }
    }
    // Preserve a fine, dark sprite outline adjacent to painted flute pixels even when the uploaded image used a solid black background.
    for(let y=1;y+1<originalHeight;y++)for(let x=1;x+1<originalWidth;x++){
      const i=y*originalWidth+x,offset=i*4;
      if(visited[i]!==1||rgba[offset+3]!==0)continue;
      for(const n of [i-1,i+1,i-originalWidth,i+originalWidth]){
        const p=n*4;
        if(before[p+3]>20&&Math.max(before[p],before[p+1],before[p+2])>45&&Math.min(before[p],before[p+1],before[p+2])<210){
          rgba[offset+3]=before[offset+3];break;
        }
      }
    }
    ctx.putImageData(sourcePixels,0,0);
    let left = originalWidth, right = -1, top = originalHeight, bottom = -1; // Tight bounds of opaque pixels, used to preserve the PNG's actual proportions.
    for (let y=0;y<originalHeight;y++) for(let x=0;x<originalWidth;x++){
      if(rgba[(y*originalWidth+x)*4+3]<16)continue;
      left=Math.min(left,x); right=Math.max(right,x); top=Math.min(top,y); bottom=Math.max(bottom,y);
    }
    if(right<left)throw new Error('Flute sprite is transparent');
    const width=right-left+1,height=bottom-top+1; // Opaque aspect controls plane width while a consistent 0.76-world-unit tube length sets visual scale.
    const trimmed=document.createElement('canvas');
    trimmed.width=width;trimmed.height=height;
    trimmed.getContext('2d').drawImage(canvas,left,top,width,height,0,0,width,height); // Draw the corrected alpha canvas, NOT the original opaque PNG.
    return trimmed; // Shared alpha-trimmed image for both live mouth sprite and permanent inventory icon.
  }
  function ensureFluteMount() {
    const THREE = deps?.THREE;
    if (!THREE || !window.SharedAttackPose?.createHeadFrame) return false;
    if (fluteState.root) return true;
    const root = new THREE.Group();
    root.name = 'player_flute_mouth_mount';
    root.visible = false; // The hand rig only grips after the sprite and skinned mouth are both ready.
    const frame = window.SharedAttackPose.createHeadFrame(THREE); // Shared blowgun head-attachment scratch, reused every frame.
    fluteState.root = root;
    fluteState.frame = frame;
    paintFlute();
    return true;
  }
  // The player's varnish and carving on the flute, or null for the baked default art.
  function fluteStyle() {
    const dyes = window.ToolDyes?.options('flute') || {};
    const carving = window.WoodEngraving?.toolCarving('flute') || null;
    if (!carving && !Object.keys(dyes).length) return null;
    return { key: JSON.stringify([dyes, window.WoodEngraving?.cacheKey(carving) || '']), options: { ...dyes, carving, skipMetal: true } };
  }
  // Dresses the mouth mount, and again at the next performance after the style changed.
  function paintFlute() {
    const THREE = deps.THREE, root = fluteState.root, style = fluteStyle(), key = style?.key || '';
    if (fluteState.paintKey === key) return;
    fluteState.paintKey = key;
    const path = 'assets/toolsprites/flute.png';
    const failed = error => {
      fluteState.paintKey = undefined; // Try again at the next performance.
      fluteState.failures++;
      fluteState.lastError = String(error?.message || error || 'flute sprite load failed');
      window.__farmLog?.('[flute] sprite mount failed: ' + fluteState.lastError, 'warn');
    };
    const loader = deps.toolTexLoader || new THREE.TextureLoader();
    loader.setCrossOrigin?.('anonymous'); // Canvas alpha reads and WebGL uploads must stay origin-clean even under CDN/GitHack redirects.
    const mount = (image, source) => {
      if (fluteState.paintKey !== key) return source?.dispose?.(); // A newer style is on its way.
      // The authored PNG has substantial transparent padding; trim it once so the physical tube stays visible at the intended scale.
      try {
        const trimmed=prepareFluteCanvas(image);
        const width=trimmed.width,height=trimmed.height; // Texture plane proportions match the opaque flute art, not its matte border.
        const spriteSurface=window.HobunjiSpritePngSurface; // The same PNG-plane texture/material authority used by portraits and held tools.
        const map=spriteSurface?.makeCanvasTexture
          ? spriteSurface.makeCanvasTexture(THREE,trimmed,'player_flute_sprite')
          : new THREE.CanvasTexture(trimmed);
        const worldHeight=.76;
        const material=spriteSurface?.makeMaterial
          ? spriteSurface.makeMaterial(THREE,map,'player_flute_sprite',{side:THREE.DoubleSide})
          : new THREE.MeshBasicMaterial({map,transparent:true,alphaTest:.05,side:THREE.DoubleSide}); // Compatibility only if portrait-utils is unavailable.
        const mesh=new THREE.Mesh(new THREE.PlaneGeometry(worldHeight*width/height,worldHeight),material);
        mesh.rotation.x=Math.PI/2; // The image's top/open mouthpiece points along the +Z aperture axis used by blowgunReady.
        mesh.position.z=-worldHeight/2; // Place that aperture at the holder origin; the body extends outward along -Z.
        mesh.renderOrder=deps.heldObjectRenderOrder;
        for (const old of [...root.children]) {
          root.remove(old);
          old.geometry?.dispose?.(); old.material?.map?.dispose?.(); old.material?.dispose?.();
        }
        root.add(mesh);
        fluteState.texture=map;
        fluteState.loads++;
        source?.dispose?.();
      }catch(error){
        failed(error);
      }
    };
    if (style) window.ToolMetalRecolor.getRecoloredCanvas(path, style.options).then(canvas => mount(canvas), failed);
    else loader.load(path, texture => mount(texture.image, texture), undefined, failed);
  }
  function beginFlute() {
    installFluteUpdater();
    fluteState.active=true;
    clearFluteNote();
    fluteState.anchorStatus='waiting-for-sprite';
    window.WeaponStanceDropRuntime?.endInstrumentNote?.(); // A new performance cannot inherit an old note's body sink.
    if (ensureFluteMount()) paintFlute();
    updateFlute();
  }
  function playFluteNote() {
    if(!fluteState.active)return false;
    clearFluteNote();
    fluteState.noteStartedAt=performance.now(); // Each genuine sounded note restarts the mouth/hand animation, not the overlapping audio.
    window.WeaponStanceDropRuntime?.beginInstrumentNote?.('flute'); // Uses the same authored pose to sink body and fold legs on the sounded note.
    fluteState.noteCount++;
    return true;
  }
  function clearFluteNote() {
    fluteState.noteStartedAt=null;
    fluteState.noteProgress=0;
    fluteState.notePose=null;
  }
  function advanceFluteNote(now) {
    const note=window.HeldActionAnimations?.flutePlayNote; // One sample per gameplay frame, reused by the body, hands and render passes.
    if (!note || fluteState.noteStartedAt===null) return;
    const progress=sampledNoteProgress(note,fluteState.noteStartedAt,fluteState.noteProgress,now); // Both instruments now protect an unrendered Strike identically.
    if (progress===null) { clearFluteNote(); return; }
    fluteState.noteProgress=progress;
    fluteState.notePose=notePoseAt(note,progress);
  }
  function endFlute() {
    fluteState.active=false;
    clearFluteNote();
    fluteState.anchorStatus='idle';
    window.WeaponStanceDropRuntime?.endInstrumentNote?.(); // Release the leg/body sink immediately when the session closes.
    if(fluteState.root)fluteState.root.visible=false; // The cached geometry can be reused without fetching the sprite for every note.
  }
  function updateFlute(camera) {
    if(!fluteState.active||!fluteState.root?.children.length)return;
    const root=fluteState.root; // Scene-space prop read by the player's hand solver.
    const avatar=window.WorldPortraitLife?.getPlayerAvatar?.()?.group; // The live portrait owns the neck bones and skinned mouth pixel.
    const playerRoot=window.Combat?.deps?.playerMesh || window.PlayerBodyTransformComposer?.getPlayerMesh?.(); // The outer player root owns scene membership.
    const scene=playerRoot?.parent;
    const playerHidden=playerRoot?.visible===false || avatar?.visible===false; // Scene-level mouth props must hide with their owner.
    const blocked=window.CharacterActionLocks?.isLockedIgnoringOwner?.('player','tools','music-minigame')===true; // Only this session's own lock may permit the visual.
    if(!avatar || avatar.parent!==playerRoot || !scene || playerHidden || blocked){
      root.visible=false;
      fluteState.anchorStatus=blocked?'blocked-by-action':playerHidden?'player-hidden':'waiting-for-portrait';
      return;
    }
    const note=window.HeldActionAnimations?.flutePlayNote; // Own authored note action; blowgun pose remains a legacy fallback only.
    const pose=fluteState.notePose || note?.poses?.neutral || window.HeldActionAnimations?.blowgunReady?.poses?.strike; // Mount and knees see the same sampled frame.
    if(!pose||!window.SharedAttackPose?.headFrame?.(fluteState.frame,avatar)){
      root.visible=false;
      fluteState.anchorStatus='waiting-for-mouth-frame';
      return;
    }
    if(root.parent!==scene)scene.add(root); // Reparent on farm, town or ruin transitions.
    fluteState.frame.cameraPosition=camera?.position || null;
    window.SharedAttackPose.placeAtMouth(root,fluteState.frame,pose,(Number(pose.scale)||1)*(window.HobunjiHandToolGrips?.speciesSizeFor?.(avatar.userData?.speciesId)||1),null);
    root.visible=true;
    fluteState.anchorStatus='anchored';
  }
  function playerInstrumentProgress(key) {
    if (key === 'kurraya') return playerNoteProgress(); // Right-hand, grip and elbow timelines must share the same sounded-note clock.
    return key === 'flute' ? fluteState.noteProgress : 0;
  }

  function fluteHandTarget() {
    if (!fluteState.active) return null;
    // The hand render hook runs after the body composer updates this holder against the final head pose.
    return fluteState.root?.visible && fluteState.root?.parent
      ? { holder: fluteState.root, toolKey: 'flute', gripContext: 'ranged' }
      : null; // Do not attach invisible hands while its sprite/portrait is loading or the performance is closed.
  }
  function fluteDiagnostics() {
    return {active:fluteState.active,mounted:!!fluteState.root?.parent,visible:!!fluteState.root?.visible,ready:!!fluteState.root?.children.length,anchorStatus:fluteState.anchorStatus,loads:fluteState.loads,failures:fluteState.failures,noteCount:fluteState.noteCount,noteActive:fluteState.noteStartedAt!==null,error:fluteState.lastError};
  }

  window.KurrayaInstrument = { init, buildAssembly, setAssemblyGameView, newTwitchState, triggerTwitch, updateTwitch, npcNoteProgress, npcNotePose,
    beginPlayerKurraya, playPlayerKurrayaNote, endPlayerKurraya, playerHeldPose, applyPlayerHeldPose, playerRightHandPose, playerGripAnimationState, playerKurrayaHandTarget, pluckHandPose, bodyScale, hangFromShoulders, spineLengthIn, placeFromPosterior, pluckHandWorld, seatFretHand, neckGripWorld,
    beginFlute, playFluteNote, endFlute, fluteHandTarget, notePoseAt, fluteDiagnostics, prepareFluteCanvas,
    advanceFluteNote, fluteNotePose: () => fluteState.notePose,
    advancePlayerKurrayaNote, kurrayaNotePose: () => playerKurrayaNote.notePose,
    activePlayerInstrument: () => fluteState.active ? 'flute' : playerKurrayaNote.active ? 'kurraya' : null, // Allocation-free neutral-stance owner for the pre-render body composer.
    playerInstrumentProgress, // Shared progress for instrument elbow/shoulder poses and the two authored note actions.
    kurrayaHandDiagnostics: () => ({ active: playerKurrayaNote.active, noteCount: playerKurrayaNote.noteCount, notePlaying: playerKurrayaNote.notePose !== null, noteProgress: playerKurrayaNote.noteProgress, holderVisible: playerKurrayaNote.heldAssembly?.parent?.visible === true, rightHandMode: playerKurrayaNote.active ? 'playing' : playerKurrayaNote.heldAssembly?.parent?.visible === true ? 'authored-neutral' : 'none' }),
  };
})();
