(() => {
  'use strict';

  // Honeyfuzzle hive and swarm ambience: one decoded sound, one looping Web Audio
  // voice per selected emitter. Loop seams are crossfaded in the shared buffer,
  // not with extra per-emitter voices or recurring node allocation.
  window.HoneyfuzzleAudio?.dispose?.();

  const AUDIO_URL = 'assets/audio/sfx/utterances/sfx_honeyfuzzle_buzz.m4a'; // Existing restored AAC recording in the authored utterance asset directory.
  const RANGE_TILES = 24; // Matches HoneyfuzzleHives.SPAWN_RADIUS_TILES: only sources in earshot are considered.
  const MAX_VOICES = 8; // Hard cap on all positional graphs, including voices fading out.
  const NEW_VOICES_PER_TICK = 2; // Spread native graph creation across 100 ms ticks instead of allocating eight graphs together.
  const CREATE_BUDGET_MS = 2; // Yield remaining starts after an expensive native audio call.
  const RANGE_SQUARED = RANGE_TILES * RANGE_TILES; // Reject distant scan entries without a square root.
  const TICK_MS = 100; // Ten updates per second are ample for smooth AudioParam automation.
  const SCAN_MS = 350; // Roster/standing-stump scans run independently of pitch/position updates.
  const CROSSFADE_SECONDS = 0.65; // Overlap at the source file's loop seam (computed once per decoded clip).
  const SOUND_SPEED_TILES_S = 48; // Game-scale virtual sound speed for audible but restrained Doppler.
  const MAX_SPEED_TILES_S = 20; // Treat spawn/teleport jumps as discontinuities, never enormous Doppler.
  const RELEASE_SECONDS = 0.9; // Audio-clock fade duration before disconnecting a graph.
  const TELEPORT_TILES = 8; // Large single-tick displacement invalidates the roster; ordinary fast movement keeps scan cadence.
  const RETRY_MS = 60000; // Avoids hammering an absent audio asset each update.
  const VOICE_GAIN = Object.freeze({ hive: 0.16, swarm: 0.24, house: 0.18 }); // Close-range base levels, before distance and SFX mix.
  const voices = new Map(); // Source key -> long-lived gain, panner and AudioBufferSourceNode.
  const candidates = new Map(); // Source key -> latest in-range source record; recomputed only at SCAN_MS.
  const listenerMotion = { area: '', x: 0, y: 0, at: 0, vx: 0, vy: 0 }; // Smoothed listener velocity used by Doppler.
  const debug = { state: 'idle', error: null, loadAttempts: 0, scanCount: 0, candidateCount: 0, clippedByBudget: 0, area: '', lastUpdate: 0, automationWrites: 0, automationSkipped: 0, peakVoices: 0, budgetDeferred: 0 }; // Copyable mobile diagnostics.
  const phaseTimes = {}; // Last/max wall time of each low-frequency audio phase, available in mobile diagnostics.
  let deferredStarts = 0; // Counts starts delayed by the per-tick creation limit, not the total voice budget.
  function phase(label, fn) {
    const start = performance.now();
    const recorder = window.GameplayHitchRecorder;
    let token = null;
    try { token = recorder?.beginActivity?.('honeyfuzzle audio: ' + label); } catch (_) {}
    try { return fn(); }
    finally {
      const ms = performance.now() - start;
      const row = phaseTimes[label] || (phaseTimes[label] = { lastMs: 0, maxMs: 0, calls: 0 });
      row.lastMs = ms; row.maxMs = Math.max(row.maxMs, ms); row.calls++;
      try { recorder?.endActivity?.(token); } catch (_) {}
    }
  }
  let context = null; // Created lazily after nearby honeyfuzzles actually exist.
  let loopBuffer = null; // Shared, pre-crossfaded mono PCM buffer reused by every emitter.
  let loading = null; // Serializes fetch and decode to one network request.
  let retryAt = 0; // Defers repeated failures until the cooldown expires.
  let lastScanAt = -Infinity; // Throttles costly world-roster scans.
  let timer = null; // Single low-frequency update timer; no feature-specific RAF.
  let disposed = false; // Guards late asynchronous decode completions.
  const unlockEvents = ['pointerdown', 'touchstart', 'keydown']; // Mobile/desktop user gestures allowed to resume Web Audio.

  const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value)); // Bounds gains, pitches, and radial speeds.
  const distance = (ax, ay, bx, by) => Math.hypot(ax - bx, ay - by); // Tile-space distance shared by culling and attenuation.
  const isHoneyfuzzle = actor => (actor?.creatureKey || actor?.kind || actor?.species || actor?.type) === 'honeyfuzzle'; // Allocation-free species check while scanning live creatures.
  const runtime = () => window.Combat?.deps || null; // Uses the same live world dependency source as ambient-biome-audio.js.
  const config = () => window.AudioSystem?.gameAudioConfig?.() || window.SCRATCHBONES_CONFIG?.game?.audio || {}; // Honors the game's SFX enable/level switches.

  function aggression(actor) {
    if (!actor || actor._hiveTucked) return 0;
    const phase = actor._territorialBehavior?.phase; // Explicit warning/fight contract from wildlife-territorial.js.
    if (phase === 'fight' || actor._animalAttack) return 1;
    if (phase === 'warning') return 0.48;
    if (phase === 'disengage') return 0.2;
    if (actor.state === 'chase' || actor.state === 'attacking') return 0.9;
    if (actor.state === 'searching') return 0.55;
    return 0;
  }

  function dopplerRate(dx, dy, sourceVx, sourceVy, listenerVx, listenerVy, len = Math.hypot(dx, dy)) {
    // Callers already calculating attenuation can reuse their exact distance.
    if (sourceVx === 0 && sourceVy === 0 && listenerVx === 0 && listenerVy === 0) return 1;
    if (len < 0.05) return 1;
    const nx = dx / len, ny = dy / len;
    const towardSource = listenerVx * nx + listenerVy * ny; // Listener velocity toward the emitter.
    const towardListener = -(sourceVx * nx + sourceVy * ny); // Emitter velocity toward the listener.
    const speed = SOUND_SPEED_TILES_S;
    return clamp((speed + clamp(towardSource, -MAX_SPEED_TILES_S, MAX_SPEED_TILES_S)) /
      (speed - clamp(towardListener, -MAX_SPEED_TILES_S, MAX_SPEED_TILES_S)), 0.84, 1.16);
  }

  function makeSeamlessBuffer(ctx, decoded) {
    const channels = decoded.numberOfChannels; // Stereo restorations are folded to mono for directional placement.
    const length = decoded.length; // Source sample count before removing the overlapping end segment.
    const fade = Math.min(Math.floor(decoded.sampleRate * CROSSFADE_SECONDS), Math.floor(length / 3));
    const outputLength = length - fade; // The final fade samples reappear at the start and are removed from the tail.
    if (channels < 1 || outputLength <= 16 || fade < 8) return decoded;
    const buffer = ctx.createBuffer(1, outputLength, decoded.sampleRate); // One seamless buffer shared by every position.
    const output = buffer.getChannelData(0);
    const data = Array.from({ length: channels }, (_, i) => decoded.getChannelData(i)); // Source channel arrays, allocated only once at decode.
    for (let i = 0; i < outputLength; i++) {
      let head = 0;
      for (const channel of data) head += channel[i];
      head /= channels;
      if (i < fade) {
        let tail = 0;
        for (const channel of data) tail += channel[outputLength + i];
        tail /= channels;
        const blend = i / fade; // Linear overlap keeps RMS from surging for highly correlated recordings.
        output[i] = tail * (1 - blend) + head * blend;
      } else output[i] = head;
    }
    return buffer;
  }

  function ensureContext() {
    if (context && context.state !== 'closed') return context;
    const AudioContext = window.AudioContext || window.webkitAudioContext; // Web Audio is required for live independent pitch and positions.
    if (!AudioContext) { debug.state = 'unsupported'; return null; }
    try { context = new AudioContext(); }
    catch (error) { debug.error = String(error?.message || error); debug.state = 'unsupported'; }
    return context;
  }

  function ensureSample() {
    if (loopBuffer || loading || performance.now() < retryAt || disposed || !candidates.size) return;
    const ctx = ensureContext(); // Does not decode or allocate a context until a source actually enters earshot.
    if (!ctx || typeof fetch !== 'function') return;
    debug.state = 'loading';
    debug.loadAttempts++;
    loading = Promise.resolve().then(() => (window.FullPreloadRuntime?.fetchAsset || fetch)(AUDIO_URL))
      .then(response => {
        if (!response.ok) throw new Error('Honeyfuzzle buzz HTTP ' + response.status);
        return response.arrayBuffer();
      })
      .then(bytes => ctx.decodeAudioData(bytes))
      .then(decoded => {
        if (disposed || !decoded?.length) return;
        loopBuffer = phase('loop preparation', () => makeSeamlessBuffer(ctx, decoded));
        debug.state = 'ready';
        debug.error = null;
      })
      .catch(error => {
        debug.state = 'failed';
        debug.error = String(error?.message || error);
        retryAt = performance.now() + RETRY_MS;
        window.__farmLog?.('[honeyfuzzle-audio] ' + debug.error + ' (asset: ' + AUDIO_URL + ')', 'audio');
      })
      .finally(() => { loading = null; });
  }

  function liveSwarm(actor, area) {
    if (!isHoneyfuzzle(actor) || (Number.isFinite(actor.health) && actor.health <= 0) || actor._hiveTucked) return false;
    if ((actor.areaId || actor.area) && (actor.areaId || actor.area) !== area) return false;
    return !actor.hiveKey || String(actor.hiveKey).startsWith(area + ':hive:');
  }

  function emit(list, key, kind, x, y, actor = null) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    const dx = x - listenerMotion.x, dy = y - listenerMotion.y;
    const d2 = dx * dx + dy * dy; // Squared distance preserves nearest-first ordering.
    if (d2 >= RANGE_SQUARED) return;
    debug.candidateCount++;
    // Keep only the stable nearest eight; avoid allocating and sorting the full in-range roster.
    if (list.length === MAX_VOICES && d2 >= list[list.length - 1].d2) return;
    let index = list.length;
    while (index > 0 && d2 < list[index - 1].d2) index--;
    if (list.length === MAX_VOICES) list.pop();
    list.splice(index, 0, { key, kind, x, y, actor, d2 });
  }

  function scan(deps, area, now) {
    lastScanAt = now;
    debug.scanCount++;
    candidates.clear();
    debug.candidateCount = 0;
    const items = []; // Bounded nearest-source selection; at most MAX_VOICES records.
    const tileSize = Math.max(1, Number(deps.TILE) || 1);
    const hives = window.HoneyfuzzleHives;
    if (typeof hives?.forEachStandingHive === 'function') {
      // Audio needs only standing stump coordinates; skip building the full combat/respawn diagnostic census.
      hives.forEachStandingHive((key, col, row) => emit(items, 'hive:' + key, 'hive', col + 0.5, row + 0.5));
    } else {
      const snapshot = hives?.census?.(); // Legacy/test providers may not implement the cheap iterator.
      if (snapshot?.zoneId === area && !snapshot.excluded) {
        for (const hive of snapshot.hives) {
          if (hive.standing) emit(items, 'hive:' + hive.key, 'hive', hive.col + 0.5, hive.row + 0.5);
        }
      }
    }
    for (const actor of deps.hostileObjects || []) {
      if (!liveSwarm(actor, area)) continue; // Exclude dead, tucked and old-zone defenders.
      emit(items, 'swarm:' + String(actor.id ?? actor.hiveKey ?? actor), 'swarm', Number(actor.x) / tileSize, Number(actor.y) / tileSize, actor);
    }
    if (area === 'farm') {
      window.HoneyfuzzleHouse?.forEachAudioSource?.((id, x, y) =>
        emit(items, 'house:' + id, 'house', x, y)); // Occupied houses are audible even without a wild creature entity.
    }
    debug.clippedByBudget = Math.max(0, debug.candidateCount - MAX_VOICES);
    for (const item of items) candidates.set(item.key, item);
  }

  function createVoice(item, now) {
    if (!loopBuffer || !context || context.state !== 'running' || voices.size >= MAX_VOICES) return null;
    let src = null, gain = null, spatial = null;
    try {
      src = context.createBufferSource(); // Exactly one permanent loop transport per audible emitter.
      src.buffer = loopBuffer;
      src.loop = true;
      gain = context.createGain(); // Owns entry/exit crossfades, distance falloff and volume.
      gain.gain.value = 0;
      spatial = context.createPanner?.() || context.createStereoPanner?.() || null; // Panner is optional on limited browsers.
      if (spatial?.panningModel) {
        spatial.panningModel = 'equalpower'; // Lower CPU than HRTF when several swarms share the scene.
        spatial.distanceModel = 'inverse';
        spatial.rolloffFactor = 0; // The custom 24-tile curve owns attenuation; prevent double falloff.
        spatial.refDistance = 1;
      }
      src.connect(gain);
      if (spatial) { gain.connect(spatial); spatial.connect(context.destination); }
      else gain.connect(context.destination);
      let hash = 2166136261; // Deterministic independent loop offset avoids artificial phase-locking between neighboring hives.
      for (let i = 0; i < item.key.length; i++) hash = Math.imul(hash ^ item.key.charCodeAt(i), 16777619);
      src.start(0, ((hash >>> 0) / 4294967296) * Math.max(0.01, loopBuffer.duration - 0.02));
      const voice = { ...item, src, gain, spatial, fadeStartedAt: null, previousX: item.x, previousY: item.y, previousAt: now, pitch: 1, targetGain: 0, aggression: 0, doppler: 1 }; // Diagnostic and motion history stays with this one emitter.
      voices.set(item.key, voice);
      debug.peakVoices = Math.max(debug.peakVoices, voices.size);
      return voice;
    } catch (error) {
      debug.error = 'voice: ' + String(error?.message || error);
      try { src?.stop?.(); } catch (_) {}
      try { src?.disconnect?.(); gain?.disconnect?.(); spatial?.disconnect?.(); } catch (_) {}
      return null;
    }
  }

  function releaseVoice(key) {
    const voice = voices.get(key);
    if (!voice) return;
    voices.delete(key);
    try { voice.src.stop(); } catch (_) {}
    try { voice.src.disconnect(); voice.gain.disconnect(); voice.spatial?.disconnect?.(); } catch (_) {}
  }

  function listenerPosition(deps, area, now) {
    const tileSize = Math.max(1, Number(deps.TILE) || 1);
    const x = Number(deps.player?.x) / tileSize, y = Number(deps.player?.y) / tileSize;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
    const dt = (now - listenerMotion.at) / 1000;
    if (listenerMotion.at && listenerMotion.area === area && dt > 0.02 && dt < 2) {
      const dx = x - listenerMotion.x, dy = y - listenerMotion.y;
      const displacement = Math.hypot(dx, dy); // One length serves both speed and teleport checks.
      const discontinuity = displacement / dt > MAX_SPEED_TILES_S;
      listenerMotion.vx = discontinuity ? 0 : dx / dt;
      listenerMotion.vy = discontinuity ? 0 : dy / dt;
      if (discontinuity && displacement >= TELEPORT_TILES) lastScanAt = -Infinity;
    } else if (listenerMotion.area !== area || !listenerMotion.at || dt >= 2 || dt < 0) {
      listenerMotion.vx = 0; listenerMotion.vy = 0; lastScanAt = -Infinity;
    } else { return true; } // Duplicate immediate updates must not rescan or erase the velocity sample.
    listenerMotion.x = x; listenerMotion.y = y; listenerMotion.at = now; listenerMotion.area = area;
    return true;
  }

  function targetParam(voice, field, param, value, time, smoothing) {
    // Compare the last requested target, not AudioParam.value (which can still be ramping).
    // A repeated setTargetAtTime is redundant; let the original automation converge.
    if (voice[field] === value) { debug.automationSkipped++; return; }
    param.setTargetAtTime(value, time, smoothing);
    voice[field] = value;
    debug.automationWrites++;
  }

  function positionVoice(voice, dx, dy, matrix, time) {
    const spatial = voice.spatial;
    if (!spatial) return;
    const rightX = matrix?.[0] ?? 1, rightY = matrix?.[2] ?? 0;
    const backX = matrix?.[8] ?? 0, backY = matrix?.[10] ?? 1;
    const right = dx * rightX + dy * rightY, back = dx * backX + dy * backY;
    if (spatial.positionX && spatial.positionZ) {
      targetParam(voice, 'right', spatial.positionX, right, time, 0.06);
      targetParam(voice, 'back', spatial.positionZ, back, time, 0.06);
    } else if (spatial.setPosition) {
      if (voice.right === right && voice.back === back) { debug.automationSkipped++; return; }
      spatial.setPosition(right, 0, back);
      voice.right = right; voice.back = back;
      debug.automationWrites++;
    } else if (spatial.pan) targetParam(voice, 'pan', spatial.pan,
      clamp(right / Math.max(2, Math.hypot(right, back)), -1, 1), time, 0.06);
  }

  function updateVoice(key, voice, item, now, tileSize, matrix, time, volume, area) {
    const x = item?.actor ? Number(item.actor.x) / tileSize : item?.x;
    const y = item?.actor ? Number(item.actor.y) / tileSize : item?.y;
    const dx = x - listenerMotion.x, dy = y - listenerMotion.y;
    const dist = item ? Math.hypot(dx, dy) : Infinity;
    const valid = item && Number.isFinite(dist) && dist < RANGE_TILES &&
      (!item.actor || liveSwarm(item.actor, area));
    let target = 0;
    if (valid) {
      voice.fadeStartedAt = null; // Returning sources cancel retirement without restarting their loop.
      const dt = (now - voice.previousAt) / 1000;
      let vx = 0, vy = 0;
      if (item.actor && dt > 0.02 && dt < 2) {
        vx = (x - voice.previousX) / dt;
        vy = (y - voice.previousY) / dt;
        if (Math.hypot(vx, vy) > MAX_SPEED_TILES_S) vx = vy = 0;
      }
      voice.previousX = x; voice.previousY = y; voice.previousAt = now;
      voice.aggression = aggression(item.actor);
      voice.doppler = dopplerRate(dx, dy, vx, vy, listenerMotion.vx, listenerMotion.vy, dist);
      const pitch = clamp((0.94 + voice.aggression * 0.27) * voice.doppler, 0.78, 1.4);
      targetParam(voice, 'pitch', voice.src.playbackRate, pitch, time, 0.16);
      positionVoice(voice, dx, dy, matrix, time);
      const proximity = Math.pow(1 - dist / RANGE_TILES, 1.5);
      target = VOICE_GAIN[voice.kind] * proximity * (1 + voice.aggression * 0.12) * volume;
    }
    targetParam(voice, 'targetGain', voice.gain.gain, target, time, 0.13);
    if (!valid) {
      if (voice.fadeStartedAt == null) voice.fadeStartedAt = time;
      // Wall-clock stalls or suspended contexts must not truncate a running fade.
      if (context.state !== 'running' || time - voice.fadeStartedAt >= RELEASE_SECONDS) releaseVoice(key);
    }
  }

  function clearCandidates() {
    candidates.clear();
    lastScanAt = -Infinity; // Force a fresh scan when returning to audible gameplay.
    debug.candidateCount = 0;
    debug.clippedByBudget = 0;
  }

  function updateNow() {
    if (disposed || window.HobunjiAudioMix?.isAreaLoading?.()) return;
    const deps = runtime();
    const now = performance.now();
    const area = deps?.getCurrentArea?.() || '';
    debug.area = area;
    debug.lastUpdate = now;
    if (!deps?.player || !listenerPosition(deps, area, now)) {
      // Never leave orphaned loop transports running without a valid listener.
      silence();
      listenerMotion.at = 0; // Reset velocity history after losing the listener.
      return;
    }
    const settings = config();
    const volume = clamp(Number(settings.sfxVolume ?? 1), 0, 1);
    const mixLevel = window.HobunjiAudioMix?.categoryLevel?.('effects') ?? 1; // Read the existing bus level only to skip inaudible work, never multiply volume twice.
    const enabled = settings.enabled !== false && !document?.hidden && volume > 0 && mixLevel > 0;
    if (!enabled) {
      if (candidates.size || lastScanAt !== -Infinity) clearCandidates();
    } else {
      if (now - lastScanAt >= SCAN_MS) phase('source discovery', () => scan(deps, area, now));
      if (candidates.size && !loopBuffer && !loading) phase('sample/context', ensureSample);
    }
    if (!voices.size && (!enabled || !candidates.size || !loopBuffer || context?.state !== 'running')) return;
    const tileSize = Math.max(1, Number(deps.TILE) || 1); // Shared across all voices in this tick.
    const matrix = enabled ? (deps.getCamera?.() || deps.camera)?.matrixWorld?.elements : null;
    const time = context.currentTime; // One audio-clock sample for every parameter write this tick.
    if (voices.size) phase('existing voice automation and release', () => {
      for (const [key, voice] of voices) updateVoice(key, voice, enabled ? candidates.get(key) : null, now, tileSize, matrix, time, volume, area);
    });
    // Retire expired tails first. New sources wait for a free slot rather than
    // temporarily exceeding the budget or cutting off an audible fade.
    if (enabled && context?.state === 'running' && loopBuffer) phase('new voices', () => {
      const start = performance.now(); // Limit native graph allocation bursts without interrupting existing loops.
      let attempts = 0;
      for (const item of candidates.values()) {
        if (voices.has(item.key)) continue;
        if (voices.size >= MAX_VOICES) { debug.budgetDeferred++; continue; }
        if (item.actor && !liveSwarm(item.actor, area)) continue;
        const x = item.actor ? Number(item.actor.x) / tileSize : item.x;
        const y = item.actor ? Number(item.actor.y) / tileSize : item.y;
        if (!(distance(x, y, listenerMotion.x, listenerMotion.y) < RANGE_TILES)) continue;
        if (attempts >= NEW_VOICES_PER_TICK || (attempts && performance.now() - start >= CREATE_BUDGET_MS)) { deferredStarts++; break; }
        attempts++;
        const voice = createVoice(item, now);
        if (voice) updateVoice(item.key, voice, item, now, tileSize, matrix, time, volume, area);
      }
    });
  }

  function unlock() {
    if (window.HobunjiAudioMix?.isAreaLoading?.()) return;
    if (disposed || !context || context.state === 'running' || context.state === 'closed') return;
    try { context.resume?.().then?.(updateNow).catch?.(error => { debug.error = String(error); }); }
    catch (error) { debug.error = String(error); }
  }

  function silence() { // Intro audio can immediately take sole ownership of the soundscape.
    for (const key of voices.keys()) releaseVoice(key);
    clearCandidates(); // Intro, tab hiding and invalid listener must not reuse stale source selection.
  }

  function visibilityChanged() { // Background timers may be throttled for minutes; stop immediately on hide.
    if (document.hidden) { silence(); listenerMotion.at = 0; }
    else updateNow();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    if (timer != null) clearInterval(timer);
    for (const name of unlockEvents) document?.removeEventListener?.(name, unlock, true);
    document?.removeEventListener?.('visibilitychange', visibilityChanged);
    silence();
    try { context?.close?.(); } catch (_) {}
    context = null;
  }

  function debugSnapshot() {
    return { ...debug, deferredStarts, phases: Object.fromEntries(Object.entries(phaseTimes).map(([key, row]) => [key, { ...row }])), url: AUDIO_URL, radiusTiles: RANGE_TILES, voiceBudget: MAX_VOICES, activeVoices: voices.size,
      contextState: context?.state || null, decodedSeconds: loopBuffer?.duration || null,
      voices: [...voices.values()].map(v => ({ key: v.key, kind: v.kind, pitch: +v.pitch.toFixed(3), aggression: +v.aggression.toFixed(2), doppler: +v.doppler.toFixed(3), gain: +v.targetGain.toFixed(3) })) }; // Mobile-readable, no console needed.
  }

  for (const name of unlockEvents) document?.addEventListener?.(name, unlock, { passive: true, capture: true });
  document?.addEventListener?.('visibilitychange', visibilityChanged);
  timer = setInterval(updateNow, TICK_MS);
  window.HoneyfuzzleAudio = { updateNow, silence, dispose, debugSnapshot, aggression, dopplerRate, makeSeamlessBuffer, scanIntervalMs: SCAN_MS };
})();
