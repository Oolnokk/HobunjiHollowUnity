// Adaptive render quality governor (window.RenderQualityGovernor).
//
// The one thing AAA engines have that this game did not: something that reacts to the measured frame time. Every real-device
// reading in docs/architecture/performance-investigation-log.md says the game is submission-bound (CPU), so lowering resolution
// does nothing; what helps is submitting fewer passes. This module watches the real frame interval and, only while the game is
// struggling, switches off eligible X-ray replays one at a time and switches them back when there is
// headroom. Measured in a 12-grunt arena fight (28 Nov 2026, headless counts): generated outlines off took the frame from 13 native
// renders / 264 draws to 6 / 179; adding every X-ray replay off took it to 2 / 156.
//
// Rules it keeps:
//  - Only owner setters that are in-memory (never persisted) are used, so a crash or reload always returns to the player's own
//    Settings. The player's preference is read back from the Settings checkbox when a tier is restored, so a choice made while a
//    tier is lowered is respected instead of overwritten.
//  - It only ever turns eligible X-ray replays OFF and back to the player's choice. Depth outlines, authored PNG ink, fire VFX and meshes are untouched.
//  - A tier that does not buy at least MIN_GAIN of frame time is reverted at once and not retried for a while (a GPU-, fill- or
//    network-bound frame gains nothing from it, so the player should not lose the look for nothing).
//  - Recovery is probing with exponential backoff, so the game does not oscillate between two looks every few seconds.
//  - It stands down while the Render A/B benchmark or Pixel Probe is measuring, while a loading screen covers the world, while
//    the tab is hidden, and for frames that are hitches (> MAX_SAMPLE_MS) rather than sustained load.
//
// The decision logic (createController) takes the clock and the tiers as arguments and touches no globals, so
// scripts/test-render-quality-governor.js drives it with synthetic frame times.
(function (root) {
  'use strict';
  if (!root || root.RenderQualityGovernor) return;

  const DEFAULTS = Object.freeze({
    windowMs: 1500,          // Frame times are judged as the mean over at least this much frame time.
    strugglingMs: 42,        // A window mean above this (< ~24 fps) is "struggling".
    comfortableMs: 30,       // A window mean below this (> ~33 fps) is "comfortable"; the band between is left alone.
    escalateWindows: 2,      // Consecutive struggling windows before the next tier is lowered.
    settleMs: 3000,          // Samples are ignored this long after any change (shader compiles, caches refill).
    recoverWindows: 8,       // Consecutive comfortable windows before one tier is restored (~12 s).
    recoverMaxWindows: 80,   // Cap for the exponential backoff (~2 min).
    retryAfterRecoverMs: 20000, // Struggling again this soon after a restore doubles the next wait.
    calmResetMs: 300000,     // No escalation for this long resets the backoff.
    minGain: 0.05,           // A tier must cut the window mean by this fraction or it is reverted.
    blockIneffectiveMs: 120000,
    maxSampleMs: 500,        // Longer frames are tab switches or load hitches, not sustained cost.
  });

  // Pure state machine. `tiers` is an ordered list (least visible loss first):
  //   { id, label, available(), isOn(), lower(), restore() }  isOn() = currently showing the look; restore() returns it to the
  //   player's own preference. lower() turns it off. Both must be safe to call repeatedly.
  function createController(tiers, options = {}) {
    const cfg = { ...DEFAULTS, ...options };
    const state = {
      enabled: true,
      applied: [],             // Tier indexes currently lowered, in the order they were lowered.
      blockedUntil: new Map(), // tier id -> time before which it is not tried again.
      acc: { sum: 0, ms: 0, n: 0 },
      settleUntil: 0,
      struggling: 0,
      comfortable: 0,
      recoverNeeded: cfg.recoverWindows,
      lastRecoverAt: -Infinity,
      lastEscalateAt: -Infinity,
      pending: null,           // { tierIndex, beforeMean } while the effect of a lowered tier is still being judged.
      lastMeanMs: null,
      windows: 0, escalations: 0, recoveries: 0, ineffective: 0, noops: 0,
    };

    function restoreTier(index) {
      try { tiers[index].restore(); } catch (error) { state.lastError = String(error?.message || error); }
    }
    function restoreAll() {
      for (const index of state.applied.splice(0).reverse()) restoreTier(index);
      state.pending = null;
    }

    function escalate(now, mean) {
      for (let i = 0; i < tiers.length; i++) {
        const tier = tiers[i];
        if (state.applied.includes(i) || (state.blockedUntil.get(tier.id) || 0) > now) continue;
        let available = false, on = false;
        try { available = tier.available(); on = available && tier.isOn(); } catch (_) { /* treat as unavailable */ }
        if (!available) continue;
        if (!on) { state.noops++; continue; } // The player already runs without this look; lowering it would gain nothing.
        try { tier.lower(); } catch (error) { state.lastError = String(error?.message || error); continue; }
        state.applied.push(i);
        state.pending = { tierIndex: i, beforeMean: mean };
        state.escalations++;
        state.lastEscalateAt = now;
        state.settleUntil = now + cfg.settleMs;
        if (now - state.lastRecoverAt < cfg.retryAfterRecoverMs) {
          state.recoverNeeded = Math.min(cfg.recoverMaxWindows, state.recoverNeeded * 2); // Restoring was premature: wait longer.
        }
        return true;
      }
      return false;
    }

    function evaluate(mean, now) {
      state.lastMeanMs = mean;
      state.windows++;
      if (state.pending) { // Did the tier we just lowered actually help?
        const { tierIndex, beforeMean } = state.pending;
        state.pending = null;
        if ((beforeMean - mean) / beforeMean < cfg.minGain) {
          const at = state.applied.indexOf(tierIndex);
          if (at >= 0) state.applied.splice(at, 1);
          restoreTier(tierIndex);
          state.blockedUntil.set(tiers[tierIndex].id, now + cfg.blockIneffectiveMs);
          state.ineffective++;
          state.settleUntil = now + cfg.settleMs;
          return;
        }
      }
      if (now - state.lastEscalateAt > cfg.calmResetMs) state.recoverNeeded = cfg.recoverWindows;
      if (mean > cfg.strugglingMs) {
        state.comfortable = 0;
        if (++state.struggling >= cfg.escalateWindows) { state.struggling = 0; escalate(now, mean); }
      } else if (mean < cfg.comfortableMs) {
        state.struggling = 0;
        if (state.applied.length && ++state.comfortable >= state.recoverNeeded) {
          state.comfortable = 0;
          restoreTier(state.applied.pop());
          state.recoveries++;
          state.lastRecoverAt = now;
          state.settleUntil = now + cfg.settleMs;
        }
      } else { state.struggling = 0; state.comfortable = 0; }
    }

    return {
      // One real, rendered frame: its interval in ms and the current time in ms.
      sample(frameMs, now) {
        if (!state.enabled || !(frameMs > 0) || frameMs > cfg.maxSampleMs || now < state.settleUntil) return;
        state.acc.sum += frameMs; state.acc.ms += frameMs; state.acc.n++;
        if (state.acc.ms < cfg.windowMs) return;
        const mean = state.acc.sum / state.acc.n;
        state.acc.sum = 0; state.acc.ms = 0; state.acc.n = 0;
        evaluate(mean, now);
      },
      // The world stopped being a fair measurement (menu, loading screen, area change): drop the partial window.
      discardWindow() { state.acc.sum = 0; state.acc.ms = 0; state.acc.n = 0; state.struggling = 0; state.comfortable = 0; },
      setEnabled(value) {
        const next = value !== false;
        if (!next && state.enabled) restoreAll();
        state.enabled = next;
        return next;
      },
      isEnabled: () => state.enabled,
      restoreAll,
      snapshot: () => ({
        enabled: state.enabled,
        loweredTiers: state.applied.map(i => tiers[i].id),
        lastMeanMs: state.lastMeanMs === null ? null : Number(state.lastMeanMs.toFixed(1)),
        recoverNeededWindows: state.recoverNeeded,
        windows: state.windows, escalations: state.escalations, recoveries: state.recoveries,
        ineffective: state.ineffective, alreadyOff: state.noops,
        blocked: [...state.blockedUntil.keys()],
        lastError: state.lastError || null,
        config: { ...cfg },
      }),
    };
  }

  // ── Browser wiring ─────────────────────────────────────────────────────────────────────────────────────────────────
  const held = () => root.HeldObjectRenderOrder;
  const checkbox = id => { const el = root.document?.getElementById(id); return el && typeof el.checked === 'boolean' ? el.checked : null; };
  // The player's own choice: the Settings checkbox if it exists, else what the tier was showing when it was lowered.
  function makeTier(id, label, { available, read, write, checkboxId, defaultOn }) {
    let before = defaultOn;
    return {
      id, label, available,
      isOn: () => read() !== false,
      lower() { before = read() !== false; write(false); },
      restore() { const mine = checkboxId ? checkbox(checkboxId) : null; write(mine === null ? before : mine); },
    };
  }
  // Depth outlines are an authored presentation choice, never an adaptive quality tier.
  const TIERS = [
    makeTier('animal-xray', 'Animal X-ray replays', {
      available: () => typeof held()?.setActorXrayEnabled === 'function',
      read: () => held().getActorXrayEnabled('animals'), write: on => held().setActorXrayEnabled('animals', on),
      checkboxId: 'settingActorXray-animals', defaultOn: true,
    }),
    makeTier('condition-streaks', 'Condition streak density', {
      available: () => typeof root.MovementStreakRenderer?.setQualityScale === 'function',
      read: () => (root.MovementStreakRenderer.getQualityScale?.() ?? 1) > 0.5,
      write: on => root.MovementStreakRenderer.setQualityScale(on ? 1 : 0.35), // Sheds NPC streaks first; player reserve kept.
      defaultOn: true,
    }),
    makeTier('player-xray', 'Player X-ray replays', {
      available: () => typeof held()?.setActorXrayEnabled === 'function',
      read: () => held().getActorXrayEnabled('player'), write: on => held().setActorXrayEnabled('player', on),
      checkboxId: 'settingActorXray-player', defaultOn: true,
    }),
  ];

  const controller = createController(TIERS);
  let lastTimestamp = null, lastWorldFrames = -1, lastArea = null;

  function standDown() {
    if (root.document?.hidden) return true;
    if (root.LoadingScreenRuntime?.coversWorld?.() === true) return true;
    if (root.PixelProbe?.armed || root.PixelProbe?.recording || root.RenderABBenchmark?.isRunning?.()) return true;
    return false;
  }
  function tick(frame) {
    const now = frame?.timestamp ?? root.performance.now();
    const previous = lastTimestamp;
    lastTimestamp = now;
    if (previous === null || standDown()) { controller.discardWindow(); return; }
    const worldFrames = root.WorldRenderPipeline?.frameCount?.() ?? -1;
    const rendered = worldFrames !== lastWorldFrames; // Menu-throttled and covered frames do not render the world, so they say nothing about its cost.
    lastWorldFrames = worldFrames;
    const area = root.GridTileAccessors?.getCurrentArea?.() ?? null;
    if (area !== lastArea) { lastArea = area; controller.discardWindow(); return; } // Entering an area compiles shaders and uploads textures.
    if (!rendered) return;
    controller.sample(now - previous, now);
  }

  const api = {
    setEnabled: value => controller.setEnabled(value),
    isEnabled: () => controller.isEnabled(),
    restoreAll: () => controller.restoreAll(),
    snapshot: () => ({ ...controller.snapshot(), tiers: TIERS.map(t => t.id) }),
    createController, // Exposed for tests and diagnostics; nothing in the game calls it.
    DEFAULTS,
  };
  root.RenderQualityGovernor = api;

  if (root.RuntimeFrameScheduler?.register) {
    root.RuntimeFrameScheduler.register('render-quality-governor', tick, {
      phase: 'post-game', owner: 'RenderQualityGovernor',
      description: 'Watches the real frame interval and lowers/restores eligible X-ray replays under sustained load; never changes outlines.',
    });
  }
  // Never leave a lowered look behind when the page goes away mid-session.
  root.addEventListener?.('pagehide', () => controller.restoreAll());
})(typeof window !== 'undefined' ? window : globalThis);
