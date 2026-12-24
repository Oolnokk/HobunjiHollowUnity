(() => {
  'use strict';

  // Background music, ambient cues, layered weather/exterior bgs (birds/
  // wind/nightbugs/rain), and looping furniture-proximity SFX — extracted
  // out of game.js following the same window.<Namespace> + init(deps)
  // pattern as js/combat/*.js, js/mount-system.js, js/audio-system.js, and
  // js/pixel-probe.js.
  //
  // This is a genuinely finicky part of the game — several comments below
  // (see attachMusicGain) document a live debugging session where the
  // GainNode-based volume/boost graph turned out to not reliably reach real
  // audio output in some environments and had to be disabled in favor of a
  // plain-.volume fallback. That's a pre-existing quirk of the system being
  // moved, not something this extraction changes.
  let deps = null;
  let quietLoading = false; // Introduction mix blocks every gameplay music/BGS transport until cleanup.
  let _startupBgm = null; // Holds Remembrance while the title/save/onboarding/loading sequence owns the soundtrack.
  let _startupSequenceComplete = false; // Prevents startup music from restarting after actual gameplay hydration.
  let _startupGameStartWatch = 0; // Short-lived post-selection watcher; cleared as soon as game.js marks the hydrated world started.
  function init(injectedDeps) {
    deps = injectedDeps;
    // A loaded/selected profile is still part of the authored startup sequence;
    // only the actual player-ready/game-start handoff ends Remembrance.
    if (window.__hobunjiGameStarted === true) {
      _startupSequenceComplete = true;
      window.HobunjiTitleScreen?.cancelStartupBgmAudio?.();
      return;
    }
    startStartupBgm();
  }

  const _audioCueIndexes = new Map();
  const _cueIndexLoad = { status: 'idle', attempts: 0, retryAt: 0, errors: [] }; // Exposes manifest request failures and retry timing to the in-game report.
  let _cueIndexLoadPromise = null; // Coalesces startup and scheduler retries into one set of manifest requests.
  const _cuePlaybackStats = { requested: 0, started: 0, completed: 0, failed: 0, lastError: '', lastPhaseExit: '' }; // Distinguishes cue selection from actual browser playback.
  const _mapAudioIndexes = new Map();
  // blockUntil: performance.now() timestamp before which updateAmbientCues
  // won't start a new bgm/cue/combatBgm track — sets a floor so an
  // interrupted track's fade-out (see stopAmbientCue) actually finishes
  // fading to silence before anything new starts on top of it, instead of
  // the two overlapping audibly for the fade's duration.
  let _ambientCueState = { area: '', indexId: '', mode: 'bgm', nextAt: 0, currentCue: null, currentBgm: null, combatOverrideActive: false, combatSchedulerPausedAt: 0, currentCombatBgm: null, blockUntil: 0, cuePhaseEndsAt: 0, lastCueId: '' }; // Alternates full songs with a two-minute stage of standalone regional cues.
  const _furnitureSfxSources = [];
  const _windblownSources = new Map(); // Only audible nearby afflicted actors own an ambient-wind transport.
  let nextWindDiscoveryAt = 0; // Retry only existing afflicted actors at 10 Hz, independent of their simulation ticks.
  const WINDBLOWN_AUDIO = Object.freeze({ range: 8, releaseRange: 9, minVolume: .65, maxVolume: .9, maxSources: 4, swapMarginTiles: 1, fadeOutMs: 65, fadeInMs: 100 }); // Shared proximity transport and rapid anti-click restart envelope.
  const _loopingBgs = new Map();
  const WEATHER_BGS_IDS = new Set(['wind1', 'wind2', 'raingentle', 'rainmid', 'rainheavy']); // Restricts indoor filtering to weather, never birds, nighttime wildlife, furniture, or music.
  const INDOOR_WEATHER_VOLUME_SCALE = 0.32; // Lets outdoor weather remain audible at a distance through building walls.
  const INDOOR_WEATHER_CUTOFF_HZ = 780; // Removes outdoor rain/wind brightness while the player is inside.
  const INDOOR_RAIN_VOLUME_SCALE = 0.50; // Keeps indoor rainfall distinct above the more distant wind mix.
  const INDOOR_RAIN_CUTOFF_HZ = 3200; // Preserves raindrop detail that the wind/thunder cutoff removes.
  const OUTDOOR_WEATHER_CUTOFF_HZ = 18000; // Restores nearly unfiltered weather on exit.
  const _weatherBgsFilters = new Map(); // Keeps each loop's single Web Audio media source or failed-filter fallback alive across area changes.
  const _audioDebugLast = new Map();
  const _gameAudioElements = new Set();
  const _gameplayCueDuckOwners = new Set(); // Tracks active one-shot gameplay cues that temporarily suppress the scheduled background soundtrack.
  let _gameAudioUnlocked = false;
  const _audioFailedUrls = new Set();
  const _audioFailureRetryAt = new Map(); // Gives transient cue network failures a retry deadline instead of a session-long blacklist.
  const _dailyBgmPlayed = new Set();
  let _musicAudioCtx = null;
  const _musicGainNodes = new Map();       // music <audio> element -> { ctx, gain, target }
  const _musicLoudnessGain = new Map();    // resolved track url -> measured normalization multiplier
  const _musicLoudnessPending = new Map(); // resolved track url -> in-flight analysis promise
  const _gaplessMusicBuffers = new Map(); // Decoded AudioBuffer promises reused by sample-accurate authored loops such as Skirmish.
  let _gaplessMusicPreloaded = false; // Guards the one-time combat-loop preload kicked off by the first trusted audio-unlock gesture.
  const MUSIC_TARGET_RMS = 0.16;
  const MUSIC_LOUDNESS_GAIN_MIN = 0.5;
  const MUSIC_LOUDNESS_GAIN_MAX = 2.2;

  function audioDebug(message, key = message, throttleMs = 1200, category = 'audio') {
    const now = performance.now();
    const last = _audioDebugLast.has(key) ? _audioDebugLast.get(key) : -Infinity;
    if (now - last < throttleMs) return;
    _audioDebugLast.set(key, now);
    const log = deps?.debugLog || window.__farmLog; // Parser-time audio unlock gestures can fire before game.js injects Music deps.
    if (typeof log === 'function') log(message, category);
  }

  function audioTraceEnabled() {
    return window.SCRATCHBONES_CONFIG?.game?.debug?.trace?.audio !== false;
  }

  // Peek-only version of audioDebug's own throttle check (doesn't record a
  // call), so a call site that runs every frame can skip building its whole
  // message string (and whatever values it interpolates) on the ~99% of
  // frames where audioDebug would just throttle-discard it anyway.
  function _audioDebugDue(key, throttleMs) {
    const last = _audioDebugLast.has(key) ? _audioDebugLast.get(key) : -Infinity;
    return performance.now() - last >= throttleMs;
  }

  function audioTrace(message, key = message, throttleMs = 2000, category = 'audio') {
    if (!audioTraceEnabled()) return;
    audioDebug(message, key, throttleMs, category);
  }

  function resolveAudioUrl(url) {
    if (!url) return '';
    try { return new URL(url, document.baseURI).href; }
    catch { return url; }
  }

  function audioReadyStateLabel(snd) {
    const labels = ['HAVE_NOTHING', 'HAVE_METADATA', 'HAVE_CURRENT_DATA', 'HAVE_FUTURE_DATA', 'HAVE_ENOUGH_DATA'];
    return labels[snd?.readyState] || String(snd?.readyState ?? 'none');
  }

  function makeGameAudio(url, { loop = false, preload = 'auto', crossOrigin = 'anonymous' } = {}) {
    const snd = new Audio();
    // Weather enters Web Audio indoors and stays captured outdoors. CDN
    // redirects otherwise produce silent media sources without throwing.
    if (crossOrigin) snd.crossOrigin = crossOrigin;
    snd.src = resolveAudioUrl(url);
    snd.loop = !!loop;
    snd.preload = preload;
    snd.addEventListener('loadstart', () => audioTrace('loadstart ' + snd.src, 'media-loadstart-' + snd.src, 0), { once: true });
    snd.addEventListener('canplaythrough', () => audioTrace('canplaythrough ' + snd.src + ' ready=' + audioReadyStateLabel(snd), 'media-canplay-' + snd.src, 0), { once: true });
    snd.addEventListener('error', () => audioDebug('media error ' + snd.src + ' code=' + (snd.error?.code || 'none') + ' message=' + (snd.error?.message || ''), 'media-error-' + snd.src, 0));
    _gameAudioElements.add(snd);
    try { snd.load(); } catch {}
    return snd;
  }

  // One shared play gate per <audio> element. The game loop can ask a
  // blocked looping ambience to play every frame; without this guard that
  // creates a pile of concurrent play() promises and makes their eventual
  // success/failure ordering nondeterministic.
  function requestGameAudioPlay(snd) {
    if (!snd) return Promise.reject(new Error('Missing audio element'));
    if (quietLoading) { snd.pause?.(); return Promise.resolve(); }
    if (!snd.paused) { snd._gameAutoplayBlocked = false; return Promise.resolve(); }
    if (snd._gamePlayPromise) return snd._gamePlayPromise;
    let playResult;
    try { playResult = snd.play(); }
    catch (error) { return Promise.reject(error); }
    const pending = Promise.resolve(playResult)
      .then(result => { snd._gameAutoplayBlocked = false; return result; })
      .catch(error => {
        if (error?.name === 'NotAllowedError') snd._gameAutoplayBlocked = true;
        throw error;
      })
      .finally(() => {
        if (snd._gamePlayPromise === pending) snd._gamePlayPromise = null;
      });
    snd._gamePlayPromise = pending;
    return pending;
  }

  function getMusicAudioCtx() {
    if (_musicAudioCtx) return _musicAudioCtx;
    // Reuse AudioSystem's already-proven audible Web Audio context instead of
    // creating an isolated music-only destination. Object SFX gainBoost uses
    // this same context successfully for >100% gain.
    if (window._footstepAudioCtx) {
      _musicAudioCtx = window._footstepAudioCtx;
      return _musicAudioCtx;
    }
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      _musicAudioCtx = new AudioCtx();
      window._footstepAudioCtx = _musicAudioCtx;
    } catch (e) {
      audioDebug('music audio context unavailable: ' + (e?.message || e), 'music-ctx-fail', 0);
      _musicAudioCtx = null;
    }
    return _musicAudioCtx;
  }

  function loadGaplessMusicBuffer(url) {
    const resolved = resolveAudioUrl(url);
    const ctx = getMusicAudioCtx();
    if (!resolved || !ctx?.decodeAudioData) return Promise.reject(new Error('Web Audio decoding unavailable'));
    if (_gaplessMusicBuffers.has(resolved)) return _gaplessMusicBuffers.get(resolved);
    const promise = (window.FullPreloadRuntime?.fetchAsset || fetch)(resolved)
      .then(response => {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .then(arrayBuffer => ctx.decodeAudioData(arrayBuffer))
      .catch(error => {
        _gaplessMusicBuffers.delete(resolved);
        throw error;
      });
    _gaplessMusicBuffers.set(resolved, promise);
    return promise;
  }

  // AAC/M4A files can decode in four legitimate shapes depending on whether a
  // browser honors encoder-delay and end-padding metadata. decodeAudioData also
  // resamples into the AudioContext's device rate, so authored source-file sample
  // counts are converted into the decoded buffer's sample domain before matching.
  // Expose only the authored content range to AudioBufferSourceNode.loopStart/
  // loopEnd. If the file is replaced and metadata no longer matches, leave the
  // whole buffer intact rather than trimming an unknown recording.
  function gaplessLoopSampleBounds(buffer, spec) {
    const length = Math.max(0, Math.floor(Number(buffer?.length) || 0));
    const sampleRate = Math.max(1, Number(buffer?.sampleRate) || 1);
    const sourceSampleRate = Math.max(1, Number(spec?.sourceSampleRate) || sampleRate); // AAC metadata is expressed in source-file samples; decodeAudioData may resample to the device AudioContext rate.
    const resampleRatio = sampleRate / sourceSampleRate; // Converts authored source-sample counts into this decoded AudioBuffer's sample domain.
    const sourceEncoderDelay = Math.max(0, Number(spec?.encoderDelaySamples) || 0);
    const sourcePadding = Math.max(0, Number(spec?.paddingSamples) || 0);
    const sourceContent = Math.max(0, Number(spec?.contentSamples) || 0);
    const encoderDelay = Math.max(0, Math.round(sourceEncoderDelay * resampleRatio));
    const padding = Math.max(0, Math.round(sourcePadding * resampleRatio));
    const content = Math.max(0, Math.round(sourceContent * resampleRatio));
    if (!length || !content) {
      return { startSample: 0, endSample: length, startSec: 0, endSec: length / sampleRate, mode: 'untrimmed-no-metadata' };
    }
    const candidates = [
      { expectedLength: content, startSample: 0, endSample: content, mode: 'decoder-trimmed-both' },
      { expectedLength: content + padding, startSample: 0, endSample: content, mode: 'decoder-trimmed-delay' },
      { expectedLength: encoderDelay + content, startSample: encoderDelay, endSample: encoderDelay + content, mode: 'decoder-trimmed-padding' },
      { expectedLength: encoderDelay + content + padding, startSample: encoderDelay, endSample: encoderDelay + content, mode: 'encoded-padding-present' },
    ];
    let best = candidates[0];
    let bestDiff = Math.abs(length - best.expectedLength);
    for (let i = 1; i < candidates.length; i++) {
      const diff = Math.abs(length - candidates[i].expectedLength);
      if (diff < bestDiff) {
        best = candidates[i];
        bestDiff = diff;
      }
    }
    const toleranceSamples = Math.max(8, Math.round(sampleRate * 0.002));
    if (bestDiff > toleranceSamples) {
      return { startSample: 0, endSample: length, startSec: 0, endSec: length / sampleRate, mode: 'untrimmed-metadata-mismatch' };
    }
    const startSample = Math.max(0, Math.min(length - 1, best.startSample));
    const endSample = Math.max(startSample + 1, Math.min(length, best.endSample));
    return {
      startSample,
      endSample,
      startSec: startSample / sampleRate,
      endSec: endSample / sampleRate,
      mode: best.mode,
    };
  }

  function preloadConfiguredGaplessLoops() {
    if (_gaplessMusicPreloaded) return;
    const tracks = window.AudioSystem?.gameAudioConfig?.()?.combatBgm || [];
    const authored = tracks.filter(track => track?.url && track.loop !== false && track.gaplessLoop);
    if (!authored.length) return;
    _gaplessMusicPreloaded = true;
    for (const track of authored) {
      loadGaplessMusicBuffer(track.url).catch(error => {
        audioDebug('gapless music preload failed ' + track.url + ': ' + (error?.message || error), 'gapless-preload-' + track.url, 0, 'bgm');
      });
    }
  }

  // A tiny media-like facade keeps the existing Music scheduler, fades,
  // ducking, pause/resume and diagnostics intact while AudioBufferSourceNode
  // owns the actual sample-accurate loop. If Web Audio decoding fails, this
  // facade falls back to the previous native <audio loop> behavior.
  function makeGaplessLoopAudio(url, spec) {
    const ctx = getMusicAudioCtx();
    if (!ctx?.createBufferSource || !ctx?.createGain) return null;
    const resolved = resolveAudioUrl(url);
    const listeners = new Map(); // Event handlers are forwarded only if the native HTML fallback has to take over.
    const state = {
      buffer: null,
      bufferPromise: null,
      source: null,
      nativeFallback: null,
      offsetSec: 0,
      startedAtCtx: 0,
      loopStartSec: 0,
      loopEndSec: 0,
      displayVolume: 1,
    };
    let snd = null;

    const emit = (type, event) => {
      const entries = listeners.get(type);
      if (!entries?.length) return;
      for (const entry of [...entries]) {
        try { entry.handler.call(snd, event || { type, target: snd }); } catch {}
        if (entry.once) {
          const current = listeners.get(type) || [];
          listeners.set(type, current.filter(candidate => candidate !== entry));
        }
      }
    };

    const normalizedOffset = value => {
      const numeric = Math.max(0, Number(value) || 0);
      const span = state.loopEndSec - state.loopStartSec;
      if (!state.buffer || !(span > 0)) return numeric;
      if (numeric >= state.loopStartSec && numeric < state.loopEndSec) return numeric;
      return state.loopStartSec + ((((numeric - state.loopStartSec) % span) + span) % span);
    };

    const currentDecodedTime = () => {
      if (!state.source) return normalizedOffset(state.offsetSec);
      return normalizedOffset(state.offsetSec + Math.max(0, ctx.currentTime - state.startedAtCtx));
    };

    const stopDecodedSource = (preserveOffset = true) => {
      if (!state.source) return;
      const source = state.source;
      const nextOffset = preserveOffset ? currentDecodedTime() : state.loopStartSec;
      state.source = null;
      state.offsetSec = nextOffset;
      state.startedAtCtx = 0;
      try { source.onended = null; } catch {}
      try { source.stop(); } catch {}
      try { source.disconnect(); } catch {}
    };

    const startDecodedSource = () => {
      if (!state.buffer || state.source) return;
      const source = ctx.createBufferSource();
      source.buffer = state.buffer;
      source.loop = true;
      source.loopStart = state.loopStartSec;
      source.loopEnd = state.loopEndSec;
      const node = _musicGainNodes.get(snd);
      source.connect(node?.gain || ctx.destination);
      state.offsetSec = normalizedOffset(state.offsetSec || state.loopStartSec);
      state.startedAtCtx = ctx.currentTime;
      state.source = source;
      source.start(0, state.offsetSec);
    };

    const activateNativeFallback = error => {
      if (state.nativeFallback) return state.nativeFallback;
      stopDecodedSource(false);
      releaseMusicGain(snd);
      snd._gaplessNativeFallback = true;
      const fallback = new Audio(resolved); // Used only when decodeAudioData cannot service this authored loop.
      fallback.loop = true;
      fallback.preload = 'auto';
      window.HobunjiAudioMix?.markMusic(fallback); // Scaled by the player's Music volume, not Effects.
      fallback.volume = Math.max(0, Math.min(1, Number(snd._musicTarget) || state.displayVolume || 0));
      fallback.addEventListener('ended', event => emit('ended', event));
      fallback.addEventListener('error', event => emit('error', event));
      state.nativeFallback = fallback;
      snd._gaplessNativeAudio = fallback; // Used by attachMusicGain if a user-authored track boost later requires >100% gain on the compatibility path.
      state.displayVolume = fallback.volume;
      try { fallback.load(); } catch {}
      if (Math.max(0, Number(snd._musicTarget) || 0) > 1.0001) setMusicVolumeNow(snd, snd._musicTarget); // Preserve the existing >100% per-track gain behavior even when decoding had to fall back.
      audioDebug('gapless buffer loop unavailable; using native html loop url=' + resolved + ' reason=' + (error?.message || error), 'gapless-native-fallback-' + resolved, 0, 'bgm');
      return fallback;
    };

    snd = {
      src: resolved,
      currentSrc: resolved,
      loop: true,
      preload: 'auto',
      muted: false,
      _gaplessLoopAudio: true,
      _gaplessNativeFallback: false,
      _musicRetired: false,
      get paused() {
        if (state.nativeFallback) return state.nativeFallback.paused;
        return !state.source;
      },
      get ended() {
        if (state.nativeFallback) return state.nativeFallback.ended;
        return !!snd._musicRetired;
      },
      get readyState() {
        if (state.nativeFallback) return state.nativeFallback.readyState;
        return state.buffer ? 4 : 1;
      },
      get error() {
        return state.nativeFallback?.error || null;
      },
      get duration() {
        return state.nativeFallback?.duration || state.buffer?.duration || 0;
      },
      get currentTime() {
        if (state.nativeFallback) return state.nativeFallback.currentTime;
        return currentDecodedTime();
      },
      set currentTime(value) {
        if (state.nativeFallback) {
          try { state.nativeFallback.currentTime = Math.max(0, Number(value) || 0); } catch {}
          return;
        }
        const wasPlaying = !!state.source;
        if (wasPlaying) stopDecodedSource(false);
        state.offsetSec = normalizedOffset(value);
        if (wasPlaying) startDecodedSource();
      },
      get volume() {
        return state.displayVolume;
      },
      set volume(value) {
        state.displayVolume = Math.max(0, Math.min(1, Number(value) || 0));
        if (state.nativeFallback) state.nativeFallback.volume = state.displayVolume;
      },
      addEventListener(type, handler, options = {}) {
        if (typeof handler !== 'function') return;
        const entries = listeners.get(type) || [];
        entries.push({ handler, once: !!(options && typeof options === 'object' && options.once) });
        listeners.set(type, entries);
      },
      removeEventListener(type, handler) {
        const entries = listeners.get(type) || [];
        listeners.set(type, entries.filter(entry => entry.handler !== handler));
      },
      load() {},
      async play() {
        if (state.nativeFallback) return state.nativeFallback.play();
        if (state.source) return;
        try {
          const buffer = state.buffer || await state.bufferPromise;
          if (snd._musicRetired) return;
          if (!state.buffer) {
            state.buffer = buffer;
            const bounds = gaplessLoopSampleBounds(buffer, spec);
            state.loopStartSec = bounds.startSec;
            state.loopEndSec = bounds.endSec;
            state.offsetSec = bounds.startSec;
            snd._gaplessLoopBounds = bounds;
            audioDebug(
              'gapless buffer ready url=' + resolved +
              ' mode=' + bounds.mode +
              ' samples=' + bounds.startSample + '..' + bounds.endSample + '/' + buffer.length,
              'gapless-buffer-ready-' + resolved,
              0,
              'bgm'
            );
          }
          if (ctx.state === 'suspended') await ctx.resume();
          if (snd._musicRetired) return;
          startDecodedSource();
        } catch (error) {
          if (error?.name === 'NotAllowedError') throw error;
          if (snd._musicRetired) return;
          return activateNativeFallback(error).play();
        }
      },
      pause() {
        if (state.nativeFallback) {
          state.nativeFallback.pause();
          return;
        }
        stopDecodedSource(true);
      },
    };

    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(window.HobunjiAudioMix?.musicDestination(ctx) || ctx.destination); // Player Music volume (js/audio-mix.js).
    _musicGainNodes.set(snd, { ctx, source: null, gain, target: 0, gaplessBuffer: true });
    _gameAudioElements.add(snd);
    state.bufferPromise = loadGaplessMusicBuffer(url);
    state.bufferPromise.catch(() => {}); // play() performs the actual fallback; this only prevents a pre-play unhandled rejection.
    return snd;
  }

  // Routes a music <audio> element through the same GainNode path already
  // proven by AudioSystem's boosted object SFX. This is required for authored
  // per-song gains above the HTMLMediaElement.volume ceiling of 1.0.
  //
  // The earlier music GainNode attempt mirrored the gain value onto
  // snd.volume as well. HTML media volume can still attenuate a media-element
  // source before it reaches Web Audio, so that effectively applied the same
  // reduction twice on ordinary BGM. Keep the media element itself at unity
  // and let exactly one GainNode own music loudness/fades instead.
  function attachMusicGain(snd) {
    const mediaElement = snd?._gaplessNativeFallback ? snd._gaplessNativeAudio : snd; // A decoded-loop fallback still routes its real HTMLAudioElement through the same optional >100% gain path.
    if (!mediaElement) return null;
    const ctx = getMusicAudioCtx();
    if (!ctx) return null;
    if (_musicGainNodes.has(snd)) return _musicGainNodes.get(snd);
    if (ctx.state !== 'running') {
      // Never capture a live media element into a silent AudioContext. Resume
      // first and keep this call on the plain-volume fallback; once running,
      // refresh the same track so >100% gain can be attached without a dropout.
      ctx.resume().then(() => {
        if (!snd?._musicRetired) snd._refreshMusicTarget?.(120);
      }).catch(err => audioDebug('music audio resume failed before gain attach: ' + (err?.name || err), 'music-pre-attach-resume-fail', 0));
      return null;
    }
    try {
      const source = ctx.createMediaElementSource(mediaElement);
      const gain = ctx.createGain();
      // Preserve the level actually coming out of the HTML audio element at
      // the instant routing changes. Using the requested final target here
      // would make a >100% song jump straight to full gain and skip fade-in.
      const initialTarget = Math.max(0, Math.min(1, Number(snd.volume) || 0));
      gain.gain.value = initialTarget;
      source.connect(gain).connect(window.HobunjiAudioMix?.musicDestination(ctx) || ctx.destination); // Player Music volume (js/audio-mix.js).
      snd._fadeToken = null;
      snd.volume = 1;
      const node = { ctx, source, gain, target: initialTarget };
      _musicGainNodes.set(snd, node);
      return node;
    } catch (e) {
      audioDebug('music gain attach failed ' + snd.src + ': ' + (e?.message || e), 'music-gain-attach-fail', 0);
      return null;
    }
  }

  function releaseMusicGain(snd) {
    const node = _musicGainNodes.get(snd);
    if (node) {
      try { node.source?.disconnect(); } catch {}
      try { node.gain.disconnect(); } catch {}
    }
    _musicGainNodes.delete(snd);
  }

  function musicWantsAudible(snd) {
    if (!snd || snd._musicRetired) return false;
    if (snd._musicResumePending) return true;
    return Math.max(0, Number(snd._musicTarget) || 0) > 0.0001;
  }

  // Permanently removes a completed/failed/superseded music element from
  // the autoplay-unlock retry set. This prevents an old NotAllowedError
  // victim from springing back to life on a later tap over the current song.
  function retireMusicTrack(snd, { pause = true, silence = true } = {}) {
    if (!snd || snd._musicRetired) return;
    snd._musicRetired = true;
    snd._fadeToken = null;
    if (silence) setMusicVolumeNow(snd, 0);
    if (pause && !snd.paused) snd.pause();
    releaseMusicGain(snd);
    _gameAudioElements.delete(snd);
  }

  function setMusicVolumeNow(snd, value) {
    const v = Math.max(0, value);
    snd._musicTarget = v; // Preserves the intended level even while pre-gesture playback is still on the plain-volume fallback.
    let node = _musicGainNodes.get(snd);
    if (!node && v > 1.0001) node = attachMusicGain(snd); // Only cross into Web Audio when plain HTML volume genuinely lacks enough headroom.
    const clampedTarget = Math.max(0, Math.min(1, v));
    if (node) {
      node.target = v;
      node.gain.gain.cancelScheduledValues(node.ctx.currentTime);
      node.gain.gain.setValueAtTime(v, node.ctx.currentTime);
      snd.volume = 1; // GainNode is the sole audible level control on this path.
    } else {
      snd.volume = clampedTarget;
    }
  }

  // Ramps a music element's volume to `target` over `durationMs`. Uses
  // Web Audio gain automation when available (including real >100% gain),
  // and a rAF-driven plain-volume fallback if Web Audio cannot attach.
  function fadeMusicVolume(snd, target, durationMs, onDone) {
    const v = Math.max(0, target);
    snd._musicTarget = v; // Used by autoplay retry and by deferred GainNode attachment.
    const dur = Math.max(0, Number(durationMs) || 0);
    const clampedTarget = Math.max(0, Math.min(1, v));
    let node = _musicGainNodes.get(snd);
    if (!node && v > 1.0001) node = attachMusicGain(snd); // Ordinary <=100%-of-element playback stays on the proven direct-audio path.
    if (node) {
      node.target = v;
      const now = node.ctx.currentTime;
      node.gain.gain.cancelScheduledValues(now);
      node.gain.gain.setValueAtTime(node.gain.gain.value, now);
      if (dur <= 0) node.gain.gain.setValueAtTime(v, now);
      else node.gain.gain.linearRampToValueAtTime(v, now + dur / 1000);
      snd.volume = 1; // Do not double-attenuate the MediaElementSource.
      if (onDone) setTimeout(() => { if (node.target === v) onDone(); }, dur);
      return;
    }
    if (dur <= 0) { snd.volume = clampedTarget; onDone?.(); return; }
    const start = snd.volume;
    const startTime = performance.now();
    const token = {};
    snd._fadeToken = token;
    const step = now => {
      if (snd._fadeToken !== token) return;
      const t = Math.max(0, Math.min(1, (now - startTime) / dur));
      snd.volume = Math.max(0, Math.min(1, start + (clampedTarget - start) * t));
      if (t < 1) requestAnimationFrame(step);
      else onDone?.();
    };
    requestAnimationFrame(step);
  }

  function computeAudioBufferRms(buffer) {
    let sumSquares = 0, count = 0;
    const step = Math.max(1, Math.floor(buffer.sampleRate / 4000));
    for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
      const data = buffer.getChannelData(ch);
      for (let i = 0; i < data.length; i += step) { sumSquares += data[i] * data[i]; count++; }
    }
    return count ? Math.sqrt(sumSquares / count) : 0;
  }

  // Lazily measures a track's loudness via Web Audio and caches a gain
  // multiplier that brings it to MUSIC_TARGET_RMS, so songs/cues recorded
  // or mastered at different levels come out at a consistent perceived
  // volume automatically, without hand-tuning each file's `volume` field.
  function musicLoudnessGain(url) {
    const resolved = resolveAudioUrl(url);
    if (!resolved) return Promise.resolve(1);
    // Authored BGM files now carry explicit LUFS-derived reference gains in
    // AudioTrackGainSettings, calibrated against Follow the Signs. Do not
    // stack the older RMS normalizer on top of those hand-audited values.
    // Ambient cue files that are not in the BGM dropdown still use RMS
    // normalization automatically.
    if (window.AudioTrackGainSettings?.hasTrack?.(url)) {
      _musicLoudnessGain.set(resolved, 1);
      return Promise.resolve(1);
    }
    if (_musicLoudnessGain.has(resolved)) return Promise.resolve(_musicLoudnessGain.get(resolved));
    if (_musicLoudnessPending.has(resolved)) return _musicLoudnessPending.get(resolved);
    const ctx = getMusicAudioCtx();
    if (!ctx) return Promise.resolve(1);
    const promise = (window.FullPreloadRuntime?.fetchAsset || fetch)(resolved)
      .then(res => res.arrayBuffer())
      .then(buf => ctx.decodeAudioData(buf))
      .then(audioBuf => {
        const rms = computeAudioBufferRms(audioBuf);
        const gain = rms > 0.0001 ? deps.clamp(MUSIC_TARGET_RMS / rms, MUSIC_LOUDNESS_GAIN_MIN, MUSIC_LOUDNESS_GAIN_MAX) : 1;
        _musicLoudnessGain.set(resolved, gain);
        audioDebug('measured loudness url=' + resolved + ' rms=' + rms.toFixed(4) + ' gain=' + gain.toFixed(2), 'music-loudness-' + resolved, 0);
        return gain;
      })
      .catch(e => {
        audioDebug('loudness analysis failed url=' + resolved + ': ' + (e?.message || e), 'music-loudness-fail-' + resolved, 0);
        _musicLoudnessGain.set(resolved, 1);
        return 1;
      })
      .finally(() => _musicLoudnessPending.delete(resolved));
    _musicLoudnessPending.set(resolved, promise);
    return promise;
  }

  function musicFadeConfig() {
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    return {
      songFadeInMs: Math.max(0, Number(audioCfg.songFadeInMs) || 2200),
      songFadeOutMs: Math.max(0, Number(audioCfg.songFadeOutMs) || 2600),
      cueFadeMs: Math.max(0, Number(audioCfg.musicFadeMs) || 280),
      interruptFadeMs: Math.max(0, Number(audioCfg.musicFadeMs) || 280),
      bgsFadeMs: Math.max(0, Number(audioCfg.bgsFadeMs) || 1600)
    };
  }

  // Plays a music track (BGM song or ambient cue) with a fade-in at the
  // start / fade-out before it ends naturally. Authored BGM uses the
  // Follow-the-Signs LUFS calibration from AudioTrackGainSettings; unlisted
  // ambient cues retain the automatic RMS normalizer. `baseVolume` remains
  // the shared pre-track-gain target from config. Returns the <audio> element, with
  // a `_stopMusic(fadeMs)` helper attached for fading out an interruption
  // (e.g. switching areas) instead of cutting the track off mid-note.
  function playMusicTrack(url, baseVolume, fadeInMs, fadeOutMs, { loop = false, existingAudio = null, gaplessLoopSpec = null } = {}) {
    // Startup Remembrance can already be playing before this module is fully
    // initialized. Adopt that exact element so title -> onboarding keeps one
    // uninterrupted playhead instead of restarting/overlapping the track.
    const gaplessSnd = !existingAudio && loop && gaplessLoopSpec ? makeGaplessLoopAudio(url, gaplessLoopSpec) : null; // Used only by explicitly-authored sample-accurate loops; all ordinary music keeps the existing media-element path.
    const snd = existingAudio || gaplessSnd || makeGameAudio(url, { loop });
    window.HobunjiAudioMix?.markMusic(snd); // BGM songs and ambient cues follow the player's Music volume (js/audio-mix.js).
    if (existingAudio) {
      snd.loop = !!loop;
      snd.preload = 'auto';
      snd._musicRetired = false;
      _gameAudioElements.add(snd);
    }
    snd._trackUrl = url; // lets area-change handling recognize "same song on both playlists" — see areaBgmIncludesTrack
    let fadingOut = false;
    let ducked = _lyreDucked; // A track that starts while the Lyre minigame is already sounding (e.g. the previous song looped over) should come up silent, not at full volume.
    let transportPaused = false; // Used by scheduler interruptions that must preserve this track's playhead instead of retiring it.
    const targetVolume = () => {
      if (ducked || quietLoading) return 0;
      const measuredGain = _musicLoudnessGain.get(resolveAudioUrl(url)) ?? 1;
      const userTrackGainRaw = Number(window.AudioTrackGainSettings?.gainForUrl?.(url));
      const userTrackGain = Number.isFinite(userTrackGainRaw) ? Math.max(0, userTrackGainRaw) : 1;
      return Math.max(0, baseVolume) * measuredGain * userTrackGain;
    };
    if (existingAudio) setMusicVolumeNow(snd, targetVolume());
    else {
      setMusicVolumeNow(snd, 0);
      fadeMusicVolume(snd, targetVolume(), fadeInMs);
    }
    snd._refreshMusicTarget = (fadeMs = 120) => {
      if (fadingOut || transportPaused || snd._musicRetired) return false;
      fadeMusicVolume(snd, targetVolume(), Math.max(0, Number(fadeMs) || 0));
      return true;
    };
    musicLoudnessGain(url).then(() => {
      if (!fadingOut && !transportPaused && !snd.paused) snd._refreshMusicTarget(400);
    });
    if (!loop && fadeOutMs > 0) {
      snd.addEventListener('timeupdate', () => {
        if (fadingOut) return;
        const remaining = (snd.duration || 0) - snd.currentTime;
        if (Number.isFinite(remaining) && remaining > 0 && remaining <= fadeOutMs / 1000) {
          fadingOut = true;
          fadeMusicVolume(snd, 0, remaining * 1000);
        }
      });
    }
    snd._stopMusic = (stopFadeMs = fadeOutMs) => new Promise(resolve => {
      if (snd._musicRetired) { resolve(); return; }
      fadingOut = true;
      transportPaused = false;
      snd._musicResumePending = false;
      fadeMusicVolume(snd, 0, stopFadeMs, () => { retireMusicTrack(snd); resolve(); });
    });
    snd._finishMusicResume = () => {
      if (snd._musicRetired || transportPaused || fadingOut || !snd._musicResumePending) return;
      const resumeFadeMs = Math.max(0, Number(snd._musicResumeFadeMs) || fadeInMs); // Restores any scheduler-paused track smoothly after playback actually resumes.
      snd._musicResumePending = false;
      fadeMusicVolume(snd, targetVolume(), resumeFadeMs);
    };
    snd._pauseMusic = (pauseFadeMs = musicFadeConfig().interruptFadeMs) => {
      if (snd._musicRetired || fadingOut) return false;
      transportPaused = true;
      snd._musicResumePending = false;
      fadeMusicVolume(snd, 0, pauseFadeMs, () => {
        if (transportPaused && !snd._musicRetired && !snd.paused) snd.pause();
      });
      return true;
    };
    snd._resumeMusic = (resumeFadeMs = fadeInMs) => {
      if (!transportPaused || snd._musicRetired || fadingOut) return false;
      transportPaused = false;
      snd._musicResumeFadeMs = Math.max(0, Number(resumeFadeMs) || 0);
      snd._musicResumePending = true;
      setMusicVolumeNow(snd, 0);
      requestGameAudioPlay(snd).then(() => snd._finishMusicResume?.()).catch(err => {
        if (err?.name === 'NotAllowedError') return; // unlockGameAudio retries this preserved music resume even though its faded volume is currently zero.
        snd._musicResumePending = false;
        audioDebug('music resume failed ' + snd.src + ': ' + (err?.name || err), 'music-resume-fail-' + snd.src, 0, 'bgm');
      });
      return true;
    };
    // Ducks toward silence and back without pausing or losing the
    // playhead — see updateLyreDucking, which calls this on every track
    // whenever the Lyre minigame's own music starts/stops sounding
    // (whether the player is playing or a nearby NPC is performing
    // ambiently) so the two never compete for the listener's attention.
    snd._setDuck = (duck, fadeMs = 900) => {
      if (ducked === duck || fadingOut || snd._musicRetired) return;
      ducked = duck;
      if (transportPaused) return;
      fadeMusicVolume(snd, targetVolume(), fadeMs);
    };
    // Some decode failures never surface as an 'error' event: the element
    // reports paused=false (and the gain ramp completes normally) but
    // currentTime never advances — silently stuck forever with nothing
    // for a caller's 'error' listener to catch. Lets callers detect that
    // and recover instead of leaving the track stuck mute indefinitely.
    snd._watchForStall = (timeoutMs, onStalled) => {
      setTimeout(() => {
        if (fadingOut || snd.paused || snd.ended) return;
        if (snd.currentTime > 0.05) return;
        onStalled();
      }, timeoutMs);
    };
    return snd;
  }

  function setGameplayCueBackgroundDuck(duck, fadeMs) {
    const keepDucked = duck || isLyreMusicPlaying(); // Preserves the existing instrument duck if a gameplay sting finishes while live music is still sounding.
    const tracks = new Set([_ambientCueState.currentBgm, _ambientCueState.currentCue, _ambientCueState.currentCombatBgm].filter(Boolean)); // Deduplicates scheduler-owned tracks before changing their shared duck state.
    for (const track of tracks) track?._setDuck?.(keepDucked, fadeMs);
  }

  function playGameplayCue(key) {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return null;
    const audioCfg = window.AudioSystem?.gameAudioConfig?.() || {}; // Supplies the authored gameplay-cue registry and shared BGM level.
    const cue = audioCfg.gameplayCues?.[key]; // Resolves semantic gameplay cues without leaking asset paths into gameplay modules.
    if (audioCfg.enabled === false || !cue?.url || audioUrlFailed(cue.url)) return null;
    const cueVolume = Math.max(0, Number(cue.volume) || 1); // Scales this sting against the user's existing BGM volume.
    const baseVolume = Math.max(0, Math.min(1, Number(audioCfg.bgmVolume ?? 0.48))) * cueVolume; // Keeps gameplay stings on the music-volume path rather than object-SFX settings.
    const snd = playMusicTrack(cue.url, baseVolume, 0, 0); // Uses the shared unlock/loudness transport without claiming an ambient scheduler slot.
    const duckBackground = cue.duckBackground === true; // Enables short soundtrack suppression only for cues that explicitly author it.
    const duckOutMs = Math.max(0, Number(cue.duckOutMs) || 90); // Controls how quickly scheduled BGM yields to this one-shot cue.
    const duckInMs = Math.max(0, Number(cue.duckInMs) || 260); // Controls the short return to the scheduled soundtrack after the sting ends.
    let finished = false; // Makes ended/error/play-failure cleanup idempotent so soundtrack duck ownership cannot leak.
    let duckStarted = false; // Ensures an autoplay-blocked cue does not mute the soundtrack until the browser actually starts the sting.
    snd._gameplayCueKey = key; // Exposes the semantic owner to mobile-readable audio diagnostics and ad-hoc inspection.
    const beginGameplayCueDuck = () => {
      if (!duckBackground || duckStarted) return;
      duckStarted = true;
      _gameplayCueDuckOwners.add(snd);
      setGameplayCueBackgroundDuck(true, duckOutMs);
    }; // Starts the temporary BGM duck on the real media play event, including a later unlock retry.
    const finishGameplayCue = () => {
      if (finished) return;
      finished = true;
      if (duckStarted) {
        _gameplayCueDuckOwners.delete(snd);
        if (_gameplayCueDuckOwners.size === 0) setGameplayCueBackgroundDuck(false, duckInMs);
      }
      retireMusicTrack(snd);
    }; // Releases the one-shot element and its temporary duck without disturbing area/combat soundtrack ownership.
    snd.addEventListener('play', beginGameplayCueDuck, { once: true });
    snd.addEventListener('ended', finishGameplayCue, { once: true });
    snd.addEventListener('error', () => {
      if (isRealMediaError(snd)) markAudioUrlFailed(cue.url, 'gameplay cue media error');
      finishGameplayCue();
    }, { once: true });
    audioDebug('playing gameplay cue key=' + key + ' url=' + snd.src + ' baseVolume=' + baseVolume.toFixed(2), 'gameplay-cue-' + key, 0, 'cue');
    requestGameAudioPlay(snd).catch(err => {
      const errName = err?.name || ''; // Distinguishes browser autoplay blocking from real media failures while retaining the shared unlock retry.
      if (errName === 'NotAllowedError') return;
      if (errName !== 'AbortError') markAudioUrlFailed(cue.url, errName || 'gameplay cue play failed');
      finishGameplayCue();
    });
    return snd;
  }

  function startStartupBgm() {
    if (_startupSequenceComplete || _startupBgm || window.__hobunjiGameStarted === true) return false;
    const audioCfg = window.AudioSystem?.gameAudioConfig?.() || {}; // Supplies the authored Remembrance entry and shared BGM volume.
    const track = audioCfg.startupBgm; // Startup-only soundtrack config used until onboarding emits hobunjiPlayerReady.
    if (audioCfg.enabled === false || !track?.url) {
      window.HobunjiTitleScreen?.cancelStartupBgmAudio?.();
      return false;
    }
    const fade = musicFadeConfig(); // Reuses the normal song fades so the startup/gameplay handoff is musical.
    const baseVol = Math.max(0, Math.min(1, Number(audioCfg.bgmVolume ?? 0.48))); // Uses the same master BGM level as area music.
    const earlyTitleAudio = window.HobunjiTitleScreen?.claimStartupBgmAudio?.(track.url) || null; // Takes over the title runtime's already-loaded/already-playing Remembrance element without resetting currentTime.
    const snd = playMusicTrack(track.url, baseVol, fade.songFadeInMs, fade.songFadeOutMs, { loop: track.loop !== false, existingAudio: earlyTitleAudio }); // Persists continuously across title, every pre-game menu/loading surface, and world hydration. Its calibrated default stays below the HTML volume ceiling, so it remains on direct audio unless the user explicitly boosts it high enough to require Web Audio.
    snd._musicEntry = track;
    _startupBgm = snd;
    const finishStartup = () => {
      if (_startupBgm === snd) _startupBgm = null;
      retireMusicTrack(snd);
    };
    snd.addEventListener('ended', finishStartup, { once: true });
    snd.addEventListener('error', () => {
      if (isRealMediaError(snd)) markAudioUrlFailed(track.url, 'startup media error');
      finishStartup();
    }, { once: true });
    requestGameAudioPlay(snd).catch(err => {
      const errName = err?.name || ''; // Distinguishes browser autoplay blocking from a real media failure.
      if (errName === 'NotAllowedError') return; // The shared unlock gate retries Remembrance on the first title/onboarding gesture.
      if (errName !== 'AbortError') markAudioUrlFailed(track.url, errName || 'startup play failed');
      finishStartup();
    });
    return true;
  }

  function stopStartupBgm(reason = 'startup complete') {
    _startupSequenceComplete = true;
    clearStartupGameStartWatch();
    const snd = _startupBgm; // Captures the current startup owner before clearing its slot.
    _startupBgm = null;
    if (!snd) return false;
    const fadeMs = musicFadeConfig().songFadeOutMs; // Delays ordinary area music until Remembrance has actually faded away.
    _ambientCueState.blockUntil = Math.max(_ambientCueState.blockUntil, performance.now() + fadeMs);
    audioDebug('fading startup bgm reason=' + reason + ' url=' + snd.src, 'startup-bgm-stop-' + reason, 0, 'bgm');
    snd._stopMusic?.(fadeMs);
    return true;
  }

  function clearStartupGameStartWatch() {
    if (!_startupGameStartWatch) return;
    clearInterval(_startupGameStartWatch);
    _startupGameStartWatch = 0;
  }

  function finishStartupWhenGameActuallyStarts() {
    if (_startupSequenceComplete) return;
    if (window.__hobunjiGameStarted === true) {
      clearStartupGameStartWatch();
      stopStartupBgm('game started');
      return;
    }
    if (_startupGameStartWatch) return;
    _startupGameStartWatch = setInterval(() => {
      if (window.__hobunjiGameStarted !== true) return;
      clearStartupGameStartWatch();
      stopStartupBgm('game started');
    }, 50); // Bounded handoff poll: exists only between world selection and spawnPlayerAvatar's final hydrated-game flag.
  }

  document.addEventListener('hobunjiPlayerReady', finishStartupWhenGameActuallyStarts); // PlayerReady begins loading; Remembrance continues until the playable world is hydrated.

  function markAudioUrlFailed(url, reason, { retryAfterMs = 0 } = {}) {
    const resolved = resolveAudioUrl(url);
    if (!resolved) return;
    _audioFailedUrls.add(resolved);
    if (retryAfterMs > 0) _audioFailureRetryAt.set(resolved, performance.now() + retryAfterMs);
    else _audioFailureRetryAt.delete(resolved);
    audioDebug('marked audio failed url=' + resolved + ' reason=' + reason, 'audio-failed-' + resolved, 0);
  }

  // MediaError.code === 1 is MEDIA_ERR_ABORTED — the browser's own fetch
  // for this element was deliberately interrupted (e.g. the .pause()
  // that a fade-out's _stopMusic calls mid-buffer when the player
  // changes areas), not a sign the file itself is broken. A bgm 'error'
  // listener that blacklisted on any error unconditionally could
  // permanently lose a perfectly fine track like bgm_farm1.m4a for the
  // rest of the session the first time the player left an area while it
  // was still loading — same root cause as the AbortError carve-out on
  // the play() rejection path below, just on the native error event.
  function isRealMediaError(snd) {
    return (snd?.error?.code || 0) !== 1;
  }

  function audioUrlFailed(url) {
    const resolved = resolveAudioUrl(url);
    if (_audioFailureRetryAt.has(resolved) && performance.now() >= _audioFailureRetryAt.get(resolved)) {
      _audioFailureRetryAt.delete(resolved);
      _audioFailedUrls.delete(resolved);
    }
    return !!resolved && _audioFailedUrls.has(resolved);
  }

  function describeAudioConfigForArea(area) {
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    const bgs = audioCfg.bgs || {};
    audioTrace('config area=' + area + ' enabled=' + (audioCfg.enabled !== false) + ' bgmCount=' + ((audioCfg.areaBgm?.[area] || []).length) + ' bgs birds=' + !!bgs.birds + ' nightbugs=' + !!bgs.nightbugs + ' wind1=' + !!bgs.wind1 + ' wind2=' + !!bgs.wind2, 'audio-config-' + area, 5000);
  }

  function unlockGameAudio(reason = 'user gesture') {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    // Create/resume the shared music context while we still have a trusted
    // gesture. Otherwise the first >100% song might create it much later,
    // outside user activation, then route itself into a suspended/silent graph.
    const musicCtx = getMusicAudioCtx();
    if (musicCtx?.state === 'suspended') musicCtx.resume().catch(err => audioDebug('music audio resume failed: ' + (err?.name || err), 'music-resume-fail', 0));
    preloadConfiguredGaplessLoops(); // Uses the first trusted input/loading window to decode authored combat loops before they are urgently needed.
    if (!_gameAudioUnlocked) {
      _gameAudioUnlocked = true;
      audioDebug('audio unlock from ' + reason, 'audio-unlock', 0);
    }
    // Retry blocked playback on every gesture, not just the first: every
    // bgm/cue track is a freshly-created <audio> element (see
    // playMusicTrack), so a track that starts well after the player's
    // first click/tap can still get autoplay-blocked and needs its own
    // later gesture to retry play() — a one-shot retry only ever catches
    // whatever happened to be paused at that first moment.
    for (const snd of _gameAudioElements) {
      if (!snd) continue;
      if (!_musicGainNodes.has(snd) && Math.max(0, Number(snd._musicTarget) || 0) > 1.0001) {
        attachMusicGain(snd); // Promote only tracks whose requested level really exceeds the HTMLMediaElement ceiling; ordinary/startup music stays on direct audio.
      }
      if (!musicWantsAudible(snd) || !snd.paused) {
        if (!snd.paused) snd._refreshMusicTarget?.(90);
        continue;
      }
      requestGameAudioPlay(snd).then(() => {
        if (snd._musicResumePending) snd._finishMusicResume?.();
        audioTrace('unlock replay started ' + snd.src, 'unlock-play-' + snd.src, 0);
      }).catch(err => {
        audioDebug('unlock replay blocked/failed ' + snd.src + ': ' + (err?.name || err), 'unlock-fail-' + snd.src, 0);
      });
    }
  }

  window.addEventListener('hobunji-title-starting', () => unlockGameAudio('title start')); // Runs synchronously inside the title's swallowed trusted input so Remembrance can satisfy browser autoplay policy.
  window.addEventListener('hobunji-track-gain-changed', event => {
    const changedUrl = resolveAudioUrl(event?.detail?.url || '');
    if (!changedUrl) return;
    for (const snd of _gameAudioElements) {
      if (!snd?._trackUrl || resolveAudioUrl(snd._trackUrl) !== changedUrl) continue;
      snd._refreshMusicTarget?.(90);
    }
  }); // Settings slider updates the selected song in-place without waiting for the next scheduler start.
  document.addEventListener('pointerdown', () => unlockGameAudio('pointerdown'), { capture: true });
  document.addEventListener('keydown', () => unlockGameAudio('keydown'), { capture: true });
  document.addEventListener('touchstart', () => unlockGameAudio('touchstart'), { capture: true, passive: true });

  // Generic UI click tick — delegated (one listener, not one per
  // button), scoped to buttons inside #menuPanel (the tabbed
  // Inventory/Calendar/Map/Farm/Stable/.../Settings menu shell — see
  // index.html's mp-tab/mp-pane markup). Deliberately does NOT cover
  // the in-game action bar, world-object interaction buttons, or NPC
  // dialogue — those are gameplay inputs, not menu navigation, and a
  // tick on every single one of them (dig, till, plant, talk...) was
  // just noise that meant nothing beyond "you pressed something",
  // which showToast's error chime already covers for the one case
  // that actually carries information (it didn't work).
  document.addEventListener('pointerdown', (e) => {
    const btn = e.target?.closest?.('button');
    if (btn?.closest('#menuPanel')) window.AudioSystem?.playObjectSfx(window.AudioSystem?.objectSfxConfig().uiClick);
  }, { capture: true });

  async function readCueIndexJson(url) {
    const controller = typeof AbortController === 'function' ? new AbortController() : null; // Bounds a stalled CDN request without adding a permanent timer.
    const timeout = controller ? setTimeout(() => controller.abort(), 12000) : null; // A timeout becomes a visible, retryable manifest error.
    try {
      const response = await fetch(resolveAudioUrl(url), { signal: controller?.signal }); // Uses the same document-relative URL resolution as media playback.
      if (!response.ok) throw new Error('HTTP ' + response.status + ' ' + url);
      return await response.json();
    } finally { if (timeout != null) clearTimeout(timeout); }
  }

  function loadAudioCueIndexes() {
    if (_cueIndexLoadPromise) return _cueIndexLoadPromise;
    if (_cueIndexLoad.status === 'ready' || performance.now() < _cueIndexLoad.retryAt) return Promise.resolve();
    _cueIndexLoad.status = 'loading';
    _cueIndexLoad.attempts++;
    _cueIndexLoad.errors = [];
    _cueIndexLoadPromise = (async () => {
      try {
        const registry = await readCueIndexJson('assets/audio/music/cues/index.json'); // The registry remains the single authority for library paths.
        if (!Array.isArray(registry.indexes) || !registry.indexes.length) throw new Error('Cue registry has no indexes');
        await Promise.all(registry.indexes.map(async entry => {
          if (!entry?.id || !entry.file || _audioCueIndexes.has(entry.id)) return;
          try {
            const data = await readCueIndexJson(entry.file); // A failed regional request cannot prevent other libraries from loading.
            if (!Array.isArray(data.ambient_cues)) throw new Error('Missing ambient_cues array');
            data.__basePath = entry.file.replace(/[^/]+$/, '');
            _audioCueIndexes.set(entry.id, data);
            audioDebug('loaded cue index ' + entry.id + ' (' + data.ambient_cues.length + ' cues)', 'cue-index-' + entry.id, 0, 'cue');
          } catch (error) { _cueIndexLoad.errors.push(entry.id + ': ' + (error?.message || error)); }
        }));
      } catch (error) { _cueIndexLoad.errors.push('registry: ' + (error?.message || error)); }
      _cueIndexLoad.status = _cueIndexLoad.errors.length ? 'failed' : 'ready';
      _cueIndexLoad.retryAt = _cueIndexLoad.errors.length ? performance.now() + 15000 : 0;
      if (_cueIndexLoad.errors.length) audioDebug('cue manifest load failed; retry in 15s: ' + _cueIndexLoad.errors.join('; '), 'cue-manifest-failure', 0, 'cue');
    })().finally(() => { _cueIndexLoadPromise = null; });
    return _cueIndexLoadPromise;
  }

  function registerMapAudio(entries) {
    for (const e of (entries || [])) {
      const area = e.area || e.mapId;
      if (area && e.audioIndex) _mapAudioIndexes.set(area, e.audioIndex);
    }
  }

  function resolveAreaAudioIndex(area) {
    if (area === 'farm' || area === 'town') return 'general';
    if (area === 'map_northern_cliffs' || area === 'map_western_slope') return 'northern_cliffs'; // Both Highland zones use the authored mas1–mas14 cues even without workspace/zone audioIndex metadata.
    if (_mapAudioIndexes.has(area)) return _mapAudioIndexes.get(area);
    if (deps._isZoneArea(area)) return deps.EXTERIOR_ZONES[area].audioIndex || '';
    const wsMap = deps.getWorkspaceMaps()?.find(m => (m.id === area) || (area === 'town' && m.id === 'map_hobunji_town'));
    return wsMap?.audioIndex || '';
  }

  function resetAmbientCueTimer(area = deps.getCurrentArea()) {
    _ambientCueState.area = area;
    _ambientCueState.indexId = resolveAreaAudioIndex(area);
    _ambientCueState.mode = 'bgm';
    _ambientCueState.nextAt = 0;
    _ambientCueState.cuePhaseEndsAt = 0; // Clears the previous area's cue-stage deadline.
    _ambientCueState.lastCueId = ''; // Avoids immediate repeats in the cue pool.
    audioDebug('ambient area=' + area + ' cueIndex=' + (_ambientCueState.indexId || 'none') + ' mode=bgm', 'ambient-area-' + area, 0, 'bgm');
    describeAudioConfigForArea(area);
  }

  function stopMusicSlot(key, reason = 'conditions changed', fadeMs = musicFadeConfig().interruptFadeMs) {
    const snd = _ambientCueState[key];
    _ambientCueState[key] = null;
    if (!snd) return false;
    const stopFadeMs = Math.max(0, Number(fadeMs) || 0); // Controls the fade and replacement delay for this retiring scheduler slot.
    if (snd._stopMusic) snd._stopMusic(stopFadeMs);
    else retireMusicTrack(snd);
    // Hold off starting anything new until this one has actually faded
    // out, not just been handed off — see blockUntil's declaration.
    _ambientCueState.blockUntil = Math.max(_ambientCueState.blockUntil, performance.now() + stopFadeMs);
    audioDebug('fading ' + key + ' reason=' + reason + ' url=' + snd.src, 'music-stop-' + key + '-' + reason + '-' + snd.src, 0, key === 'currentCue' ? 'cue' : 'bgm');
    return true;
  }

  function stopAmbientCue(reason = 'music context changed') {
    stopMusicSlot('currentCue', reason);
    stopMusicSlot('currentBgm', reason);
  }

  function musicEntryOwnsSoundtrack(snd) {
    return snd?._musicEntry?.exclusiveSoundtrack === true;
  }

  function ambientMusicOwnsSoundtrack() {
    return musicEntryOwnsSoundtrack(_ambientCueState.currentCue) || musicEntryOwnsSoundtrack(_ambientCueState.currentBgm);
  }

  function pauseMusicSlotForCombat(key, fadeMs) {
    const snd = _ambientCueState[key]; // Current scheduler-owned track preserved here so combat can pause rather than retire it.
    if (!snd || musicEntryOwnsSoundtrack(snd)) return false;
    const pauseFadeMs = Math.max(0, Number(fadeMs) || 0); // Used both for the audible fade and the combat-track start barrier.
    if (snd._pauseMusic?.(pauseFadeMs)) {
      _ambientCueState.blockUntil = Math.max(_ambientCueState.blockUntil, performance.now() + pauseFadeMs);
      audioDebug('fading ' + key + ' to combat pause url=' + snd.src, 'music-combat-pause-' + key + '-' + snd.src, 0, key === 'currentCue' ? 'cue' : 'bgm');
      return true;
    }
    return stopMusicSlot(key, 'combat started during terminal fade', pauseFadeMs);
  }

  function pauseAmbientForCombat() {
    const fadeMs = musicFadeConfig().interruptFadeMs; // Shared short handoff keeps cue/BGM and combat transitions synchronized.
    _ambientCueState.combatSchedulerPausedAt = performance.now(); // Used on combat exit to preserve any remaining cue/BGM wait instead of letting its timer elapse during combat.
    pauseMusicSlotForCombat('currentCue', fadeMs);
    pauseMusicSlotForCombat('currentBgm', fadeMs);
  }

  function restoreAmbientSchedulerAfterCombat() {
    const pausedAt = Number(_ambientCueState.combatSchedulerPausedAt) || 0; // Start timestamp used to calculate how long normal scheduler time was frozen.
    const resumedAt = performance.now(); // End timestamp used to shift only waits that were still pending when combat started.
    const pausedMs = pausedAt > 0 ? Math.max(0, resumedAt - pausedAt) : 0; // Preserved duration added to an outstanding normal-music wait.
    if (pausedMs > 0 && _ambientCueState.nextAt > pausedAt) _ambientCueState.nextAt += pausedMs;
    if (pausedMs > 0 && _ambientCueState.cuePhaseEndsAt > pausedAt) _ambientCueState.cuePhaseEndsAt += pausedMs; // Combat does not consume the two-minute cue window.
    _ambientCueState.combatSchedulerPausedAt = 0;
  }

  function resumeMusicSlotAfterCombat(key) {
    const snd = _ambientCueState[key]; // Preserved cue/BGM slot is resumed only if it survived live area/condition checks during combat.
    if (!snd?._resumeMusic) return false;
    const fade = musicFadeConfig(); // Selects the existing cue-vs-song transition timing for the preserved slot being restored.
    const resumeFadeMs = key === 'currentCue' ? fade.cueFadeMs : fade.songFadeInMs; // Cues return quickly; full BGM keeps the authored slower song fade.
    const resumed = snd._resumeMusic(resumeFadeMs);
    if (resumed) audioDebug('resuming ' + key + ' after combat url=' + snd.src, 'music-combat-resume-' + key + '-' + snd.src, 0, key === 'currentCue' ? 'cue' : 'bgm');
    return resumed;
  }

  function resumeAmbientAfterCombat() {
    resumeMusicSlotAfterCombat('currentCue');
    resumeMusicSlotAfterCombat('currentBgm');
  }

  // ── Ducking for the Lyre minigame ────────────────────────────────────
  // Like combat's pause/resume handoff above, a Lyre performance should
  // never retire the ambient track underneath it — the player might only be
  // playing along with an NPC for a few bars. This just rides the same
  // track's volume down and back up around whatever the Lyre is doing.
  let _lyreDucked = false;
  function isLyreMusicPlaying() {
    return !!(window.MusicMinigame?.state?.active || window.MusicMinigame?.ambientActive || window.PickingPatternGameUI?.isOpen?.());
  }
  function updateLyreDucking() {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const shouldDuck = isLyreMusicPlaying();
    if (shouldDuck === _lyreDucked) return;
    _lyreDucked = shouldDuck;
    const fadeMs = 900;
    for (const key of ['currentBgm', 'currentCue', 'currentCombatBgm']) {
      _ambientCueState[key]?._setDuck?.(shouldDuck || _gameplayCueDuckOwners.size > 0, fadeMs);
    }
    audioDebug('lyre ducking ' + (shouldDuck ? 'engaged' : 'released'), 'lyre-duck-' + shouldDuck, 0, 'bgm');
  }

  function isNightTime() {
    if (!deps) return undefined; // Early performance snapshots fall back to the calendar until music initializes.
    const hour = deps.getHour();
    return hour < 7 || hour >= 19;
  }

  function audioTimeOfDay() {
    const configured = deps.getTimeOfDay?.();
    if (configured) return configured;
    const hour = deps.getHour();
    if (hour < 8) return 'dawn';
    if (hour < 17) return 'day';
    if (hour < 20) return 'dusk';
    return 'night';
  }

  // Shared condition-registry world state used by both authored cues and
  // BGM entries. Empty/missing condition arrays remain unrestricted.
  function audioConditionWorld(area = deps.getCurrentArea()) {
    return {
      weekdays: deps.currentWeekdayName?.(),
      seasons: deps.currentSeason?.()?.name,
      weather: deps.calendar.weather,
      timesOfDay: audioTimeOfDay(),
      maps: area,
    };
  }

  // Live festival music replaces the ordinary soundtrack. This applies to scheduled BGM and ambient cues only; combat music keeps its own eligibility.
  function festivalSilencesAmbient(area) { return window.FestivalSystem?.silencesTownMusic?.(area) === true; }

  // The unlocked Great Door plays a positional source from the ruin itself; keep the scheduler silent so that source can be heard at its authored distance.
  function ruinVaultSilencesAmbient(area) {
    return area === 'map_i_dev_random_ruin' && window.DevRandomRuinSanctum?.isGreatDoorUnlocked?.() === true;
  }
  function ruinShaftSilencesAmbient(area) {
    // The automatic obelisk clock activates only when the player is physically inside the hub.
    return area === 'map_i_dev_random_ruin'
      && window.DevRandomRuin?.getShaftNetworkState?.()?.obelisk?.active === true;
  }
  function isAudioEntryEligible(entry, area = deps.getCurrentArea()) {
    if (!entry) return false;
    return window.ConditionRegistry?.entryEligible
      ? window.ConditionRegistry.entryEligible(entry, audioConditionWorld(area))
      : true;
  }

  function bgmDailyKey(track) {
    return deps.calendar.day + ':' + resolveAudioUrl(track?.url || '');
  }

  function isSunriseBgmEligible(track) {
    if (!track?.sunriseOnly) return true;
    const sunriseHour = Number.isFinite(Number(track.sunriseHour)) ? Number(track.sunriseHour) : deps.MORNING_HOUR;
    const windowHours = Math.max(0, Number(track.sunriseWindowHours) || 0);
    const hour = deps.getHour();
    return hour >= sunriseHour && hour < sunriseHour + windowHours;
  }

  function isAuthoredHourWindowEligible(track) {
    const rawStart = Number(track?.startHour); // Optional inclusive gameplay-clock lower bound for a BGM entry.
    const rawEnd = Number(track?.endHour); // Optional exclusive gameplay-clock upper bound for a BGM entry.
    const hasStart = Number.isFinite(rawStart); // Distinguishes an omitted lower bound from midnight.
    const hasEnd = Number.isFinite(rawEnd); // Distinguishes an omitted upper bound from midnight.
    if (!hasStart && !hasEnd) return true;
    const hour = Math.max(0, Math.min(23.999999, Number(deps.getHour()) || 0)); // Normalized current game hour used for the authored window check.
    const start = hasStart ? Math.max(0, Math.min(24, rawStart)) : 0; // Inclusive start used below, with omitted values defaulting to midnight.
    const end = hasEnd ? Math.max(0, Math.min(24, rawEnd)) : 24; // Exclusive end used below, with omitted values defaulting to day end.
    if (start === end) return true;
    return start < end ? (hour >= start && hour < end) : (hour >= start || hour < end);
  }

  function isBgmTrackEligible(track, area = deps.getCurrentArea(), { alreadyPlaying = false } = {}) {
    if (!track?.url) return false;
    if (festivalSilencesAmbient(area)) return false;
    if (track.rainingOnly && !deps.calendar.isRaining) return false;
    if (track.nightOnly && !isNightTime()) return false;
    if (!isSunriseBgmEligible(track)) return false;
    if (!isAuthoredHourWindowEligible(track)) return false;
    if (!alreadyPlaying && track.oncePerDay && _dailyBgmPlayed.has(bgmDailyKey(track))) return false;
    return isAudioEntryEligible(track, area) && !audioUrlFailed(track.url);
  }

  function areaBgmTracks(area) {
    const mineTracks = window.TownMine?.bgmTracksForArea?.(area);
    if (Array.isArray(mineTracks)) return mineTracks;
    return window.AudioSystem?.gameAudioConfig().areaBgm?.[area] || [];
  }

  function resolveAreaBgm(area) {
    const all = areaBgmTracks(area).filter(track => track?.url);
    const playable = all.filter(track => isBgmTrackEligible(track, area));
    if (!playable.length) {
      if (all.length) audioDebug('no eligible bgm candidates for area=' + area + '; waiting for time window or valid media', 'bgm-all-failed-' + area, 3000, 'bgm');
      return null;
    }
    const preferred = playable.filter(track => !track.fallback);
    const list = preferred.length ? preferred : playable;
    return list[Math.floor(Math.random() * list.length)] || null;
  }

  // True if `snd`'s track appears anywhere in `area`'s configured bgm
  // list — a "same song on both playlists" check for area-transition
  // continuity (see updateAmbientCues). Unlike the original version, this
  // also rechecks live time/weather/map conditions: a track may continue
  // through a shared doorway, but not after its authored conditions expire.
  function areaBgmIncludesTrack(area, snd) {
    const trackUrl = snd?._trackUrl;
    if (!trackUrl) return false;
    const resolved = resolveAudioUrl(trackUrl);
    const list = areaBgmTracks(area);
    if (area === _ambientCueState.area && snd === _ambientCueState.currentBgm) return true; // Weather/time changes never truncate a song already chosen.
    return list.some(t => t?.url && resolveAudioUrl(t.url) === resolved && isBgmTrackEligible(t, area, { alreadyPlaying: true }));
  }

  function areaCueIncludesTrack(area, snd) {
    const indexId = resolveAreaAudioIndex(area);
    const idx = _audioCueIndexes.get(indexId);
    const resolved = resolveAudioUrl(snd?._trackUrl);
    if (!idx || !resolved) return false;
    if (area === _ambientCueState.area && snd === _ambientCueState.currentCue) return true; // Finish the chosen motif if conditions change mid-cue.
    return (idx.ambient_cues || []).some(cue => {
      const cueUrl = (idx.__basePath || '') + (cue?.file || '');
      return cue.file && resolveAudioUrl(cueUrl) === resolved && !festivalSilencesAmbient(area) && isAudioEntryEligible(cue, area) && !audioUrlFailed(cueUrl);
    });
  }

  function scheduleNextCueDelay() {
    const audioCfg = window.AudioSystem?.gameAudioConfig() || {};
    const pickedSec = pickWeightedCueDelaySec(audioCfg.ambientCueDelayChoicesSec);
    if (pickedSec != null) {
      _ambientCueState.nextAt = performance.now() + pickedSec * 1000;
      return;
    }
    const minSec = Number(audioCfg.ambientCueMinDelaySec) || 20;
    const maxSec = Math.max(minSec, Number(audioCfg.ambientCueMaxDelaySec) || 45);
    _ambientCueState.nextAt = performance.now() + (minSec + Math.random() * (maxSec - minSec)) * 1000;
  }

  // Picks the gap after a finished cue from a short authored list of
  // discrete delays (shorter gaps weighted more heavily). Falls back to the
  // older uniform min/max range when no choice list is configured.
  function pickWeightedCueDelaySec(choices) {
    const valid = (Array.isArray(choices) ? choices : [])
      .map(choice => ({ sec: Math.max(0, Number(choice?.sec) || 0), weight: Math.max(0, Number(choice?.weight) || 0) }))
      .filter(choice => choice.weight > 0);
    if (!valid.length) return null;
    const total = valid.reduce((sum, choice) => sum + choice.weight, 0);
    let roll = Math.random() * total;
    for (const choice of valid) {
      roll -= choice.weight;
      if (roll < 0) return choice.sec;
    }
    return valid[valid.length - 1].sec;
  }

  function beginAmbientCuePhase() {
    const audioCfg = window.AudioSystem?.gameAudioConfig?.() || {}; // Authored cue-stage duration.
    const durationSec = Math.max(1, Number(audioCfg.ambientCuePhaseDurationSec) || 120); // Two minutes of cue opportunities, excluding combat.
    _ambientCueState.mode = 'cue_wait';
    _cuePlaybackStats.lastPhaseExit = '';
    _ambientCueState.cuePhaseEndsAt = performance.now() + durationSec * 1000;
    _ambientCueState.nextAt = Math.max(performance.now(), _ambientCueState.blockUntil); // No unnecessary delay before the first cue.
    audioDebug('ambient cue stage started area=' + _ambientCueState.area + ' durationSec=' + durationSec, 'cue-stage-start-' + _ambientCueState.area, 0, 'cue');
  }

  function finishAmbientCuePhase(reason = 'two-minute window completed') {
    _ambientCueState.mode = 'bgm';
    _ambientCueState.cuePhaseEndsAt = 0;
    _cuePlaybackStats.lastPhaseExit = reason;
    _ambientCueState.nextAt = Math.max(performance.now(), _ambientCueState.blockUntil); // Do not start the next song until the last cue has finished.
    audioDebug('ambient cue stage complete area=' + _ambientCueState.area + ' reason=' + reason, 'cue-stage-end-' + _ambientCueState.area, 0, 'cue');
  }

  function lichFightMusicRequested(area=deps.getCurrentArea()) {
    return area==='map_i_dev_random_ruin' && window.DevRandomRuinSanctum?.bossFightMusicActive?.()===true;
  }
  function isCombatMusicRequested() {
    if(lichFightMusicRequested())return true; // Encounter ownership is authoritative even between aggro ticks.
    // Spearhead's session includes explanations, practice, and the reward choice.
    if (window.CombatTutorial?.active?.()) return true;
    const now = performance.now();
    // Brief hold bridges the gap between one opponent dropping and the next engaging in multi-faction skirmishes, so the combat track is not faded out and back in.
    if (deps.isPlayerInCombat()) { _ambientCueState.combatHeldUntil = now + 3000; return true; }
    return now < (Number(_ambientCueState.combatHeldUntil) || 0);
  }

  function updateAmbientCues() {
    if (quietLoading) return; // Preserve paused music ownership while the introduction covers scene changes.
    const currentArea = deps.getCurrentArea();
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    if (_startupBgm && window.__hobunjiGameStarted === true) stopStartupBgm('game started'); // Redundant no-poll fallback at the first real gameplay audio tick.
    if (_startupBgm && !_startupBgm._musicRetired) {
      audioTrace('ambient scheduler suppressed by startup soundtrack', 'ambient-startup-owner', 5000, 'bgm');
      return;
    }
    if (audioCfg.enabled === false) {
      stopAmbientCue('audio disabled');
      stopMusicSlot('currentCombatBgm', 'audio disabled');
      audioTrace('ambient disabled by config', 'ambient-disabled', 3000);
      return;
    }
    if (_ambientCueState.area !== currentArea) {
      const keepBgm = _ambientCueState.currentBgm
        && !_ambientCueState.currentBgm.ended
        && areaBgmIncludesTrack(currentArea, _ambientCueState.currentBgm);
      const keepCue = _ambientCueState.currentCue
        && !_ambientCueState.currentCue.ended
        && areaCueIncludesTrack(currentArea, _ambientCueState.currentCue);
      const keepCuePhase = _ambientCueState.mode === 'cue_wait'
        && _ambientCueState.cuePhaseEndsAt > 0
        && resolveAreaAudioIndex(currentArea) === _ambientCueState.indexId; // Farm and town share a cue pool; a quiet gap must not restart stage A.
      if (keepBgm || keepCue || keepCuePhase) {
        // Tracks shared by both areas keep their current playhead. This
        // covers cues as well as BGM (farm and town both use `general`) and
        // still requires the active track's conditions to remain eligible.
        _ambientCueState.area = currentArea;
        _ambientCueState.indexId = resolveAreaAudioIndex(currentArea);
        audioDebug('area changed to ' + currentArea + ' — shared ' + (keepCue ? 'cue' : keepCuePhase ? 'cue stage' : 'bgm') + ' retained', 'ambient-area-keep-' + currentArea, 0, keepCue ? 'cue' : 'bgm');
      } else {
        stopAmbientCue('area changed to ' + currentArea);
        resetAmbientCueTimer(currentArea);
      }
    }

    const lichFight=lichFightMusicRequested(currentArea); // The lich reveal and fight override mechanical silence.
    if (!lichFight && (ruinVaultSilencesAmbient(currentArea) || ruinShaftSilencesAmbient(currentArea))) {
      const shaftRhythm = ruinShaftSilencesAmbient(currentArea); // Selects the longer musical fade only for the automatic shaft.
      const reason = shaftRhythm ? 'automatic shaft rhythm' : 'Great Door unlocked';
      const fadeMs = shaftRhythm ? musicFadeConfig().songFadeOutMs : musicFadeConfig().interruptFadeMs;
      if (_ambientCueState.currentCue) stopMusicSlot('currentCue', reason, fadeMs);
      if (_ambientCueState.currentBgm) stopMusicSlot('currentBgm', reason, fadeMs);
      if (_ambientCueState.currentCombatBgm) stopMusicSlot('currentCombatBgm', reason, fadeMs);
      _ambientCueState.combatOverrideActive = false; // No soundtrack should compete with the chamber's stone mechanisms.
      _ambientCueState.combatSchedulerPausedAt = 0; // No paused exploration track resumes over the mechanism.
      return; // Mechanical SFX, positional sources, weather and other effects remain audible.
    }

    // Area transitions can still retire a soundtrack, but mere weather/time
    // changes do not cut the currently chosen full song or individual motif.
    if (_ambientCueState.currentCue && !areaCueIncludesTrack(currentArea, _ambientCueState.currentCue)) {
      stopMusicSlot('currentCue', 'cue conditions expired');
      _ambientCueState.mode = 'bgm';
      _ambientCueState.nextAt = _ambientCueState.blockUntil;
    }
    if (_ambientCueState.currentBgm && !areaBgmIncludesTrack(currentArea, _ambientCueState.currentBgm)) {
      // Authored BGM conditions (including active rain) should dissolve
      // musically rather than cut with the short map/combat interruption.
      stopMusicSlot('currentBgm', 'bgm conditions expired', musicFadeConfig().songFadeOutMs);
      _ambientCueState.mode = 'bgm';
      _ambientCueState.nextAt = _ambientCueState.blockUntil;
    }

    const combatMusicRequested = isCombatMusicRequested(); // Shared music demand keeps tutorial dialogue and pauses on the combat soundtrack.
    const combatOverrideSuppressed = combatMusicRequested && !lichFight && ambientMusicOwnsSoundtrack(); // Existing exclusiveSoundtrack metadata keeps authored special music authoritative without a second exemption system.
    const combatOverrideActive = combatMusicRequested && !combatOverrideSuppressed; // Drives only the music override; gameplay combat state itself is untouched.
    if (combatOverrideActive !== _ambientCueState.combatOverrideActive) {
      _ambientCueState.combatOverrideActive = combatOverrideActive;
      if (combatOverrideActive) {
        pauseAmbientForCombat();
        audioDebug('combat started — fading ambient music to pause', 'combat-duck-' + currentArea, 0, 'bgm');
      } else {
        stopMusicSlot('currentCombatBgm', combatMusicRequested ? 'combat-exempt soundtrack active' : 'combat ended');
        if (!combatMusicRequested) {
          restoreAmbientSchedulerAfterCombat();
          resumeAmbientAfterCombat();
        }
        audioDebug(combatMusicRequested ? 'combat music suppressed by active exclusive soundtrack' : 'combat ended — resuming paused ambient music', 'combat-unduck-' + currentArea + '-' + combatMusicRequested, 0, 'bgm');
      }
    }

    if (combatOverrideSuppressed) {
      audioTrace('combat bgm suppressed by active exclusive soundtrack area=' + currentArea, 'ambient-combat-exclusive-' + currentArea, 5000, 'bgm');
    }

    if (combatOverrideActive) {
      const currentCombatEntry=_ambientCueState.currentCombatBgm?._musicEntry; // Retire previous track when encounter ownership changes.
      if (_ambientCueState.currentCombatBgm && (!isAudioEntryEligible(currentCombatEntry, currentArea) || (!!currentCombatEntry?.lichFight!==lichFight))) {
        stopMusicSlot('currentCombatBgm', 'combat music conditions expired');
      }
      const bossUrl='assets/audio/music/bgm/bgm_lichfight.m4a'; // User-authored replacement, with existing failed-URL fallback.
      const combatTracks = lichFight && !audioUrlFailed(bossUrl) ? [{url:bossUrl,loop:true,lichFight:true}]
        : (audioCfg.combatBgm || []).filter(t => t?.url && isAudioEntryEligible(t, currentArea) && !audioUrlFailed(t.url)).map(t=>lichFight?{...t,lichFight:true}:t);
      if (!_ambientCueState.currentCombatBgm && combatTracks.length && (lichFight || performance.now() >= _ambientCueState.blockUntil)) { // The reveal is a timed music cue; do not postpone it behind the normal exploration fade barrier.
        const track = combatTracks[Math.floor(Math.random() * combatTracks.length)];
        const fade = musicFadeConfig();
        const baseVol = Math.max(0, Math.min(1, Number(audioCfg.bgmVolume ?? 0.48)));
        const trackVolMulRaw = Number(track.volumeMultiplier); // Optional authored per-track gain; Ghoul mine music uses 2x while existing tracks remain 1x.
        const trackVolMul = Number.isFinite(trackVolMulRaw) ? Math.max(0, trackVolMulRaw) : 1;
        const repeatWhileCombat = track.loop !== false; // Used by sample-accurate/native looping and the same-transport ended fallback below.
        const gaplessLoopSpec = repeatWhileCombat ? track.gaplessLoop : null; // Authored AAC priming/padding metadata selects the decoded sample-accurate transport for Skirmish.
        const snd = playMusicTrack(track.url, baseVol * trackVolMul, fade.songFadeInMs, fade.songFadeOutMs, { loop: repeatWhileCombat, gaplessLoopSpec });
        snd._musicEntry = track;
        const finishCombatBgm = ({ repeatIfStillInCombat = true } = {}) => {
          const ownsSlot = _ambientCueState.currentCombatBgm === snd; // Prevents an old ended/error callback from touching a newer combat track.
          const liveArea = deps.getCurrentArea(); // Re-checks the track against the player's current area before an ended fallback restarts it.
          // Authored gapless tracks use a decoded AudioBufferSourceNode loop,
          // with native HTML media retained as the compatibility fallback. If a
          // native/mobile fallback still surfaces ended, restart this exact
          // transport instead of entering the scheduler/song-fade path.
          if (repeatIfStillInCombat
              && repeatWhileCombat
              && ownsSlot
              && isCombatMusicRequested()
              && (!ambientMusicOwnsSoundtrack() || lichFightMusicRequested(liveArea))
              && (!!track.lichFight===lichFightMusicRequested(liveArea))
              && isAudioEntryEligible(track, liveArea)
              && !audioUrlFailed(track.url)) {
            try { snd.currentTime = 0; } catch {}
            audioTrace('combat bgm ended while combat remains active — immediate same-element repeat url=' + snd.src, 'combat-bgm-repeat-' + snd.src, 0, 'bgm');
            requestGameAudioPlay(snd).catch(err => {
              const errName = err?.name || ''; // Routes repeat failures through the existing autoplay-vs-real-error handling.
              if (errName === 'NotAllowedError') {
                audioDebug('combat bgm repeat waiting for audio unlock url=' + snd.src, 'combat-bgm-repeat-autoplay-' + snd.src, 0, 'bgm');
                return;
              }
              if (errName !== 'AbortError') markAudioUrlFailed(track.url, errName || 'repeat failed');
              finishCombatBgm({ repeatIfStillInCombat: false });
            });
            return;
          }
          if (ownsSlot) _ambientCueState.currentCombatBgm = null;
          retireMusicTrack(snd);
        };
        snd.addEventListener('ended', finishCombatBgm);
        snd.addEventListener('error', () => {
          if (isRealMediaError(snd)) markAudioUrlFailed(track.url, 'media error');
          finishCombatBgm({ repeatIfStillInCombat: false });
        }, { once: true });
        _ambientCueState.currentCombatBgm = snd;
        requestGameAudioPlay(snd).catch(err => {
          const errName = err?.name || '';
          if (errName === 'NotAllowedError') {
            audioDebug('combat bgm waiting for audio unlock url=' + snd.src, 'combat-bgm-autoplay-' + snd.src, 0, 'bgm');
            return;
          }
          if (errName !== 'NotAllowedError' && errName !== 'AbortError') markAudioUrlFailed(track.url, errName || 'play failed');
          finishCombatBgm({ repeatIfStillInCombat: false });
        });
      }
      audioTrace('ambient suppressed (in combat) area=' + currentArea + ' combatTracks=' + combatTracks.length, 'ambient-combat-' + currentArea, 5000);
      return;
    }

    const idx = _audioCueIndexes.get(_ambientCueState.indexId);
    const cues = idx?.ambient_cues || [];
    if (!idx && _ambientCueState.indexId && !_cueIndexLoadPromise && _cueIndexLoad.status !== 'ready' && performance.now() >= _cueIndexLoad.retryAt) loadAudioCueIndexes(); // Retry only when due, without allocating a Promise on every missing-library frame.
    if (!idx && _ambientCueState.indexId && _audioDebugDue('cue-index-unavailable-' + _ambientCueState.indexId, 30000)) {
      audioDebug('regional cue library unavailable area=' + currentArea + ' cueIndex=' + _ambientCueState.indexId + ' loadedIndexes=' + [..._audioCueIndexes.keys()].join(','), 'cue-index-unavailable-' + _ambientCueState.indexId, 0, 'cue'); // Avoid silently repeating the area's only BGM if cue metadata fails to load.
    }
    // updateAmbientCues runs every frame; skip building this trace string
    // (and the Math.round/negation work in it) on the frames it would just
    // get throttle-discarded on anyway.
    if (audioTraceEnabled() && _audioDebugDue('ambient-state-' + currentArea, 5000)) {
      audioTrace('ambient state area=' + currentArea + ' mode=' + _ambientCueState.mode + ' index=' + (_ambientCueState.indexId || 'none') + ' cues=' + cues.length + ' bgmActive=' + !!_ambientCueState.currentBgm + ' cueActive=' + !!_ambientCueState.currentCue + ' nextInMs=' + Math.max(0, Math.round((_ambientCueState.nextAt || 0) - performance.now())), 'ambient-state-' + currentArea, 5000);
    }
    // Media state can reach ended before the browser dispatches its queued
    // event. Polling must perform the same handoff, never discard the owner
    // and select another song while its completion callback is still pending.
    if (_ambientCueState.currentBgm?.ended) _ambientCueState.currentBgm._finishScheduledMusic?.();
    if (_ambientCueState.currentCue?.ended) _ambientCueState.currentCue._finishScheduledMusic?.();
    if (_ambientCueState.currentCue && !_ambientCueState.currentCue.ended) return;
    if (_ambientCueState.currentCue?.ended) _ambientCueState.currentCue = null;

    if (_ambientCueState.mode === 'cue_wait' && !_ambientCueState.cuePhaseEndsAt) beginAmbientCuePhase(); // Recover missing phase metadata safely.
    if (_ambientCueState.mode === 'cue_wait' && performance.now() >= _ambientCueState.cuePhaseEndsAt) finishAmbientCuePhase();

    if (_ambientCueState.mode === 'cue_wait') {
      if (performance.now() < _ambientCueState.nextAt || performance.now() < _ambientCueState.blockUntil) return;
      if (!idx && _ambientCueState.indexId && _cueIndexLoad.status !== 'ready') return; // Allow manifest retries during B instead of immediately replaying the song.
      const eligibleCues = cues.filter(cue => {
        const cueUrl = (idx?.__basePath || '') + (cue?.file || '');
        return cue?.file && !festivalSilencesAmbient(currentArea) && isAudioEntryEligible(cue, currentArea) && !audioUrlFailed(cueUrl);
      });
      if (!eligibleCues.length) { finishAmbientCuePhase('no playable cues: index=' + _ambientCueState.indexId + ' pool=' + cues.length + ' failed=' + cues.filter(cue => audioUrlFailed((idx?.__basePath || '') + cue.file)).length); _ambientCueState.nextAt = performance.now() + 5000; return; }
      const alternates = eligibleCues.filter(cue => cue.id !== _ambientCueState.lastCueId); // Avoid a repeated motif when more than one is eligible.
      const pool = alternates.length ? alternates : eligibleCues;
      const cue = pool[Math.floor(Math.random() * pool.length)];
      _ambientCueState.lastCueId = cue.id; // The next random selection excludes this cue when possible.
      if (!cue?.file) { scheduleNextCueDelay(); return; }
      const fade = musicFadeConfig();
      const cueUrl = (idx.__basePath || '') + cue.file;
      const cueBaseVolume = Math.max(0, Math.min(1, Number(cue.volume) || Number(audioCfg.bgmVolume ?? 0.7)));
      const snd = playMusicTrack(cueUrl, cueBaseVolume, fade.cueFadeMs, fade.cueFadeMs);
      snd._musicEntry = cue;
      _cuePlaybackStats.requested++;
      snd.addEventListener('playing', () => {
        if (snd._musicRetired) return;
        _cuePlaybackStats.started++;
        audioDebug('cue playback started id=' + cue.id + ' url=' + snd.src, 'cue-started-' + cue.id, 0, 'cue');
      }, { once: true }); // Counts real playback, including gesture-unlock retries, rather than assuming play() succeeded.
      const finishCue = ({ retryMs = 0 } = {}) => {
        const ownsSlot = _ambientCueState.currentCue === snd;
        if (ownsSlot) {
          _ambientCueState.currentCue = null;
          if (!_ambientCueState.cuePhaseEndsAt || performance.now() >= _ambientCueState.cuePhaseEndsAt) finishAmbientCuePhase();
          else if (retryMs > 0) _ambientCueState.nextAt = performance.now() + retryMs;
          else scheduleNextCueDelay(); // Keep the stage B series going until its two-minute window ends.
        }
        retireMusicTrack(snd);
      };
      const completeCue = () => {
        if (_ambientCueState.currentCue === snd) _cuePlaybackStats.completed++;
        finishCue();
      }; // Counts completion once regardless of whether the frame poll or native ended event arrives first.
      snd._finishScheduledMusic = completeCue;
      snd.addEventListener('ended', completeCue, { once: true });
      snd.addEventListener('error', () => {
        if (_ambientCueState.currentCue !== snd) return;
        _cuePlaybackStats.failed++;
        _cuePlaybackStats.lastError = 'media code=' + (snd.error?.code || 'none') + ' ' + (snd.error?.message || '') + ' url=' + snd.src;
        audioDebug('cue error ' + _cuePlaybackStats.lastError, 'cue-error-' + cue.id, 0, 'cue');
        if (isRealMediaError(snd)) markAudioUrlFailed(cueUrl, 'media error', { retryAfterMs: snd.error?.code === 2 ? 30000 : 0 });
        finishCue({ retryMs: 3000 });
      }, { once: true });
      snd._watchForStall(6000, () => {
        if (_ambientCueState.currentCue !== snd) return;
        audioDebug('cue stalled (no playback progress) ' + snd.src, 'cue-stall-' + cue.id, 0, 'cue');
        _cuePlaybackStats.failed++;
        _cuePlaybackStats.lastError = 'no playback progress url=' + snd.src;
        finishCue({ retryMs: 3000 });
      });
      _ambientCueState.currentCue = snd;
      audioDebug('requesting cue area=' + currentArea + ' id=' + cue.id + ' url=' + snd.src + ' baseVolume=' + cueBaseVolume.toFixed(2), 'cue-play-' + cue.id, 0, 'cue');
      requestGameAudioPlay(snd).catch(err => {
        if (_ambientCueState.currentCue !== snd) return;
        audioDebug('cue play blocked/failed id=' + cue.id + ': ' + (err?.name || err), 'cue-fail-' + cue.id, 0, 'cue');
        const errName = err?.name || '';
        _cuePlaybackStats.lastError = (errName || String(err)) + ' url=' + snd.src;
        if (errName === 'NotAllowedError') return; // Remains the sole owner; unlockGameAudio retries it.
        _cuePlaybackStats.failed++;
        if (errName !== 'AbortError') markAudioUrlFailed(cueUrl, errName || 'play failed', { retryAfterMs: errName === 'NotSupportedError' ? 0 : 30000 });
        finishCue({ retryMs: 3000 });
      });
      return;
    }

    if (_ambientCueState.currentCue && !_ambientCueState.currentCue.ended) return; // Explicit exclusivity: no new BGM may start over the last cue.
    if (_ambientCueState.currentBgm && !_ambientCueState.currentBgm.ended) return;
    _ambientCueState.currentBgm = null;
    if (performance.now() < _ambientCueState.nextAt || performance.now() < _ambientCueState.blockUntil) return;
    const bgmTrack = resolveAreaBgm(currentArea);
    const bgmUrl = bgmTrack?.url || '';
    if (!bgmUrl) {
      // No areaBgm track configured/eligible for this area (e.g. a
      // wilderness zone with no music of its own) — fall back to the
      // ambient cue pool instead of parking in 'bgm' mode forever, which
      // used to retry bgm resolution every 5s indefinitely and never
      // give the cue system a turn even when it had cues available.
      audioDebug('no eligible bgm for area=' + currentArea + '; falling back to ambient cues', 'bgm-missing-' + currentArea, 3000, 'bgm');
      beginAmbientCuePhase();
      return;
    }
    const fade = musicFadeConfig();
    const bgmBaseVolume = Math.max(0, Math.min(1, Number(audioCfg.bgmVolume ?? 0.48)));
    const loopSpecialScore = bgmTrack?.exclusiveSoundtrack === true && bgmTrack?.loop === true; // Only explicit exclusive soundtracks loop indefinitely; regular songs must finish so stage B can begin.
    const snd = playMusicTrack(bgmUrl, bgmBaseVolume, fade.songFadeInMs, fade.songFadeOutMs, { loop: loopSpecialScore });
    snd._musicEntry = bgmTrack;
    const finishBgm = ({ retryMs = 0 } = {}) => {
      const ownsSlot = _ambientCueState.currentBgm === snd;
      if (ownsSlot) {
        _ambientCueState.currentBgm = null;
        if (retryMs > 0) {
          _ambientCueState.mode = 'bgm';
          _ambientCueState.nextAt = performance.now() + retryMs; // Failed songs are retried without falsely entering stage B.
        } else beginAmbientCuePhase(); // A complete song hands off to the two-minute cue stage.
      }
      retireMusicTrack(snd);
    };
    snd._finishScheduledMusic = finishBgm; // A frame observing ended must enter stage B before selecting another song.
    snd.addEventListener('ended', finishBgm, { once: true });
    snd.addEventListener('error', () => {
      audioDebug('bgm error ' + snd.src + ' code=' + (snd.error?.code || 'none'), 'bgm-error-' + bgmUrl, 0, 'bgm');
      if (isRealMediaError(snd)) markAudioUrlFailed(bgmUrl, 'media error');
      finishBgm({ retryMs: 1000 });
    }, { once: true });
    snd._watchForStall(10000, () => {
      if (_ambientCueState.currentBgm !== snd) return;
      // Not marked failed (unlike the 'error' case above) — a stall can
      // be a transient slow-load/decode hiccup rather than a permanently
      // broken file, and blacklisting would wrongly exclude it forever.
      // (10s rather than the cue watcher's 6s: a live session showed a
      // bgm track's canplaythrough only landing ~4s after a 6s watchdog
      // had already given up and paused it, which used to look like a
      // real failure via the AbortError that pausing an in-flight
      // play() triggers — see the play().catch() below.)
      audioDebug('bgm stalled (no playback progress) ' + snd.src, 'bgm-stall-' + currentArea + '-' + bgmUrl, 0, 'bgm');
      finishBgm({ retryMs: 1000 });
    });
    _ambientCueState.currentBgm = snd;
    audioDebug('playing bgm area=' + currentArea + ' url=' + snd.src + ' baseVolume=' + bgmBaseVolume.toFixed(2), 'bgm-play-' + currentArea + '-' + bgmUrl, 0, 'bgm');
    requestGameAudioPlay(snd).then(() => {
      if (bgmTrack?.oncePerDay) {
        _dailyBgmPlayed.add(bgmDailyKey(bgmTrack));
        audioDebug('marked once-per-day bgm played url=' + snd.src + ' day=' + deps.calendar.day, 'bgm-daily-' + bgmDailyKey(bgmTrack), 0, 'bgm');
      }
    }).catch(err => {
      audioDebug('bgm play blocked/failed area=' + currentArea + ': ' + (err?.name || err), 'bgm-fail-' + currentArea, 0, 'bgm');
      // NotAllowedError = autoplay policy block, AbortError = play()
      // interrupted by a pause() call elsewhere (e.g. the stall watchdog
      // below pausing a track that was just slow to buffer, not actually
      // broken) — neither means the file itself is bad, so don't
      // permanently blacklist the URL over them the way a real decode/
      // network error warrants.
      const errName = err?.name || '';
      if (errName === 'NotAllowedError') return; // Keep ownership so a later gesture cannot resurrect an orphan over newer music.
      if (errName !== 'NotAllowedError' && errName !== 'AbortError') markAudioUrlFailed(bgmUrl, err?.name || err || 'play failed');
      finishBgm({ retryMs: 1000 });
    });
  }


  function weatherRegionForArea(area = deps?.getCurrentArea?.()) {
    if (area !== 'interior' && !deps?._isBuildingArea?.(area)) return area;
    return window.WildlifeSpawn?.denCavernZoneOf?.(area) || deps?.getWeatherExteriorArea?.(area) || area;
  }

  function weatherAcousticsForArea(area) {
    const indoors = area === 'interior' || !!deps?._isBuildingArea?.(area); // Uses the same building classification as weather lighting and rain rendering.
    return {
      indoors,
      volume: indoors ? INDOOR_WEATHER_VOLUME_SCALE : 1,
      cutoffHz: indoors ? INDOOR_WEATHER_CUTOFF_HZ : OUTDOOR_WEATHER_CUTOFF_HZ,
      rainVolume: indoors ? INDOOR_RAIN_VOLUME_SCALE : 1,
    };
  }

  function updateWeatherBgsFilter(id, snd, indoors) {
    if (!WEATHER_BGS_IDS.has(id) || (!indoors && !_weatherBgsFilters.has(snd))) return;
    let node = _weatherBgsFilters.get(snd); // Reuses the same MediaElementAudioSourceNode when an audio loop comes back outside.
    if (node?.failed) return; // A captured HTMLMediaElement cannot be captured again after a partial Web Audio setup failure.
    if (!node) {
      const ctx = getMusicAudioCtx(); // Reuses the game's gesture-unlocked audio context, not a separately suspended one.
      if (!ctx || ctx.state !== 'running') return; // The volume-only path must remain audible on browsers without working Web Audio.
      let source = null; // Allows the fallback to reconnect captured media if a Web Audio filter fails midway through setup.
      try {
        source = ctx.createMediaElementSource(snd); // Each weather HTML audio loop can be captured only once.
        const filter = ctx.createBiquadFilter(); // Filters the loop itself, leaving songs, wildlife, and object SFX untouched.
        filter.type = 'lowpass';
        filter.frequency.value = OUTDOOR_WEATHER_CUTOFF_HZ;
        filter.Q.value = 0.65;
        source.connect(filter).connect(ctx.destination);
        node = { ctx, source, filter, cutoffHz: OUTDOOR_WEATHER_CUTOFF_HZ };
        _weatherBgsFilters.set(snd, node);
      } catch (error) {
        if (source) try { source.connect(ctx.destination); } catch (_) {} // Keeps the sound audible even after an unsuccessful media-source capture.
        _weatherBgsFilters.set(snd, { failed: true, source, ctx }); // Prevents a repeated capture attempt and per-frame exception storm.
        audioDebug('weather low-pass unavailable for ' + id + ': ' + (error?.message || error), 'weather-filter-' + id, 5000, 'bgs');
        return; // Direct HTML playback and the indoor volume attenuation still work.
      }
    }
    const cutoffHz = indoors
      ? (id.startsWith('rain') ? INDOOR_RAIN_CUTOFF_HZ : INDOOR_WEATHER_CUTOFF_HZ)
      : OUTDOOR_WEATHER_CUTOFF_HZ; // Rain retains more detail than wind when the player crosses a building boundary.
    if (node.cutoffHz === cutoffHz) return;
    node.cutoffHz = cutoffHz;
    const frequency = node.filter.frequency; // Smooths a doorway transition without restarting the recording.
    const now = node.ctx.currentTime;
    try {
      frequency.cancelScheduledValues(now);
      frequency.setTargetAtTime(cutoffHz, now, 0.17);
    } catch (error) {
      frequency.value = cutoffHz; // An unsupported filter-automation method must not break the per-frame weather mixer.
      audioDebug('weather filter ramp unavailable for ' + id + ': ' + (error?.message || error), 'weather-ramp-' + id, 5000, 'bgs');
    }
  }

  function getWeatherAudioDebugState() {
    const area = deps?.getCurrentArea?.() || ''; // Identifies the current scene for mobile-readable audio diagnostics.
    const acoustics = weatherAcousticsForArea(area); // Reports the same indoor multiplier and cutoff used by the live mixer.
    const loops = Object.fromEntries([..._loopingBgs.entries()].filter(([id]) => WEATHER_BGS_IDS.has(id)).map(([id, snd]) => [
      id, {
        volume: Number(snd.volume.toFixed(3)),
        target: Number((snd._bgsTargetVolume || 0).toFixed(3)),
        paused: snd.paused,
        crossOrigin: snd.crossOrigin || 'none', // Reports whether CDN media was requested safely for the weather filter.
        readyState: snd.readyState,
        mediaError: snd.error?.code || 0,
        filtered: !!_weatherBgsFilters.get(snd)?.filter,
        cutoffHz: _weatherBgsFilters.get(snd)?.cutoffHz ?? null, // Shows each rain/wind layer's actual filter target in mobile diagnostics.
        filterFallback: _weatherBgsFilters.get(snd)?.failed === true, // Mobile diagnostics distinguish an audible unfiltered fallback from a working low-pass.
        dopplerRate: Number((snd._windDopplerRate ?? 1).toFixed(3)), // Current pitch/speed on the existing wind transport.
        dopplerGain: Number((snd._windDopplerGain ?? 1).toFixed(3)),
        dopplerFallback: snd._windDopplerFailed === true,
      },
    ])); // Captures weather-layer actual/target levels without relying on desktop devtools.
    return { area, weatherRegion: weatherRegionForArea(area), precipitation: weatherRegionForArea(area) === 'map_western_slope' ? 'blizzard' : 'rain', wind: window.WeatherWind?.getDebugState?.(weatherRegionForArea(area)) || null, indoors: acoustics.indoors, volumeScale: acoustics.volume, cutoffHz: acoustics.cutoffHz, contextState: _musicAudioCtx?.state || 'none', loops };
  }

  // A virtual gust travels past the listener at a fixed closest distance. Its
  // radial velocity (not the wind's arbitrary waveform) drives audible Doppler.
  // Two different pass periods prevent the authored loops from breathing in sync.
  function updateWindDoppler(id, snd, now, strength, shift, indoors) {
    const active = strength > 0; // Silent loops return to their neutral transport.
    if (!active && snd._windDopplerActive === false) return; // Already neutral: no oscillator or media work on silent loops.
    if (snd._windDopplerActive === active && snd._windDopplerIndoors === indoors
      && now - (snd._windDopplerAt ?? -Infinity) < 50) return; // Max 20 Hz media writes; no new audio nodes.
    snd._windDopplerAt = now;
    snd._windDopplerActive = active;
    snd._windDopplerIndoors = indoors;
    let rate = 1, gain = 1; // Neutral pitch/gain for inaudible weather and area transitions.
    if (active) {
      const period = id === 'wind1' ? 7400 : 11300; // Independent, overlapping virtual flybys.
      const phase = ((now / period + (id === 'wind1' ? 0.13 : 0.67)) % 1 + 1) % 1;
      const along = (phase - 0.5) * 6; // Signed distance along a path past the listener.
      const envelope = Math.sin(Math.PI * phase) ** 2; // Neutral at the loop boundary; loudest near closest approach.
      const speed = (id === 'wind1' ? 42 : 30) * Math.min(1, strength) + shift * (id === 'wind1' ? 145 : 105); // Artistic virtual m/s, deliberately extreme only during the shift.
      const radial = speed * along / Math.sqrt(1 + along * along) * envelope * (indoors ? 0.38 : 1);
      rate = Math.max(0.65, Math.min(1.55, 343 / (343 + radial))); // Approaching gust rises, receding gust falls; bounded for media compatibility.
      gain = 1 + shift * (0.30 * envelope - 0.10); // Extra surges at peak shift; ordinary authored volume remains unchanged.
    }
    snd._windDopplerGain = gain;
    if (snd._windDopplerFailed || (!active && !snd._windDopplerConfigured)) return;
    try {
      if (!snd._windDopplerConfigured) {
        snd.preservesPitch = false; // HTML audio normally compensates for playback-rate changes.
        snd.mozPreservesPitch = false;
        snd.webkitPreservesPitch = false;
        snd._windDopplerConfigured = true;
      }
      if (Math.abs(rate - (snd._windDopplerRate ?? 1)) >= 0.001 || rate === 1 && snd._windDopplerRate !== 1) {
        snd.playbackRate = rate;
        snd._windDopplerRate = rate;
      }
    } catch (error) {
      snd._windDopplerFailed = true; // Keep native playback and gain changes on unsupported media transports.
      try { snd.playbackRate = 1; } catch (_) {}
      snd._windDopplerRate = 1;
      audioDebug('wind Doppler unavailable for ' + id + ': ' + (error?.message || error), 'wind-doppler-' + id, 5000, 'bgs');
    }
  }

  function setLoopingBgs(id, url, volume, indoors = false, windStrength = 0, shift = 0) {
    let v = Math.max(0, Math.min(1, Number(volume) || 0));
    let snd = _loopingBgs.get(id);
    if (!snd && url) {
      snd = makeGameAudio(url, { loop: true, crossOrigin: WEATHER_BGS_IDS.has(id) ? 'anonymous' : null });
      snd.volume = 0;
      snd._bgsLastUpdateAt = performance.now(); // Used below to smooth this loop toward its live target.
      snd._bgsTargetVolume = 0; // Exposed in audio diagnostics and updated on every mix pass.
      _loopingBgs.set(id, snd);
    }
    if (!snd) return;
    updateWeatherBgsFilter(id, snd, indoors);
    const now = performance.now();
    if (id === 'wind1' || id === 'wind2') {
      updateWindDoppler(id, snd, now, v > 0 ? windStrength : 0, shift, indoors);
      v = Math.min(1, v * (snd._windDopplerGain ?? 1)); // Retains the existing indoor/volume-fade routing.
    }
    const elapsedMs = Math.max(0, Math.min(250, now - (snd._bgsLastUpdateAt ?? now)));
    const fadeMs = musicFadeConfig().bgsFadeMs;
    const blend = fadeMs <= 0 ? 1 : 1 - Math.exp(-4.6 * elapsedMs / fadeMs);
    snd._bgsLastUpdateAt = now;
    snd._bgsTargetVolume = v;
    snd.volume = Math.max(0, Math.min(1, snd.volume + (v - snd.volume) * blend));
    const stateTraceKey = 'bgs-state-' + id; // Shared key lets the trace's existing five-second throttle skip per-frame string formatting.
    if (audioTraceEnabled() && _audioDebugDue(stateTraceKey, 5000)) {
      audioTrace('bgs state ' + id + ' volume=' + snd.volume.toFixed(2) + ' target=' + v.toFixed(2) + ' paused=' + snd.paused + ' ready=' + audioReadyStateLabel(snd) + ' url=' + snd.src, stateTraceKey, 5000, 'bgs');
    }
    if (v > 0 && snd.paused && !snd._gameAutoplayBlocked) {
      audioDebug('starting bgs ' + id + ' url=' + snd.src + ' volume=' + v.toFixed(2), 'bgs-start-' + id, 3000, 'bgs');
      requestGameAudioPlay(snd).catch(err => audioDebug('bgs play blocked/failed ' + id + ': ' + (err?.name || err), 'bgs-fail-' + id, 3000, 'bgs'));
    }
    if (v <= 0 && snd.volume <= 0.002 && !snd.paused) {
      snd.volume = 0;
      audioDebug('stopping bgs ' + id, 'bgs-stop-' + id, 0, 'bgs');
      snd.pause();
    }
  }

  function updateExteriorBgs() {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const currentArea = deps.getCurrentArea();
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    if (audioCfg.enabled === false) {
      audioDebug('exterior bgs disabled by config', 'bgs-disabled', 1200, 'bgs');
      setLoopingBgs('birds', '', 0);
      setLoopingBgs('nightbugs', '', 0);
      setLoopingBgs('wind1', '', 0);
      setLoopingBgs('wind2', '', 0);
      return;
    }
    const bgs = audioCfg.bgs || {};
    const exterior = currentArea === 'farm' || currentArea === 'town' || deps._isZoneArea(currentArea);
    const acoustics = weatherAcousticsForArea(currentArea); // Exterior weather persists through interior transitions at a distant, muffled level.
    const rainy = deps.calendar.isRaining;
    const night = isNightTime();
    // updateExteriorBgs runs every frame; same throttle-peek as the ambient
    // trace above, to skip the string build on the common no-log frames.
    if (audioTraceEnabled() && _audioDebugDue('bgs-resolve-' + currentArea, 5000)) {
      audioTrace('bgs resolve area=' + currentArea + ' exterior=' + exterior + ' rainy=' + rainy + ' night=' + night + ' rainStrength=' + (deps.calendar.rainStrength || 0), 'bgs-resolve-' + currentArea, 5000);
    }
    const weatherAudible = exterior || acoustics.indoors; // Wind crosses building entrances with the existing low-pass / attenuation, never leaking into unrelated dungeons.
    const windRegion = weatherRegionForArea(currentArea); // Uses the same parent-zone mapping as Western Slope snow and indoor blizzard audio.
    const shift = weatherAudible ? Math.max(0, Math.min(1, window.TothalBlizzard?.stormIntensityFor?.(windRegion) || 0)) : 0; // Shared monthly envelope; no new timer.
    const wildlifeGain = (1 - shift) ** 2; // Ordinary ambience recedes into the unnatural storm without changing wildlife simulation.
    setLoopingBgs('birds', bgs.birds, exterior && !night && !rainy ? (bgs.birdsVolume ?? 0.25) * wildlifeGain : 0);
    setLoopingBgs('nightbugs', bgs.nightbugs, exterior && night && !rainy ? (bgs.nightbugsVolume ?? 0.34) * wildlifeGain : 0);
    const actualWind = window.WeatherWind?.getStrengthForArea?.(windRegion, deps.calendar);
    const windCap = shift > 0 ? 1.85 : 1; // Extreme Tothal winds raise both existing wind-loop volumes above any ordinary blizzard.
    const fallbackWind = deps.calendar.isRaining && windRegion === 'map_western_slope' ? 1
      : deps.calendar.isRaining ? (deps.calendar.rainStrength || 0) / 3 : 0; // Legacy weather if the shared wind owner is unavailable.
    const fallbackShiftWind = shift > 0 ? Math.max(fallbackWind, 0.52 + 1.2 * shift) : fallbackWind; // A dry planar storm must still howl during partial startup.
    const wind01 = weatherAudible ? Math.max(0, Math.min(windCap, Number.isFinite(actualWind) ? actualWind : fallbackShiftWind)) : 0;
    // Existing two recordings now crossfade with real regional wind (including clear dry katabatic wind), not just rainfall.
    setLoopingBgs('wind1', bgs.wind1, (bgs.wind1Volume ?? 0.20) * Math.max(0, wind01 - 0.38) / 0.62 * acoustics.volume, acoustics.indoors, wind01, shift);
    setLoopingBgs('wind2', bgs.wind2, (bgs.wind2Volume ?? 0.18) * wind01 * 0.8 * acoustics.volume, acoustics.indoors, wind01, shift);
  }

  // ── Layered rain audio ──────────────────────────────────────────────
  // Weather-driven mix of three real rain recordings (gentle/mid/heavy —
  // see audio.bgs.gentlerain/midrain/heavyrain) instead of synthesized
  // noise. Reuses the same looping-<audio>-element plumbing as the
  // birds/wind/nightbugs bgs layers (setLoopingBgs) rather than Web
  // Audio buffer sources, so all three tracks live in _loopingBgs and
  // get the same autoplay-unlock/retry handling for free.
  //
  // Weights form a triangular crossfade over rainStrength/3 (0..1):
  // gentle owns low intensity, mid the middle, heavy the high end, with
  // neighboring bands overlapping instead of hard-cutting between them.
  function rainLayerWeights(intensity) {
    // Zero means dry weather, not the lowest audible rain band. Without
    // this boundary guard the gentle formula evaluates to 1 at intensity
    // 0, so clear weather continuously requests the gentle-rain loop.
    if (intensity <= 0) return { gentle: 0, mid: 0, heavy: 0 };
    const gentle = deps.clamp(1 - intensity / 0.66, 0, 1);
    const mid    = deps.clamp(1 - Math.abs(intensity - 0.5) / 0.5, 0, 1);
    const heavy  = deps.clamp((intensity - 0.34) / 0.66, 0, 1);
    return { gentle, mid, heavy };
  }

  function updateRainAudio() {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const currentArea = deps.getCurrentArea();
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    const bgs = audioCfg.bgs || {};
    if (audioCfg.enabled === false) {
      setLoopingBgs('raingentle', '', 0);
      setLoopingBgs('rainmid', '', 0);
      setLoopingBgs('rainheavy', '', 0);
      return;
    }
    const outdoors = currentArea === 'farm' || currentArea === 'town' || deps._isZoneArea(currentArea);
    const acoustics = weatherAcousticsForArea(currentArea); // Keeps the outdoor rain mix alive, but muffled, throughout building interiors.
    const shiftBlizzard = window.TothalBlizzard?.stormIntensityFor?.(weatherRegionForArea(currentArea)) || 0; // Snow uses wind audio in all four zones, not the ordinary rain loops.
    const intensity = ((outdoors || acoustics.indoors) && deps.calendar.isRaining && weatherRegionForArea(currentArea) !== 'map_western_slope' && shiftBlizzard === 0)
      ? Math.min(1, (deps.calendar.rainStrength || 0) / 3)
      : 0;
    const weights = rainLayerWeights(intensity);
    const master = Math.max(0, Number(audioCfg.rainVolume ?? 1));
    setLoopingBgs('raingentle', bgs.gentlerain, weights.gentle * (bgs.gentlerainVolume ?? 0.45) * master * acoustics.rainVolume, acoustics.indoors);
    setLoopingBgs('rainmid',    bgs.midrain,    weights.mid    * (bgs.midrainVolume    ?? 0.55) * master * acoustics.rainVolume, acoustics.indoors);
    setLoopingBgs('rainheavy',  bgs.heavyrain,  weights.heavy  * (bgs.heavyrainVolume   ?? 0.65) * master * acoustics.rainVolume, acoustics.indoors);
  }

  function resolveFurnitureSfx(def) {
    if (!def) return null;
    if (def.sfx) return def.sfx;
    const key = def.sfxKey;
    return key ? window.AudioSystem?.gameAudioConfig().furnitureSfx?.[key] : null;
  }

  function registerFurnitureSfxSource(area, x, z, sfx) {
    if (!sfx?.url) return null;
    const audio = makeGameAudio(sfx.url, { loop: true });
    audio.volume = 0;
    const semitones = Number(sfx.semitones) || 0; // Optional tape-style pitch shift (also scales speed): playbackRate = 2^(semitones/12), pitch preservation off.
    if (semitones) {
      audio.preservesPitch = false; audio.mozPreservesPitch = false; audio.webkitPreservesPitch = false;
      audio.playbackRate = Math.pow(2, semitones / 12);
    }
    const source = { area, x, z, range: Number(sfx.rangeTiles) || 5, maxVolume: Number(sfx.volume) || 0.7, semitones, audio };
    if(typeof sfx.volumeAt==='function')source.volumeAt=sfx.volumeAt; // Optional source-specific distance policy, ordinary furniture remains unchanged.
    if (sfx.debugKey) source.debugKey = sfx.debugKey; // Moving sources use a fixed diagnostic key rather than retaining every position.
    _furnitureSfxSources.push(source);
    audioDebug('registered furniture sfx area=' + area + ' url=' + audio.src + ' pos=' + x.toFixed(2) + ',' + z.toFixed(2) + ' range=' + source.range, 'furn-register-' + (source.debugKey || area + '-' + x + '-' + z), source.debugKey ? 3000 : 0);
    return source;
  }

  function unregisterFurnitureSfxSource(source) {
    if (!source) return;
    if (source.windEntity && _windblownSources.get(source.windEntity) === source) _windblownSources.delete(source.windEntity); // Area teardown also retires the actor lease.
    const i = _furnitureSfxSources.indexOf(source);
    if (i >= 0) _furnitureSfxSources.splice(i, 1);
    if (source.windEntity) {
      source.windRoute?.route?.dispose?.();
      setWindBodyVolume(source, 0); // Mute the owned gain before disconnecting its graph.
      try { source.windRoute?.input?.disconnect(); source.windRoute?.gain?.disconnect(); } catch (_) {}
      source.audio._musicRetired = true; // A quiet-loading resume snapshot must never resurrect a disposed actor.
      source.audio._musicTarget = 0;
      source.audio.volume = 0;
    }
    source.audio.pause();
    try { source.audio.currentTime = 0; } catch (_) {}
    _gameAudioElements.delete(source.audio);
    if (source.windEntity && source.audio.removeAttribute) {
      source.audio.removeAttribute('src'); // Abort pending media loading/playback and release native buffers for a retired moving source.
      try { source.audio.load(); } catch (_) {}
    }
    audioDebug('unregistered furniture sfx area=' + source.area + ' pos=' + source.x.toFixed(2) + ',' + source.z.toFixed(2), 'furn-unregister-' + (source.debugKey || source.area + '-' + source.x + '-' + source.z), source.debugKey ? 3000 : 0);
  }

  // Tears down every furniture sfx source registered for `area` — used
  // when a zone's scene/geometry is disposed and rebuilt (see
  // disposeZoneScene in game.js), so the old area's sources don't keep
  // playing (or leak) after the furniture they were attached to is gone.
  function unregisterFurnitureSfxSourcesForArea(area) {
    for (const source of _furnitureSfxSources.filter(s => s.area === area)) unregisterFurnitureSfxSource(source);
  }

  function windListenerArea() {
    return window.AreaScope?.listenerArea?.() ?? deps?.getCurrentArea?.();
  }

  function windEntityArea(entity) {
    return entity === deps?.player ? windListenerArea()
      : window.ActorRegistry?.areaOf?.(entity) || entity.areaId || entity.zoneId || entity.area;
  }

  function windActorEligible(entity, area) {
    if (!entity || !(entity.health > 0) || entity.stableRole === 'shoulderPet'
      || !Number.isFinite(entity.x) || !Number.isFinite(entity.y) || !area || windEntityArea(entity) !== area) return false;
    const combat = window.Combat?.deps; // Live membership prevents despawned actors from retaining media.
    return entity === deps?.player || !!window.ActorRegistry?.isPlayer?.(entity)
      || !!combat?.hostileObjects?.has?.(entity) || !!combat?.companionObjects?.has?.(entity)
      || !!window._npcWalkers?.includes?.(entity);
  }

  function windBodyVolume(strength) {
    // A newly afflicted body already sounds like strong wind; severity adds further gain.
    return strength > 0 ? WINDBLOWN_AUDIO.minVolume + (WINDBLOWN_AUDIO.maxVolume - WINDBLOWN_AUDIO.minVolume) * strength : 0;
  }

  function windEntityDistance(entity) {
    if (entity === deps.player) return 0;
    const distancePx = window.AudioSystem?.acousticDistancePx?.(entity); // Same height-aware distance used by creature voices and combat.
    return Number.isFinite(distancePx) ? distancePx / deps.TILE
      : Math.hypot(entity.x - deps.player.x, entity.y - deps.player.y) / deps.TILE;
  }

  function syncWindblownSource(entity) {
    if (!deps?.player || quietLoading || window.HobunjiAudioMix?.isAreaLoading?.() || _windblownSources.has(entity)) return;
    const area = windListenerArea();
    if (!windActorEligible(entity, area)) return;
    const distance = windEntityDistance(entity); // Initial acquisition respects stacked floors as well as horizontal separation.
    if (!(distance < WINDBLOWN_AUDIO.range)) return;
    const cfg = window.AudioSystem?.gameAudioConfig?.();
    const strength = Math.min(1, Math.max(0, (window.ResourceSystem?.getAffliction?.(entity, 'windblownStamina') || 0) / 100));
    const url = cfg?.bgs?.windblownBody || 'assets/audio/sfx/bgs/sfx_windblown_body_bright.ogg'; // Seamless loop from wind1's high-pitched passage, rumble removed.
    if (!cfg || cfg.enabled === false || !strength) return;
    if (_windblownSources.size >= WINDBLOWN_AUDIO.maxSources) { // Bound media decoding and panner cost in crowds; nearest bodies win.
      let farthest = null;
      for (const other of _windblownSources.values()) if (!farthest || other.windDistance > farthest.windDistance) farthest = other;
      if (!(distance + WINDBLOWN_AUDIO.swapMarginTiles < farthest.windDistance)) return; // Margin stops two similar ranges trading places.
      unregisterFurnitureSfxSource(farthest);
    }
    const source = registerFurnitureSfxSource(area, entity.x / deps.TILE, entity.y / deps.TILE, {
      url, rangeTiles: WINDBLOWN_AUDIO.range, volume: windBodyVolume(strength), debugKey: 'windblown',
    }); // Reuse the area-scoped loop lifecycle; wind additionally gets a directional audio route.
    if (!source) return;
    source.windEntity = entity;
    source.windStrength = strength;
    source.windDistance = distance; // Reused by the mix pass and mobile diagnostics.
    source.windVolume = 0; // Actual logical gain, independent of the media element's volume when routed.
    source.windFade = { phase: 'in', at: performance.now(), from: 0 }; // First audible sample also eases in.
    _windblownSources.set(entity, source);
  }

  // The native loop remains the fallback until the shared, gesture-unlocked
  // audio context is running. Capture each media element at most once.
  function attachWindSpatialRoute(source) {
    if (source.windRoute || source.windRouteFailed) return;
    const system = window.AudioSystem;
    if (!system?.combatAudioSpatial || !system?.connectCombatSpatialDry) return;
    const ctx = getMusicAudioCtx();
    if (ctx?.state !== 'running' || !ctx.createMediaElementSource || !ctx.createGain) return;
    let input, gain, route;
    try {
      gain = ctx.createGain();
      gain.gain.value = source.windVolume;
      const local = source.windEntity === deps.player;
      if (local) gain.connect(ctx.destination); // Own-body wind is centered at the listener.
      else route = system.connectCombatSpatialDry(ctx, gain, system.combatAudioSpatial(source.windEntity, { earshotTiles: WINDBLOWN_AUDIO.range, power: 1 }), 'equalpower'); // Continuous loops skip HRTF: cheaper and uncoloured.
      input = ctx.createMediaElementSource(source.audio);
      input.connect(gain);
      source.windRoute = { input, gain, route, backend: local ? 'centered' : route?.backend || 'mono-fallback' };
      source.audio.volume = 1; // GainNode owns distance/fades; also works on devices that ignore HTML volume.
    } catch (error) {
      route?.dispose?.();
      try { gain?.disconnect(); } catch (_) {}
      if (input) {
        // A captured element cannot go back to native output; keep a direct connection.
        try { input.disconnect(); input.connect(ctx.destination); } catch (_) {}
        source.windRoute = { input, backend: 'direct-fallback' };
      }
      source.windRouteFailed = true;
      audioDebug('wind body spatial fallback: ' + (error?.message || error), 'wind-body-route', 5000);
    }
  }

  function setWindBodyVolume(source, volume) {
    source.windVolume = volume;
    if (source.windRoute?.gain) {
      if (source.windRoute.gain.gain.value !== volume) source.windRoute.gain.gain.value = volume;
    } else if (source.audio.volume !== volume) source.audio.volume = volume;
  }

  function clearWindblownSource(entity) {
    const source = _windblownSources.get(entity);
    if (source) unregisterFurnitureSfxSource(source);
  }

  function restartWindblownSource(entity) {
    const source = _windblownSources.get(entity);
    if (!source) return; // A distant/new actor starts at the beginning when its source becomes audible.
    if (source.windFade) return; // Coalesce hits throughout BOTH phases; a flurry must never restart an unfinished fade-in from silence.
    const now = performance.now();
    source.windFade = { phase: 'out', at: now, lastAt: now, elapsed: 0, from: source.windVolume };
  }

  function windRestartVolume(source, target, now) {
    const fade = source.windFade;
    if (!fade) return target;
    if (fade.phase === 'out') {
      fade.elapsed += Math.max(0, Math.min(33, now - fade.lastAt)); // At low FPS still sample intermediate gain before the silent seek, never a one-frame cut.
      fade.lastAt = now;
      const t = Math.min(1, fade.elapsed / WINDBLOWN_AUDIO.fadeOutMs);
      if (t < 1) return Math.min(target, fade.from * (1 - t));
      setWindBodyVolume(source, 0); // Silence before seeking, even if a long frame skipped part of the fade.
      try { source.audio.currentTime = 0; } catch (_) {} // Media not yet seekable will still start from zero.
      source.windFade = { phase: 'in', at: now, from: 0 };
      return 0;
    }
    const t = Math.max(0, Math.min(1, (now - fade.at) / WINDBLOWN_AUDIO.fadeInMs));
    if (t >= 1) source.windFade = null;
    return target * t;
  }

  function updateWindblownSources(area, enabled) {
    for (const [entity, source] of _windblownSources) {
      const strength = Math.min(1, Math.max(0, (window.ResourceSystem?.getAffliction?.(entity, 'windblownStamina') || 0) / 100));
      if (!enabled || !strength || source.area !== area || !windActorEligible(entity, area)) {
        unregisterFurnitureSfxSource(source);
        continue;
      }
      const distance = windEntityDistance(entity); // One shared distance calculation per live source, reused below.
      if (!(distance < WINDBLOWN_AUDIO.releaseRange)) {
        unregisterFurnitureSfxSource(source);
        continue;
      }
      source.windDistance = distance;
      source.x = entity.x / deps.TILE;
      source.z = entity.y / deps.TILE;
      source.windStrength = strength;
      source.maxVolume = windBodyVolume(strength);
    }
  }

  function updateFurnitureSfxSources() {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const currentArea = deps.getCurrentArea();
    const audioCfg = window.AudioSystem?.gameAudioConfig();
    const windNow = performance.now(); // One timestamp for discovery, moving sources and fade envelopes.
    const listenerArea = windListenerArea();
    if (_windblownSources.size) updateWindblownSources(listenerArea, audioCfg.enabled !== false);
    if (audioCfg.enabled !== false && windNow >= nextWindDiscoveryAt) {
      nextWindDiscoveryAt = windNow + 100;
      // Reacquire after a load, unmute, or moving into range even if an airborne
      // or scripted actor does not tick resources. Only traverse active wind entries.
      window.ResourceSystem?.forEachWindblownActor?.(syncWindblownSource);
    }
    if (audioCfg.enabled === false) {
      for (const src of _furnitureSfxSources) {
        src.audio.volume = 0;
        if (!src.audio.paused) src.audio.pause();
      }
      return;
    }
    for (const src of _furnitureSfxSources) {
      const active = src.area === (src.windEntity ? listenerArea : currentArea);
      const dx = deps.player.x / deps.TILE - src.x;
      const dz = deps.player.y / deps.TILE - src.z;
      const dist = src.windEntity ? src.windDistance : Math.hypot(dx, dz);
      const v = active ? src.maxVolume * (src.volumeAt ? Math.max(0, Math.min(1, Number(src.volumeAt(dist))||0)) : Math.max(0, 1 - dist / src.range)) : 0;
      let mixVolume = v;
      if (src.windEntity) {
        attachWindSpatialRoute(src);
        src.audio._musicTarget = v > .01 ? v : 0; // The existing trusted-gesture unlock checks this target; otherwise blocked moving loops could stay silent forever.
        mixVolume = windRestartVolume(src, v, windNow); // No Doppler: body wind keeps its authored pitch and avoids playbackRate churn.
      }
      const volume = Math.max(0, Math.min(1, mixVolume));
      if (src.windEntity) setWindBodyVolume(src, volume);
      else if (src.audio.volume !== volume) src.audio.volume = volume;
      if (v > 0.01 && src.audio.paused && !src.audio._gameAutoplayBlocked) {
        audioDebug('starting furniture sfx area=' + src.area + ' url=' + src.audio.src + ' volume=' + src.audio.volume.toFixed(2), 'furn-start-' + (src.debugKey || src.area + '-' + src.x + '-' + src.z), 3000);
        requestGameAudioPlay(src.audio).catch(err => audioDebug('furniture sfx play blocked/failed area=' + src.area + ': ' + (err?.name || err), 'furn-fail-' + (src.debugKey || src.area + '-' + src.x + '-' + src.z), 3000));
      }
      if (v <= 0.01 && !src.audio.paused) {
        audioDebug('stopping furniture sfx area=' + src.area + ' pos=' + src.x.toFixed(2) + ',' + src.z.toFixed(2), 'furn-stop-' + (src.debugKey || src.area + '-' + src.x + '-' + src.z), src.debugKey ? 3000 : 0);
        src.audio.pause();
      }
    }
  }

  // Diagnostic for "bgm/cue reports playing but is silent": the actual
  // audible level lives in the (currently disabled — see attachMusicGain)
  // GainNode graph, not on the <audio> element's own .volume, so a
  // healthy-looking playback state (no errors, paused=false) can still be
  // inaudible if the context is stuck suspended or the gain never reached
  // its ramped target. Called once per gameLoop tick from game.js.
  // Called every frame, but each of the three audioDebug() calls below only
  // actually logs once per 5000ms (see audioDebug's internal throttle) — the
  // rest of the time this function used to build all three message strings
  // (plus audioConditionWorld() and friends) purely to hand them to a call
  // that immediately discards them. Gate the whole body behind the same
  // window so that work only happens right before it's actually used.
  let _lastDiagTickRun = -Infinity;
  function logAudioTickDiagnostics() {
    if (quietLoading || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const now = performance.now();
    if (now - _lastDiagTickRun < 5000) return;
    _lastDiagTickRun = now;
    audioDebug('audio tick active area=' + deps.getCurrentArea() + ' paused=' + deps.getPaused() + ' gameStarted=' + deps.getGameStarted(), 'audio-tick-' + deps.getCurrentArea(), 5000);
    const ambientSnd = _ambientCueState.currentBgm || _ambientCueState.currentCue; // Mutually exclusive stages A and B never own two ambient music sources.
    const activeSnd = _ambientCueState.currentCombatBgm || ambientSnd; // Audible soundtrack owner takes precedence in the mobile-copyable diagnostics.
    const gainNode = activeSnd ? _musicGainNodes.get(activeSnd) : null;
    const activeKind = _ambientCueState.currentCombatBgm ? 'combat-bgm' : _ambientCueState.currentBgm ? 'bgm' : _ambientCueState.currentCue ? 'cue' : 'none'; // Labels the actual soundtrack owner in the mobile-copyable debug log.
    const world = audioConditionWorld(); // Captures the exact condition values used by live eligibility checks.
    const nightbugs = _loopingBgs.get('nightbugs'); // Reports the formerly inaudible layer's actual and requested mix levels.
    const weatherMix = getWeatherAudioDebugState(); // Exposes indoor attenuation and low-pass availability in the existing mobile-copyable audio log.
    audioDebug(
      'music scheduler mode=' + _ambientCueState.mode +
      ' owner=' + activeKind +
      ' url=' + (activeSnd?._trackUrl || 'none') +
      ' combatOverride=' + _ambientCueState.combatOverrideActive +
      ' ambientPaused=' + !!ambientSnd?.paused +
      ' schedulerRevision=cue-load-retry-2' + // Identifies this fix in mobile-copyable diagnostics, including cached-build reports.
      ' tutorialActive=' + !!window.CombatTutorial?.active?.() +
      ' blockForMs=' + Math.max(0, Math.round(_ambientCueState.blockUntil - performance.now())) +
      ' cueStageRemainingMs=' + (_ambientCueState.cuePhaseEndsAt ? Math.max(0, Math.round(_ambientCueState.cuePhaseEndsAt - performance.now())) : 'inactive') +
      ' cueIndex=' + (_ambientCueState.indexId || 'none') +
      ' cuePool=' + (_audioCueIndexes.get(_ambientCueState.indexId)?.ambient_cues?.length || 0) +
      ' manifestStatus=' + _cueIndexLoad.status +
      ' cueRequests=' + _cuePlaybackStats.requested + ' cueStarts=' + _cuePlaybackStats.started +
      ' lastCueError=' + (_cuePlaybackStats.lastError || 'none') +
      ' lastCuePhaseExit=' + (_cuePlaybackStats.lastPhaseExit || 'none') +
      ' conditions=' + [world.maps, world.weather, world.timesOfDay, world.seasons, world.weekdays].join('/') +
      ' rainActive=' + deps.calendar.isRaining +
      ' ctxState=' + (_musicAudioCtx?.state || 'none') +
      ' transport=' + (activeSnd?._gaplessLoopAudio ? (activeSnd._gaplessNativeFallback ? 'html-fallback' : 'buffer-loop') : 'html') +
      ' liveGain=' + (gainNode ? gainNode.gain.gain.value.toFixed(3) : 'n/a') +
      ' targetGain=' + (gainNode ? gainNode.target.toFixed(3) : 'n/a') +
      ' sndVolume=' + (activeSnd ? activeSnd.volume.toFixed(3) : 'n/a') +
      ' sndMuted=' + (activeSnd ? activeSnd.muted : 'n/a'),
      'music-gain-diag',
      5000,
      'bgm'
    );
    audioDebug(
      'weather mix area=' + weatherMix.area + ' indoors=' + weatherMix.indoors +
      ' indoorScale=' + weatherMix.volumeScale + ' cutoffHz=' + weatherMix.cutoffHz +
      ' ctx=' + weatherMix.contextState + ' loops=' + JSON.stringify(weatherMix.loops),
      'weather-audio-diag', 5000, 'bgs'
    );
    audioDebug(
      'nightbugs mix volume=' + (nightbugs ? nightbugs.volume.toFixed(3) : 'not-loaded') +
      ' target=' + (nightbugs ? Number(nightbugs._bgsTargetVolume || 0).toFixed(3) : 'n/a') +
      ' paused=' + (nightbugs ? nightbugs.paused : 'n/a') +
      ' eligible=' + (isNightTime() && !deps.calendar.isRaining && (deps.getCurrentArea() === 'farm' || deps.getCurrentArea() === 'town' || deps._isZoneArea(deps.getCurrentArea()))),
      'nightbugs-diag',
      5000,
      'bgs'
    );
  }

  function beginQuietLoading({ areaLoad = false } = {}) {
    quietLoading = true;
    if (areaLoad) nextWindDiscoveryAt = 0; // Reacquire the first uncovered destination frame.
    if (areaLoad) for (const source of _windblownSources.values()) unregisterFurnitureSfxSource(source); // Travel cancels old actor audio before collecting the resume snapshot.
    const playing = [..._gameAudioElements].filter(audio => !audio.paused); // Preserve only already-active transports.
    for (const audio of _gameAudioElements) audio.pause?.();
    const hadGameplayDuck = areaLoad && _gameplayCueDuckOwners.size > 0; // Restore soundtrack duck ownership after stale stings are discarded.
    if (areaLoad) for (const audio of [..._gameAudioElements]) {
      if (!audio._gameplayCueKey) continue;
      retireMusicTrack(audio);
      _gameplayCueDuckOwners.delete(audio);
    }
    return () => {
      quietLoading = false;
      if (hadGameplayDuck) setGameplayCueBackgroundDuck(false, 0);
      const area = deps?.getCurrentArea?.();
      for (const audio of playing) {
        if (audio._musicRetired || window.AudioSystem?.gameAudioConfig?.()?.enabled === false) continue;
        if (areaLoad && !(
          (audio === _ambientCueState.currentBgm && areaBgmIncludesTrack(area, audio)) ||
          (audio === _ambientCueState.currentCue && areaCueIncludesTrack(area, audio)) ||
          (audio === _ambientCueState.currentCombatBgm && isCombatMusicRequested()) ||
          (audio === _startupBgm && !window.__hobunjiGameStarted)
        )) continue; // Normal destination ticks restart weather/furniture only when appropriate.
        audio._refreshMusicTarget?.(0);
        requestGameAudioPlay(audio).catch(() => {});
      }
    };
  }

  function getMusicDebugState() {
    const area = deps?.getCurrentArea?.() || _ambientCueState.area; // Reports the actual map even if the scheduler has not ticked after travel.
    const indexId = deps ? resolveAreaAudioIndex(area) : _ambientCueState.indexId; // Uses the live area-to-library mapping.
    const index = _audioCueIndexes.get(indexId); // Distinguishes a loaded empty library from a failed manifest.
    const cues = index?.ambient_cues || []; // Supplies raw, eligible, and failed counts for the same regional pool.
    const sound = _ambientCueState.currentCombatBgm || _ambientCueState.currentBgm || _ambientCueState.currentCue; // Identifies the actual scheduler-owned transport.
    return {
      revision: 'cue-load-retry-2', area, stage: _ambientCueState.mode, cueIndex: indexId, audioContext: _musicAudioCtx?.state || 'none',
      windblownSources: [..._windblownSources.values()].map(src => ({ area: src.area, x: src.x, z: src.z, strength: src.windStrength, distanceTiles: src.windDistance, volume: src.windVolume, backend: src.windRoute?.backend || 'native-distance', url: src.audio.src, currentTime: src.audio.currentTime, targetVolume: src.audio._musicTarget || 0, localPlayer: src.windEntity === deps?.player, fade: src.windFade?.phase || null, paused: src.audio.paused, readyState: src.audio.readyState, autoplayBlocked: !!src.audio._gameAutoplayBlocked, mediaError: src.audio.error?.code || null })), // Mobile-copyable proximity audio diagnostics.
      lichFightMusic: lichFightMusicRequested(area), // Mobile audio diagnostics show the encounter override.
      ruinVaultSilenced: ruinVaultSilencesAmbient(area), // Great Door sound ownership remains separately inspectable.
      ruinShaftSilenced: ruinShaftSilencesAmbient(area), // Mobile audio report identifies the automatic-pillar music fade.
      cueStageRemainingSec: Math.max(0, Math.round((_ambientCueState.cuePhaseEndsAt - performance.now()) / 1000)),
      nextInSec: Math.max(0, Math.round((_ambientCueState.nextAt - performance.now()) / 1000)),
      manifest: { ..._cueIndexLoad, retryInSec: Math.max(0, Math.round((_cueIndexLoad.retryAt - performance.now()) / 1000)), loaded: [..._audioCueIndexes.keys()] },
      pool: { total: cues.length, eligible: cues.filter(cue => isAudioEntryEligible(cue, area)).length, failed: cues.filter(cue => audioUrlFailed((index?.__basePath || '') + cue.file)).length },
      cuePlayback: { ..._cuePlaybackStats },
      transport: sound ? { url: sound.src, time: sound.currentTime, duration: Number.isFinite(sound.duration) ? sound.duration : null, paused: sound.paused, ended: sound.ended, readyState: sound.readyState, volume: sound.volume, crossOrigin: sound.crossOrigin, autoplayBlocked: !!sound._gameAutoplayBlocked, mediaError: sound.error ? { code: sound.error.code, message: sound.error.message } : null } : null,
    };
  }

  document.getElementById?.('debugMusicStatusBtn')?.addEventListener('click', async () => {
    const report = 'Hobunji Hollow music status\n' + JSON.stringify(getMusicDebugState(), null, 2); // Remains visible/selectable if mobile clipboard access is denied.
    const output = document.getElementById('musicDiagnosticsStatus'); // Existing Debug pane contains the report beside its Audio filter.
    if (output) { output.textContent = report; output.hidden = false; }
    try { await navigator.clipboard.writeText(report); } catch (_) {} // Visible text is the fallback; no console/devtools access is required.
  });

  window.Music = {
    getMusicDebugState,
    beginQuietLoading,
    init,
    audioDebug,
    isNightTime,
    loadAudioCueIndexes,
    registerMapAudio,
    playGameplayCue,
    resetAmbientCueTimer,
    updateAmbientCues,
    ambientDiagnostics: () => ({ area: _ambientCueState.area, mode: _ambientCueState.mode, bgm: _ambientCueState.currentBgm?._trackUrl || null, cue: _ambientCueState.currentCue?._trackUrl || null, festivalSilenced: festivalSilencesAmbient(deps?.getCurrentArea?.()), ruinVaultSilenced: ruinVaultSilencesAmbient(deps?.getCurrentArea?.()), ruinShaftSilenced: ruinShaftSilencesAmbient(deps?.getCurrentArea?.()) }), // Read-only snapshot for headless/mobile audio checks.
    updateLyreDucking,
    updateExteriorBgs,
    updateRainAudio,
    weatherAcousticsForArea,
    weatherRegionForArea,
    getWeatherAudioDebugState,
    updateFurnitureSfxSources,
    resolveFurnitureSfx,
    registerFurnitureSfxSource,
    syncWindblownSource,
    restartWindblownSource,
    clearWindblownSource,
    unregisterFurnitureSfxSource,
    unregisterFurnitureSfxSourcesForArea,
    logAudioTickDiagnostics,
    isRealMediaError,
    markAudioUrlFailed,
    audioUrlFailed,
  };
})();
