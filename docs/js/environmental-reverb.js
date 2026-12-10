(() => {
  'use strict';

  // Environmental reverb is deliberately a parallel wet-only layer. Existing
  // HTMLAudioElement/Web Audio dry playback stays untouched, so a failed Web
  // Audio destination can never silence the game's original sound path.
  const DEFAULT_PROFILE = Object.freeze({ wet: 0.028, decayS: 0.42, preDelayMs: 8, dampingHz: 6200 });
  const PROFILE_PRESETS = Object.freeze({
    outdoor: Object.freeze({ wet: 0.025, decayS: 0.38, preDelayMs: 7, dampingHz: 6800 }),
    forest: Object.freeze({ wet: 0.048, decayS: 0.62, preDelayMs: 11, dampingHz: 5000 }),
    interior: Object.freeze({ wet: 0.082, decayS: 0.82, preDelayMs: 14, dampingHz: 4300 }),
    stable: Object.freeze({ wet: 0.050, decayS: 0.56, preDelayMs: 10, dampingHz: 4100 }),
    tent: Object.freeze({ wet: 0.034, decayS: 0.38, preDelayMs: 8, dampingHz: 5200 }),
    temple: Object.freeze({ wet: 0.145, decayS: 1.34, preDelayMs: 22, dampingHz: 5200 }),
    basement: Object.freeze({ wet: 0.185, decayS: 1.55, preDelayMs: 25, dampingHz: 3400 }),
    cavern: Object.freeze({ wet: 0.235, decayS: 1.95, preDelayMs: 31, dampingHz: 3000 }),
  });
  const MAX_WET = 0.38;
  const MAX_ONE_SHOT_SECONDS = 18;
  const ANIMAL_EXTRA_WET = 0.026;
  const MEDIA_DECODE_CACHE_LIMIT = 48;

  const decodedByUrl = new Map();
  const contextBusByContext = new WeakMap(); // context -> Map(room signature -> bus), see ensureBus.
  const impulseCache = new Map(); // `${sampleRate}|${signature}` -> shared impulse AudioBuffer.
  const knownContexts = new Set(); // WeakRefs of contexts that used the wet bus, for idle prewarm.
  const IMPULSE_CACHE_LIMIT = 8;
  const BUSES_PER_CONTEXT = 3;
  let prewarmScheduled = false;
  let prewarmFailures = null; // Allocate a weak set only after a room prewarm fails.
  let impulseBuilds = 0, busBuilds = 0, prewarmedBuses = 0;
  const activeWetSources = new Set();
  let areaResolver = null;
  let lastKnownArea = 'map_hobunji_town';
  let mediaPlayWrapped = false;
  let audioInitWrapped = false;
  let musicInitWrapped = false;
  let sharedContext = null;
  let lastError = null;
  let lastWetUrl = null;
  let wetPlayCount = 0;

  function finite(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
  }
  function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
  function config() { return window.SCRATCHBONES_CONFIG?.game?.audio?.environmentalReverb || {}; }
  function enabled() { return config().enabled !== false; }
  function setAreaResolver(fn) { areaResolver = typeof fn === 'function' ? fn : null; }
  function noteArea(area) {
    const next = String(area);
    if (next === lastKnownArea) return;
    lastKnownArea = next;
    prewarmFailures = null;
    if (knownContexts.size) schedulePrewarm(); // New room shape: build its buses before the next sound needs them.
  }
  function setArea(area) {
    if (area != null && String(area).trim()) noteArea(area);
    return lastKnownArea;
  }
  function currentArea() {
    try {
      const resolved = areaResolver?.();
      if (resolved != null && String(resolved).trim()) noteArea(resolved);
    } catch (_) {}
    return lastKnownArea;
  }
  function mergeProfile(base, override) {
    const result = { ...base, ...(override || {}) };
    result.wet = clamp(finite(result.wet, base.wet), 0, MAX_WET);
    result.decayS = clamp(finite(result.decayS, base.decayS), 0.12, 4);
    result.preDelayMs = clamp(finite(result.preDelayMs, base.preDelayMs), 0, 80);
    result.dampingHz = clamp(finite(result.dampingHz, base.dampingHz), 700, 16000);
    return result;
  }
  function presetForArea(area) {
    const id = String(area || '').toLowerCase();
    if (/cavern|cave|dungeon|ruin|mine|crypt|sewer|tunnel/.test(id)) return 'cavern'; // Generated ruins must use the same long-decay acoustic space as their chambers/caverns.
    if (/temple[_-]?basement|basement|cellar/.test(id)) return 'basement';
    if (/map_i_temple|life[_-]?temple/.test(id)) return 'temple';
    if (/stable|barn/.test(id)) return 'stable';
    if (/tent/.test(id)) return 'tent';
    if (/^map_i_|interior|house|shop|inn|room|watchhouse|farmstead|carpenter|smithy/.test(id)) return 'interior';
    if (/cloud.?forest|forest|jungle|wilderness|woods/.test(id)) return 'forest';
    return 'outdoor';
  }
  function profileForArea(area = currentArea()) {
    const cfg = config();
    const exact = cfg.byArea?.[area];
    const presetName = exact?.preset || presetForArea(area);
    const configuredPreset = cfg.profiles?.[presetName];
    let profile = mergeProfile(PROFILE_PRESETS[presetName] || DEFAULT_PROFILE, configuredPreset);
    profile = mergeProfile(profile, exact);
    profile.preset = presetName;
    profile.area = String(area || '');
    profile.wet = clamp(profile.wet * Math.max(0, finite(cfg.wetScale, 1)), 0, MAX_WET);
    return profile;
  }
  function ensureContext(preferred = null) {
    if (preferred && preferred.state !== 'closed') return preferred;
    if (sharedContext && sharedContext.state !== 'closed') return sharedContext;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    try {
      sharedContext = new AudioCtx();
      if (sharedContext.state === 'suspended') sharedContext.resume?.().catch?.(() => {});
      return sharedContext;
    } catch (error) {
      lastError = error;
      return null;
    }
  }
  function makeImpulse(context, profile) {
    const length = Math.max(1, Math.round(context.sampleRate * profile.decayS));
    const buffer = context.createBuffer(2, length, context.sampleRate);
    for (let channelIndex = 0; channelIndex < 2; channelIndex++) {
      const data = buffer.getChannelData(channelIndex);
      let smooth = 0;
      for (let i = 0; i < length; i++) {
        const t = i / Math.max(1, length - 1);
        const envelope = Math.pow(1 - t, 2.4);
        const noise = Math.random() * 2 - 1;
        smooth = smooth * 0.30 + noise * 0.70;
        data[i] = smooth * envelope * (0.78 + Math.random() * 0.22);
      }
    }
    return buffer;
  }
  function profileSignature(profile) {
    return [profile.decayS.toFixed(3), profile.preDelayMs.toFixed(1), profile.dampingHz.toFixed(0)].join('|');
  }
  // AudioBuffers are not tied to the context that created them, so one impulse
  // per sample rate and room shape serves every AudioContext and every revisit.
  function impulseFor(context, profile, signature) {
    const key = `${context.sampleRate}|${signature}`;
    let buffer = impulseCache.get(key);
    if (buffer) { impulseCache.delete(key); impulseCache.set(key, buffer); return buffer; } // LRU refresh.
    buffer = makeImpulse(context, profile);
    impulseBuilds++;
    impulseCache.set(key, buffer);
    while (impulseCache.size > IMPULSE_CACHE_LIMIT) impulseCache.delete(impulseCache.keys().next().value);
    return buffer;
  }
  // One bus per (context, room shape). Setting ConvolverNode.buffer runs the
  // impulse FFT synchronously on the main thread, so a bus is never re-pointed
  // at a new impulse: area changes switch to (or prewarm) another bus instead.
  function ensureBus(context, profile) {
    let buses = contextBusByContext.get(context);
    if (!buses) { buses = new Map(); contextBusByContext.set(context, buses); }
    const signature = profileSignature(profile);
    let state = buses.get(signature);
    if (state) { buses.delete(signature); buses.set(signature, state); return state; } // LRU refresh.
    const input = context.createGain();
    const delay = context.createDelay(0.1);
    const convolver = context.createConvolver();
    const damping = context.createBiquadFilter();
    const output = context.createGain();
    damping.type = 'lowpass';
    output.gain.value = 1;
    delay.delayTime.value = profile.preDelayMs / 1000;
    damping.frequency.value = profile.dampingHz;
    convolver.buffer = impulseFor(context, profile, signature);
    busBuilds++;
    input.connect(delay).connect(convolver).connect(damping).connect(output).connect(context.destination);
    state = { input, delay, convolver, damping, output, signature };
    buses.set(signature, state);
    while (buses.size > BUSES_PER_CONTEXT) {
      const [oldSignature, old] = buses.entries().next().value; // Least recently used room; its tails ended long ago.
      buses.delete(oldSignature);
      try { old.output.disconnect(); } catch (_) {}
    }
    return state;
  }
  function liveContexts() {
    const out = [];
    for (const ref of knownContexts) {
      const context = ref.deref?.() || null;
      if (!context || context.state === 'closed') { knownContexts.delete(ref); continue; }
      out.push(context);
    }
    return out;
  }
  function registerContext(context) {
    if (!context?.createConvolver || context.state === 'closed') return false;
    for (const ref of knownContexts) if (ref.deref?.() === context) return false;
    if (typeof WeakRef !== 'function') return false;
    knownContexts.add(new WeakRef(context));
    schedulePrewarm();
    return true;
  }
  // Builds the current room's bus for every known context during idle time,
  // so the first swing/footstep after entering an area does not pay the
  // impulse generation and convolver FFT inside a gameplay frame.
  function schedulePrewarm() {
    if (prewarmScheduled || !enabled()) return;
    prewarmScheduled = true;
    const run = () => {
      let profile;
      try { if (enabled()) profile = profileForArea(currentArea()); } catch (_) {}
      prewarmScheduled = false;
      if (!profile) return;
      const signature = profileSignature(profile);
      const contexts = liveContexts();
      for (let i = 0; i < contexts.length; i++) {
        const context = contexts[i];
        if (prewarmFailures?.has(context) || contextBusByContext.get(context)?.has(signature)) continue;
        try { ensureBus(context, profile); prewarmedBuses++; }
        catch (error) {
          lastError = error;
          (prewarmFailures ||= new WeakSet()).add(context);
        }
        // Earlier contexts were already ready or excluded. Keep at most one
        // build attempt per idle callback, including when a context fails.
        for (let j = i + 1; j < contexts.length; j++) {
          const other = contexts[j];
          if (!prewarmFailures?.has(other) && !contextBusByContext.get(other)?.has(signature)) {
            schedulePrewarm();
            break;
          }
        }
        return;
      }
    };
    if (typeof window.requestIdleCallback === 'function') window.requestIdleCallback(run, { timeout: 1500 });
    else setTimeout(run, 50);
  }
  function connectWetNode(context, node, { volume = 1, wetOverride = null, extraWet = 0, area = null } = {}) {
    if (!enabled() || !context || !node?.connect) return null;
    registerContext(context);
    const profile = profileForArea(area || currentArea());
    const wet = clamp(wetOverride == null ? profile.wet + finite(extraWet, 0) : finite(wetOverride, 0), 0, MAX_WET);
    if (wet <= 0.0005 || volume <= 0.0005) return null;
    try {
      const bus = ensureBus(context, profile);
      const send = context.createGain();
      send.gain.value = clamp(finite(volume, 1), 0, 2) * wet;
      node.connect(send).connect(bus.input);
      return { send, profile, wet };
    } catch (error) {
      lastError = error;
      return null;
    }
  }
  function absoluteUrl(url) {
    try { return new URL(url, document.baseURI).href; }
    catch (_) { return String(url || ''); }
  }
  function decodeUrl(url, context) {
    const resolved = absoluteUrl(url);
    if (!resolved) return Promise.reject(new Error('Environmental reverb URL is empty'));
    if (decodedByUrl.has(resolved)) return decodedByUrl.get(resolved);
    const pending = (window.FullPreloadRuntime?.fetchAsset || fetch)(resolved)
      .then(response => {
        if (!response.ok) throw new Error(`Environmental reverb fetch ${response.status}: ${resolved}`);
        return response.arrayBuffer();
      })
      .then(bytes => context.decodeAudioData(bytes.slice(0)))
      .catch(error => { decodedByUrl.delete(resolved); throw error; });
    decodedByUrl.set(resolved, pending);
    while (decodedByUrl.size > MEDIA_DECODE_CACHE_LIMIT) decodedByUrl.delete(decodedByUrl.keys().next().value);
    return pending;
  }
  function playWetUrl(url, opts = {}) {
    if (!enabled() || !url) return null;
    const context = ensureContext(opts.context || null);
    if (!context) return null;
    if (context.state === 'suspended') context.resume?.().catch?.(() => {});
    const resolved = absoluteUrl(url);
    lastWetUrl = resolved;
    let stopped = false;
    let source = null;
    let send = null;
    let currentVolume = clamp(finite(opts.volume, 1), 0, 2); // Latest owner volume also survives asynchronous buffer decoding.
    const handle = {
      setVolume(value) {
        if (stopped) return;
        currentVolume = clamp(finite(value, currentVolume), 0, 2);
        if (!send) return;
        const param = send.send.gain; // Only the owned wet input changes; never alter the shared bus or its decay.
        const gain = currentVolume * send.wet;
        if (typeof param.setTargetAtTime === 'function') param.setTargetAtTime(gain, context.currentTime, 0.025);
        else param.value = gain;
      },
      stop() {
        if (stopped) return;
        stopped = true;
        try { source?.stop?.(); } catch (_) {}
        try { source?.disconnect?.(); } catch (_) {}
        try { send?.send?.disconnect?.(); } catch (_) {}
        activeWetSources.delete(handle);
      },
    };
    activeWetSources.add(handle);
    decodeUrl(resolved, context).then(buffer => {
      if (stopped) return;
      // Owned native fallback sounds may have finished while the wet clip decoded.
      const liveOffset = typeof opts.getOffsetS === 'function' ? opts.getOffsetS() : opts.offsetS;
      if (typeof opts.getOffsetS === 'function' && (liveOffset == null || !Number.isFinite(liveOffset) || liveOffset >= buffer.duration)) {
        handle.stop(); return; // Do not inject a stale reflection into the shared room bus.
      }
      source = context.createBufferSource();
      source.buffer = buffer;
      source.playbackRate.value = clamp(finite(opts.playbackRate, 1), 0.25, 4);
      send = connectWetNode(context, source, opts);
      if (!send) { handle.stop(); return; }
      send.send.gain.value = currentVolume * send.wet; // The first reflected sample uses the most recent volume, with no startup gain spike.
      source.onended = () => {
        if (stopped) return; // Cancelled wingbeats need no delayed cleanup timer; the shared bus already owns their tail.
        const tailMs = Math.ceil((send.profile.decayS + send.profile.preDelayMs / 1000 + 0.08) * 1000);
        setTimeout(() => handle.stop(), tailMs);
      };
      const startAt = context.currentTime + Math.max(0.004, finite(opts.startDelayS, 0.006));
      const offsetS = clamp(finite(liveOffset, 0), 0, Math.max(0, buffer.duration - 0.001));
      source.start(startAt, offsetS);
      wetPlayCount++;
      try { opts.onStarted?.(send); } catch (_) {} // Optional owner diagnostics cannot break an already-started wet-only source.
    }).catch(error => {
      lastError = error;
      handle.stop();
    });
    return handle;
  }
  function isWorldOneShot(media) {
    if (!media || media.dataset?.environmentalReverb === 'off') return false;
    if (media.loop) return false;
    const src = String(media.currentSrc || media.src || '').toLowerCase();
    if (!src) return false;
    if (/\/music\/|\/bgm\/|\/ui\/|menu|button|click/.test(src)) return false;
    const duration = Number(media.duration);
    if (Number.isFinite(duration) && duration > MAX_ONE_SHOT_SECONDS) return false;
    return true;
  }
  function scheduleMediaWet(media) {
    if (!isWorldOneShot(media) || media.__environmentalWetPending) return;
    const volume = clamp(finite(media.volume, 1), 0, 1);
    if (volume <= 0.002) return;
    media.__environmentalWetPending = true;
    Promise.resolve().then(() => {
      media.__environmentalWetPending = false;
      if (media.paused) return;
      playWetUrl(media.currentSrc || media.src, {
        volume,
        playbackRate: finite(media.playbackRate, 1),
        offsetS: finite(media.currentTime, 0),
      });
    });
  }
  function installMediaPlayWrapper() {
    if (mediaPlayWrapped || !window.HTMLMediaElement?.prototype?.play) return false;
    const proto = window.HTMLMediaElement.prototype;
    const nativePlay = proto.play;
    proto.play = function environmentalReverbPlay(...args) {
      let result;
      try { result = nativePlay.apply(this, args); }
      catch (error) { throw error; }
      Promise.resolve(result).then(() => scheduleMediaWet(this)).catch(() => {});
      return result;
    };
    mediaPlayWrapped = true;
    return true;
  }
  function wrapInitWithAreaResolver(namespace, flagName) {
    if (!namespace?.init || namespace[flagName]) return false;
    const original = namespace.init;
    namespace.init = function environmentalReverbAwareInit(injectedDeps, ...rest) {
      if (typeof injectedDeps?.getCurrentArea === 'function') setAreaResolver(() => injectedDeps.getCurrentArea());
      return original.call(this, injectedDeps, ...rest);
    };
    namespace[flagName] = true;
    return true;
  }
  function wrapAreaBearingAudioMethods() {
    const audioSystem = window.AudioSystem;
    if (!audioSystem) return;
    if (typeof audioSystem.playFootstepSfx === 'function' && !audioSystem.playFootstepSfx.__environmentalAreaWrapped) {
      const original = audioSystem.playFootstepSfx;
      const wrapped = function(area, ...rest) { setArea(area); return original.call(this, area, ...rest); };
      wrapped.__environmentalAreaWrapped = true;
      audioSystem.playFootstepSfx = wrapped;
    }
    if (typeof audioSystem.playHeavyLandingSfx === 'function' && !audioSystem.playHeavyLandingSfx.__environmentalAreaWrapped) {
      const original = audioSystem.playHeavyLandingSfx;
      const wrapped = function(area, ...rest) { setArea(area); return original.call(this, area, ...rest); };
      wrapped.__environmentalAreaWrapped = true;
      audioSystem.playHeavyLandingSfx = wrapped;
    }
  }
  function installHooks() {
    installMediaPlayWrapper();
    const audioSystem = window.AudioSystem;
    if (audioSystem && !audioInitWrapped) {
      audioInitWrapped = wrapInitWithAreaResolver(audioSystem, '__environmentalReverbInitWrapped') || audioInitWrapped;
      wrapAreaBearingAudioMethods();
    }
    const music = window.Music;
    if (music && !musicInitWrapped) musicInitWrapped = wrapInitWithAreaResolver(music, '__environmentalReverbInitWrapped') || musicInitWrapped;
  }
  function install() {
    if (!window.SceneReadyPoller?.ensureInstalled) { installHooks(); return mediaPlayWrapped && audioInitWrapped && musicInitWrapped; }
    return window.SceneReadyPoller.ensureInstalled('environmental-reverb', () => {
      installHooks();
      return mediaPlayWrapped && audioInitWrapped && musicInitWrapped;
    }, {timeoutMs:60000,intervalMs:250});
  }
  function debugSnapshot() {
    const profile = profileForArea();
    return {
      enabled: enabled(),
      area: currentArea(),
      preset: profile.preset,
      wet: Number(profile.wet.toFixed(3)),
      decayS: Number(profile.decayS.toFixed(2)),
      preDelayMs: Number(profile.preDelayMs.toFixed(1)),
      dampingHz: Math.round(profile.dampingHz),
      animalExtraWet: ANIMAL_EXTRA_WET,
      mediaPlayWrapped,
      decodedWetClipCount: decodedByUrl.size,
      activeWetSources: activeWetSources.size,
      wetPlayCount,
      impulseBuilds, // Impulses generated (shared across contexts and revisits).
      busBuilds, // Convolver buses built; each costs one synchronous FFT of its impulse.
      prewarmedBuses, // Of those, built during idle time rather than inside a sound call.
      knownContexts: knownContexts.size,
      lastWetUrl,
      lastError: lastError ? String(lastError?.message || lastError) : null,
    };
  }

  window.EnvironmentalReverb = {
    install,
    setAreaResolver,
    setArea,
    currentArea,
    profileForArea,
    connectWetNode,
    registerContext,
    playWetUrl,
    debugSnapshot,
    stopAll() { for (const handle of [...activeWetSources]) handle.stop(); }, // Cancel world-sound tails when the introduction takes over the mix.
  };

  install(); // Bounded setup, with explicit game initialization handoffs.
})();
