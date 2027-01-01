(() => {
  'use strict';

  // Footstep / one-shot combat / object / creature sound effects — extracted
  // out of game.js following the same window.<Namespace> + init(deps)
  // pattern already used by js/combat/*.js and js/mount-system.js. Does NOT
  // include the background-music (bgm) system (playMusicTrack and friends),
  // which is a separate, larger subsystem left in game.js for a future pass
  // — the few bgm-side helpers this module needs (isRealMediaError,
  // markAudioUrlFailed, audioUrlFailed) are passed in via deps instead.
  let deps = null;
  const activeSfx = new Set(); // Intro audio cleanup stops one-shots and pooled voices already in flight.
  const activeSfxEndListeners = new WeakSet(); // Each pooled native audio element installs one reusable ended handler, not one per interrupted wingbeat.
  const areaAudioSleeping = () => window.HobunjiAudioMix?.isAreaLoading?.() === true; // Cheap playback/scheduler gate during covered arrivals.
  let introductionMix = null; // Single owner restores audio settings after success/cancellation.
  const objectSfxPreloads = new Map(); // Retains eagerly loaded tool cues for low-latency clones in playObjectSfx.
  let metronomeSfxVoice = null; // Native fallback owns one voice; decoded stonebeats use independent scheduled Web Audio sources.
  const STONEBEAT_LOOKAHEAD_MS = 90; // Matches performance mode's proven transport-audio ahead-of-time horizon.
  const stoneBeatDecoded = new Map(); // Four cached decoded recordings avoid per-beat HTML media startup/decode jitter.
  const stoneBeatDecoding = new Map(); // Deduplicates asynchronous audio preloads across init/reloads.
  const stoneBeatScheduled = new Set(); // Pending and sounding independent buffer sources support tail overlap and cancellation.
  const stoneBeatFallbackTimers = new Set(); // Future HTML fallbacks must be cancelled when the player leaves the pressure plate.
  let stoneBeatContext = null; // Shared footstep AudioContext drives all four clips with the audio hardware clock.
  let stoneBeatDecodeError = null; // Readable in Pixel Probe if mobile decode or network access fails.
  const combatSfxPreloads = new Map(); // URL -> bounded ready-element pool used so rapid combat cues cannot queue indefinitely.
  const animalVoicePreloads = new Map(); // Keeps species calls decoded/ready before a semantic vocal intent fires.
  const footstepAudioPools = new Map(); // URL -> reusable preloaded native-audio voices used by every recorded footstep.
  let footstepUnlockListenersInstalled = false; // Prevents duplicate touch/key priming listeners if AudioSystem.init is wrapped or repeated.
  // Non-player footstep voice budget. Every hostile/NPC footfall starts its own HRTF-positioned voice, so a 30-fighter
  // brawl started ~60 spatial voices a second (main-thread node setup plus heavy audio-thread HRTF on mobile) that blur
  // into one wash anyway. Steps within NEAR_FOOTSTEP_ALWAYS_TILES always play (they are positional gameplay cues);
  // farther ones share a small rolling budget of roughly one clip's audible length. The player's own steps are never limited.
  const NEAR_FOOTSTEP_ALWAYS_TILES = 3;
  const FAR_FOOTSTEP_VOICE_WINDOW_MS = 250;
  const FAR_FOOTSTEP_VOICE_CAP = 6;
  const farFootstepStarts = []; // One timestamp per requested audio layer inside the current window, oldest first.
  const FOOTSTEP_MIN_PLAY_VOLUME = 0.002; // Shared audibility threshold for playback and far-crowd voice reservation.
  let farFootstepsDropped = 0;
  function nonPlayerFootstepVoiceAvailable(source, voiceCount) {
    const player = deps?.player;
    const tile = deps?.TILE || 64;
    if (player && Number.isFinite(source?.x) && Number.isFinite(source?.y)
      && Math.hypot(source.x - player.x, source.y - player.y) <= NEAR_FOOTSTEP_ALWAYS_TILES * tile) return true;
    const now = performance.now();
    while (farFootstepStarts.length && now - farFootstepStarts[0] > FAR_FOOTSTEP_VOICE_WINDOW_MS) farFootstepStarts.shift();
    // Reserve the entire crossfade or drop the entire distant step; never distort its mix to fit one remaining slot.
    if (farFootstepStarts.length + voiceCount > FAR_FOOTSTEP_VOICE_CAP) { farFootstepsDropped++; return false; }
    for (let i = 0; i < voiceCount; i++) farFootstepStarts.push(now);
    return true;
  }
  let footstepPlayRequestCount = 0; // Shown in mobile diagnostics to prove cadence reached actual media playback.
  let footstepPlayStartedCount = 0; // Shown in mobile diagnostics to distinguish successful starts from requested footsteps.
  let footstepPlayFailureCount = 0; // Shown in mobile diagnostics when native media playback rejects or throws.
  let footstepPrimeFailureCount = 0; // Shown in mobile diagnostics when a gesture-time pooled voice prime fails.
  let lastFootstepPlayError = null; // Keeps the newest media failure copyable without requiring a browser console.
  let lastFootstepPlayErrorKey = null; // Suppresses repeated identical footstep failure lines in the in-game debug log.
  let lastObjectSfxKeyDebug = null; // Reported by Pixel Probe to diagnose cue lookup/preload timing on mobile.
  let lastWeaponImpactDebug = null; // Pixel Probe tracks rejected weapon impact requests separately from the most recent cue.
  let lastCombatSfxDebug = null; // Reported by Pixel Probe to verify swing index, damage type, and impact size on mobile.
  let lastCombatSpatialDebug = null; // Retains source distance/elevation/gain for the mobile-copyable combat audio report.
  const combatDecodedByUrl = new Map(); // Cache shares decoded one-shot weapons, impacts and blocks without allocating a new media source per hit.
  const reversedObjectBuffers = new Map(); // One decoded/reversed buffer per special object recording; Kanthic blasts reuse the combat HRTF context and ruin wet bus.
  const objectCrossfadeBuffers = new Map(); // One half-duration baked overlap per recording; continuous object sounds use ONE looping audio voice.
  const activeObjectCrossfadeLoops = new Set(); // Only currently playing or pending object loops; exposes voice count to mobile audio diagnostics.
  const combatDecodeQueue = []; // Bounded preloads prevent large simultaneous decode spikes during wilderness startup.
  const activePositionalCombat = new Set(); // Stops positional Web Audio sources when the introduction takes sole ownership of the soundscape.
  const activeDirectionalRoutes = new Set(); // Retains HRTF routes only for the duration of their active audio source.
  let lastDirectionalRouteUpdateMs = 0; // Limits updates for moving combatants and camera turns to around 12 Hz.
  let directionalRouteSchedulerInstalled = false; // Guards against installing more than one frame update.
  let combatDecodeInFlight = 0; // Limits startup decoding to two cues at once.
  let combatPositionalContext = null; // Dedicated one-shot context isolates camera-relative HRTF listener coordinates from music/weather graphs.
  let combatSpatialBackend = 'native-fallback'; // Exposed in mobile diagnostics to distinguish true HRTF from a degraded output path.
  let combatSpatialFallbacks = 0; // Counts unavoidable unpositioned plays before decode or on Web Audio-incompatible browsers.
  let combatSpatialStarts = 0; // Counts actual Web Audio directional weapon/impact playback.
  let combatSpatialLastError = null; // Readable decoder/graph failure without a console.
  let lastFootstepSfxDebug = null; // Exposed by footstepSfxDebugSnapshot and mirrored into the in-game debug log on surface changes.
  let lastFootstepDebugSurface = null; // Prevents the mobile-readable debug log from receiving one line for every individual footfall.
  function init(injectedDeps) {
    deps = injectedDeps;
    installCombatGestureUnlock(); // Warm audio unlock happens on a trusted gesture, before the next wilderness attack.
    installCombatDirectionalUpdates(); // Turn the camera mid-grunt without leaving an enemy pinned to an old ear.
    preloadConfiguredCombatSfx();
    preloadSpecialCombatSfx(); // Keep attack readiness ahead of the newly predecoded object SFX queue.
    preloadConfiguredObjectSfx();
    preloadStoneBeatBuffers(); // Decode all four real recordings before a player steps onto a timed melody plate.
    preloadAnimalVoices();
    preloadConfiguredFootstepSfx();
    // A short takeoff stroke can end before its first native media request starts; warm the three tiny positional clips ahead of flight.
    if (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function') {
      for (const url of WINGFLAP_URLS) prepareCombatPositionalClip(url);
    }
    installFootstepAudioUnlock();
    preloadHardFootstepNormalization();
  }

  function gameAudioConfig() {
    const direct = window.SCRATCHBONES_CONFIG?.game?.audio;
    if (direct && Object.keys(direct).length) return direct;
    return window.SCRATCHBONES_CONFIG?.game?.assets?.audio || {};
  }

  // ── Footstep SFX ──────────────────────────────────────────────────
  // Real recordings (docs/assets/audio/sfx/footsteps), keyed by a coarse
  // "surface" rather than raw TileType — several tile types share a
  // footstep (e.g. grass and weeds both sound like grass underfoot).
  // Roads plus every building/den/mine interior use the dedicated hard-step
  // recording pool; loose/exposed exterior ground keeps gravelstep.
  //
  // Recorded footsteps deliberately use reusable HTMLAudioElement voices,
  // not a freshly-created Audio(url) on every stride. The old disposable
  // path swallowed play() rejections and gave mobile autoplay policy no
  // persistent voice to prime/retry; it could therefore execute perfectly
  // while remaining completely silent. Reusing preloaded voices also removes
  // per-step fetch/decode startup from the movement frame.
  //
  // Each surface's clip list normally comes from config
  // (audio.footsteps.surfaces[key].urls, see scratchbones-config.js) —
  // FOOTSTEP_POST_FX also carries the dedicated hard-step, snow-step and slush-step URLs
  // so runtime-owned surface recordings work immediately without duplicating
  // them into the large audio config. The remaining fields are oscillator+
  // noise synth fallback tuning used when no urls are configured for a surface.
  const FOOTSTEP_BASE = Object.freeze({
    waveform: 'triangle', freq: 55, freqVarianceHz: 16, durationMs: 55, noiseMix: 0.82, volume: 0.6,
  });

  const HARD_FOOTSTEP_URLS = Object.freeze([
    'assets/audio/sfx/footsteps/hardstep_1.mp3',
    'assets/audio/sfx/footsteps/hardstep_2.mp3',
    'assets/audio/sfx/footsteps/hardstep_3.mp3',
  ]);
  const SNOW_FOOTSTEP_URLS = Object.freeze([ // Used by the Western Slope snow surface and startup footstep preloading below.
    'assets/audio/sfx/footsteps/sfx_snowstep_1.mp3',
    'assets/audio/sfx/footsteps/sfx_snowstep_2.mp3',
    'assets/audio/sfx/footsteps/sfx_snowstep_3.mp3',
    'assets/audio/sfx/footsteps/sfx_snowstep_4.mp3',
    'assets/audio/sfx/footsteps/sfx_snowstep_5.mp3',
    'assets/audio/sfx/footsteps/sfx_snowstep_6.mp3',
  ]);
  const SLUSH_FOOTSTEP_URLS = Object.freeze([ // Approved, pre-mixed single footfalls; reused by playback and startup preloading.
    'assets/audio/sfx/footsteps/sfx_slushstep_1.mp3',
    'assets/audio/sfx/footsteps/sfx_slushstep_2.mp3',
    'assets/audio/sfx/footsteps/sfx_slushstep_3.mp3',
    'assets/audio/sfx/footsteps/sfx_slushstep_4.mp3',
    'assets/audio/sfx/footsteps/sfx_slushstep_5.mp3',
    'assets/audio/sfx/footsteps/sfx_slushstep_6.mp3',
  ]);
  const WINGFLAP_URLS = Object.freeze([ // Shared flight-footstep recordings for all three native winged species.
    'assets/audio/sfx/footsteps/sfx_wingflap_1.mp3',
    'assets/audio/sfx/footsteps/sfx_wingflap_2.mp3',
    'assets/audio/sfx/footsteps/sfx_wingflap_3.mp3',
  ]);
  const WINGFLAP_PITCH_FROM_LARGE = Object.freeze({ large: 0, medium: 2.5, small: 5 }); // Voice fallback: 2.5-semitone size steps, with Large at original pitch.
  const WINGFLAP_EXTRA_WET = 0.026; // Match the animal utterance baseline in addition to map reverb and distance-dependent reflection.
  const WINGFLAP_EARSHOT_TILES = Object.freeze({ large: 40, medium: 15, small: 9 }); // Large fallback is the outdoor Tzatzul territory; medium and small retain their existing 3D ranges.
  const WINGFLAP_MAX_BURSTS = 6; // Three two-voice pools: prevent a synchronized flock from repeatedly stealing active clips.
  const WINGFLAP_BURST_WINDOW_MS = 85; // At most six wingbeats start during a shared stroke; the next cycle opens a new window.
  let wingflapWindowStartMs = -Infinity; // Last flock-level burst window; only checked on a requested wingbeat.
  let wingflapStartsInWindow = 0; // O(1) mobile-safe simultaneous-bird cap.
  let wingflapAttempts = 0; // Includes rejected stroke requests so the mobile probe distinguishes silence from an absent visual cue.
  let lastWingflapRejection = null; // Records the latest rejected stroke and its acoustic distance where available.
  let wingflapRequests = 0; // Copyable mobile diagnostics count audible-range wingbeats.
  let wingflapSuppressed = 0; // Copyable mobile diagnostics count flock polyphony limits.
  let lastWingflapSfxDebug = null; // Copyable mobile diagnostics show which bird, recording, pitch, and rate were requested.
  const activeWingflaps = new WeakMap(); // Per-creature handle lets a glide/perch stop only its own in-progress wing recording.
  const liveWingflapPlays = new Set(); // Strict six-playing-voice cap covers decoded HRTF sources as well as pooled native media.
  const HARD_FOOTSTEP_TARGET_DBFS = -6; // Used by the one-time decoder scan below to peak-normalize every hard-step recording consistently.
  const HARD_FOOTSTEP_TARGET_PEAK = Math.pow(10, HARD_FOOTSTEP_TARGET_DBFS / 20); // Converts the authored dBFS target to the linear amplitude used by Web Audio.
  const hardFootstepNormalizationGainByUrl = new Map(); // Used by hard-step playback to apply each clip's cached -6 dBFS peak-normalization multiplier.
  const hardFootstepNormalizationPromiseByUrl = new Map(); // Used to dedupe asynchronous fetch/decode scans when startup and first playback overlap.
  const FOOTSTEP_AUDIO_POOL_SIZE = 2; // Two persistent voices per recording allow nearby NPC/player steps to overlap without spawning disposable media elements.

  const FOOTSTEP_POST_FX = Object.freeze({
    grass:  {},
    gravel: { filterFreqMul: 4.6, filterQ: 2.4, durationMul: 0.6, pitchMul: 1.2, volumeMul: 0.9 },
    hard:   { urls: HARD_FOOTSTEP_URLS, volumeMul: 1.0 },
    snow:   { urls: SNOW_FOOTSTEP_URLS, volumeMul: 3.0 },
    slush:  { urls: SLUSH_FOOTSTEP_URLS, volumeMul: 0.5 }, // Lower the louder mixed recordings toward the snowstep listening level (-6 dB).
    water:  { filterFreqMul: 5.5, filterQ: 1.0, durationMul: 1.3, pitchMul: 1.7, volumeMul: 1.0, filterType: 'highpass' },
  });

  function configuredFootstepUrls() {
    const urls = new Set([...HARD_FOOTSTEP_URLS, ...SNOW_FOOTSTEP_URLS, ...SLUSH_FOOTSTEP_URLS, ...WINGFLAP_URLS]); // Preload runtime-owned recorded surfaces without duplicating their lists in config.
    const surfaces = gameAudioConfig().footsteps?.surfaces || {};
    for (const surface of Object.values(surfaces)) {
      if (surface?.url) urls.add(surface.url);
      for (const url of surface?.urls || []) if (url) urls.add(url);
    }
    return [...urls];
  }

  function createFootstepAudioVoice(url, poolIndex) {
    const snd = new Audio(url);
    snd.preload = 'auto';
    snd.dataset.footstepUrl = url;
    snd.dataset.footstepPoolIndex = String(poolIndex);
    if (WINGFLAP_URLS.includes(url)) snd.dataset.environmentalReverb = 'off'; // Wingbeats own their fallback wet send; the generic media wrapper must not duplicate it.
    snd.addEventListener?.('error', () => {
      const error = snd.error;
      recordFootstepPlayFailure(url, error || new Error('footstep media error'), 'media-error');
    });
    try { snd.load?.(); } catch (_) {}
    return snd;
  }

  function ensureFootstepAudioPool(url) {
    if (!url || typeof Audio !== 'function') return null;
    if (footstepAudioPools.has(url)) return footstepAudioPools.get(url);
    const pool = [];
    for (let i = 0; i < FOOTSTEP_AUDIO_POOL_SIZE; i++) pool.push(createFootstepAudioVoice(url, i));
    footstepAudioPools.set(url, pool);
    return pool;
  }

  function preloadConfiguredFootstepSfx() {
    if (typeof Audio !== 'function') return;
    for (const url of configuredFootstepUrls()) ensureFootstepAudioPool(url);
  }

  function acquireFootstepAudio(url, requireUnleased = false) {
    const pool = ensureFootstepAudioPool(url);
    if (!pool?.length) return null;
    const available = pool.find(snd => (snd.paused || snd.ended) && (!requireUnleased || (!snd._wingflapPlay && !snd._footstepPrimePending)));
    if (requireUnleased && !available) return null; // Pending native play() can still report paused: don't steal another bird's reserved voice.
    const snd = available || pool.reduce((oldest, candidate) =>
      (candidate._footstepRequestedAt || 0) < (oldest._footstepRequestedAt || 0) ? candidate : oldest);
    if (!snd.paused) snd.pause();
    try { snd.currentTime = 0; } catch (_) {}
    snd._footstepRequestedAt = performance.now();
    return snd;
  }

  function recordFootstepPlayFailure(url, error, phase = 'play') {
    footstepPlayFailureCount += phase === 'play' ? 1 : 0;
    footstepPrimeFailureCount += phase === 'prime' ? 1 : 0;
    const errorName = error?.name || error?.code || 'Error';
    const message = error?.message || String(error || 'unknown media failure');
    lastFootstepPlayError = { phase, url, errorName: String(errorName), message, atMs: Math.round(performance.now()) };
    if (lastFootstepSfxDebug) {
      lastFootstepSfxDebug.playState = 'failed';
      lastFootstepSfxDebug.playError = { phase, name: String(errorName), message };
    }
    const key = `${phase}|${url}|${errorName}|${message}`;
    if (key === lastFootstepPlayErrorKey) return;
    lastFootstepPlayErrorKey = key;
    window.__farmLog?.(`[footstep] ${phase.toUpperCase()} FAILED ${url?.split('/').pop() || url || '-'} ${String(errorName)}: ${message}`, 'audio');
  }

  function requestFootstepMediaPlay(snd, url, surfaceKey) {
    if (!snd) return false;
    footstepPlayRequestCount++;
    const requestId = (snd._footstepPlayRequestId || 0) + 1;
    snd._footstepPlayRequestId = requestId;
    if (lastFootstepSfxDebug?.surfaceKey === surfaceKey) {
      lastFootstepSfxDebug.playState = 'requested';
      lastFootstepSfxDebug.playError = null;
      lastFootstepSfxDebug.readyState = snd.readyState ?? null;
      lastFootstepSfxDebug.networkState = snd.networkState ?? null;
      lastFootstepSfxDebug.poolIndex = Number(snd.dataset?.footstepPoolIndex) || 0;
    }
    let started = false;
    const markStarted = () => {
      if (started || snd._footstepPlayRequestId !== requestId) return;
      started = true;
      if (snd._footstepMarkPlaying === markStarted) snd._footstepMarkPlaying = null; // One reusable native playing listener, including interrupted wingbeats.
      footstepPlayStartedCount++;
      if (surfaceKey === 'wingflap') Promise.resolve().then(() => {
        if (snd._footstepPlayRequestId === requestId) startNativeWingflapWet(snd); // Wait for actual native playback and for its owner lease to be installed.
      });
      if (lastFootstepSfxDebug?.surfaceKey === surfaceKey && lastFootstepSfxDebug?.url === url) {
        lastFootstepSfxDebug.playState = 'playing';
        lastFootstepSfxDebug.playError = null;
      }
    };
    snd._footstepMarkPlaying = markStarted; // Replaces an interrupted request instead of accumulating once-listeners.
    if (!snd._footstepPlayingListenerInstalled) {
      snd._footstepPlayingListenerInstalled = true;
      snd.addEventListener?.('playing', () => snd._footstepMarkPlaying?.());
    }
    try {
      const result = snd.play();
      if (result?.then) result.then(markStarted).catch(error => {
        if (snd._footstepPlayRequestId === requestId) {
          if (snd._footstepMarkPlaying === markStarted) snd._footstepMarkPlaying = null;
          recordFootstepPlayFailure(url, error, 'play');
          if (surfaceKey === 'wingflap' && snd._wingflapPlay) {
            rejectWingflap(snd._wingflapPlay.actor, 'native-play-rejected', snd._wingflapPlay.spatial);
            releaseWingflapPlay(snd._wingflapPlay, true); // Failed asynchronous media starts free their lease promptly.
          }
        }
      });
      else markStarted();
      return true;
    } catch (error) {
      if (snd._footstepMarkPlaying === markStarted) snd._footstepMarkPlaying = null;
      recordFootstepPlayFailure(url, error, 'play');
      return false;
    }
  }

  function primeFootstepVoice(snd, reason) {
    if (!snd || snd._footstepPrimed || snd._footstepPrimePending || snd._wingflapPlay) return; // A trusted gesture must not reset an in-flight or pending wingbeat.
    snd._footstepPrimePending = true;
    const previousVolume = Number.isFinite(Number(snd.volume)) ? snd.volume : 1;
    const previousRate = Number.isFinite(Number(snd.playbackRate)) ? snd.playbackRate : 1;
    // A tiny non-muted gain keeps this an ordinary media playback request
    // inside the actual user gesture while remaining effectively inaudible.
    snd.volume = 0.0001;
    snd.playbackRate = 1;
    try { snd.currentTime = 0; } catch (_) {}
    const restore = () => {
      snd.pause?.();
      try { snd.currentTime = 0; } catch (_) {}
      snd.volume = previousVolume;
      snd.playbackRate = previousRate;
      snd._footstepPrimePending = false;
    };
    try {
      const result = snd.play();
      Promise.resolve(result).then(() => {
        snd._footstepPrimed = true;
        restore();
      }).catch(error => {
        restore();
        recordFootstepPlayFailure(snd.dataset?.footstepUrl || snd.src, error, 'prime');
      });
    } catch (error) {
      restore();
      recordFootstepPlayFailure(snd.dataset?.footstepUrl || snd.src, error, 'prime');
    }
  }

  function unlockFootstepAudio(reason = 'user gesture') {
    if (areaAudioSleeping()) return;
    const ctx = window._footstepAudioCtx;
    if (ctx?.state === 'suspended') ctx.resume?.().catch(error => recordFootstepPlayFailure('(AudioContext)', error, 'prime'));
    let primed = 0;
    for (const pool of footstepAudioPools.values()) for (const snd of pool) {
      if (!snd._footstepPrimed) { primeFootstepVoice(snd, reason); primed++; }
    }
    if (primed) window.__farmLog?.(`[footstep] gesture unlock ${reason}: priming ${primed} pooled voices`, 'audio');
  }

  function installFootstepAudioUnlock() {
    if (footstepUnlockListenersInstalled || typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
    footstepUnlockListenersInstalled = true;
    document.addEventListener('pointerdown', () => unlockFootstepAudio('pointerdown'), { capture: true, passive: true });
    document.addEventListener('touchstart', () => unlockFootstepAudio('touchstart'), { capture: true, passive: true });
    document.addEventListener('keydown', () => unlockFootstepAudio('keydown'), { capture: true });
  }

  function decodeFootstepAudioData(context, arrayBuffer) {
    return new Promise((resolve, reject) => {
      let settled = false; // Used to support both callback-style and Promise-style decodeAudioData without resolving twice.
      const succeed = value => { if (!settled) { settled = true; resolve(value); } };
      const fail = error => { if (!settled) { settled = true; reject(error); } };
      try {
        const result = context.decodeAudioData(arrayBuffer.slice(0), succeed, fail);
        if (result?.then) result.then(succeed, fail);
      } catch (error) { fail(error); }
    });
  }

  async function measureHardFootstepNormalization(url) {
    if (hardFootstepNormalizationGainByUrl.has(url)) return hardFootstepNormalizationGainByUrl.get(url);
    if (hardFootstepNormalizationPromiseByUrl.has(url)) return hardFootstepNormalizationPromiseByUrl.get(url);
    const promise = (async () => {
      try {
        const fetchFn = window.fetch || (typeof fetch === 'function' ? fetch : null); // Uses same-origin browser fetch; absent in headless regression tests.
        const DecodeContext = window.OfflineAudioContext || window.webkitOfflineAudioContext || window.AudioContext || window.webkitAudioContext; // OfflineAudioContext avoids autoplay restrictions where available.
        if (!fetchFn || !DecodeContext) return null;
        const response = await fetchFn(url);
        if (!response?.ok) throw new Error(`HTTP ${response?.status ?? 'error'}`);
        const arrayBuffer = await response.arrayBuffer();
        const decodeContext = (window.OfflineAudioContext || window.webkitOfflineAudioContext)
          ? new DecodeContext(1, 1, 44100)
          : new DecodeContext();
        const buffer = await decodeFootstepAudioData(decodeContext, arrayBuffer);
        let sourcePeak = 0; // Used below to derive the exact per-file gain required to put its loudest sample at -6 dBFS.
        for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
          const data = buffer.getChannelData(channel);
          for (let i = 0; i < data.length; i++) sourcePeak = Math.max(sourcePeak, Math.abs(data[i]));
        }
        if (!(sourcePeak > 0)) throw new Error('decoded clip has no nonzero samples');
        const normalizationGain = HARD_FOOTSTEP_TARGET_PEAK / sourcePeak; // Applied before the ordinary footstep/master attenuation so mixer settings still behave normally.
        const sourcePeakDbfs = 20 * Math.log10(sourcePeak);
        const result = { gain: normalizationGain, sourcePeak, sourcePeakDbfs, targetDbfs: HARD_FOOTSTEP_TARGET_DBFS };
        hardFootstepNormalizationGainByUrl.set(url, result);
        window.__farmLog?.(`[footstep] normalized ${url.split('/').pop()} peak=${sourcePeakDbfs.toFixed(2)}dBFS gain=${normalizationGain.toFixed(3)} target=${HARD_FOOTSTEP_TARGET_DBFS}dBFS`, 'audio');
        return result;
      } catch (error) {
        window.__farmLog?.(`[footstep] hardstep normalization unavailable for ${url.split('/').pop()}: ${error?.message || error}`, 'audio');
        return null;
      } finally {
        hardFootstepNormalizationPromiseByUrl.delete(url);
      }
    })();
    hardFootstepNormalizationPromiseByUrl.set(url, promise);
    return promise;
  }

  function preloadHardFootstepNormalization() {
    for (const url of HARD_FOOTSTEP_URLS) measureHardFootstepNormalization(url);
  }

  function hardFootstepNormalizationFor(url) {
    const cached = hardFootstepNormalizationGainByUrl.get(url);
    if (!cached) measureHardFootstepNormalization(url); // A startup decode may still be pending; first use also retries if startup could not measure it.
    return cached || null;
  }

  // Preserve the authored rainwater loudness ceiling independently of the crossfade weight.
  const FOOTSTEP_WATER_BLEND_MAX = 0.8;

  // Distance an entity must travel between alternating footfalls, in world px
  // (TILE-scaled so the same constant works for player/creature px coords
  // and NPC tile-unit coords once converted to px) — resolved once
  // init() has deps.TILE, see initDerivedConstants below.
  let FOOTSTEP_STRIDE_PX = 0;

  // The player and whistled companion animals tread a bit more quietly
  // than NPCs/hostiles, and aren't panned (the player is the listener;
  // a companion is always close at hand). Raised from its original 0.35
  // — that plus distance falloff made a companion's own footsteps nearly
  // silent even standing right next to the player.
  const FOOTSTEP_QUIET_SCALE = 0.7;
  const WESTERN_SLOPE_ID = 'map_western_slope'; // Used by snow footstep routing to scope the permanent snow cap to the exterior zone only.
  const WESTERN_SLOPE_SNOW_TILE_TYPES = new Set([ // Mirrors EnvironmentSurfaceMicroPlateau LAND_TYPES and is consulted only when a footfall is emitted.
    'grass', 'path', 'tilled', 'trench', 'raised', 'paddy', 'rock', 'shrub', 'cliff', 'ramp', 'weeds',
  ]);

  function isHardFootstepArea(area) {
    const areaId = String(area || '');
    return areaId === 'map_i_town_mine_safe'
      || areaId.startsWith('map_i_town_mine_f_')
      || areaId.startsWith('map_i_den_');
  }

  function isWesternSlopeSnowFootstepTile(area, type) {
    return String(area || '') === WESTERN_SLOPE_ID
      && type != null
      && WESTERN_SLOPE_SNOW_TILE_TYPES.has(String(type).toLowerCase());
  }

  // Grass = grassstep. Roads (TileType.PATH), natural dens, all mine areas,
  // and every building interior = hardstep. Western Slope's permanent snow
  // cap overrides the ordinary material for exactly the land tile types the
  // renderer covers (including paddy); river/stream/waterfall stay water.
  // Other hard-packed/exposed ground — tilled or raised soil, dug trenches,
  // rock, shrub, ramps — remains gravelstep. Outside Western Slope, anything
  // that actually holds standing water (river/stream/waterfall/paddy) =
  // waterstep unless an actual Coldmuck cap covers it. Slush blends with
  // the same ordinary substrate mapping, without adding a third splash.
  function footstepSurfaceKey(area, type, tile = null) {
    if (Object.hasOwn(FOOTSTEP_POST_FX, tile?.footstepSurfaceOverride)) return tile.footstepSurfaceOverride; // Authored walking material overrides the underlying terrain.
    if (isHardFootstepArea(area)) return 'hard';
    if (area === 'interior' || deps._isBuildingArea(area)) return 'hard';
    if (isWesternSlopeSnowFootstepTile(area, type)) return 'snow';
    // Check the weather owner's actual covered tile, not merely the calendar month.
    // Only runs on contact, and respects dug trenches, uncovered water and excluded locales.
    if (window.EnvironmentSurfaceMicroPlateau?.surfaceModeForTile?.(area, tile || (type == null ? null : { type })) === 'slush') return 'slush';
    return substrateFootstepSurfaceKey(type);
  }

  function substrateFootstepSurfaceKey(type) {
    const TileType = deps.TileType;
    switch (type) {
      case TileType.PADDY:
      case TileType.RIVER:
      case TileType.STREAM:
      case TileType.WATERFALL: return 'water';
      case TileType.PATH:      return 'hard';
      case TileType.RAMP:
      case TileType.TILLED:
      case TileType.RAISED:
      case TileType.TRENCH:
      case TileType.ROCK:
      case TileType.SHRUB:     return 'gravel';
      default:                 return 'grass'; // GRASS, WEEDS
    }
  }

  // Returns the tile object at a world-px coordinate within `area`'s own
  // grid (not necessarily the player's currentArea — used for NPCs/
  // creatures walking around in areas the player isn't currently
  // viewing). Callers read both .type (surface) and .water (moisture
  // blend) off the result.
  function footstepTileAt(area, wx, wy, grid, feetY) {
    const g = grid || deps.npcGridForArea(area);
    if (!g) return null;
    const col = Math.floor(wx / deps.TILE), row = Math.floor(wy / deps.TILE);
    const tile = g[row]?.[col] ?? null; // Preserve terrain identity for non-audio callers.
    // Player callers share the live ground-relative body height; NPCs can supply their own root height.
    if (!Number.isFinite(feetY) && area === deps.getCurrentArea?.() && wx === deps.player?.x && wy === deps.player?.y)
      feetY = deps.player.physicalFeetY ?? audioActorWorldY(deps.player);
    const surface = window.FurnitureTableSystem?.footstepSurfaceAt?.(area, wx / deps.TILE, wy / deps.TILE, feetY);
    if (tile && surface) return { ...tile, footstepSurfaceOverride: surface }; // Preserve the actual grid and moisture.
    return tile;
  }

  // Advances a per-entity footstep stride accumulator; returns true (and
  // resets the remainder) exactly when a footfall should sound, so cadence
  // naturally scales with how fast the entity is actually moving. Also
  // reused by game.js for the (non-audio) lunge-trail stamp spacing, since
  // it's a generic "distance accumulator" helper that happens to live here
  // alongside its main footstep-cadence use.
  function footstepAdvance(state, distPx, stridePx) {
    if (stridePx == null) stridePx = FOOTSTEP_STRIDE_PX;
    if (!(distPx > 0)) return false;
    state.footstepAccum = (state.footstepAccum || 0) + distPx;
    if (state.footstepAccum < stridePx) return false;
    state.footstepAccum -= stridePx;
    state.footstepFoot = !state.footstepFoot;
    return true;
  }

  // Recorded footsteps stay on native media output rather than being moved
  // into a MediaElementSource GainNode graph. This repo's music subsystem has
  // a documented device where that graph reported running but produced no
  // audible destination output; a footstep repair should not depend on the
  // same failure-prone route. Hard-step -6 dBFS correction is therefore
  // applied as a native volume multiplier after measurement. The native
  // volume ceiling is exposed in diagnostics if an unusually quiet source
  // would require >1.0 after the normal footstep/master attenuation.
  function playRecordedFootstepClip(snd, url, surfaceKey, volume, gainMul = 1, heavy = false, spatial = null) {
    const adjustedVolume = Math.max(0, volume * Math.max(0, Number(gainMul) || 0) * (heavy ? 1.15 : 1));
    const nativeVolume = Math.min(1, adjustedVolume);
    if (spatial?.position3d) {
      prepareCombatPositionalClip(url, true); // Urgent hostile footsteps take decode priority over background preloads.
      resumeCombatPositionalContext();
      const rendered = playDecodedCombatSfx({ url, gainBoost: 1 }, nativeVolume, snd.playbackRate, spatial);
      if (rendered) {
        footstepPlayRequestCount++; footstepPlayStartedCount++; // Maintain the existing mobile cadence diagnostics.
        if (lastFootstepSfxDebug?.surfaceKey === surfaceKey) {
          lastFootstepSfxDebug.playState = 'spatial-hrtf';
          lastFootstepSfxDebug.requestedLinearVolume = adjustedVolume;
          lastFootstepSfxDebug.nativeVolume = 0; // This cue rendered via a buffer, not its reserved native pool voice.
        }
        return rendered; // Caller may stop a live wingbeat immediately on a glide without affecting other actors.
      }
      combatSpatialFallbacks++; // Native recorded footstep until the decoded HRTF clip becomes available.
    }
    trackActiveSfx(snd);
    snd.volume = nativeVolume;
    if (lastFootstepSfxDebug?.surfaceKey === surfaceKey) {
      lastFootstepSfxDebug.nativeVolume = nativeVolume;
      lastFootstepSfxDebug.requestedLinearVolume = adjustedVolume;
      lastFootstepSfxDebug.normalizationClampedByNativeVolume = adjustedVolume > 1;
    }
    if (!requestFootstepMediaPlay(snd, url, surfaceKey)) {
      activeSfx.delete(snd); // A synchronous browser play rejection never creates a live wingbeat lease.
      return null;
    }
    return snd; // Native pooled wingflaps also need an actor-owned stop handle.
  }

  // Plays one surface's footfall at `volume` — a random pick from that
  // surface's configured clip list (audio.footsteps.surfaces[key].urls)
  // when one exists, else the oscillator+noise synth fallback tuned by
  // FOOTSTEP_POST_FX. `pan` only affects the synth fallback (recorded clips
  // use the native media path for maximum mobile compatibility).
  //
  // `heavy` is for a dodge/attack-lunge landing thud. Recorded clips use
  // their lower playback rate plus a small gain bump; the previous WebAudio
  // lowpass was intentionally dropped from this path because reliable dry
  // playback matters more than an optional filter on devices where the
  // MediaElementSource destination has already proven unreliable.
  function footstepSampleUrls(area, tile) {
    const key = footstepSurfaceKey(area, tile?.type ?? null, tile); // Same surface and runtime fallback used by ordinary steps.
    const cfg = { ...FOOTSTEP_POST_FX[key], ...(gameAudioConfig().footsteps?.surfaces?.[key] || {}) };
    return cfg.urls || (cfg.url ? [cfg.url] : []);
  }

  function playFootstepSurface(surfaceKey, footstepCfg, volume, pan, heavy = false, spatial = null) {
    // A non-finite volume (NaN/Infinity — e.g. from a caller's distance
    // falloff math going through a NaN position) throws a hard
    // Uncaught TypeError the instant it's assigned to <audio>.volume,
    // instead of just silently muting like an out-of-range number would.
    if (!Number.isFinite(volume) || volume <= FOOTSTEP_MIN_PLAY_VOLUME) return;
    const postFx = { ...FOOTSTEP_POST_FX[surfaceKey], ...(footstepCfg.surfaces?.[surfaceKey] || {}) };
    const urls = postFx.urls || (postFx.url ? [postFx.url] : null);
    const finalVolume = Math.min(1, volume * Math.max(0, Number(postFx.volumeMul) || 1));

    if (urls && urls.length) {
      const pickIndex = Math.floor(Math.random() * urls.length); // Random starting recording, also used to search free slush voices.
      let url = urls[pickIndex]; // Selected recording for playback and diagnostics.
      let snd = null; // Reuse an idle native voice before interrupting a slush decay.
      if (surfaceKey === 'slush') {
        for (let offset = 0; offset < urls.length; offset++) {
          const candidateUrl = urls[(pickIndex + offset) % urls.length]; // Try the other recordings only when the random pick is busy.
          snd = acquireFootstepAudio(candidateUrl, true);
          if (snd) { url = candidateUrl; break; }
        }
      }
      snd = snd || acquireFootstepAudio(url) || new Audio(url); // Preserve the bounded-pool fallback when every voice is occupied.
      snd.playbackRate = heavy ? (0.6 + Math.random() * 0.1) : (0.92 + Math.random() * 0.16);
      const normalization = surfaceKey === 'hard' ? hardFootstepNormalizationFor(url) : null; // Cached per-file source peak correction; null until the tiny startup decode completes.
      const normalizationGain = normalization?.gain ?? 1;
      if (lastFootstepSfxDebug?.surfaceKey === surfaceKey) {
        lastFootstepSfxDebug.url = url;
        lastFootstepSfxDebug.normalizationReady = !!normalization;
        lastFootstepSfxDebug.normalizationGain = normalizationGain;
        lastFootstepSfxDebug.normalizationTargetDbfs = surfaceKey === 'hard' ? HARD_FOOTSTEP_TARGET_DBFS : null;
        lastFootstepSfxDebug.sourcePeakDbfs = normalization?.sourcePeakDbfs ?? null;
      }
      playRecordedFootstepClip(snd, url, surfaceKey, finalVolume, normalizationGain, heavy, spatial);
      return;
    }

    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = window._footstepAudioCtx || (window._footstepAudioCtx = new AudioCtx());
    if (ctx.state === 'suspended') ctx.resume().catch(error => recordFootstepPlayFailure('(synth AudioContext)', error, 'prime'));
    const now = ctx.currentTime;
    const base = FOOTSTEP_BASE;
    const pitchMul = (Number(postFx.pitchMul) || 1) * (heavy ? 0.55 : 1);
    const durationS = Math.max(0.02, (Number(base.durationMs) || 55) / 1000 * (Number(postFx.durationMul) || 1) * (heavy ? 2.2 : 1));
    const noiseMix = Math.max(0, Math.min(1, Number(base.noiseMix ?? 0.82)));
    const baseFreq = Math.max(20, Number(base.freq) * pitchMul);
    const variance = Math.max(0, Number(base.freqVarianceHz) || 15);

    const panNode = !spatial && typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    const spatialInput = spatial?.position3d ? ctx.createGain() : null; // Both synthesized noise and oscillator steps share one listener-relative HRTF route.
    const spatialRoute = spatialInput ? connectCombatSpatialDry(ctx, spatialInput, spatial) : null;
    if (panNode) {
      panNode.pan.value = Math.max(-1, Math.min(1, pan));
      panNode.connect(ctx.destination);
    }
    const outNode = spatialInput || panNode || ctx.destination;
    if (spatialInput) setTimeout(() => {
      try { spatialInput.disconnect(); spatialRoute?.dispose?.(); } catch (_) {}
    }, Math.ceil(durationS * 1000) + 40); // Detached when the short procedural footfall is complete.

    if (noiseMix < 1) {
      const osc = ctx.createOscillator();
      const oscGain = ctx.createGain();
      osc.type = base.waveform || 'triangle';
      osc.frequency.value = baseFreq + (Math.random() * 2 - 1) * variance;
      oscGain.gain.setValueAtTime(finalVolume * (1 - noiseMix), now);
      oscGain.gain.exponentialRampToValueAtTime(0.0008, now + durationS);
      osc.connect(oscGain).connect(outNode);
      osc.start(now);
      osc.stop(now + durationS);
    }

    if (noiseMix > 0) {
      const bufferSize = Math.max(1, Math.floor(ctx.sampleRate * durationS));
      const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < bufferSize; i++) data[i] = Math.random() * 2 - 1;
      const noise = ctx.createBufferSource();
      noise.buffer = buffer;
      const filter = ctx.createBiquadFilter();
      filter.type = postFx.filterType || 'bandpass';
      filter.frequency.value = baseFreq * (Number(postFx.filterFreqMul) || 3.2) * (heavy ? 0.45 : 1);
      filter.Q.value = Number(postFx.filterQ) || 1.6;
      const noiseGain = ctx.createGain();
      noiseGain.gain.setValueAtTime(finalVolume * noiseMix, now);
      noiseGain.gain.exponentialRampToValueAtTime(0.0008, now + durationS);
      noise.connect(filter).connect(noiseGain).connect(outNode);
      noise.start(now);
      noise.stop(now + durationS);
    }
  }

  // `tile` is the grid tile the footstep lands on (see footstepTileAt) —
  // null for NPCs/creatures whose area has no grid (shouldn't normally
  // happen, just defends against it). `pan` is -1 (full left) .. 1 (full
  // right); leave at 0 for the player (the listener) and companions
  // (always close, not worth panning). `opts.heavy` — see
  // playHeavyLandingSfx — plays both layers through playFootstepSurface's
  // heavy (louder, pitched-down) mode instead of a plain stride.
  //
  // Ground and its wet covering crossfade in linear gain on each contact.
  // Rain uses tile.water/MAX_WATER; slush uses the renderer's normalized cap
  // depth (half at the seasonal baseline, full at peak sleet accumulation).
  // Snow, open water, and authored furniture contacts retain their own sound.
  // A slush recording already includes splash, so rain never adds a third voice.
  function playFootstepSfx(area, tile, volumeScale = 1, pan = 0, opts = {}) {
    if (areaAudioSleeping()) return;
    const audioCfg = gameAudioConfig();
    if (audioCfg.enabled === false) return;
    const footstepCfg = audioCfg.footsteps || {};
    if (footstepCfg.enabled === false) return;
    const heavy = !!opts.heavy;
    const baseVolume = Math.max(0, Math.min(1, Number(footstepCfg.volume ?? 0.65))); // A zero mixer setting must remain silent.
    const volume = baseVolume * Math.max(0, Number(audioCfg.sfxVolume ?? 1))
      * Math.max(0, volumeScale) * Math.max(0, Number(FOOTSTEP_BASE.volume) || 0.26); // Shared base gain before applying either layer.
    if (!Number.isFinite(volume) || volume <= FOOTSTEP_MIN_PLAY_VOLUME) return;
    const contactKey = footstepSurfaceKey(area, tile?.type ?? null, tile); // Resolved contact, including weather and authored floors.
    const authored = Object.hasOwn(FOOTSTEP_POST_FX, tile?.footstepSurfaceOverride); // Furniture sounds ignore the terrain below them.
    const wetFraction = authored ? 0 : deps.clamp((Number(tile?.water) || 0) / deps.MAX_WATER, 0, 1);
    const slush = !authored && contactKey === 'slush'; // Slush takes precedence over tile rainwater.
    const rain = !authored && !slush && contactKey !== 'water' && contactKey !== 'snow' && wetFraction > 0;
    const substrateKey = slush ? substrateFootstepSurfaceKey(tile?.type ?? null) : contactKey; // Underlying ordinary contact for the dry layer.
    const overlayKey = slush ? 'slush' : rain ? 'water' : null; // At most one wet covering.
    const blend = slush ? deps.clamp(window.EnvironmentSurfaceMicroPlateau?.slushDepthFraction?.() ?? 0.5, 0, 1) : rain ? wetFraction : 0; // Fall back to the seasonal baseline if an older weather script is cached.
    const substrateWeight = 1 - blend; // Fade the substrate out as the covering deepens.
    const overlayWeight = blend * (rain ? FOOTSTEP_WATER_BLEND_MAX : 1); // Retain the established rainwater gain ceiling.
    const substrateVolume = volume * substrateWeight; // Requested gain before the substrate recording's own calibration.
    const overlayVolume = volume * overlayWeight; // Requested gain before the wet recording's own calibration.
    const playSubstrate = substrateVolume > FOOTSTEP_MIN_PLAY_VOLUME; // Match the playback helper's cutoff.
    const playOverlay = !!overlayKey && overlayVolume > FOOTSTEP_MIN_PLAY_VOLUME;
    const voiceCount = Number(playSubstrate) + Number(playOverlay); // Reserve actual requested layers, not just footfall events.
    if (!voiceCount) return;
    if (opts.source && opts.source !== deps.player && !heavy && !nonPlayerFootstepVoiceAvailable(opts.source, voiceCount)) return;
    const surfaceKey = playOverlay && (!playSubstrate || slush || overlayWeight >= substrateWeight) ? overlayKey : substrateKey; // Diagnostics follow a layer that actually plays.
    lastFootstepSfxDebug = {
      area: String(area || ''),
      tileType: tile?.type ?? null,
      surfaceKey,
      contactKey,
      wetFraction,
      substrateKey,
      substrateWeight,
      overlayKey,
      overlayWeight,
      blend,
      voiceCount,
      heavy,
      url: null,
      normalizationReady: false,
      normalizationGain: 1,
      normalizationTargetDbfs: surfaceKey === 'hard' ? HARD_FOOTSTEP_TARGET_DBFS : null,
      sourcePeakDbfs: null,
      nativeVolume: null,
      requestedLinearVolume: null,
      normalizationClampedByNativeVolume: false,
      playState: 'routing',
      playError: null,
      readyState: null,
      networkState: null,
      poolIndex: null,
      atMs: Math.round(performance.now()),
    };
    if (surfaceKey !== lastFootstepDebugSurface) {
      lastFootstepDebugSurface = surfaceKey;
      window.__farmLog?.(`[footstep] area=${String(area || '-')} surface=${surfaceKey} tile=${String(tile?.type ?? '-')} wet=${wetFraction.toFixed(2)} substrate=${substrateKey}:${substrateWeight.toFixed(2)} overlay=${overlayKey || '-'}:${overlayWeight.toFixed(2)}`, 'audio');
    }
    const spatial = opts.source && opts.source !== deps.player ? combatAudioSpatial(opts.source, { earshotTiles: 9 }) : null; // NPC/hostile footfalls come from their real location.
    // Both layers use the same spatial route, heavy-landing behavior and existing pools.
    // The playback helper skips inaudible/zero gains before selecting a recording.
    if (playSubstrate) playFootstepSurface(substrateKey, footstepCfg, substrateVolume, spatial?.panX ?? pan, heavy, spatial);
    if (playOverlay) playFootstepSurface(overlayKey, footstepCfg, overlayVolume, spatial?.panX ?? pan, heavy, spatial);
  }

  // A flying wingbeat replaces a ground step: never add surface/moisture layers.
  // The visual owner triggers this only when a wing actually flaps; all three
  // authored recordings reuse the existing preloaded, gesture-unlocked pool.
  function startNativeWingflapWet(voice) {
    const playing = voice._wingflapPlay; // This exact native request owns its parallel wet-only source.
    if (!playing || playing.wetRequested) return;
    const isCurrent = () => voice._wingflapPlay === playing && !voice.paused && !voice.ended
      && playing.actor.health > 0 && playing.spatial.areaId === deps?.getCurrentArea?.()
      && gameAudioConfig().enabled !== false && gameAudioConfig().footsteps?.enabled !== false
      && Number(gameAudioConfig().footsteps?.volume ?? 0.65) > 0 && Number(gameAudioConfig().sfxVolume ?? 1) > 0;
    if (!isCurrent()) return;
    playing.wetRequested = true;
    try {
      playing.nativeWet = window.EnvironmentalReverb?.playWetUrl?.(playing.url, {
        context: combatPositionalContext?.state === 'running' ? combatPositionalContext : null,
        volume: playing.initialVolume, playbackRate: playing.rate, area: playing.spatial.areaId,
        extraWet: playing.spatial.extraWetBoost,
        // Recheck ownership after asynchronous decoding and synchronize with the actual native playback position.
        getOffsetS: () => isCurrent() ? Number(voice.currentTime) || 0 : null,
        onStarted: ({ wet, profile }) => {
          if (playing.debug) {
            playing.debug.wetRoute = 'native-wet';
            playing.debug.wetGain = +wet.toFixed(3);
            playing.debug.wetPreset = profile.preset;
          }
        },
      }) || null;
      if (playing.volume !== playing.initialVolume) playing.nativeWet?.setVolume?.(playing.volume); // A delayed native start uses the latest attenuation, not the originally requested gain.
      if (playing.debug && playing.nativeWet && playing.debug.wetRoute !== 'native-wet') playing.debug.wetRoute = 'pending';
    } catch (_) { /* Preserve native dry playback if the optional wet-only renderer fails. */ }
  }

  function releaseWingflapPlay(playing, stop = false) {
    if (!playing) return false;
    if (activeWingflaps.get(playing.actor) === playing) activeWingflaps.delete(playing.actor);
    liveWingflapPlays.delete(playing); // No strong actor references survive a stopped or naturally completed cue.
    if (playing.handle === playing.nativeVoice) {
      const voice = playing.nativeVoice;
      if (voice._wingflapPlay === playing) {
        playing.nativeWet?.stop?.(); // Stop fresh reflected input; the shared convolver retains its already-generated tail.
        voice._footstepPlayRequestId = (voice._footstepPlayRequestId || 0) + 1;
        voice._footstepMarkPlaying = null; // Late play() callbacks cannot start an echo for a reused or stopped voice.
        if (stop) {
          playing.handle.pause?.(); // Only this bird's native voice may be interrupted.
          activeSfx.delete(playing.handle); // pause does not dispatch the 'ended' event.
        }
        voice._wingflapOwner = null;
        voice._wingflapPlay = null;
      }
    } else if (stop) {
      playing.handle.onFinish = null; // Stop already releases the lease; avoid redundant cleanup through the HRTF onended hook.
      playing.handle.pause?.(); // Decoded HRTF handles stop their own buffer and dispose their spatial graph.
    }
    return true;
  }

  function stopWingflapSfx(actor) {
    return releaseWingflapPlay(actor && activeWingflaps.get(actor), true);
  }

  function rejectWingflap(actor, reason, spatial = null) {
    lastWingflapRejection = { actor: String(actor?.id || actor?.creatureKey || '-'), reason,
      distanceTiles: spatial ? +(spatial.distance / (deps?.TILE || 64)).toFixed(2) : null,
      earshotTiles: spatial ? +(spatial.earshotPx / (deps?.TILE || 64)).toFixed(2) : null,
      atMs: Math.round(performance.now()) }; // Mobile diagnostics, without logging every wingbeat.
    return false;
  }

  function wingflapEarshotTiles(actor, size) {
    if (size !== 'large') return WINGFLAP_EARSHOT_TILES[size];
    const spawnRange = actor.isWildPingdort ? window.PingdortFlocks?.FLOCK_SPAWN_TILES : window.TzatzulFlightRuntime?.TERRITORY_TILES; // Wild Pingdorts spawn radially; zone/encounter-spawned flyers use the outdoor territory extent.
    return Number.isFinite(spawnRange) && spawnRange > 0 ? spawnRange : actor.isWildPingdort ? 26 : WINGFLAP_EARSHOT_TILES.large; // The respective authored defaults also cover standalone audio previews.
  }

  function playWingflapSfx(actor, volumeScale = 1) {
    if (areaAudioSleeping()) return false;
    wingflapAttempts++;
    const audioCfg = gameAudioConfig();
    if (!deps?.player || !actor || !(actor.health > 0) || !Number.isFinite(actor.x) || !Number.isFinite(actor.y)
      || audioCfg.enabled === false || audioCfg.footsteps?.enabled === false) {
      if (actor) stopWingflapSfx(actor); // A mute/death gate also stops a tail from an earlier stroke.
      return rejectWingflap(actor, 'unavailable-or-muted');
    }
    const reportedSize = window.AnimalVocalizations?.creatureSizeClass?.(actor);
    const size = Object.prototype.hasOwnProperty.call(WINGFLAP_PITCH_FROM_LARGE, reportedSize) ? reportedSize : 'medium';
    const earshotTiles = wingflapEarshotTiles(actor, size); // Shared spawn/territory range for large wings, including elevation.
    const spatial = combatAudioSpatial(actor, { earshotTiles, power: size === 'large' ? 1 : 1.5 }); // Large wings interpolate linearly from silence at the range boundary.
    spatial.extraWetBoost += WINGFLAP_EXTRA_WET; // The same reflected mix applies to decoded and native fallback wingbeats.
    const scale = Number(volumeScale);
    const footstepCfg = audioCfg.footsteps || {};
    const footstepVolume = Number(footstepCfg.volume ?? 0.65); // Honors an intentionally muted zero-volume footstep channel.
    const baseVolume = (Number.isFinite(footstepVolume) ? Math.max(0, footstepVolume) : 0.65) * Math.max(0, Number(audioCfg.sfxVolume ?? 1))
      * FOOTSTEP_BASE.volume * (Number.isFinite(scale) ? Math.max(0, scale) : 1); // Unattenuated gain keeps moving large-wing volume correct even when the initial stroke clips at 1.
    const volume = baseVolume * spatial.gain;
    if (size === 'large') spatial.followBaseVolume = baseVolume;
    if (!Number.isFinite(volume) || volume <= 0.002) {
      stopWingflapSfx(actor); // A bird that has left earshot cannot leave a still-audible sample behind.
      return rejectWingflap(actor, spatial.gain <= 0 ? 'out-of-range-or-area' : 'too-quiet-or-muted', spatial);
    }
    const authoredPitch = window.AnimalVocalizations?.sizePitchDifferenceFromLarge?.(actor);
    const pitchSemitones = Math.max(0, Math.min(12, Number.isFinite(authoredPitch) ? authoredPitch : WINGFLAP_PITCH_FROM_LARGE[size]));
    const playbackRate = Math.pow(2, pitchSemitones / 12); // Large 1x, Medium/Small progressively higher like their authored calls.
    const startedAt = performance.now();
    stopWingflapSfx(actor); // The previous downstroke must end before a new one; also frees its native pool slot.
    for (const playing of liveWingflapPlays) {
      if (playing.handle?.ended || (playing.handle?.paused && startedAt - playing.startedAt > 350)) {
        releaseWingflapPlay(playing, !playing.handle.ended); // Cancel timed-out native starts, rather than freeing a still-pending play request.
      }
    }
    if (startedAt - wingflapWindowStartMs >= WINGFLAP_BURST_WINDOW_MS) {
      wingflapWindowStartMs = startedAt;
      wingflapStartsInWindow = 0;
    }
    if (liveWingflapPlays.size >= WINGFLAP_MAX_BURSTS || wingflapStartsInWindow >= WINGFLAP_MAX_BURSTS) {
      wingflapSuppressed++; return rejectWingflap(actor, 'voice-cap', spatial); // Both simultaneously playing voices and synchronized start bursts remain bounded.
    }
    const first = Math.floor(Math.random() * WINGFLAP_URLS.length); // Rotates the three recordings without allocating an additional shuffle list.
    let url = null; // Prefer a free voice instead of cutting off an audible wingbeat from another bird.
    for (let i = 0; i < WINGFLAP_URLS.length; i++) {
      const candidate = WINGFLAP_URLS[(first + i) % WINGFLAP_URLS.length];
      const pool = ensureFootstepAudioPool(candidate);
      if (pool?.some(voice => (voice.paused || voice.ended) && !voice._wingflapPlay && !voice._footstepPrimePending)) { url = candidate; break; }
    }
    if (!url) { wingflapSuppressed++; return rejectWingflap(actor, 'native-pool-busy', spatial); } // All six native slots busy: dropping a stroke is better than stealing another bird's cue.
    const snd = acquireFootstepAudio(url, true);
    if (!snd) return rejectWingflap(actor, 'native-pool-unavailable', spatial);
    disablePitchPreservation(snd); // Existing native-audio helper disables time stretching, so playbackRate genuinely transposes pitch.
    snd.playbackRate = playbackRate;
    const handle = playRecordedFootstepClip(snd, url, 'wingflap', Math.min(1, volume), 1, false, spatial);
    if (!handle) return rejectWingflap(actor, 'play-failed', spatial);
    const playing = { actor, handle, nativeVoice: snd, startedAt, spatial, url, initialVolume: Math.min(1, volume), volume: Math.min(1, volume), rate: playbackRate, nativeWet: null, wetRequested: false, debug: null }; // Used by the bounded live-voice set and the matching per-actor stop.
    if (handle === snd) {
      snd._wingflapOwner = actor;
      snd._wingflapPlay = playing; // The existing shared 'ended' listener clears this exact native lease.
    } else handle.onFinish = () => releaseWingflapPlay(playing); // Decoded sources also free the cap and actor when their natural playback ends.
    activeWingflaps.set(actor, playing);
    liveWingflapPlays.add(playing);
    wingflapStartsInWindow++;
    wingflapRequests++;
    lastWingflapSfxDebug = playing.debug = {
      actor: String(actor.id || actor.creatureKey || '-'), size, url,
      pitchSemitones: +pitchSemitones.toFixed(3), playbackRate: +playbackRate.toFixed(3),
      volume: +Math.min(1, volume).toFixed(3), area: actor.areaId || actor.area || null,
      distanceTiles: +(spatial.distance / (deps.TILE || 64)).toFixed(2), earshotTiles, attenuationPower: spatial.attenuationPower,
      backend: handle === snd ? 'native' : 'decoded', // Identifies the first-stroke fallback versus a warmed positional clip.
      wetRoute: handle === snd ? 'native-awaiting-play' : handle.wetGain > 0 ? 'decoded-wet' : 'none',
      wetGain: handle.wetGain || 0, wetPreset: handle.wetPreset || null, // Report the actual wet send, not just whether reverb is enabled.
      atMs: Math.round(startedAt), // Pixel Probe distinguishes a live flap from a stale recording without devtools.
    };
    return true;
  }

  function wingflapSfxDebugSnapshot() {
    return { attempts: wingflapAttempts, requests: wingflapRequests, suppressed: wingflapSuppressed,
      lastRejection: lastWingflapRejection ? { ...lastWingflapRejection } : null,
      active: liveWingflapPlays.size, // Grounded voice count for Pixel Probe and concurrent-HRTF regression checks.
      last: lastWingflapSfxDebug ? { ...lastWingflapSfxDebug } : null };
  }

  function footstepSfxDebugSnapshot() {
    const pools = [...footstepAudioPools.entries()].map(([url, pool]) => ({
      url,
      voices: pool.length,
      primed: pool.filter(snd => snd._footstepPrimed).length,
      ready: pool.filter(snd => Number(snd.readyState) >= 2).length,
      states: pool.map(snd => ({
        readyState: snd.readyState ?? null,
        networkState: snd.networkState ?? null,
        paused: !!snd.paused,
        ended: !!snd.ended,
        primed: !!snd._footstepPrimed,
      })),
    }));
    return {
      ...(lastFootstepSfxDebug ? { ...lastFootstepSfxDebug } : {}),
      playbackRequests: footstepPlayRequestCount,
      farCrowdStepsDropped: farFootstepsDropped, // Non-player steps beyond 3 tiles skipped by the rolling voice budget.
      playbackStarts: footstepPlayStartedCount,
      playbackFailures: footstepPlayFailureCount,
      primeFailures: footstepPrimeFailureCount,
      lastPlayError: lastFootstepPlayError ? { ...lastFootstepPlayError } : null,
      wingflap: wingflapSfxDebugSnapshot(), // Mobile-visible flight-footstep proof.
      poolUrlCount: footstepAudioPools.size,
      pools,
    };
  }

  // Heavy "landing thud" used when a dodge or attack lunge comes to a
  // stop — same surface/moisture-blend as an ordinary footstep (see
  // playFootstepSfx) but louder and pitched down so it reads as hitting the
  // ground hard after a leap, not just another stride in the cadence.
  const HEAVY_LANDING_VOLUME_MUL = 2.0;
  function playHeavyLandingSfx(area, tile) {
    playFootstepSfx(area, tile, HEAVY_LANDING_VOLUME_MUL, 0, { heavy: true });
  }

  function combatSfxConfig() { return gameAudioConfig().combatSfx || {}; }

  // One AudioContext for all short recorded combat cues. Source buffers are
  // cached, but every attack gets its own independent panner/gain graph.
  function ensureCombatPositionalContext() {
    if (combatPositionalContext && combatPositionalContext.state !== 'closed') return combatPositionalContext;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try { combatPositionalContext = new AudioCtx(); }
    catch (error) { combatSpatialLastError = String(error?.message || error); return null; }
    window.EnvironmentalReverb?.registerContext?.(combatPositionalContext); // Lets the room reverb bus build in idle time instead of on the first swing.
    return combatPositionalContext;
  }

  let combatGestureUnlockInstalled = false; // Ensures one set of trusted input handlers even if the game reinits the AudioSystem.
  function installCombatGestureUnlock() {
    if (combatGestureUnlockInstalled || typeof window.addEventListener !== 'function') return;
    combatGestureUnlockInstalled = true;
    const unlock = () => resumeCombatPositionalContext();
    for (const event of ['pointerdown', 'touchstart', 'keydown']) {
      window.addEventListener(event, unlock, { capture: true, passive: true });
    }
  }

  function resumeCombatPositionalContext() {
    if (areaAudioSleeping()) return;
    const ctx = combatPositionalContext;
    if (ctx && (ctx.state === 'suspended' || ctx.state === 'interrupted')) {
      try { ctx.resume?.().catch?.(error => { combatSpatialLastError = String(error?.message || error); }); }
      catch (error) { combatSpatialLastError = String(error?.message || error); }
    }
  }

  // Decodes never wait on a sound event: if an asset is still preparing, the
  // existing native cue starts immediately instead of playing late/off-beat.
  function pumpCombatDecodeQueue() {
    while (combatDecodeInFlight < 2 && combatDecodeQueue.length) {
      const entry = combatDecodeQueue.shift();
      const ctx = ensureCombatPositionalContext();
      if (!ctx || typeof fetch !== 'function' || typeof ctx.decodeAudioData !== 'function') {
        entry.state = 'unsupported';
        continue;
      }
      combatDecodeInFlight++;
      entry.state = 'loading';
      entry.attempts = (entry.attempts || 0) + 1;
      Promise.resolve().then(() => (window.FullPreloadRuntime?.fetchAsset || fetch)(entry.url))
        .then(response => { if (!response.ok) throw new Error('combat audio HTTP ' + response.status); return response.arrayBuffer(); })
        .then(bytes => ctx.decodeAudioData(bytes))
        .then(buffer => {
          if (!buffer?.duration) throw new Error('combat audio decoded an empty clip');
          entry.buffer = buffer; entry.state = 'ready';
          if (entry.readyCallbacks) { const callbacks=entry.readyCallbacks;entry.readyCallbacks=null;for(const notify of callbacks)notify(buffer); } // Wakes one-time puzzle audio without polling each frame.
          if (entry.url === combatSfxConfig().soursapSplat?.url) prepareSoursapIndependentClip(entry); // Render the splat's independent -12 st / 80% tempo waveform once, ahead of the first impact.
          if (entry.url === combatSfxConfig().quickAttackBonusSlash?.url) prepareComboFinisherSlashClips(entry); // Pre-render the two pitch-shifted, triple-speed finisher cues before an impact.
        })
        .catch(error => {
          entry.state = 'failed';
          if (entry.readyCallbacks) { const callbacks=entry.readyCallbacks;entry.readyCallbacks=null;for(const notify of callbacks)notify(null); } // A failed decoder releases waiting loop handles into native fallback.
          entry.nextRetryAt = Date.now() + Math.min(60000, 4000 * Math.pow(2, Math.min(4, entry.attempts - 1)));
          combatSpatialLastError = `${entry.url}: ${error?.message || error}`;
        })
        .finally(() => { combatDecodeInFlight--; pumpCombatDecodeQueue(); });
    }
  }

  function prepareCombatPositionalClip(url, priority = false) {
    if (!url) return;
    let entry = combatDecodedByUrl.get(url);
    if (entry?.state === 'ready' || entry?.state === 'loading') return;
    if (entry?.state === 'failed' && Date.now() < (entry.nextRetryAt || 0)) return; // Transient network failures can retry later without a request storm.
    if (!entry) {
      entry = { url, buffer: null, state: 'queued', attempts: 0, nextRetryAt: 0 }; // Shared entry survives bounded cooldown retries.
      combatDecodedByUrl.set(url, entry);
    } else if (entry.state !== 'queued') entry.state = 'queued'; // Retry a previously failed or unsupported decode when the browser can play it.
    const queuedAt = combatDecodeQueue.indexOf(entry);
    if (queuedAt >= 0) combatDecodeQueue.splice(queuedAt, 1); // A newly requested attack should not wait behind unrelated background preloads.
    if (priority) combatDecodeQueue.unshift(entry);
    else combatDecodeQueue.push(entry);
    pumpCombatDecodeQueue();
  }

  async function preloadFullSfx(url, isActive = () => true) {
    prepareCombatPositionalClip(url);
    while(isActive()){
      const entry=combatDecodedByUrl.get(url);
      if(!entry||entry.state==='failed'||entry.state==='unsupported')return false;
      if(entry.state==='ready')return !!entry.buffer;
      await new Promise(resolve=>setTimeout(resolve,20)); // Same bounded two-job decode queue as real combat/object playback.
    }
    return false;
  }

  let soursapRenderedSource = null; // The decoded splat source associated with our independently shifted, time-stretched cached recording.
  let soursapRenderedClip = null; // Reuses the shared animal-voice WSOLA renderer, avoiding main-thread DSP at each fruit impact.
  let soursapRenderPending = null; // Ensures multiple exploding fruits do not start duplicate render jobs.
  function prepareSoursapIndependentClip(entry) {
    if (!entry?.buffer || !combatPositionalContext) return;
    const renderer = window.AnimalVoiceIndependentPlayback?.renderDecodedIndependentBuffer; // Already-used pitch/tempo-independent WSOLA implementation.
    if (typeof renderer !== 'function') return;
    if (soursapRenderedSource !== entry.buffer) {
      soursapRenderedSource = entry.buffer;
      soursapRenderedClip = null;
      soursapRenderPending = null;
    }
    if (soursapRenderedClip || soursapRenderPending) return;
    soursapRenderPending = renderer(entry.buffer, combatPositionalContext, {
      tempo: 0.8, pitchSemitones: -12, trimSilence: false, tailPadS: 0, edgeFadeS: 0,
    }).then(rendered => {
      if (soursapRenderedSource === entry.buffer) soursapRenderedClip = rendered;
    }).catch(error => {
      combatSpatialLastError = 'soursap independent-pitch rendering: ' + (error?.message || error);
    }).finally(() => { soursapRenderPending = null; });
  }

  const COMBO_FINISHER_SLASH_TEMPO = 3; // Both finisher cues play in one-third the original duration.
  const COMBO_FINISHER_SLASH_VOLUME = 0.8; // Relative to the existing anime-slash cue and the global SFX mixer.
  const COMBO_FINISHER_SLASH_PITCHES = [-5, -6]; // First and second consecutive cues, in semitones.
  let comboFinisherSlashSource = null; // Tracks the decoded original to invalidate both independently processed clips when the asset changes.
  let comboFinisherSlashClips = null; // Ready-to-schedule audio; reused across impacts to avoid combat-time DSP.
  let comboFinisherSlashPending = null; // Prevents duplicate render jobs while the two pitch variants prepare.
  let comboFinisherSlashRetryTimer = null; // A queued startup retry while the independently loaded WSOLA module initializes.
  let comboFinisherSlashRetryCount = 0; // Bounded retries let the first combat finisher use the processed sound whenever startup finishes normally.
  function prepareComboFinisherSlashClips(entry) {
    if (!entry?.buffer || !combatPositionalContext) return;
    if (comboFinisherSlashSource !== entry.buffer) {
      comboFinisherSlashSource = entry.buffer;
      comboFinisherSlashClips = null;
      comboFinisherSlashPending = null;
      comboFinisherSlashRetryCount = 0;
    }
    if (comboFinisherSlashClips || comboFinisherSlashPending) return;
    const renderer = window.AnimalVoiceIndependentPlayback?.renderDecodedIndependentBuffer; // The existing WSOLA pipeline changes tempo independently of pitch.
    if (typeof renderer !== 'function') {
      if (!comboFinisherSlashRetryTimer && comboFinisherSlashRetryCount < 40) {
        comboFinisherSlashRetryCount++; // The vocal playback script loads asynchronously, sometimes after this audio clip has decoded.
        comboFinisherSlashRetryTimer = setTimeout(() => {
          comboFinisherSlashRetryTimer = null;
          if (combatDecodedByUrl.get(entry.url)?.buffer === entry.buffer) prepareComboFinisherSlashClips(entry);
        }, 250);
      }
      return;
    }
    const pending = Promise.all(COMBO_FINISHER_SLASH_PITCHES.map(pitchSemitones =>
      renderer(entry.buffer, combatPositionalContext, {
        tempo: COMBO_FINISHER_SLASH_TEMPO, pitchSemitones, trimSilence: false, tailPadS: 0, edgeFadeS: 0,
      }))); // Cache both full-length source waveforms compressed to one-third duration, each with its own lowered pitch.
    comboFinisherSlashPending = pending;
    pending.then(clips => {
      if (comboFinisherSlashSource === entry.buffer) comboFinisherSlashClips = clips;
    }).catch(error => {
      combatSpatialLastError = 'combo finisher slash render: ' + (error?.message || error);
    }).finally(() => {
      if (comboFinisherSlashPending === pending) comboFinisherSlashPending = null;
    });
  }

  function preloadSpecialCombatSfx() {
    const pelletCues = window.HobunjiDrenkirraPellet?.sfx || {};
    for (const cfg of Object.values(pelletCues)) if (cfg?.url) prepareCombatPositionalClip(cfg.url);
    for (const key of ['soursapSplat', 'quickAttackBonusSlash']) {
      const cfg = combatSfxConfig()[key]; // Decode the new impact cues ahead of contact, preserving real-time combat timing.
      if (cfg?.url) prepareCombatPositionalClip(cfg.url);
    }
  }

  function updateNativeLargeWingflaps() {
    // The existing 80ms audio scheduler visits at most six leased wing sounds, never the wildlife roster.
    for (const playing of liveWingflapPlays) {
      const voice = playing.nativeVoice; // Only the native fallback needs manual dry/wet gain updates.
      if (playing.handle !== voice || voice._wingflapPlay !== playing || voice.ended || playing.spatial.attenuationPower !== 1) continue;
      const actor = playing.actor; // Resolve current 3D distance and the same listener area as decoded playback.
      const actorArea = actor.areaId || actor.area || null;
      const validPosition = Number.isFinite(actor.x) && Number.isFinite(actor.y); // Invalidated emitters must not jump to full volume.
      const distance = validPosition ? animalVoiceAcousticDistancePx(actor) : Infinity;
      const gain = actor.health > 0 && (!actorArea || actorArea === deps?.getCurrentArea?.()) && Number.isFinite(distance)
        ? distanceAttenuation(distance, playing.spatial.earshotPx, 1) : 0;
      const volume = Math.min(1, playing.spatial.followBaseVolume * gain);
      if (playing.volume === volume) continue;
      playing.volume = volume;
      voice.volume = volume; // Pending native play() also picks up the current gain before it becomes audible.
      playing.nativeWet?.setVolume?.(volume); // Only fresh reflected input fades; the shared room tail decays naturally.
    }
  }

  function updateCombatDirectionalRoutes(frame = {}) {
    if (areaAudioSleeping()) return;
    const now = Number.isFinite(frame.timestamp) ? frame.timestamp : performance.now();
    if (now - lastDirectionalRouteUpdateMs < 80) return;
    lastDirectionalRouteUpdateMs = now;
    if (liveWingflapPlays.size) updateNativeLargeWingflaps();
    for (const loop of activeObjectCrossfadeLoops) loop.update(); // Moving native fallbacks need the same low-rate distance tracking.
    for (const route of activeDirectionalRoutes) {
      const pos = acousticPosition3D(route.actor); // Sample the current player and emitting actor, not their starting positions.
      if (!pos) continue;
      if (route.backend === 'hrtf' || route.backend === 'equalpower') {
        const { positionX, positionY, positionZ } = route.node;
        if (positionX && positionY && positionZ) {
          for (const [param, value] of [[positionX, pos.x], [positionY, pos.y], [positionZ, pos.z]]) {
            if (typeof param.setTargetAtTime === 'function') param.setTargetAtTime(value, route.ctx.currentTime, 0.025);
            else param.value = value;
          }
        } else route.node.setPosition?.(pos.x, pos.y, pos.z);
      } else if (route.backend === 'stereo-fallback') {
        const pan = Math.max(-1, Math.min(1, pos.x / Math.max(1, Math.hypot(pos.x, pos.z) * 0.6)));
        if (typeof route.node.pan?.setTargetAtTime === 'function') route.node.pan.setTargetAtTime(pan, route.ctx.currentTime, 0.025);
        else if (route.node.pan) route.node.pan.value = pan;
      }
      const followed = route.followGain;
      if (followed?.param && followed.initialGain > 0 && followed.earshotPx > 0) {
        const actorArea = route.actor?.areaId || route.actor?.area || null;
        const sameArea = !actorArea || actorArea === deps?.getCurrentArea?.();
        const distance = animalVoiceAcousticDistancePx(route.actor); // Re-evaluate true horizontal+vertical separation, not merely pan.
        const nextGain = sameArea ? distanceAttenuation(distance, followed.earshotPx, followed.attenuationPower) : 0;
        const value = Number.isFinite(followed.unattenuatedVolume)
          ? Math.min(1, followed.unattenuatedVolume * nextGain)
          : Math.max(0, Math.min(4, followed.base * nextGain / followed.initialGain)); // Preserve the original mixer cap for moving large wingbeats and existing combat fades elsewhere.
        if (typeof followed.param.setTargetAtTime === 'function') followed.param.setTargetAtTime(value, route.ctx.currentTime, 0.025);
        else followed.param.value = value;
      }
    }
  }

  function installCombatDirectionalUpdates() {
    if (directionalRouteSchedulerInstalled || !window.RuntimeFrameScheduler?.register) return;
    window.RuntimeFrameScheduler.register('combat-spatial-listener', updateCombatDirectionalRoutes, {
      phase: 'post-game', owner: 'AudioSystem', description: 'Update active positional combat emitters and native large-wing gain at player-relative coordinates.',
    });
    directionalRouteSchedulerInstalled = true;
  }

  // Use a listener fixed at (0,0,0), facing -Z, in listener-local
  // coordinates. The caller rotates each world-space emitter into the
  // active camera's right/up/back basis, preserving left/right, rear/front
  // and vertical (including below the player) without moving the ear to
  // the actual third-person camera's distant position.
  function connectCombatSpatialDry(ctx, input, spatial, panningModel = 'HRTF') {
    const pos = spatial?.position3d;
    if (pos && typeof ctx.createPanner === 'function') {
      try {
        const panner = ctx.createPanner();
        panner.panningModel = panningModel;
        panner.distanceModel = 'inverse';
        panner.rolloffFactor = 0; // Shared combatAudioSpatial already owns the actual 3D gain falloff.
        panner.refDistance = 1;
        panner.maxDistance = 10000;
        if (panner.positionX && panner.positionY && panner.positionZ) {
          panner.positionX.value = pos.x; panner.positionY.value = pos.y; panner.positionZ.value = pos.z;
        } else panner.setPosition(pos.x, pos.y, pos.z);
        input.connect(panner); panner.connect(ctx.destination);
        const route = { node: panner, backend: panningModel === 'HRTF' ? 'hrtf' : 'equalpower', actor: spatial.sourceActor, followGain: spatial.followGain || null, ctx,
          dispose() { activeDirectionalRoutes.delete(route); try { panner.disconnect(); } catch (_) {} },
        }; // One live route per active attack/voice, disposed when playback ends.
        if (spatial.sourceActor) activeDirectionalRoutes.add(route);
        return route;
      } catch (error) { combatSpatialLastError = String(error?.message || error); }
    }
    const stereo = typeof ctx.createStereoPanner === 'function' ? ctx.createStereoPanner() : null;
    if (stereo) {
      stereo.pan.value = Math.max(-1, Math.min(1, Number(spatial?.panX) || 0));
      input.connect(stereo); stereo.connect(ctx.destination);
      const route = { node: stereo, backend: 'stereo-fallback', actor: spatial?.sourceActor, followGain: spatial?.followGain || null, ctx,
        dispose() { activeDirectionalRoutes.delete(route); try { stereo.disconnect(); } catch (_) {} },
      };
      if (spatial?.sourceActor) activeDirectionalRoutes.add(route);
      return route;
    }
    input.connect(ctx.destination);
    const route = { node: null, backend: 'mono-fallback', actor: spatial?.sourceActor, followGain: spatial?.followGain || null, ctx,
      dispose() { activeDirectionalRoutes.delete(route); },
    }; // Even when positional panners are unavailable, a large moving wingbeat still needs its distance gain.
    if (route.actor && Number.isFinite(route.followGain?.unattenuatedVolume)) activeDirectionalRoutes.add(route);
    return route;
  }

  function playDecodedCombatSfx(cfgEntry, volume, rate, spatial, bufferOverride = null, startAt = null) {
    if (areaAudioSleeping()) return null;
    const entry = combatDecodedByUrl.get(cfgEntry.url);
    const ctx = combatPositionalContext;
    const playbackBuffer = bufferOverride || entry?.buffer; // Only independently rendered splats replace a clip; all other combat SFX use their cached original.
    if (!playbackBuffer || ctx?.state !== 'running') return null;
    let source = null, gain = null, lowpass = null, route = null, wet = null; // A mobile AudioContext can interrupt between graph setup and start; unwind partial graphs before native fallback.
    try {
      source = ctx.createBufferSource();
      gain = ctx.createGain();
      lowpass = typeof ctx.createBiquadFilter === 'function' && spatial.gain < 0.92 ? ctx.createBiquadFilter() : null; // Distant attacks lose direct treble without silencing their echoes.
      source.buffer = playbackBuffer; source.playbackRate.value = rate;
      gain.gain.value = Math.max(0, volume * Math.max(1, Number(cfgEntry.gainBoost) || 1));
      source.connect(gain);
      if (lowpass) {
        lowpass.type = 'lowpass';
        lowpass.frequency.value = 3500 + 16500 * Math.pow(spatial.gain, 0.7);
        gain.connect(lowpass);
      }
      route = connectCombatSpatialDry(ctx, lowpass || gain, { ...spatial,
        followGain: { param: gain.gain, initialGain: spatial.gain, base: gain.gain.value, earshotPx: spatial.earshotPx, attenuationPower: spatial.attenuationPower, unattenuatedVolume: spatial.followBaseVolume },
      }); // One-shot volume also updates if a lunge crosses a major elevation/earshot boundary while playing.
      wet = window.EnvironmentalReverb?.connectWetNode?.(ctx, gain, { volume: 1, extraWet: spatial.extraWetBoost, area: spatial.areaId || null }) || null;
      const handle = {
        pause() { try { source.stop(); } catch (_) {} cleanup(); },
        get paused() { return finished; },
        get ended() { return finished; },
        onFinish: null, // Optional owner cleanup used only by wingflap leases; ordinary combat sources add no per-shot listener.
        wetGain: Number(wet?.wet) || 0, wetPreset: wet?.profile?.preset || null, // Diagnostics for actual environmental routing.
      }; // Minimal native-compatible lifecycle for active-SFX cleanup; bandage loops never use this path.
      let finished = false;
      function cleanup() {
        if (finished) return;
        finished = true; activePositionalCombat.delete(handle);
        try { source.disconnect(); } catch (_) {}
        try { gain.disconnect(); } catch (_) {}
        try { lowpass?.disconnect(); } catch (_) {}
        try { route.dispose?.(); } catch (_) {}
        try { wet?.send?.disconnect?.(); } catch (_) {}
        const onFinish = handle.onFinish;
        handle.onFinish = null;
        try { onFinish?.(); } catch (error) { combatSpatialLastError = String(error); } // Unpin the wing's actor on natural WebAudio completion.
      }
      source.onended = cleanup;
      source.start(Number.isFinite(startAt) ? Math.max(ctx.currentTime, startAt) : 0); // Optional sample-accurate scheduling keeps two finisher slashes strictly consecutive.
      activePositionalCombat.add(handle);
      combatSpatialBackend = route.backend;
      combatSpatialStarts++;
      return handle;
    } catch (error) {
      combatSpatialLastError = String(error?.message || error);
      try { source?.stop?.(); } catch (_) {} // Source creation/start can fail after native context suspension.
      try { source?.disconnect?.(); } catch (_) {}
      try { gain?.disconnect?.(); } catch (_) {}
      try { lowpass?.disconnect?.(); } catch (_) {}
      try { route?.dispose?.(); } catch (_) {} // Avoid retaining the actor and PannerNode in the live-update set after a failed start.
      try { wet?.send?.disconnect?.(); } catch (_) {}
      return null; // The caller performs the immediate mobile-compatible native fallback.
    }
  }

  const COMBAT_SFX_POOL_SIZE = 2;
  const COMBAT_SFX_MAX_START_DELAY_MS = 140;

  function preloadConfiguredCombatSfx() {
    if (typeof Audio !== 'function') return;
    for (const [key, cfgEntry] of Object.entries(combatSfxConfig())) {
      if (!cfgEntry?.preload || !cfgEntry.url || combatSfxPreloads.has(cfgEntry.url)) continue;
      const pool = [];
      for (let i = 0; i < COMBAT_SFX_POOL_SIZE; i++) {
        const snd = new Audio(cfgEntry.url);
        snd.preload = 'auto';
        snd.dataset.combatSfxKey = key;
        snd.dataset.combatPoolIndex = String(i);
        snd.load();
        pool.push(snd);
      }
      combatSfxPreloads.set(cfgEntry.url, pool);
      if (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function') {
        prepareCombatPositionalClip(cfgEntry.url); // Decode common weapon cues ahead of their first attack.
      }
    }
    // Non-preloaded ranged loading/fire and animal claw cues need the same
    // directional readiness as the preloaded swings/hits. Exclude the
    // player-owned bandage loops: those retain their stop/restart semantics.
    if (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function') {
      for (const [key, cfgEntry] of Object.entries(combatSfxConfig())) {
        if (!cfgEntry?.url || key.startsWith('bandage')) continue;
        prepareCombatPositionalClip(cfgEntry.url);
        for (const species of Object.values(cfgEntry.species || {})) if (species?.url) prepareCombatPositionalClip(species.url);
      }
    }
  }

  function acquireCombatSfxAudio(url) {
    const pool = combatSfxPreloads.get(url);
    if (!pool?.length) return null;
    const available = pool.find(snd => snd.paused || snd.ended);
    const snd = available || pool.reduce((oldest, candidate) =>
      (candidate._combatRequestedAt || 0) < (oldest._combatRequestedAt || 0) ? candidate : oldest);
    if (!snd.paused) snd.pause();
    try { snd.currentTime = 0; } catch (_) {}
    snd._combatRequestedAt = performance.now();
    return snd;
  }

  // A mobile browser may accept play() but delay it until much later. That
  // stale request is worse than a dropped transient cue because several of
  // them erupt together after the fight has moved on. Pooled combat voices
  // therefore get a strict start deadline and are recycled instead of queued.
  function playPooledCombatSfx(snd, volume) {
    const requestId = (snd._combatRequestId || 0) + 1;
    snd._combatRequestId = requestId;
    snd.volume = Math.min(1, volume);
    let started = false;
    const markStarted = () => {
      if (snd._combatRequestId !== requestId) return;
      started = true;
      if (performance.now() - snd._combatRequestedAt <= COMBAT_SFX_MAX_START_DELAY_MS) return;
      snd.pause();
      try { snd.currentTime = 0; } catch (_) {}
    };
    snd.addEventListener?.('playing', markStarted, { once: true });
    const playResult = snd.play();
    if (playResult?.then) playResult.then(markStarted).catch(() => {});
    setTimeout(() => {
      if (started || snd._combatRequestId !== requestId) return;
      snd.pause();
      try { snd.currentTime = 0; } catch (_) {}
    }, COMBAT_SFX_MAX_START_DELAY_MS);
  }

  // One-shot combat SFX player (weapon swing/impact, block, bark, claw hit) —
  // simpler than playFootstepSfx since these always have a real audio
  // file staged (no procedural WebAudio fallback needed).
  function playOneShotSfx(cfgEntry, volumeScale = 1, pitch = 1, spatial = null, transposeNative = false) {
    if (areaAudioSleeping()) return null;
    const audioCfg = gameAudioConfig();
    if (audioCfg.enabled === false || !cfgEntry?.url) return null;
    if (combatSfxConfig().enabled === false) return null;
    const volume = Math.max(0, Math.min(1, Number(cfgEntry.volume) || 0.8))
      * Math.max(0, Number(audioCfg.sfxVolume ?? 1)) * Math.max(0, volumeScale);
    if (volume <= 0.002) return null;
    // Impact transposition is exact (-12 semitones): authored pitch
    // variance must not detune it. Ordinary hits keep their variance.
    const pitchVariance = transposeNative ? 0 : Number(cfgEntry.pitchVarianceMul) || 0;
    const rate = Math.max(0.3, (Number(pitch) || 1) * (1 + (Math.random() * 2 - 1) * pitchVariance));
    if (spatial?.position3d) {
      prepareCombatPositionalClip(cfgEntry.url, true); // Prioritize sounds actually needed in combat above the low-priority warmup queue.
      resumeCombatPositionalContext();
      const rendered = playDecodedCombatSfx(cfgEntry, volume, rate, spatial);
      if (rendered) return rendered;
      combatSpatialFallbacks++; combatSpatialBackend = 'native-fallback'; // Never delay an attack while a clip loads/unlocks.
    }
    const snd = acquireCombatSfxAudio(cfgEntry.url) || new Audio(cfgEntry.url);
    trackActiveSfx(snd);
    // Pooled voices must not carry a collision's pitch-preservation setting into a normal hit.
    if (transposeNative) {
      if (!snd._impactOriginalPitchFlags) snd._impactOriginalPitchFlags = ['preservesPitch', 'mozPreservesPitch', 'webkitPreservesPitch'].filter(key => key in snd).map(key => [key, snd[key]]); // Original native flags restored when this voice is reused.
      disablePitchPreservation(snd);
    } else if (snd._impactOriginalPitchFlags) {
      for (const [key, value] of snd._impactOriginalPitchFlags) { try { snd[key] = value; } catch (_) {} }
      snd._impactOriginalPitchFlags = null;
    }
    snd.playbackRate = rate;
    if (snd._combatRequestedAt != null && !(Number(cfgEntry.gainBoost) > 1)) playPooledCombatSfx(snd, volume);
    else playSfxAudioElement(snd, volume, Number(cfgEntry.gainBoost) || 1);
    return snd;
  }

  function playCombatSfxKey(key, volumeScale = 1, pitch = 1) {
    const cfgEntry = combatSfxConfig()[key]; // Keeps gameplay modules on semantic cue names instead of hard-coded asset paths.
    return cfgEntry ? playOneShotSfx(cfgEntry, volumeScale, pitch) : null;
  }

  function objectSfxConfig() { return gameAudioConfig().objectSfx || {}; }

  function preloadConfiguredObjectSfx() {
    for (const [key, cfgEntry] of Object.entries(objectSfxConfig())) {
      if (!cfgEntry?.preload || !cfgEntry.url || objectSfxPreloads.has(cfgEntry.url)) continue;
      const snd = new Audio(cfgEntry.url);
      snd.preload = 'auto';
      snd.dataset.objectSfxKey = key;
      snd.load();
      objectSfxPreloads.set(cfgEntry.url, snd);
      if (!/^stoneBeat[1-4]$/.test(key) && (typeof window.AudioContext === 'function' || typeof window.webkitAudioContext === 'function')) {
        prepareCombatPositionalClip(cfgEntry.url); // Pre-warm world object one-shots, but do not decode numbered metronome clips twice.
      }
    }
  }

  // World-space (Three.js tile units) -> gameplay pixels. Keeping this one conversion
  // in AudioSystem lets puzzle furniture, burden explosions and foraging use one HRTF path.
  function objectSfxSourceAt(worldX, worldZ, areaId, worldY = null) {
    if (!Number.isFinite(worldX) || !Number.isFinite(worldZ)) return null;
    const tileSize = Math.max(1, Number(deps?.TILE) || 64); // The same world-unit conversion used by combatAudioSpatial.
    const source = { x: worldX * tileSize, y: worldZ * tileSize, areaId: areaId || deps?.getCurrentArea?.() }; // A static emitter, retained while its one-shot finishes.
    if (typeof worldY === 'number' && Number.isFinite(worldY)) source.worldY = worldY; // Shaft/floor height is independent of the ground tile.
    return source;
  }

  function objectSfxSpatial(source, cfgEntry) {
    if (!deps?.player || !Number.isFinite(source?.x) || !Number.isFinite(source?.y)) return null;
    return combatAudioSpatial(source, { earshotTiles: Math.max(1, Number(source?.earshotTiles || cfgEntry?.earshotTiles) || 12) }); // Heavy blasts can carry farther than quiet tool cues.
  }

  const TOOL_CONTACT_SFX_KEYS = new Set(['dig','pick','chop','breakTree','breakRock']); // Legacy tool-action stages have an aimed contact position but do not yet pass an explicit audio emitter.
  function toolContactSfxSource(key) {
    if (!TOOL_CONTACT_SFX_KEYS.has(key)) return null;
    const target = deps?.getReticleTile?.() || window.Combat?.deps?.getReticleTile?.(); // Prefer the game's authoritative aimed tile when exposed.
    const areaId = deps?.getCurrentArea?.() || window.GridTileAccessors?.getCurrentArea?.();
    if (Number.isFinite(target?.col) && Number.isFinite(target?.row)) return objectSfxSourceAt(target.col+.5,target.row+.5,areaId);
    const debug = window.__hobunjiFurnitureDebug; // Existing mobile state bridge knows the player and world-facing action aim.
    const player = debug?.playerState, angle = Number(debug?.targetAimAngleDeg);
    if (!player || !Number.isFinite(player.x) || !Number.isFinite(player.y) || !Number.isFinite(angle)) return null; // Never invent a world origin from an ordinary UI cue.
    const radius = Number(window.SCRATCHBONES_CONFIG?.game?.input?.targeting?.orbitRadiusTiles); // The authored reticle contact radius, not an extra raycast.
    const tileSize = Math.max(1,Number(deps?.TILE)||64);
    const distance = tileSize * (Number.isFinite(radius) ? radius : .62);
    const radians = angle*Math.PI/180;
    return { x:player.x+Math.cos(radians)*distance,y:player.y+Math.sin(radians)*distance,areaId };
  }

  // tailSeconds keeps only the end of the reversed waveform (the source's loud onset), so a
  // reversed one-shot lands with its event instead of after the recording's silent decay.
  function reversedObjectBuffer(url, tailSeconds = 0) {
    const cacheKey = url + '|' + (Number(tailSeconds) || 0);
    if (reversedObjectBuffers.has(cacheKey)) return reversedObjectBuffers.get(cacheKey);
    const context = ensureCombatPositionalContext(); // Reverse playback uses the same HRTF listener and environmental wet bus as forward object sounds.
    if (!context || typeof fetch !== 'function') return null;
    const decoded = combatDecodedByUrl.get(url)?.buffer; // A preloaded original saves an extra network/decode request.
    const promise = (decoded ? Promise.resolve(decoded) : (window.FullPreloadRuntime?.fetchAsset || fetch)(url).then(response => {
      if (!response.ok) throw new Error('reversed object audio HTTP ' + response.status);
      return response.arrayBuffer();
    }).then(bytes => context.decodeAudioData(bytes))).then(buffer => {
      const frames = Number(tailSeconds) > 0 ? Math.min(buffer.length, Math.round(tailSeconds * buffer.sampleRate)) : buffer.length;
      const reversed = context.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate); // Never reverse the shared forward source in place.
      const fadeFrames = frames < buffer.length ? Math.min(frames, Math.round(.015 * buffer.sampleRate)) : 0; // No click where the trimmed swell starts.
      for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
        const input = buffer.getChannelData(channel), output = reversed.getChannelData(channel);
        for (let i = 0; i < frames; i++) output[i] = input[frames - 1 - i] * (i < fadeFrames ? i / fadeFrames : 1);
      }
      return reversed;
    }).catch(error => {
      reversedObjectBuffers.delete(cacheKey); // Retry transient decoding errors at the next blast rather than permanently muting the cue.
      combatSpatialLastError = 'reversed object SFX ' + url + ': ' + (error?.message || error);
      return null;
    });
    reversedObjectBuffers.set(cacheKey, promise);
    return promise;
  }

  function createObjectSfxAudio(url) {
    const preloaded = objectSfxPreloads.get(url); // Used to avoid a fresh network/decode start on the first tool strike.
    return trackActiveSfx(preloaded ? preloaded.cloneNode(true) : new Audio(url));
  }

  // Generic one-shot player for object/machine/UI interaction sfx (see
  // audio.objectSfx in scratchbones-config.js and
  // docs/assets/audio/sfx/README.md) — like playOneShotSfx, but
  // fallback-aware: every cfgEntry names a real recording (cfgEntry.url,
  // not committed yet — a human needs to source it) *and* a placeholder
  // that's played instead whenever the real file is missing/fails to
  // load — either a single generated cfgEntry.placeholderUrl (see
  // scripts/generate-placeholder-sfx.js), or a cfgEntry.placeholderUrls
  // array to pick a random one from (several processing sfx reuse the
  // real grasstep/gravelstep/waterstep footstep recordings this way,
  // pitched/volumed for the moment — a real recording doing double duty
  // reads better than a from-scratch synth attempt). cfgEntry.pitch is
  // an optional baseline playback-rate multiplier on top of the
  // `pitch` param, e.g. for pitching a footstep-derived placeholder
  // down into something heavier. Failures are remembered via the same
  // _audioFailedUrls/markAudioUrlFailed/audioUrlFailed bookkeeping the
  // bgm system already uses (see deps), so later calls for the same cue
  // go straight to the placeholder instead of re-attempting (and
  // re-404ing) the missing real file every time.
  // A plain <audio>.volume tops out at 1.0 (its natural recorded
  // loudness) no matter what — there's no way to make a quiet source
  // clip louder than that through the element alone. cfgEntry.gainBoost
  // (a multiplier > 1, e.g. 3 for "300% volume") routes playback
  // through the shared footstep AudioContext's GainNode instead, whose
  // gain can genuinely exceed 1.0 and amplify the source — same trick
  // playHeavyFilteredClip uses for a heavy landing thud, minus the
  // lowpass. Falls back to plain .volume (clamped to 1) if Web Audio
  // is unavailable or gainBoost isn't set.
  function playSfxAudioElement(snd, volume, gainBoost, lowpassHz = 0) {
    const filtered = Number.isFinite(lowpassHz) && lowpassHz > 0; // Only specifically authored occluded SFX (such as indoor thunder) use a low-pass.
    if (!(gainBoost > 1) && !filtered) {
      snd.volume = Math.min(1, volume);
      snd.play().catch(() => {});
      return;
    }
    let source = null; // Allows sound effects to fall back to direct output when the optional filter graph fails halfway through.
    let ctx = null; // Holds the shared audio context for the direct-output recovery path below.
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) throw new Error('no AudioContext');
      ctx = window._footstepAudioCtx || (window._footstepAudioCtx = new AudioCtx());
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      if (filtered && ctx.state !== 'running') {
        snd.volume = Math.min(1, volume); // Avoid sending the weather one-shot into a silent context on restricted mobile browsers.
        snd.play().catch(() => {});
        return;
      }
      source = ctx.createMediaElementSource(snd); // One source per one-shot; other object SFX remain on their existing transport.
      const gain = ctx.createGain(); // Applies the original loudness/boost after optional low-pass filtering.
      gain.gain.value = Math.max(0, volume * gainBoost);
      if (filtered) {
        const filter = ctx.createBiquadFilter(); // Muffles thunder without affecting unrelated game audio.
        filter.type = 'lowpass';
        filter.frequency.value = lowpassHz;
        filter.Q.value = 0.65;
        source.connect(filter).connect(gain).connect(ctx.destination);
      } else {
        source.connect(gain).connect(ctx.destination);
      }
      snd.play().catch(() => {});
    } catch (e) {
      if (source && ctx) try { source.connect(ctx.destination); } catch (_) {} // A failed optional DSP graph must not swallow weather SFX.
      snd.volume = Math.min(1, volume);
      snd.play().catch(() => {});
    }
  }

  function playObjectSfx(cfgEntry, volumeScale = 1, pitch = 1, metronomeLimitSeconds = null, source = null) {
    if (areaAudioSleeping()) return;
    const audioCfg = gameAudioConfig();
    if (audioCfg.enabled === false || !cfgEntry) return;
    if (objectSfxConfig().enabled === false) return;
    const volume = Math.max(0, Math.min(1, Number(cfgEntry.volume) || 0.8))
      * Math.max(0, Number(audioCfg.sfxVolume ?? 1)) * Math.max(0, volumeScale);
    if (volume <= 0.002) return;
    const spatial = objectSfxSpatial(source, cfgEntry); // World-owned object effects share combat's distance, elevation and camera-relative HRTF.
    if (spatial && spatial.gain <= 0.002) return; // Do not decode/play distant or different-area world events.
    const gainBoost = Number(cfgEntry.gainBoost) || 1;
    const pickPlaceholder = () => (cfgEntry.placeholderUrls?.length)
      ? cfgEntry.placeholderUrls[Math.floor(Math.random() * cfgEntry.placeholderUrls.length)]
      : cfgEntry.placeholderUrl;
    const hasPlaceholder = !!(cfgEntry.placeholderUrl || cfgEntry.placeholderUrls?.length);
    const preferReal = cfgEntry.url && !deps.audioUrlFailed(cfgEntry.url);
    const url = preferReal ? cfgEntry.url : pickPlaceholder();
    if (!url) return;
    const pitchVariance = Number(cfgEntry.pitchVarianceMul) || 0;
    const rate = Math.max(0.3, pitch * (Number(cfgEntry.pitch) || 1) * (1 + (Math.random() * 2 - 1) * pitchVariance));
    if (spatial?.position3d) {
      if (source?.reverse) {
        const reversed = reversedObjectBuffer(url, cfgEntry.reverseTailSeconds); // Kanthic keeps its authored reverse waveform, including the first (possibly loading) blast.
        if (reversed) {
          reversed.then(buffer => {
            if (introductionMix || gameAudioConfig().enabled === false || objectSfxConfig().enabled === false) return;
            if (source.areaId && source.areaId !== deps?.getCurrentArea?.()) return; // Never play a delayed decode in a different map.
            const currentSpatial = objectSfxSpatial(source, cfgEntry);
            if (buffer && currentSpatial && currentSpatial.gain > 0.002) {
              resumeCombatPositionalContext();
              if (playDecodedCombatSfx({ ...cfgEntry, url }, volume * currentSpatial.gain, rate, currentSpatial, buffer)) return;
            }
            playObjectSfx(cfgEntry, volumeScale, pitch, null, { ...source, reverse: false }); // Audible forward/native fallback when Web Audio cannot decode or start.
          });
          return;
        }
      } else {
        prepareCombatPositionalClip(url, true); // Uncached world cues become directional as soon as their waveform decodes.
        resumeCombatPositionalContext();
        const rendered = playDecodedCombatSfx({ ...cfgEntry, url }, volume * spatial.gain, rate, spatial);
        if (rendered) return rendered; // One dry HRTF route + one environmental wet send; no duplicate media-element echo.
      }
      combatSpatialFallbacks++;
      combatSpatialBackend = 'native-fallback'; // First-time decode and locked mobile browsers remain audible via the original object transport.
    }
    const snd = createObjectSfxAudio(url);
    if (Number.isFinite(metronomeLimitSeconds) && metronomeLimitSeconds > 0) {
      const metronomeDebug = lastObjectSfxKeyDebug; // Pixel Probe reports actual media start/error rather than only a successful key lookup.
      if (metronomeDebug?.metronome) {
        metronomeDebug.playbackState='requested';
        snd.addEventListener?.('playing',()=>{metronomeDebug.playbackState='playing';});
        snd.addEventListener?.('error',()=>{metronomeDebug.playbackState='error';},{once:true});
      }
      if (metronomeSfxVoice) {
        metronomeSfxVoice.pause?.();
        activeSfx.delete(metronomeSfxVoice); // A delayed 1.85-second pick tail may not mask the next quarter-note tick.
      }
      metronomeSfxVoice = snd;
      const release = () => {
        if (metronomeSfxVoice === snd) metronomeSfxVoice = null;
        snd.pause?.();
        activeSfx.delete(snd); // A short metronome transient must not leak into the introduction's one-shot registry.
      };
      snd.addEventListener?.('timeupdate', () => {
        if (Number(snd.currentTime) >= metronomeLimitSeconds) release();
      });
      snd.addEventListener?.('ended', release, {once:true});
      snd.addEventListener?.('error', release, {once:true});
    }
    snd.playbackRate = rate;
    if ('preservesPitch' in snd) snd.preservesPitch = false; // Pitched object cues (including musical ruin plates and lowered cave-collapse sounds) must actually change pitch instead of browser pitch-correction keeping every playback at the source note.
    if ('webkitPreservesPitch' in snd) snd.webkitPreservesPitch = false;
    if ('mozPreservesPitch' in snd) snd.mozPreservesPitch = false;
    if (preferReal && hasPlaceholder) {
      snd.addEventListener('error', () => {
        if (!deps.isRealMediaError(snd)) return;
        deps.markAudioUrlFailed(cfgEntry.url, 'object sfx load failed');
        if (gameAudioConfig().enabled === false) return;
        const fallback = trackActiveSfx(new Audio(pickPlaceholder()));
        fallback.playbackRate = rate;
        if ('preservesPitch' in fallback) fallback.preservesPitch = false;
        if ('webkitPreservesPitch' in fallback) fallback.webkitPreservesPitch = false;
        if ('mozPreservesPitch' in fallback) fallback.mozPreservesPitch = false;
        playSfxAudioElement(fallback, volume * (spatial?.gain ?? 1), gainBoost, Number(cfgEntry.lowpassHz) || 0);
      }, { once: true });
    }
    playSfxAudioElement(snd, volume * (spatial?.gain ?? 1), gainBoost, Number(cfgEntry.lowpassHz) || 0); // Native mobile fallback must still obey source distance.
  }

  function playObjectSfxKeyIndependentPitch(key, pitch = 1, volumeScale = 1, source = null) {
    if (areaAudioSleeping()) return false;
    const cfgEntry = objectSfxConfig()[key]; // The same configured stone recording and mixer as ordinary object SFX.
    const audioCfg = gameAudioConfig();
    if (!cfgEntry || audioCfg.enabled === false || objectSfxConfig().enabled === false) return false;
    const volume = Math.max(0, Math.min(1, Number(cfgEntry.volume) || 0.8))
      * Math.max(0, Number(audioCfg.sfxVolume ?? 1)) * Math.max(0, Number(volumeScale) || 0);
    if (volume <= 0.002) return false;
    const spatial = objectSfxSpatial(source, cfgEntry); // Size-pitched stone mechanisms retain the same 3D object origin as neutral-speed cues.
    if (spatial && spatial.gain <= 0.002) return true; // Out-of-earshot stone is valid but silent.
    const rate = Math.max(0.3, (Number.isFinite(Number(pitch)) ? Number(pitch) : 1) * (Number(cfgEntry.pitch) || 1));
    const semitones = Math.round(12 * Math.log2(rate) * 2) / 2; // Half-semitone bins reuse the independent-render cache across similarly sized stone pieces.
    const player = window.AnimalVoiceIndependentPlayback; // Reuses the game's WSOLA pitch/tempo-independent renderer; no bespoke audio engine.
    let handle = null; // Non-null means the pitch-only renderer accepted this particular stone cue.
    if (Math.abs(semitones) >= 0.05 && cfgEntry.url && !deps?.audioUrlFailed?.(cfgEntry.url) && typeof player?.playIndependent === 'function') {
      try {
        handle = player.playIndependent(cfgEntry.url, {
          tempo: 1, pitchSemitones: semitones, volume: Math.min(1, volume * (spatial?.gain ?? 1) * Math.max(1, Number(cfgEntry.gainBoost) || 1)),
          position3d: spatial?.position3d, panX: spatial?.panX, sourceActor: spatial?.sourceActor,
          extraWetBoost: spatial?.extraWetBoost, area: spatial?.areaId,
          trimSilence: false, tailPadS: 0, edgeFadeS: 0, extraWetBase: 0,
          preserveDurationOnFallback: true, // If Web Audio is locked/unavailable, never translate size into faster/slower stone travel.
        });
      } catch (_) { handle = null; }
    }
    if (!handle) playObjectSfxKey(key, volumeScale, 1, source); // Neutral fallback retains the object origin and ruin wet profile.
    const preloaded = cfgEntry.url ? objectSfxPreloads.get(cfgEntry.url) : null;
    lastObjectSfxKeyDebug = {
      key, found: true, url: cfgEntry.url || null, preloaded: !!preloaded,
      readyState: preloaded?.readyState ?? null,
      requestedPitch: rate, pitchSemitones: semitones, tempo: 1,
      pitchMode: handle ? (handle.independentPitch ? 'independent' : 'neutral-native-fallback') : 'neutral',
      atMs: Math.round(performance.now()),
    }; // Pixel Probe reports size pitch separately from real-time duration on mobile.
    return true;
  }

  function playGeneratedStoneKchunk(volume = 1, source = null) {
    if (areaAudioSleeping()) return;
    const AudioCtx=window.AudioContext||window.webkitAudioContext; // Temporary procedural completion cue; intended to be replaced by a recorded stone kchunk asset later.
    if(!AudioCtx)return false;
    try{
      const spatial=objectSfxSpatial(source,objectSfxConfig().puzzleComplete); // Procedural stone confirmation must not bypass its recorded cue's physical origin.
      if(spatial && spatial.gain<=.002)return true;
      const ctx=spatial?.position3d ? ensureCombatPositionalContext() : (playGeneratedStoneKchunk._ctx||(playGeneratedStoneKchunk._ctx=new AudioCtx()));
      if(!ctx)return false;
      ctx.resume?.();
      const now=ctx.currentTime,osc=ctx.createOscillator(),gain=ctx.createGain(),filter=ctx.createBiquadFilter();
      osc.type='square';osc.frequency.setValueAtTime(92,now);osc.frequency.exponentialRampToValueAtTime(46,now+.18);
      filter.type='lowpass';filter.frequency.value=520;
      gain.gain.setValueAtTime(.0001,now);gain.gain.exponentialRampToValueAtTime(Math.max(.0001,.16*volume*(spatial?.gain??1)),now+.012);gain.gain.exponentialRampToValueAtTime(.0001,now+.24);
      osc.connect(filter).connect(gain);
      const route=spatial?.position3d?connectCombatSpatialDry(ctx,gain,spatial):null; // Reuse the game's directional renderer instead of a second stereo implementation.
      const wet=route?window.EnvironmentalReverb?.connectWetNode?.(ctx,gain,{area:spatial.areaId,extraWet:spatial.extraWetBoost}):null;
      if(!route)gain.connect(ctx.destination);
      let finished=false;
      const handle={pause(){try{osc.stop();}catch(_){} cleanup();}};
      function cleanup(){if(finished)return;finished=true;activePositionalCombat.delete(handle);try{osc.disconnect();filter.disconnect();gain.disconnect();route?.dispose?.();wet?.send?.disconnect?.();}catch(_){}}
      osc.onended=cleanup;
      osc.start(now);osc.stop(now+.25);
      if(route)activePositionalCombat.add(handle); // Introduction can silence every world-facing one-shot, including the procedural stone layer.
      return true;
    }catch(_){return false;}
  }

  function playObjectSfxKey(key, volumeScale = 1, pitch = 1, source = null) {
    const cfgEntry = objectSfxConfig()[key]; // Resolves named UI/object/tool cues without leaking the config shape to gameplay systems.
    const origin = source || toolContactSfxSource(key); // Old tool callbacks now inherit their real reticle origin without changing action/timing APIs.
    const preloaded = cfgEntry?.url ? objectSfxPreloads.get(cfgEntry.url) : null; // Used by the mobile-readable debug snapshot below.
    lastObjectSfxKeyDebug = {
      key,
      found: !!cfgEntry,
      url: cfgEntry?.url || null,
      preloaded: !!preloaded,
      readyState: preloaded?.readyState ?? null,
      atMs: Math.round(performance.now()),
      source: origin ? { x: origin.x, y: origin.y, areaId: origin.areaId, worldY: origin.worldY ?? null, reverse: !!origin.reverse } : null, // Copyable mobile proof of a positional object cue.
    };
    if (cfgEntry) playObjectSfx(cfgEntry, volumeScale, pitch, null, origin);
    if (cfgEntry?.generatedStoneKchunk && gameAudioConfig().enabled !== false && objectSfxConfig().enabled !== false && Number(gameAudioConfig().sfxVolume ?? 1) > 0) playGeneratedStoneKchunk(Math.max(0,Number(gameAudioConfig().sfxVolume ?? 1))*Math.max(0,Number(cfgEntry.volume ?? .8))*volumeScale,origin);
  }

  // Play the original attack once; halfway through it, blend in the second copy.
  // After the intro, the final blended half repeats forever: the result matches two
  // overlapping half-offset recordings but uses one audio source and no timers.
  function crossfadedObjectLoopBuffer(url, original, ctx) {
    const cached=objectCrossfadeBuffers.get(url);
    if(cached?.original===original)return cached.buffer;
    const half=Math.floor(original.length/2),overlap=original.length-half;
    if(half<128)return null;
    const result=ctx.createBuffer(original.numberOfChannels,original.length,original.sampleRate);
    for(let channel=0;channel<original.numberOfChannels;channel++){
      const input=original.getChannelData(channel),output=result.getChannelData(channel);
      output.set(input); // Natural stone scrape onset is heard exactly once, before the first crossfade.
      for(let i=0;i<overlap;i++){
        const t=i/overlap,fade=t*t*(3-2*t); // Smoothstep fade starts at midpoint and joins seamlessly at the loop seam.
        output[half+i]=input[half+i]*(1-fade)+input[i]*fade;
      }
    }
    objectCrossfadeBuffers.set(url,{original,buffer:result});
    return result;
  }

  function startObjectSfxCrossfadeLoop(key,source=null) {
    const cfg=objectSfxConfig()[key],audioCfg=gameAudioConfig();
    if(!cfg?.url||audioCfg.enabled===false||objectSfxConfig().enabled===false||areaAudioSleeping()||source?.isLoopActive?.()===false)return null;
    const loopVolume=()=>Math.max(0,Math.min(1,Number(cfg.volume??0.8)))*Math.max(0,Number(gameAudioConfig().sfxVolume??1)); // Live mixer gain for persistent object cues.
    let volume=loopVolume();
    if(volume<=0.002||source?.areaId&&source.areaId!==deps?.getCurrentArea?.())return null;
    const url=cfg.url;
    let stopped=false,started=false,bufferSource=null,gainNode=null,route=null,native=null,waitingEntry=null,notifyReady=null;
    const handle={
      get state(){return stopped?'stopped':started?'playing':'loading';},
      get backend(){return native?'native-fallback':bufferSource?'baked-crossfade':'pending';},
      update(){
        if(gameAudioConfig().enabled===false||objectSfxConfig().enabled===false||source?.isLoopActive?.()===false||
          (source?.areaId&&source.areaId!==deps?.getCurrentArea?.())){handle.stop();return;}
        volume=loopVolume();
        if(volume<=0.002){handle.stop();return;}
        if(route?.followGain)route.followGain.unattenuatedVolume=volume;
        if(native){
          const nextVolume=Math.min(1,volume*(objectSfxSpatial(source,cfg)?.gain??1));
          if(native.volume!==nextVolume)native.volume=nextVolume;
        }
      },
      stop(){
        if(stopped)return;
        stopped=true;activeObjectCrossfadeLoops.delete(handle);activePositionalCombat.delete(handle);
        waitingEntry?.readyCallbacks?.delete(notifyReady);waitingEntry=null;
        if(native){native.pause?.();activeSfx.delete(native);native=null;}
        if(bufferSource){
          if(route)route.followGain=null; // The spatial 80ms updater must not raise the gain again during the final fade-out.
          const ctx=combatPositionalContext,at=ctx?.currentTime||0;
          try{
            gainNode?.gain?.cancelScheduledValues?.(at);
            gainNode?.gain?.setTargetAtTime?.(0,at,.035); // Short, click-free end when the statue is lifted or pressure completes.
            bufferSource.stop(at+.18);
          }catch(_){cleanup();}
        }
      },
      pause(){this.stop();}
    };
    function cleanup(){
      activeObjectCrossfadeLoops.delete(handle);activePositionalCombat.delete(handle);
      try{bufferSource?.disconnect?.();gainNode?.disconnect?.();route?.dispose?.();}catch(_){}
      bufferSource=null;gainNode=null;route=null;
    }
    function fallback(){
      if(stopped||started)return;
      if(areaAudioSleeping()||introductionMix||gameAudioConfig().enabled===false
        ||objectSfxConfig().enabled===false||source?.isLoopActive?.()===false||(source?.areaId&&source.areaId!==deps?.getCurrentArea?.())){handle.stop();return;} // Do not start a late fallback after a scene transition.
      if(typeof Audio!=='function'){handle.stop();return;}
      try{
        native=createObjectSfxAudio(url);native.loop=true;native.volume=Math.min(1,volume*(objectSfxSpatial(source,cfg)?.gain??1));
        native.addEventListener?.('error',()=>handle.stop(),{once:true});
        native.play?.().catch?.(()=>handle.stop());started=true;activeObjectCrossfadeLoops.add(handle);activePositionalCombat.add(handle); // Native loop is still owned by world-audio loading/introduction cleanup.
      }catch(error){combatSpatialLastError='object loop native: '+String(error);handle.stop();}
    }
    function begin(buffer){
      waitingEntry=null;notifyReady=null;
      if(stopped||started)return;
      if(areaAudioSleeping()||introductionMix||gameAudioConfig().enabled===false
        ||objectSfxConfig().enabled===false||source?.isLoopActive?.()===false||(source?.areaId&&source.areaId!==deps?.getCurrentArea?.())){handle.stop();return;} // Shared decoder may finish after the player left the challenge.
      const ctx=ensureCombatPositionalContext();
      if(!buffer||!ctx){fallback();return;}
      try{
        const loop=crossfadedObjectLoopBuffer(url,buffer,ctx);
        if(!loop){fallback();return;}
        resumeCombatPositionalContext();
        const spatial=objectSfxSpatial(source,cfg),factor=spatial?.gain??1;
        bufferSource=ctx.createBufferSource();bufferSource.buffer=loop;bufferSource.loop=true;
        bufferSource.loopStart=Math.floor(buffer.length/2)/buffer.sampleRate; // Skip the opening scrape on repeats, but keep it on the first play.
        bufferSource.loopEnd=buffer.length/buffer.sampleRate;
        gainNode=ctx.createGain();gainNode.gain.value=0;bufferSource.connect(gainNode);
        route=spatial?connectCombatSpatialDry(ctx,gainNode,{...spatial,
          followGain:{param:gainNode.gain,initialGain:Math.max(.001,factor),
            earshotPx:spatial.earshotPx,attenuationPower:spatial.attenuationPower,unattenuatedVolume:volume}}):null;
        if(!route)gainNode.connect(ctx.destination);
        const at=ctx.currentTime;
        gainNode.gain.setTargetAtTime(volume*factor,at,.035);
        bufferSource.onended=cleanup;
        bufferSource.start(at);started=true;activePositionalCombat.add(handle);
      }catch(error){
        combatSpatialLastError='object loop: '+String(error);
        try{bufferSource?.stop?.();}catch(_){}
        cleanup();fallback();
      }
    }
    activeObjectCrossfadeLoops.add(handle);
    activePositionalCombat.add(handle); // Pending decodes belong to the same loading/intro cleanup owner as playing spatial voices.
    const cached=combatDecodedByUrl.get(url);
    if(cached?.buffer){begin(cached.buffer);return handle;}
    prepareCombatPositionalClip(url,true); // Shared bounded decode queue; no duplicate fetch or recurring frame poll.
    const entry=combatDecodedByUrl.get(url);
    if(!entry||entry.state==='failed'||entry.state==='unsupported'){fallback();return handle;}
    waitingEntry=entry;notifyReady=begin;
    (entry.readyCallbacks||=new Set()).add(begin); // One asynchronous notification when the clip is ready.
    return handle;
  }

  function stoneBeatAudioContext() {
    if (stoneBeatContext && stoneBeatContext.state !== 'closed') return stoneBeatContext;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    try {
      stoneBeatContext = window._footstepAudioCtx || (window._footstepAudioCtx = new Ctx());
      return stoneBeatContext;
    } catch (error) {
      stoneBeatDecodeError = String(error?.message || error);
      return null;
    }
  }

  function stoneBeatAttackOffset(buffer) {
    // Remove recording/MP3 encoder leading silence, not the natural stone decay.
    // Three-millisecond pre-roll preserves a soft strike onset; never seek further than 120 ms into an authored clip.
    if (!buffer?.getChannelData || !buffer.sampleRate || !buffer.length) return 0;
    const scanEnd = Math.min(buffer.length, Math.floor(buffer.sampleRate * 0.12));
    let peak = 0; // Peak over the short leading window establishes a per-recording onset threshold.
    for (let channel = 0; channel < buffer.numberOfChannels; channel++) {
      const data = buffer.getChannelData(channel);
      for (let i = 0; i < scanEnd; i++) peak = Math.max(peak, Math.abs(data[i]));
    }
    if (peak < 0.005) return 0;
    const threshold = Math.max(0.005, peak * 0.10);
    const channels = Array.from({length:buffer.numberOfChannels}, (_, channel) => buffer.getChannelData(channel));
    for (let i = 0; i < scanEnd; i++) {
      if (channels.some(data => Math.abs(data[i]) >= threshold))
        return Math.max(0, i / buffer.sampleRate - 0.003);
    }
    return 0;
  }

  function preloadStoneBeatBuffers() {
    const context = stoneBeatAudioContext();
    const fetchFn = window.fetch || (typeof fetch === 'function' ? fetch : null);
    if (!context || !fetchFn) return;
    for (let index = 1; index <= 4; index++) {
      const url = objectSfxConfig()['stoneBeat' + index]?.url; // Same manifest as native fallback and existing tool SFX tests.
      if (!url || stoneBeatDecoded.has(url) || stoneBeatDecoding.has(url)) continue;
      const pending = Promise.resolve().then(async () => {
        const response = await fetchFn(url);
        if (!response?.ok) throw Error('Stonebeat HTTP ' + (response?.status ?? 'unavailable'));
        const bytes = await response.arrayBuffer();
        const buffer = await new Promise((resolve, reject) => {
          let settled = false; // Some Safari decoders call the callbacks and return a Promise; settle only once.
          const success = value => { if (!settled) { settled = true; resolve(value); } };
          const failure = error => { if (!settled) { settled = true; reject(error); } };
          try {
            const result = context.decodeAudioData(bytes.slice(0), success, failure);
            result?.then?.(success, failure);
          } catch (error) { failure(error); }
        });
        stoneBeatDecoded.set(url, { buffer, offset:stoneBeatAttackOffset(buffer) });
      }).catch(error => {
        stoneBeatDecodeError = url + ': ' + String(error?.message || error);
        window.__farmLog?.('[stonebeat] ' + stoneBeatDecodeError, 'warn');
      }).finally(() => stoneBeatDecoding.delete(url));
      stoneBeatDecoding.set(url, pending);
    }
  }

  function cancelObjectSfxMetronome() {
    for (const timer of stoneBeatFallbackTimers) clearTimeout(timer);
    stoneBeatFallbackTimers.clear();
    const now = performance.now();
    for (const entry of stoneBeatScheduled) {
      if (entry.whenMs <= now + 2) continue; // A sounded beat retains its natural tail; only pending strikes are cancelled.
      try { entry.source.stop(); } catch (_) {}
      stoneBeatScheduled.delete(entry);
    }
  }

  function stoneBeatDebugSnapshot() {
    return {
      backend:stoneBeatContext?.state === 'running' ? 'web-audio' : 'native-fallback',
      decoded:stoneBeatDecoded.size,decoding:stoneBeatDecoding.size,
      voices:stoneBeatScheduled.size,fallbackQueued:stoneBeatFallbackTimers.size,
      lastError:stoneBeatDecodeError,lookaheadMs:STONEBEAT_LOOKAHEAD_MS,
    };
  }

  function playObjectSfxKeyMetronome(volumeScale = 1, beatIndex = 0, whenMs = null, pitchSemitones = 0) {
    if (areaAudioSleeping()) return false;
    const beat = Number.isFinite(beatIndex) ? ((Math.trunc(beatIndex) % 4 + 4) % 4) + 1 : 1;
    const key = 'stoneBeat' + beat;
    const semitones = Number.isFinite(pitchSemitones) ? Math.max(-24,Math.min(24,pitchSemitones)) : 0; // A separate +9-stonebeat percussion hit uses the same recorder and scheduler.
    const pitchRate = Math.pow(2,semitones/12); // Web Audio adjusts pitch at onset; only this percussive hit has a shorter decay.
    const cfgEntry = objectSfxConfig()[key];
    const audioCfg = gameAudioConfig();
    if (!cfgEntry?.url || audioCfg.enabled === false || objectSfxConfig().enabled === false ||
      Number(audioCfg.sfxVolume ?? 1) <= 0) {
      lastObjectSfxKeyDebug = {key,found:!!cfgEntry,url:cfgEntry?.url||null,metronome:true,playbackState:'unavailable'};
      return false;
    }
    const preloaded = objectSfxPreloads.get(cfgEntry.url);
    const targetMs = Number.isFinite(whenMs) ? whenMs : performance.now(); // Absolute monotonic deadline from the very same clock as the glyph judge.
    const context = stoneBeatAudioContext();
    const clip = stoneBeatDecoded.get(cfgEntry.url);
    if (!clip && !stoneBeatDecoding.has(cfgEntry.url)) preloadStoneBeatBuffers();
    if (context?.state === 'suspended') context.resume?.().catch(error => {
      stoneBeatDecodeError = String(error?.message || error);
    });
    const baseDebug = {
      key,found:true,url:cfgEntry.url,preloaded:!!preloaded,readyState:preloaded?.readyState ?? null,
      metronome:true,beat,pitchSemitones:semitones,playbackRate:pitchRate,scheduledAtMs:targetMs,lookaheadMs:STONEBEAT_LOOKAHEAD_MS,
      decoded:!!clip,atMs:Math.round(performance.now()),
    };
    if (clip && context?.state === 'running') {
      try {
        const volume = Math.max(0,Math.min(1,Number(cfgEntry.volume)||.8))
          * Math.max(0,Number(audioCfg.sfxVolume??1)) * Math.max(0,Number(volumeScale)||0);
        const source = context.createBufferSource(); // Independent voice for every quarter-note, including successive repetitions of one sample.
        const gain = context.createGain();
        const startAt = context.currentTime + Math.max(0,(targetMs-performance.now())/1000);
        source.buffer = clip.buffer;
        source.playbackRate.value = pitchRate; // Numbered metronome ticks remain untouched; the +9-st percussion retains its precise onset.
        gain.gain.setValueAtTime(Math.max(0,Math.min(1,volume)),startAt);
        source.connect(gain).connect(context.destination);
        const entry = { source, whenMs:targetMs }; // Used to cancel only not-yet-sounded events on plate release.
        stoneBeatScheduled.add(entry);
        source.onended = () => {
          stoneBeatScheduled.delete(entry);
          try { source.disconnect();gain.disconnect(); } catch (_) {}
        };
        source.start(startAt,clip.offset);
        lastObjectSfxKeyDebug = {...baseDebug,oneVoice:false,backend:'web-audio',playbackState:'scheduled',attackOffsetMs:Math.round(clip.offset*1000),startAt};
        return true;
      } catch (error) {
        stoneBeatDecodeError = String(error?.message || error); // Native audio is still available if a mobile AudioContext graph fails.
      }
    }
    const fallback = () => {
      if (gameAudioConfig().enabled === false || objectSfxConfig().enabled === false) return;
      playObjectSfx(cfgEntry,volumeScale,pitchRate,semitones===0?3:null); // The pitched percussion gets an independent native voice instead of cutting off the numbered metronome.
    };
    const remainingMs = targetMs - performance.now();
    if (remainingMs > 4) {
      const timer = setTimeout(() => {stoneBeatFallbackTimers.delete(timer);fallback();},remainingMs);
      stoneBeatFallbackTimers.add(timer);
      lastObjectSfxKeyDebug = {...baseDebug,oneVoice:semitones===0,maxDurationSec:semitones===0?3:null,backend:'native-fallback',playbackState:'queued'};
    } else {
      lastObjectSfxKeyDebug = {...baseDebug,oneVoice:semitones===0,maxDurationSec:semitones===0?3:null,backend:'native-fallback',playbackState:'requested'};
      fallback();
    }
    return true;
  }
  // AlchemyFlasks emits semantic events and never imports AudioSystem. This
  // adapter is the only place that resolves those placeholders to ordinary
  // object-SFX keys, so adding real recordings later is a config-only change.
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('hobunji-flask-sfx', event => {
      const detail = event?.detail || {}; // Semantic flask phase and optional world context.
      const cueMap = gameAudioConfig().alchemyFlasks || {}; // Configured phase/cue-ID -> objectSfx key mapping.
      const configuredKey = cueMap[detail.cue] || cueMap[detail.cueId]; // Supports concise phase names or stable exported cue IDs.
      if (configuredKey) playObjectSfxKey(configuredKey);
      window.__farmLog?.(`[alchemy-flask-sfx] ${detail.cueId || detail.cue || 'unknown'}${configuredKey ? ` -> ${configuredKey}` : ' (placeholder)'}`, 'alchemy');
    });
  }

  function objectSfxDebugSnapshot() {
    return {
      last: lastObjectSfxKeyDebug ? { ...lastObjectSfxKeyDebug } : null,
      crossfadeLoops:{active:activeObjectCrossfadeLoops.size,cached:objectCrossfadeBuffers.size,backend:'single-source-baked-crossfade-with-intro'},
      preloads: [...objectSfxPreloads.entries()].map(([url, snd]) => ({
        key: snd.dataset.objectSfxKey || '?',
        url,
        readyState: snd.readyState,
        networkState: snd.networkState,
      })),
    };
  }

  // Creature combat cues share the same three-dimensional earshot as NPC
  // vocalizations. A cliff's vertical separation must count as distance.
  function playCreatureSfxAt(c, cfgEntry, pitch) {
    if (!cfgEntry || !c || c.areaId !== deps?.getCurrentArea?.()) return;
    const spatial = combatAudioSpatial(c, { earshotTiles: 9 });
    if (spatial.gain <= 0.002) return;
    playOneShotSfx(cfgEntry, spatial.gain, pitch, spatial);
  }

  // Species-keyed pitch lets every creature reuse the same bark asset
  // (only one exists today) while still sounding distinct — alpha
  // gar-wolf pitched down, dabinggi-hound pitched up, relative to the
  // plain gar-wolf's neutral pitch. Future creatures/attacks can add
  // their own url+species entry without touching this function.
  function playCreatureBark(c) {
    window.CoopCombat?.noteSound('playCreatureBark', c?.areaId, arguments);
    if (c?.creatureKey === 'honeyfuzzle') return; // Block legacy warning/growl fallback: the positional hive buzz is its only voice.
    const cfg = combatSfxConfig().creatureBark;
    const speciesCfg = cfg?.species?.[c.creatureKey];
    playCreatureSfxAt(c, speciesCfg?.url ? { ...cfg, ...speciesCfg } : cfg, Number(speciesCfg?.pitch) || 1);
  }

  const ANIMAL_VOICE_POOLS = Object.freeze({
    'dabinggi-hound': Object.freeze(['assets/audio/sfx/sfx_dabinggi-hound1.ogg', 'assets/audio/sfx/sfx_dabinggi-hound2.ogg']),
    drenkirra: Object.freeze(['assets/audio/sfx/sfx_drenkirra1.ogg', 'assets/audio/sfx/sfx_drenkirra2.ogg']),
    'gar-wolf': Object.freeze(['assets/audio/sfx/sfx_gar-wolf1.ogg', 'assets/audio/sfx/sfx_gar-wolf2.ogg']),
    grehlr: Object.freeze(['assets/audio/sfx/sfx_grehlr1.ogg', 'assets/audio/sfx/sfx_grehlr2.ogg']),
    nelk: Object.freeze(['assets/audio/sfx/sfx_nelk1.ogg']),
    uumkaoii: Object.freeze(["assets/audio/sfx/sfx_uumkao'ii1.ogg", "assets/audio/sfx/sfx_uumkao'ii2.ogg"]),
  });

  function animalVoiceSpeciesKey(c) {
    const raw = String(c?.creatureKey || c?.animalKey || c?.speciesKey || c?.species || c?.def?.key || '').toLowerCase();
    if (raw.includes('dabinggi')) return 'dabinggi-hound';
    if (raw.includes('gar-wolf')) return 'gar-wolf';
    if (raw.includes('grehlr')) return 'grehlr';
    if (raw.includes('drenkirra')) return 'drenkirra';
    if (raw.includes('uumkao')) return 'uumkaoii';
    if (raw.includes('nelk')) return 'nelk';
    return raw;
  }

  function hasAnimalVoice(c) {
    if (ANIMAL_VOICE_POOLS[animalVoiceSpeciesKey(c)]?.length) return true;
    const profile = window.AnimalVocalizations?.profileForDebug?.(c); // The cached authored profile owns voices for species added after the legacy pools.
    return !!(profile?.chatter?.allowedClips?.length
      || profile?.warning?.allowedClips?.length || profile?.growl?.allowedClips?.length
      || profile?.exertion?.allowedClips?.length); // A future mount-only species still qualifies for its independently authored exertion voice.
  }

  function animalVoicePool(c, opts) {
    if (Array.isArray(opts.allowedClips)) return opts.allowedClips; // An explicitly empty list is an intentional silence request.
    const authored = window.AnimalVocalizations?.profileForDebug?.(c)?.[opts.meaning || 'chatter']?.allowedClips; // Semantic requests and direct calls share authored profile selection.
    if (Array.isArray(authored) && authored.length) return authored;
    return ANIMAL_VOICE_POOLS[animalVoiceSpeciesKey(c)]; // Empty/default authored profiles must not mask existing legacy species recordings.
  }

  function preloadAnimalVoices() {
    if (typeof Audio !== 'function') return;
    for (const urls of Object.values(ANIMAL_VOICE_POOLS)) for (const url of urls) {
      if (animalVoicePreloads.has(url)) continue;
      const snd = new Audio();
      snd.preload = 'auto';
      snd.src = url;
      // Assigning src with preload=auto is enough to begin browser fetching;
      // avoid an extra load() restart while startup is also priming tool SFX.
      animalVoicePreloads.set(url, snd);
    }
  }

  function disablePitchPreservation(snd) {
    try { snd.preservesPitch = false; } catch (_) {}
    try { snd.mozPreservesPitch = false; } catch (_) {}
    try { snd.webkitPreservesPitch = false; } catch (_) {}
  }

  // How much extra reverb-send "wet" a call gains by the time it's a full
  // chunk away, on top of animal-voice-independent-playback.js's fixed
  // ANIMAL_EXTRA_WET baseline — direct sound attenuates with distance much
  // faster than reflected/reverberant sound does, so a distant jungle call
  // reads as proportionally more echo, not just quieter.
  const ANIMAL_VOICE_DISTANT_EXTRA_WET_MAX = 0.16;

  // Directional/echo spatialization for a creature's vocalization — this
  // module's own playAnimalVoiceUtterance below only ever renders a plain
  // HTMLAudioElement with a distance-derived volume, no panning or reverb
  // graph of its own (see its comment). js/animal-voice-independent-
  // playback.js's WebAudio render path is what actually applies these:
  // panX through a StereoPannerNode, extraWetBoost added on top of its
  // fixed ANIMAL_EXTRA_WET reverb send — "even if too far to render in
  // detail, still originate the sound from the right direction, and sound
  // farther away/more echoey the farther it actually is."
  //
  // All combat sources use the camera-relative basis rather than a fixed world-X pan.
  // Front/back and height remain available even while the orbiting camera turns.
  // Read the same rendered terrain/actor height used by ranged combat.
  // The caller supplies world Y (Three.js units); map x/y remain pixels.
  function audioActorWorldY(actor) {
    if (!actor || !deps) return null;
    if (typeof actor.worldY === 'number' && Number.isFinite(actor.worldY)) return actor.worldY; // Static furniture/explosions supply their exact floor or platform elevation.
    const explicitY = actor.avatarRef?.group?.position?.y ?? actor.root?.position?.y;
    if (typeof explicitY === 'number' && Number.isFinite(explicitY)) return explicitY;
    const sampled = deps.getActorWorldY?.(actor);
    if (typeof sampled === 'number' && Number.isFinite(sampled)) return sampled;
    if (!Number.isFinite(actor.x) || !Number.isFinite(actor.y)) return null;
    const surface = deps.worldSurfaceY?.(actor.x, actor.y);
    return typeof surface === 'number' && Number.isFinite(surface) ? surface : null;
  }

  function acousticPosition3D(c) {
    if (!deps?.player || !Number.isFinite(c?.x) || !Number.isFinite(c?.y)) return null;
    const tileSize = Math.max(1, deps.TILE || 64); // World Y already uses tile-sized world units.
    const dx = (c.x - deps.player.x) / tileSize; // Source displacement on world X.
    const dy = (audioActorWorldY(c) ?? 0) - (audioActorWorldY(deps.player) ?? 0); // Real height difference, negative for the bottom of a ravine.
    const dz = (c.y - deps.player.y) / tileSize; // Source displacement on world Z (gameplay's second coordinate is named y).
    const camera = deps.camera;
    camera?.updateMatrixWorld?.();
    const m = camera?.matrixWorld?.elements;
    if (m && m.length >= 16 && [m[0],m[1],m[2],m[4],m[5],m[6],m[8],m[9],m[10]].every(Number.isFinite)) {
      return {
        x: dx*m[0] + dy*m[1] + dz*m[2], // Camera right, independent of character facing and third-person camera offset.
        y: dx*m[4] + dy*m[5] + dz*m[6], // Camera up, retaining vertical origin information.
        z: dx*m[8] + dy*m[9] + dz*m[10], // Camera rear; negative Z is in front of the listener.
      };
    }
    return { x: dx, y: dy, z: dz }; // Stable world-axis fallback for tests/editor previews without a Three.js camera.
  }

  function acousticVerticalSeparationPx(c) {
    const sourceY = audioActorWorldY(c);
    const listenerY = audioActorWorldY(deps?.player);
    return sourceY == null || listenerY == null ? 0 : Math.abs(sourceY - listenerY) * deps.TILE;
  }

  function animalVoiceAcousticDistancePx(c, opts = {}) {
    const overridePx = Number(opts?.acousticDistancePx); // Authored emitters (Banubu) already supply a complete elevation-aware distance.
    if (Number.isFinite(overridePx) && overridePx >= 0) return overridePx;
    if (!deps?.player || !Number.isFinite(c?.x) || !Number.isFinite(c?.y)) return 0;
    return Math.hypot(c.x - deps.player.x, c.y - deps.player.y, acousticVerticalSeparationPx(c));
  }

  function creatureAudioSpatial(c, opts = {}) {
    if (!deps?.player || !Number.isFinite(c?.x) || !Number.isFinite(c?.y)) return { panX: 0, extraWetBoost: 0, distance: 0, verticalDistancePx: 0 };
    const distance = animalVoiceAcousticDistancePx(c, opts); // True 3D distance makes the bottom of a ravine sound below/far away, not beside the listener.
    const position3d = acousticPosition3D(c);
    const panX = position3d ? Math.max(-1, Math.min(1, position3d.x / Math.max(1, Math.hypot(position3d.x, position3d.z) * 0.6))) : 0; // Stereo fallback follows the camera, not fixed world X.
    const chunkPx = (window.WildernessChunks?.constants?.CHUNK_TILES || 16) * deps.TILE;
    const wetT = Math.max(0, Math.min(1, distance / Math.max(1, chunkPx)));
    return { panX, position3d, sourceActor: c, extraWetBoost: wetT * ANIMAL_VOICE_DISTANT_EXTRA_WET_MAX, distance,
      verticalDistancePx: acousticVerticalSeparationPx(c) };
  }

  // Weapon/impact cues and humanoid grunts must share the same source-based
  // distance curve. Expose gain separately: native combat SFX cannot reliably
  // use MediaElementSource panners on all supported mobile browsers.
  function distanceAttenuation(distance, rangePx, power = 1.5) {
    const linear = Math.max(0, 1 - distance / rangePx); // Shared initial and moving-source falloff; large wingbeats skip the exponent.
    return power === 1 ? linear : Math.pow(linear, power);
  }
  function instrumentMusicGain(source) {
    if (!deps?.player || !Number.isFinite(source?.x) || !Number.isFinite(source?.y)) return 0;
    if ((source.areaId || source.area) !== deps.getCurrentArea?.()) return 0;
    const rangePx = deps.TILE * 24; // Live instruments carry farther than speech or a single footfall.
    return distanceAttenuation(animalVoiceAcousticDistancePx(source), rangePx, 1.5);
  }
  function combatAudioSpatial(c, opts = {}) {
    const spatial = creatureAudioSpatial(c, opts);
    const earshotTiles = Math.max(1, Number(opts.earshotTiles) || 12); // Voices can carry farther than short weapon impacts.
    const rangePx = Math.max(1, (deps?.TILE || 64) * earshotTiles);
    const power = Math.max(1, Number(opts.power) || 1.5); // More depth contrast than a flat linear volume ramp.
    const validPosition = Number.isFinite(c?.x) && Number.isFinite(c?.y);
    const otherArea = (c?.areaId || c?.area) && c.areaId !== deps?.getCurrentArea?.() && c.area !== deps?.getCurrentArea?.();
    const gain = otherArea ? 0 : validPosition ? distanceAttenuation(spatial.distance, rangePx, power) : 1;
    const result = { ...spatial, gain, earshotPx: rangePx, attenuationPower: power, areaId: c?.areaId || c?.area || deps?.getCurrentArea?.() };
    if (validPosition) {
      lastCombatSpatialDebug = {
        source: c?.id || c?.npcId || c?.name || c?.creatureKey || 'world impact',
        area: c?.areaId || c?.area || null,
        horizontalTiles: Math.hypot(c.x - deps.player.x, c.y - deps.player.y) / (deps.TILE || 64),
        verticalTiles: spatial.verticalDistancePx / (deps.TILE || 64),
        distanceTiles: spatial.distance / (deps.TILE || 64),
        gain: Number(gain.toFixed(3)),
        panX: Number(spatial.panX.toFixed(3)), position3d: spatial.position3d, // Verifies left/right and vertical origin directly on mobile.
      };
    }
    return result;
  }

  // A zone that was just entered is still doing its own expensive
  // synchronous work (chunk build-out, den/nest-pack spawning) — an animal
  // call landing in that same window means paying for a full decode+WSOLA
  // render+WebAudio-graph (see animal-voice-independent-playback.js) right
  // on top of it. Suppressing calls for a few seconds after each area
  // change costs nothing perceptible (wildlife wasn't audible yet anyway
  // at the old close-range earshot either) and keeps that startup window
  // free of extra main-thread contention. Tracked here, not via a
  // WildlifeSpawn.onZoneEntered hook, so it applies to every area (farm/
  // town/caverns too), not just wilderness zones with den packs.
  const ZONE_ENTRY_VOICE_GRACE_MS = 4000;
  let _voiceGraceArea = null;
  let _voiceGraceUntilMs = 0;
  function zoneEntryVoiceGraceActive(areaId) {
    const now = Date.now();
    if (areaId !== _voiceGraceArea) {
      _voiceGraceArea = areaId;
      _voiceGraceUntilMs = now + ZONE_ENTRY_VOICE_GRACE_MS;
    }
    return now < _voiceGraceUntilMs;
  }

  // Low-level renderer only: the vocal coordinator decides what a call
  // means and when each utterance is due; AudioSystem resolves the asset,
  // distance mix, tempo/pitch playback, and browser Audio lifecycle.
  function playAnimalVoiceUtterance(c, opts = {}) {
    if (areaAudioSleeping()) return false;
    if (animalVoiceSpeciesKey(c) === 'honeyfuzzle') return false; // Direct callers also cannot trigger honeyfuzzle utterances; buzzing is handled separately.
    const pool = animalVoicePool(c, opts); // Authored species must pass the native preparation gate before independent tempo/pitch playback can start.
    if (!pool?.length || !deps || c?.areaId !== deps.getCurrentArea()) return false;
    const audioCfg = gameAudioConfig();
    if (audioCfg.enabled === false || combatSfxConfig().enabled === false) return false;
    if (zoneEntryVoiceGraceActive(c.areaId)) return false;
    const earshot = deps.TILE * Math.max(1, Number(opts.earshotTiles) || 16);
    const distance = animalVoiceAcousticDistancePx(c, opts); // Optional override lets authored fixed emitters include vertical separation without changing ordinary creature calls.
    if (distance > earshot) return false;
    const clip = pool[Math.floor(Math.random() * pool.length)]; // Authored filenames live in the shared utterance library; legacy pools already contain paths.
    const url = clip.includes('/') ? clip : `assets/audio/sfx/utterances/${clip}`; // Used for preloaded/native preparation and as the direct playback fallback.
    const preload = animalVoicePreloads.get(url);
    const snd = trackActiveSfx(preload?.cloneNode?.(true) || new Audio(url));
    disablePitchPreservation(snd);
    const falloff = Math.max(0, 1 - distance / earshot);
    const baseVolume = Number.isFinite(Number(opts.volume)) ? Number(opts.volume) : 0.7;
    snd.volume = Math.max(0, Math.min(1, baseVolume * Math.max(0, Number(audioCfg.sfxVolume ?? 1)) * falloff));
    if (snd.volume <= 0.002) return false;
    const rate = Math.max(0.35, Math.min(2, Number(opts.rate)) || 1);
    snd.playbackRate = rate;
    const contour = Array.isArray(opts.rateContour)
      ? opts.rateContour.map(v => Math.max(0.35, Math.min(2, Number(v) || rate))) : null;
    if (contour?.length >= 2) {
      const segmentMs = 260;
      contour.slice(1).forEach((nextRate, i) => setTimeout(() => {
        if (!snd.ended && !snd.paused) snd.playbackRate = nextRate;
      }, segmentMs * (i + 1)));
    }
    let startNotified = false; // Used by both `playing` and play() resolution so mobile/browser event differences still emit exactly one visual beat.
    const notifyStarted = () => {
      if (startNotified) return;
      startNotified = true;
      opts.onStarted?.();
    };
    snd.addEventListener?.('playing', notifyStarted, { once: true });
    const playResult = snd.play();
    if (playResult?.then) playResult.then(notifyStarted).catch(() => {});
    return true;
  }

  // Treasure discovery is a player-facing alert, not a combat bark. It needs
  // a little more reach and headroom than the ordinary creature sound: a
  // companion can notice a site several tiles away, while the normal bark's
  // nine-tile falloff would make that notification effectively silent at the
  // exact range where the hint is useful. The gain boost is intentionally
  // scoped to this cue so routine combat audio keeps its authored mix.
  function playCreatureTreasureAlert(c) {
    const cfg = combatSfxConfig().creatureBark;
    if (!cfg || !deps || c?.areaId !== deps.getCurrentArea()) return;
    const spatial = combatAudioSpatial(c, { earshotTiles: 12 }); // Alerts share the caller's 3D origin, including ravine elevation and camera direction.
    const distance = spatial.distance;
    const earshot = deps.TILE * 12;
    if (distance > earshot) return;
    const speciesCfg = cfg.species?.[c.creatureKey] || {};
    const falloff = 0.42 + 0.58 * Math.max(0, 1 - distance / earshot);
    const alertCfg = {
      ...cfg,
      ...speciesCfg,
      volume: Math.min(1, (Number(cfg.volume) || 0.8) * 1.15),
      gainBoost: Math.max(1.8, Number(cfg.gainBoost) || 1),
    };
    playOneShotSfx(alertCfg, falloff, Number(speciesCfg.pitch) || 1, spatial);
  }

  function playCreatureClawHit(c) {
    window.CoopCombat?.noteSound('playCreatureClawHit', c?.areaId, arguments);
    playCreatureSfxAt(c, combatSfxConfig().creatureClawHit, 1);
  }

  function recordCombatSfx(key, cfgEntry, detail = null) {
    const pool = cfgEntry?.url ? combatSfxPreloads.get(cfgEntry.url) : null;
    const preloaded = pool?.[0] || null;
    lastCombatSfxDebug = {
      key, detail, url: cfgEntry?.url || null, preloaded: !!pool?.length,
      readyState: preloaded?.readyState ?? null, atMs: Math.round(performance.now()),
    };
  }

  // Combo steps are zero-based and map exactly to swing files 1/2/3.
  // Every other melee attack deliberately chooses one of the three anew.
  function playWeaponSlashSfx(pitch, comboStep, attacker = null) {
    window.CoopCombat?.noteSound('playWeaponSlashSfx', (attacker || deps?.player)?.areaId || deps?.getCurrentArea?.(), arguments);
    const step = Number.isInteger(comboStep) && comboStep >= 0 && comboStep < 3
      ? comboStep : Math.floor(Math.random() * 3);
    const key = `weaponSwing${step + 1}`;
    const cfgEntry = combatSfxConfig()[key];
    const spatial = attacker && attacker !== deps?.player ? combatAudioSpatial(attacker, { earshotTiles: 9 }) : null;
    if (spatial && spatial.gain <= 0.002) return;
    recordCombatSfx(key, cfgEntry, { comboStep: Number.isInteger(comboStep) ? comboStep : null, gain: spatial?.gain ?? 1 });
    playOneShotSfx(cfgEntry, spatial?.gain ?? 1, pitch, spatial);
  }

  // Sized impact sound for any WEAPON hit landing (player Combo/Quick Attack/
  // Charged Breaker/Counter Shield riposte, or a bandit's own mirror of
  // the same abilities) -- distinct from playCreatureClawHit, which
  // stays wildlife-bite-only. tag is the attacker's own weapon dmgType
  // ('sharp'/'blunt', already threaded through every one of those
  // abilities' damageCreature/damagePlayer calls as dmgOpts.tag), not
  // the target's -- "chosen based on the attacker's weapon" per design.
  // Takes a plain x/y/areaId instead of a creature-shaped object so it
  // works equally for a bandit attacker (which has all three already)
  // and the player attacker (which has no .areaId field of its own --
  // see combat-core.js's deps.getCurrentArea()). size is authored by the
  // attack: combos use small/medium/large, while huge stays reserved for
  // true heavy strikes and quick attacks that earned their condition bonus.
  // Impact positions are static, but their elevation must come from the struck actor
  // or projectile contact rather than the terrain underneath a stacked ruin floor.
  function impactSpatial(x, y, areaId, origin = null) {
    const source = { x, y, areaId }; // Static world position retained for the lifetime of this one-shot.
    const authoredY = Number.isFinite(origin) ? origin : origin && typeof origin === 'object' ? audioActorWorldY(origin) : null; // Prefer the actual contact height.
    source.worldY = authoredY ?? audioActorWorldY(source); // Snapshot the legacy terrain fallback once too, avoiding repeated surface sampling.
    return combatAudioSpatial(source, { earshotTiles: 9 });
  }

  function playWeaponHitSfx(tag, x, y, areaId, pitch, size = 'medium', transposeNative = false, origin = null) {
    window.CoopCombat?.noteSound('playWeaponHitSfx', areaId, arguments);
    const listenerArea = deps?.getCurrentArea?.(); // Keep remote-area combat from leaking into the local listener.
    const normalizedSize = ['small', 'medium', 'large', 'huge'].includes(size) ? size : 'medium';
    const family = tag === 'blunt' ? 'Blunt' : 'Sharp';
    const key = `weaponHit${family}${normalizedSize[0].toUpperCase()}${normalizedSize.slice(1)}`;
    const cfgEntry = combatSfxConfig()[key];
    const report = lastWeaponImpactDebug = { key, areaId, listenerArea, x, y, atMs: Math.round(performance.now()), status: 'requested' }; // One bounded event record, including silent attempts.
    if (!deps || areaId !== listenerArea) { report.status = 'other-area'; return; }
    if (!Number.isFinite(x) || !Number.isFinite(y)) { report.status = 'invalid-position'; return; }
    if (!cfgEntry?.url) { report.status = 'missing-cue'; return; }
    const spatial = impactSpatial(x, y, areaId, origin);
    report.gain = spatial.gain;
    report.worldY = spatial.sourceActor?.worldY ?? null;
    report.verticalTiles = spatial.verticalDistancePx / (deps.TILE || 64);
    if (spatial.gain <= 0.002) { report.status = 'out-of-earshot'; return; }
    if (areaAudioSleeping()) { report.status = 'area-loading'; return; }
    recordCombatSfx(key, cfgEntry, { tag: family.toLowerCase(), size: normalizedSize, ...(transposeNative ? { impact: true, requestedPitch: pitch } : {}) });
    const handle = playOneShotSfx(cfgEntry, spatial.gain, pitch, spatial, transposeNative); // A native request is not proof the browser played the sound.
    report.status = !handle ? 'mix-suppressed' : activePositionalCombat.has(handle) ? 'decoded-start' : 'native-request';
  }

  // Environmental impacts reuse the existing hit/ignition recordings and spatial audio.
  function playCollisionImpactSfx(cue, x, y, areaId, worldY = null) {
    if (!deps || !Number.isFinite(x) || !Number.isFinite(y) || !areaId || areaId !== deps.getCurrentArea()) return;
    if (gameAudioConfig().enabled === false || combatSfxConfig().enabled === false) return; // Every impact is combat feedback, including the reused object ignition cue.
    if (cue === 'fire') {
      const source = { x, y, areaId, worldY, earshotTiles: 9 }; // Actor gameplay coordinates, not Three.js world units.
      playObjectSfxKey('igniteLarge', 1, 0.65, source); // Fire keeps its deep collision transposition.
    } else if (cue === 'sharp' || cue === 'blunt') {
      // Impact-triggered sharp/blunt hits play exactly -12 semitones
      // (playbackRate 0.5); ordinary weapon hits keep their authored pitch.
      playWeaponHitSfx(cue, x, y, areaId, 0.5, 'medium', true, worldY);
    }
  }

  function playQuickAttackBonusSfx(x, y, areaId, origin = null) {
    window.CoopCombat?.noteSound('playQuickAttackBonusSfx', areaId, arguments);
    if (areaId !== deps?.getCurrentArea?.()) return;
    const cfgEntry = combatSfxConfig().quickAttackBonusSlash; // One semantic anime-slash cue for player and all NPC conditional quick hits.
    if (!cfgEntry) return;
    const spatial = impactSpatial(x, y, areaId, origin);
    if (spatial.gain <= 0.002) return;
    recordCombatSfx('quickAttackBonusSlash', cfgEntry, { conditional: true });
    playOneShotSfx(cfgEntry, spatial.gain, 1, spatial);
  }

  function playComboFinisherBonusSfx(x, y, areaId, origin = null) {
    window.CoopCombat?.noteSound('playComboFinisherBonusSfx', areaId, arguments);
    if (areaId !== deps?.getCurrentArea?.()) return;
    const audioCfg = gameAudioConfig(); // Matches Quick Attack's global and combat-SFX mute switches.
    if (audioCfg.enabled === false || combatSfxConfig().enabled === false) return;
    const cfgEntry = combatSfxConfig().quickAttackBonusSlash; // Same authored anime-slash file, separate finisher treatment.
    if (!cfgEntry?.url) return;
    const spatial = impactSpatial(x, y, areaId, origin); // Identical earshot/panning to an ordinary Quick Attack bonus.
    if (spatial.gain <= 0.002) return;
    const configuredVolume = Number(cfgEntry.volume); // Respect an explicitly muted slash asset as well as ordinary authored levels.
    const baseVolume = Number.isFinite(configuredVolume) ? Math.max(0, Math.min(1, configuredVolume)) : 0.8; // Matches the existing default for absent SFX volume.
    const configuredSfxVolume = Number(audioCfg.sfxVolume ?? 1); // Runtime master SFX mix, validated before multiplying the positional gain.
    const volume = baseVolume * (Number.isFinite(configuredSfxVolume) ? Math.max(0, configuredSfxVolume) : 1)
      * spatial.gain * COMBO_FINISHER_SLASH_VOLUME; // Both hits use 80% of the normal slash volume, preserving distance attenuation.
    if (volume <= 0.002) return;
    const entry = combatDecodedByUrl.get(cfgEntry.url); // Reads the shared preload cache, not a second fetch/decode pipeline.
    if (entry?.buffer) prepareComboFinisherSlashClips(entry);
    else prepareCombatPositionalClip(cfgEntry.url, true);
    resumeCombatPositionalContext();
    const clips = comboFinisherSlashSource === entry?.buffer ? comboFinisherSlashClips : null; // No stale render may play after the underlying asset changes.
    const ctx = combatPositionalContext; // Sample-accurate start times are available only when the Web Audio route is running.
    if (ctx?.state === 'running' && clips?.length === 2 && clips.every(clip => clip?.buffer && clip.durationS > 0)) {
      const startAt = ctx.currentTime + 0.005; // Short scheduling lead prevents audible gaps on mobile.
      const first = playDecodedCombatSfx(cfgEntry, volume, clips[0].playbackRate, spatial, clips[0].buffer, startAt);
      const second = first && playDecodedCombatSfx(cfgEntry, volume, clips[1].playbackRate, spatial, clips[1].buffer, startAt + clips[0].durationS); // Second starts exactly as the first finishes.
      if (first && second) {
        recordCombatSfx('comboFinisherDoubleSlash', cfgEntry, { tempo: COMBO_FINISHER_SLASH_TEMPO, semitones: COMBO_FINISHER_SLASH_PITCHES, volumeScale: COMBO_FINISHER_SLASH_VOLUME, backend: 'independent-WSOLA' });
        return;
      }
      first?.pause?.();
      second?.pause?.();
    }
    if (typeof Audio !== 'function') return;
    // Native HTML audio cannot transpose independently of tempo. Prefer the specified one-third duration with its
    // original pitch when pitch preservation is supported; otherwise keep the requested lower notes without
    // inadvertently producing a high-pitched slash. The decoded WSOLA path above satisfies both specifications.
    const nativePitchModes = []; // Debug keeps the audible pitch/speed mode for each part of the native sequence.
    const nativePlaybackRates = []; // Distinguishes exact 3x tempo from lower-pitch but slower playback.
    const playNativePart = index => {
      if (gameAudioConfig().enabled === false || combatSfxConfig().enabled === false) return;
      const snd = trackActiveSfx(new Audio(cfgEntry.url)); // New element per part avoids pool reuse cutting a previous attack short.
      const preservesPitch = ['preservesPitch', 'webkitPreservesPitch', 'mozPreservesPitch'].some(key => key in snd); // Modern mobile media elements expose at least one supported pitch-preservation flag.
      const rate = preservesPitch ? COMBO_FINISHER_SLASH_TEMPO : Math.pow(2, COMBO_FINISHER_SLASH_PITCHES[index] / 12); // Without preservation, prioritize lowered pitch over an incorrectly raised one.
      if ('preservesPitch' in snd) snd.preservesPitch = true;
      if ('webkitPreservesPitch' in snd) snd.webkitPreservesPitch = true;
      if ('mozPreservesPitch' in snd) snd.mozPreservesPitch = true;
      snd.playbackRate = rate;
      nativePitchModes.push(preservesPitch ? 'original-pitch-fast' : 'lower-pitch-slow'); // Used by debug to distinguish the two unavoidable limitations.
      nativePlaybackRates.push(rate); // Effective native rate is visible alongside the requested pitch/tempo.
      if (index === 0) snd.addEventListener?.('ended', () => playNativePart(1), { once: true }); // True end-to-start sequencing, not two overlapping play() calls.
      playSfxAudioElement(snd, volume, Number(cfgEntry.gainBoost) || 1);
    };
    recordCombatSfx('comboFinisherDoubleSlash', cfgEntry, { requestedTempo: COMBO_FINISHER_SLASH_TEMPO, requestedSemitones: COMBO_FINISHER_SLASH_PITCHES, volumeScale: COMBO_FINISHER_SLASH_VOLUME, backend: 'native-limited-fallback', actualPitchModes: nativePitchModes, actualPlaybackRates: nativePlaybackRates });
    playNativePart(0);
  }

  function playSoursapBurstSfx(x, y, areaId, origin = null) {
    if (areaId !== deps?.getCurrentArea?.() || gameAudioConfig().enabled === false || combatSfxConfig().enabled === false) return;
    const cfgEntry = combatSfxConfig().soursapSplat; // Exactly the Drenkirra pellet recording, but separately transposed and slowed.
    if (!cfgEntry) return;
    const spatial = impactSpatial(x, y, areaId, origin);
    if (spatial.gain <= 0.002) return;
    const entry = combatDecodedByUrl.get(cfgEntry.url); // The shared positional decode pipeline is reused, not another audio loader.
    if (entry?.buffer) prepareSoursapIndependentClip(entry);
    const rendered = soursapRenderedSource === entry?.buffer && soursapRenderedClip; // Only play the processed buffer associated with the current decoded asset.
    const pitchRatio = Math.pow(2, -12 / 12); // One octave lower, independent of clip duration.
    const tempoRatio = 0.8; // Independently lengthens the recorded splat by 25%.
    if (rendered?.buffer) {
      const volume = Math.max(0, Math.min(1, Number(cfgEntry.volume) || 0.8))
        * Math.max(0, Number(gameAudioConfig().sfxVolume ?? 1)) * spatial.gain;
      if (playDecodedCombatSfx(cfgEntry, volume, rendered.playbackRate, spatial, rendered.buffer)) {
        recordCombatSfx('soursapSplat', cfgEntry, { semitones: -12, tempo: tempoRatio, backend: 'independent-WSOLA' });
        return;
      }
    }
    const approximateRate = Math.sqrt(pitchRatio * tempoRatio); // Native playback couples pitch and time: compromise between the two requested axes until WSOLA is ready.
    recordCombatSfx('soursapSplat', cfgEntry, { requestedSemitones: -12, requestedTempo: tempoRatio, backend: 'coupled-native-fallback', actualPlaybackRate: approximateRate });
    playOneShotSfx(cfgEntry, spatial.gain, approximateRate, spatial); // Never slow to 40% tempo by multiplying both independent rates.
  }

  function playCounterShieldBlockSfx(x, y, areaId, origin = null) {
    window.CoopCombat?.noteSound('playCounterShieldBlockSfx', areaId, arguments);
    if (areaId !== deps.getCurrentArea()) return;
    const cfgEntry = combatSfxConfig().counterShieldBlock;
    if (!cfgEntry) return;
    const spatial = impactSpatial(x, y, areaId, origin);
    if (spatial.gain <= 0.002) return;
    const falloff = spatial.gain;
    recordCombatSfx('counterShieldBlock', cfgEntry, { block: true });
    playOneShotSfx(cfgEntry, falloff, undefined, spatial);
  }

  function playThrownCoverChopSfx(x, y, areaId, origin = null) {
    window.CoopCombat?.noteSound('playThrownCoverChopSfx', areaId, arguments);
    if (areaId !== deps.getCurrentArea() || objectSfxConfig().enabled === false) return;
    const cfgEntry = objectSfxConfig().chop; // Reuses the recorded wood-chop cue for thrown blade impacts on cover.
    if (!cfgEntry) return;
    const spatial = impactSpatial(x, y, areaId, origin); // Matches ordinary projectile falloff and positional audio.
    if (spatial.gain <= 0.002) return;
    recordCombatSfx('thrownCoverChop', cfgEntry, { cover: true, weapon: 'sharp-thrown' }); // Visible in mobile combat audio diagnostics.
    playOneShotSfx(cfgEntry, spatial.gain, 1, spatial);
  }

  function playRangedImpactSfx(x, y, areaId, pitch = 1, origin = null) {
    window.CoopCombat?.noteSound('playRangedImpactSfx', areaId, arguments);
    if (areaId !== deps.getCurrentArea()) return;
    const cfgEntry = combatSfxConfig().rangedImpact;
    if (!cfgEntry) return;
    const spatial = impactSpatial(x, y, areaId, origin);
    if (spatial.gain <= 0.002) return;
    const falloff = spatial.gain;
    recordCombatSfx('rangedImpact', cfgEntry, { rangedImpact: true, pitch });
    playOneShotSfx(cfgEntry, falloff, pitch, spatial);
  }

  function combatSfxDebugSnapshot() {
    return {
      last: lastCombatSfxDebug ? { ...lastCombatSfxDebug } : null,
      lastWeaponImpact: lastWeaponImpactDebug ? { ...lastWeaponImpactDebug } : null,
      spatial: lastCombatSpatialDebug ? { ...lastCombatSpatialDebug } : null, // Mobile diagnostics compare horizontal vs ravine depth.
      backend: combatSpatialBackend, spatialStarts: combatSpatialStarts, nativeFallbacks: combatSpatialFallbacks, activeRoutes: activeDirectionalRoutes.size, // Mobile reports live HRTF routes to diagnose cleanup.
      decoded: [...combatDecodedByUrl.values()].filter(v => v.state === 'ready').length,
      decoding: combatDecodeInFlight, queued: combatDecodeQueue.length,
      decodeFailures: [...combatDecodedByUrl.values()].filter(v => v.state === 'failed').length,
      specialCombatDecoded: Object.values(window.HobunjiDrenkirraPellet?.sfx || {}).filter(v => combatDecodedByUrl.get(v.url)?.state === 'ready').length,
      spatialError: combatSpatialLastError,
      maxStartDelayMs: COMBAT_SFX_MAX_START_DELAY_MS,
      preloads: [...combatSfxPreloads.entries()].flatMap(([url, pool]) => pool.map(snd => ({
        key: snd.dataset.combatSfxKey || '?', url, poolIndex: Number(snd.dataset.combatPoolIndex) || 0,
        readyState: snd.readyState, networkState: snd.networkState,
      }))),
    };
  }

  // Beyond this distance from the player, a creature-originated sound
  // (footstep/bark/claw hit/weapon hit) is inaudible. NPC/enemy footsteps
  // pan hard left/right within FOOTSTEP_PAN_RANGE_PX — keeps them clearly
  // directional without needing real spatial audio. Both are read
  // externally by game.js's tickCreatureFootsteps/NPC walker class, since
  // those compute their own falloff/pan before handing off to
  // playFootstepSfx — exposed here (fixed TILE-derived values, resolved
  // once init() has deps.TILE) rather than duplicated.
  let FOOTSTEP_EARSHOT_PX = 0;
  let FOOTSTEP_PAN_RANGE_PX = 0;
  let FOOTSTEP_PLAYER_STRIDE_PX = 0;
  // A call is audible from much farther than a footstep (see
  // animal-vocalizations.js's PROFILE_DEFAULTS.*.earshotTiles, now roughly
  // a wilderness chunk's length), so it needs its own, wider pan range —
  // reusing FOOTSTEP_PAN_RANGE_PX's 5 tiles would pin every call from more
  // than a few tiles off to the side at hard-left/right regardless of how
  // far ahead-vs-beside it actually is.
  let ANIMAL_VOICE_PAN_RANGE_PX = 0;

  function initDerivedConstants() {
    FOOTSTEP_STRIDE_PX = deps.TILE * 0.45;
    FOOTSTEP_EARSHOT_PX = deps.TILE * 9;
    FOOTSTEP_PAN_RANGE_PX = deps.TILE * 5;
    ANIMAL_VOICE_PAN_RANGE_PX = deps.TILE * 10;
    // The player moves much faster (px/s) than NPCs/creatures, so the same
    // per-distance stride would trigger footsteps far more often in real
    // time than it does for them — use a longer player-only stride so the
    // cadence (not the tone) matches how often NPC footsteps land.
    FOOTSTEP_PLAYER_STRIDE_PX = deps.TILE * 1.35;
  }

  function trackActiveSfx(audio) {
    activeSfx.add(audio);
    if (!activeSfxEndListeners.has(audio) && typeof audio.addEventListener === 'function') {
      activeSfxEndListeners.add(audio);
      audio.addEventListener('ended', () => {
        activeSfx.delete(audio);
        if (audio._wingflapPlay) releaseWingflapPlay(audio._wingflapPlay); // Natural ends relinquish their live-voice cap and actor reference.
      }); // Restarted/paused wingbeats share the same handler for their entire pooled lifetime.
    }
    return audio;
  }

  function stopWorldAudioForLoading() {
    cancelObjectSfxMetronome();
    for (const entry of stoneBeatScheduled) { try { entry.source.stop(); } catch (_) {} }
    stoneBeatScheduled.clear();
    for (const playing of [...liveWingflapPlays]) releaseWingflapPlay(playing, true);
    for (const audio of activeSfx) audio.pause?.();
    activeSfx.clear();
    for (const source of [...activePositionalCombat]) source.pause();
  }

  function beginIntroductionMix() {
    introductionMix?.finish();
    const config = gameAudioConfig(), hadEnabled = Object.prototype.hasOwnProperty.call(config, 'enabled'), enabled = config.enabled; // Restore the user's exact master preference/property on cleanup.
    config.enabled = false;
    const resumeMusic = window.Music?.beginQuietLoading?.(); // The existing mixer owns both native and gapless-buffer music transports.
    window.HobunjiAmbientBgs?.silence?.();
    window.HoneyfuzzleAudio?.silence?.(); // Introduction narration owns the soundscape exclusively.
    window.EnvironmentalReverb?.stopAll?.();
    for (const playing of [...liveWingflapPlays]) releaseWingflapPlay(playing, true); // Intro mix cancels pending native wingbeats as well as live decoded sources.
    for (const audio of activeSfx) audio.pause?.();
    activeSfx.clear();
    for (const source of [...activePositionalCombat]) source.pause(); // Intro wind must replace in-flight 3D weapon and impact tails too.
    window.AnimalVoiceIndependentPlayback?.stopAll?.();
    const context = window._footstepAudioCtx; // Pause synthesized/recorded Web Audio tails without routing the wind through the suspended context.
    const resumeContext = context?.state === 'running';
    if (resumeContext) context.suspend?.().catch?.(() => {});
    const wind = typeof Audio === 'function' ? new Audio('assets/audio/sfx/bgs/bgs_wind2.mp3') : null; // Stronger existing wind recording is the intro's sole dry audio layer.
    if (wind) { wind.loop = true; wind.volume = 1; wind.preload = 'auto'; wind.dataset.environmentalReverb = 'off'; }
    let finished = false, lastError = null, windStarted = false; // Exposed in the existing intro diagnostics; idempotent cleanup handles repeated cancellation.
    let resolveStarted; // Used by the narration layer so no words fade in before the wind is genuinely playing.
    const started = new Promise(resolve => { resolveStarted = resolve; });
    const markWindStarted = () => {
      if (windStarted) return;
      windStarted = true;
      resolveStarted?.(true);
    };
    if (wind?.addEventListener) wind.addEventListener('playing', markWindStarted, { once: true });
    else if (!wind) markWindStarted(); // Headless/no-media environments must not strand the introduction behind an impossible audio event.
    wind?.addEventListener?.('error', () => { lastError = `wind load failed (${wind.error?.code ?? 'unknown'})`; if (!windStarted) resolveStarted?.(false); }, { once: true }); // A missing/undecodable file can never fire 'playing'; release the narration gate instead of holding the opening on black.
    const session = {
      started,
      retry() {
        if (finished || !wind?.paused) return;
        try {
          const playRequest = wind.play();
          if (!wind.addEventListener) Promise.resolve(playRequest).then(markWindStarted).catch(error => { lastError = String(error); });
          else Promise.resolve(playRequest).catch(error => { lastError = String(error); });
        } catch (error) { lastError = String(error); }
      },
      finish() { if (finished) return; finished = true; if (!windStarted) resolveStarted?.(false); wind?.pause(); if (hadEnabled) config.enabled = enabled; else delete config.enabled; resumeMusic?.(); if (resumeContext) context.resume?.().catch?.(() => {}); window.HobunjiAmbientBgs?.updateNow?.(); window.HoneyfuzzleAudio?.updateNow?.(); if (introductionMix === session) introductionMix = null; },
      debug: () => ({ wind: wind?.src, playing: !!wind && !wind.paused, windStarted, lastError, latestChange: 'Introduction mutes gameplay sound/music, starts the violent wind loop, and exposes its real playing event so narration can wait for audible wind.' }),
    };
    introductionMix = session;
    session.retry();
    return session;
  }

  window.AudioSystem = {
    beginIntroductionMix,
    stopWorldAudioForLoading,
    preloadFullSfx,
    init(injectedDeps) {
      init(injectedDeps);
      initDerivedConstants();
    },
    gameAudioConfig,
    footstepSurfaceKey,
    footstepSampleUrls,
    instrumentMusicGain,
    footstepTileAt,
    footstepAdvance,
    playFootstepSfx,
    playWingflapSfx,
    stopWingflapSfx,
    wingflapSfxDebugSnapshot,
    footstepSfxDebugSnapshot,
    playHeavyLandingSfx,
    combatSfxConfig,
    playOneShotSfx,
    playCombatSfxKey,
    objectSfxConfig,
    playObjectSfx,
    playObjectSfxKey,
    startObjectSfxCrossfadeLoop, // One cached half-overlap buffer and one persistent native audio-thread source per continuous world object.
    objectSfxSourceAt, // Converts world objects to combat-compatible actor coordinates, including multi-story shaft height.
    playObjectSfxKeyAt(key, worldX, worldZ, areaId, worldY = null, opts = {}) {
      const source = objectSfxSourceAt(worldX, worldZ, areaId, worldY); // Required: no source means the legacy non-positional call remains available.
      if (!source) return false;
      if (opts.reverse) source.reverse = true; // Only the Kanthic variant reverses the same recorded blast.
      if (Number.isFinite(opts.earshotTiles)) source.earshotTiles = Math.max(1,opts.earshotTiles); // Blast-range override follows its emitter into the renderer.
      return playObjectSfxKey(key, opts.volumeScale ?? 1, opts.pitch ?? 1, source);
    },
    playObjectSfxKeyMetronome,
    cancelObjectSfxMetronome,
    stoneBeatDebugSnapshot,
    metronomeLookaheadMs: STONEBEAT_LOOKAHEAD_MS,
    playObjectSfxKeyIndependentPitch,
    objectSfxDebugSnapshot,
    playCreatureSfxAt,
    playCreatureBark,
    hasAnimalVoice,
    creatureAudioSpatial,
    acousticDistancePx: animalVoiceAcousticDistancePx, // Shared elevation-aware distance without constructing a directional route or diagnostic snapshot.
    combatAudioSpatial,
    connectCombatSpatialDry, // Shared camera-relative HRTF path reused by vocal DSP and weapon cues.
    playAnimalVoiceUtterance,
    playCreatureTreasureAlert,
    playCreatureClawHit,
    playWeaponSlashSfx,
    playWeaponHitSfx,
    captureImpactHeight: audioActorWorldY, // Snapshot the target height before damage can remove or move its rig.
    playCollisionImpactSfx,
    playQuickAttackBonusSfx,
    playComboFinisherBonusSfx,
    playSoursapBurstSfx,
    playCounterShieldBlockSfx,
    playThrownCoverChopSfx,
    playRangedImpactSfx,
    combatSfxDebugSnapshot,
    get FOOTSTEP_EARSHOT_PX() { return FOOTSTEP_EARSHOT_PX; },
    get FOOTSTEP_PAN_RANGE_PX() { return FOOTSTEP_PAN_RANGE_PX; },
    get ANIMAL_VOICE_PAN_RANGE_PX() { return ANIMAL_VOICE_PAN_RANGE_PX; },
    get FOOTSTEP_QUIET_SCALE() { return FOOTSTEP_QUIET_SCALE; },
    get FOOTSTEP_PLAYER_STRIDE_PX() { return FOOTSTEP_PLAYER_STRIDE_PX; },
  };
})();
